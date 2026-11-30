import { DatabaseSync } from 'node:sqlite';
import { copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, renameSync, unlinkSync, writeFileSync, chmodSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { randomUUID, createHash } from 'node:crypto';
import { isUnpricedZeroSentinel, safeRollback, type AggregateOptions } from './usage-aggregate.js';
import { calculateEstimatedUsd, matchPricingKeys, resolveContextTierPricing, resolvePricingForTimestamp, type ApiPricing } from './pricing.js';
import { resolveDatabaseModelFullName } from './usage-types.js';
import { bt } from './i18n.js';

const REVALUE_RETRYABLE_RENAME_CODES = new Set(['EPERM', 'EBUSY', 'EACCES']);
function renameFileSyncWithRetry(src: string, dest: string): void {
    const maxRetries = process.platform === 'win32' ? 6 : 0;
    const sleepBuf = maxRetries > 0 ? new Int32Array(new SharedArrayBuffer(4)) : null;
    for (let attempt = 0; ; attempt++) {
        try {
            renameSync(src, dest);
            return;
        } catch (error) {
            const code = (error as NodeJS.ErrnoException | undefined)?.code;
            if (attempt >= maxRetries || !code || !REVALUE_RETRYABLE_RENAME_CODES.has(code)) {
                throw error;
            }
            if (sleepBuf) Atomics.wait(sleepBuf, 0, 0, Math.min(200, 20 * (2 ** attempt)));
        }
    }
}
function digest(value: unknown): string { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function feesDigest(db: DatabaseSync): string {
    const hash = createHash('sha256');
    for (const row of db.prepare('SELECT event_key,unit_price,usd FROM rate_locks ORDER BY event_key').iterate())
        hash.update(JSON.stringify([row.event_key, row.unit_price, row.usd])).update('\n');
    return hash.digest('hex');
}
function revision(db: DatabaseSync): number { return Number(db.prepare('SELECT COALESCE(MAX(seq),0) AS n FROM event_revisions').get()?.n); }
export function writeRateLocksJsonMirror(db: DatabaseSync, ratesPath: string): void {
    const profiles: unknown[] = [];
    const profileMap = new Map<string, number>();
    const entries: Record<string, { usd: number; p: number }> = Object.create(null);
    for (const row of db.prepare('SELECT event_key, unit_price, usd FROM rate_locks ORDER BY event_key').iterate() as Iterable<any>) {
        const unitRaw = String(row.unit_price);
        let idx = profileMap.get(unitRaw);
        if (idx === undefined) {
            idx = profiles.length;
            profileMap.set(unitRaw, idx);
            profiles.push(JSON.parse(unitRaw));
        }
        entries[String(row.event_key)] = { usd: Number(row.usd), p: idx };
    }
    const tmpRates = `${ratesPath}.${process.pid}.${randomUUID()}.tmp`;
    writeFileSync(tmpRates, JSON.stringify({ version: 1, profiles, entries }) + '\n', { mode: 0o600 });
    if (process.platform !== 'win32') chmodSync(tmpRates, 0o600);
    renameFileSyncWithRetry(tmpRates, ratesPath);
}

export const MAX_RATE_LOCKS_JSON_MIRROR_ROWS = 50_000;

export function syncRateLocksJsonMirrorBounded(db: DatabaseSync, ratesPath: string): boolean {
    const lockCount = Number(db.prepare('SELECT COUNT(*) AS n FROM rate_locks').get()?.n ?? 0);
    if (lockCount > MAX_RATE_LOCKS_JSON_MIRROR_ROWS) {
        return false;
    }
    writeRateLocksJsonMirror(db, ratesPath);
    return true;
}

export function revalueLedger(db: DatabaseSync, path: string, options: AggregateOptions & {
    action: 'preview' | 'apply' | 'restore';
    mode?: 'force_all' | 'unpriced_only';
    previewId?: string;
    confirmed?: boolean;
}) {
    const reviews = join(dirname(path), 'ledger-reviews');
    if (options.action === 'preview') {
        mkdirSync(reviews, { recursive: true, mode: 0o700 });
        try {
            let protectedJournalId: string | null = null;
            try {
                const jRow = db.prepare("SELECT value FROM ledger_meta WHERE key='revalue_journal'").get() as { value?: unknown } | undefined;
                if (typeof jRow?.value === 'string' && jRow.value) {
                    const parsedJournal = JSON.parse(jRow.value) as { previewId?: unknown };
                    if (typeof parsedJournal?.previewId === 'string' && parsedJournal.previewId.trim()) {
                        protectedJournalId = parsedJournal.previewId.trim().toLowerCase();
                    }
                }
            } catch {
                protectedJournalId = null;
            }
            const entries = readdirSync(reviews);
            const knownReceiptIds = new Set<string>();
            if (protectedJournalId) {
                knownReceiptIds.add(protectedJournalId);
            }
            const previewReceipts = entries
                .filter(name => /^[0-9a-f-]{36}\.json$/i.test(name))
                .map(name => {
                    const id = name.slice(0, -5);
                    const idLower = id.toLowerCase();
                    knownReceiptIds.add(idLower);
                    if (protectedJournalId && idLower === protectedJournalId) return null;
                    const receiptFile = join(reviews, name);
                    try {
                        const parsed = JSON.parse(readFileSync(receiptFile, 'utf8'));
                        if (parsed?.phase && parsed.phase !== 'preview') return null;
                        const mtime = lstatSync(receiptFile).mtimeMs;
                        return { id, mtime };
                    } catch {
                        return null;
                    }
                })
                .filter((item): item is { id: string; mtime: number } => item !== null)
                .sort((a, b) => a.mtime - b.mtime);
            if (previewReceipts.length >= 5) {
                for (const stale of previewReceipts.slice(0, previewReceipts.length - 4)) {
                    if (protectedJournalId && stale.id.toLowerCase() === protectedJournalId) continue;
                    knownReceiptIds.delete(stale.id.toLowerCase());
                    for (const suffix of [
                        '.json',
                        '-before.sqlite',
                        '-before.sqlite-wal',
                        '-before.sqlite-shm',
                        '-candidate.sqlite',
                        '-candidate.sqlite-wal',
                        '-candidate.sqlite-shm',
                        '-rates-before.json',
                    ]) {
                        try { unlinkSync(join(reviews, stale.id + suffix)); } catch {}
                    }
                }
            }
            for (const name of entries) {
                const match = name.match(/^([0-9a-f-]{36})(?:-(?:before|candidate)\.sqlite(?:-wal|-shm)?|-rates-before\.json|\.json\..+\.tmp)$/i);
                if (match && !knownReceiptIds.has(match[1]!.toLowerCase())) {
                    try { unlinkSync(join(reviews, name)); } catch {}
                }
            }
        } catch {}
        const id = randomUUID(), backup = join(reviews, id + '-before.sqlite'), candidate = join(reviews, id + '-candidate.sqlite');
        const receiptFile = join(reviews, id + '.json');
        const ratesBeforeFile = join(reviews, id + '-rates-before.json');
        const cleanupPreviewArtifacts = () => {
            for (const targetFile of [receiptFile, backup, candidate, ratesBeforeFile]) {
                for (const suffix of ['', '-wal', '-shm']) {
                    try { unlinkSync(targetFile + suffix); } catch {}
                }
            }
        };
        try {
            const sourceRevision = revision(db), sourceFeesDigest = feesDigest(db);
            const ratesPath = join(dirname(path), 'usage-rate-locks.json');
            const ratesStat = existsSync(ratesPath) ? lstatSync(ratesPath) : null;
            if (ratesStat && ratesStat.size > 64 * 1024 * 1024) {
                throw Error(bt('ledger.err.legacy_rates_budget'));
            }
            const rateBytes = ratesStat ? readFileSync(ratesPath) : null;
            const rateDigest = rateBytes ? createHash('sha256').update(rateBytes).digest('hex') : null;
            if (rateBytes) {
                writeFileSync(ratesBeforeFile, rateBytes, { mode: 0o600 });
            }

            // Build lightweight before/candidate rate_locks databases via pure SQLite ATTACH + file copy (O(1) JS memory).
            const baselineInit = new DatabaseSync(backup);
            try {
                baselineInit.exec('CREATE TABLE IF NOT EXISTS rate_locks(event_key TEXT PRIMARY KEY,unit_price TEXT NOT NULL,usd REAL NOT NULL);');
            } finally {
                baselineInit.close();
            }
            if (process.platform !== 'win32') chmodSync(backup, 0o600);

            db.exec(`ATTACH DATABASE '${backup.replace(/'/g, "''")}' AS rev_before`);
            try {
                db.exec('BEGIN IMMEDIATE; INSERT OR IGNORE INTO rev_before.rate_locks SELECT event_key,unit_price,usd FROM main.rate_locks; COMMIT;');
            } catch (err) {
                safeRollback(db);
                throw err;
            } finally {
                try { db.exec('DETACH DATABASE rev_before'); } catch {}
            }

            if (rateBytes) {
                const rates = JSON.parse(rateBytes.toString());
                if (rates.version !== 1 || !rates.entries)
                    throw Error(bt('revalue.err.rate_ledger_unverified'));
                const baselineRates = new DatabaseSync(backup);
                try {
                    const insert = baselineRates.prepare('INSERT OR IGNORE INTO rate_locks VALUES(?,?,?)');
                    baselineRates.exec('BEGIN IMMEDIATE');
                    try {
                        let batchCount = 0;
                        for (const [key, value] of Object.entries<any>(rates.entries)) {
                            const price = value.price ?? rates.profiles?.[value.p];
                            if (!price || !Number.isFinite(value.usd) || value.usd < 0)
                                throw Error(bt('revalue.err.rate_entry_invalid'));
                            insert.run(key, JSON.stringify(price), value.usd);
                            batchCount++;
                            if (batchCount % 5000 === 0) {
                                baselineRates.exec('COMMIT; BEGIN IMMEDIATE;');
                            }
                        }
                        baselineRates.exec('COMMIT');
                    } catch (err) {
                        safeRollback(baselineRates);
                        throw err;
                    }
                } finally {
                    baselineRates.close();
                }
            }

            copyFileSync(backup, candidate);
            if (process.platform !== 'win32') chmodSync(candidate, 0o600);

            const liveFileSet = options.liveFiles ? new Set(options.liveFiles) : null;
            const extraPriceKeys = Object.keys(options.prices);
            const unitPriceParseCache = new Map<string, ApiPricing>();
            const parseUnitPrice = (raw: string): ApiPricing => {
                let hit = unitPriceParseCache.get(raw);
                if (!hit) {
                    hit = JSON.parse(raw) as ApiPricing;
                    if (unitPriceParseCache.size < 4096) unitPriceParseCache.set(raw, hit);
                }
                return hit;
            };
            const compactPriceCache = new Map<ApiPricing, string>();
            const getCompactJson = (price: ApiPricing): string => {
                let hit = compactPriceCache.get(price);
                if (!hit) {
                    const { intervals: _intervals, ...compactPrice } = price as any;
                    hit = JSON.stringify(compactPrice);
                    if (compactPriceCache.size < 4096) compactPriceCache.set(price, hit);
                }
                return hit;
            };

            let before = 0;
            let after = 0;
            let unknown = 0;
            const backupDb = new DatabaseSync(backup, { readOnly: true });
            const candidateDb = new DatabaseSync(candidate);
            try {
                const selectBackupLock = backupDb.prepare('SELECT unit_price,usd FROM rate_locks WHERE event_key=?');
                const upsertCandidateLock = candidateDb.prepare(
                    'INSERT INTO rate_locks(event_key,unit_price,usd) VALUES(?,?,?) ON CONFLICT(event_key) DO UPDATE SET unit_price=excluded.unit_price,usd=excluded.usd'
                );
                const deleteCandidateLock = candidateDb.prepare('DELETE FROM rate_locks WHERE event_key=?');

                candidateDb.exec('PRAGMA synchronous=OFF; BEGIN IMMEDIATE;');
                let pendingCandidateOps = 0;
                const flushCandidateBatchIfNeeded = () => {
                    pendingCandidateOps++;
                    if (pendingCandidateOps >= 5000) {
                        candidateDb.exec('COMMIT; BEGIN IMMEDIATE;');
                        pendingCandidateOps = 0;
                    }
                };

                for (const row of db.prepare('SELECT e.event_key,e.payload FROM events e LEFT JOIN event_aliases a ON a.legacy_key=e.event_key WHERE a.legacy_key IS NULL').iterate() as Iterable<any>) {
                    const event = JSON.parse(String(row.payload));
                    if (event.db_file === 'recovered_session.db' || event.db_file === 'recovered_enterprise_session.db' || (!event.source_id && event.db_file && liveFileSet?.has(event.db_file))) {
                        continue;
                    }
                    const eventKey = String(row.event_key);
                    const rawLockRow = selectBackupLock.get(eventKey) as { unit_price?: string; usd?: number } | undefined;
                    const legacyLockRow = !rawLockRow && typeof event.legacy_event_key === 'string' && event.legacy_event_key
                        ? (selectBackupLock.get(event.legacy_event_key) as { unit_price?: string; usd?: number } | undefined)
                        : undefined;
                    const lockRow = rawLockRow ?? legacyLockRow;
                    const locked = lockRow?.unit_price ? parseUnitPrice(String(lockRow.unit_price)) : null;
                    const lockUsd = lockRow?.usd !== undefined && lockRow?.usd !== null ? Number(lockRow.usd) : null;
                    const cw = event.cache_write_tokens ?? 0;
                    const lockedMissingCw = Boolean(
                        locked &&
                        cw > 0 &&
                        (() => {
                            const eff = resolveContextTierPricing(locked, event.input_tokens + event.cached_tokens + cw);
                            return !Number.isFinite(eff.cacheWrite) || eff.cacheWrite! < 0;
                        })()
                    );
                    const zeroSentinel = isUnpricedZeroSentinel(locked);
                    const canReuseBackupLock = Boolean(locked && !zeroSentinel && !lockedMissingCw);
                    if (canReuseBackupLock && lockUsd !== null && event.timestamp_seconds > 0) {
                        before += lockUsd;
                    }

                    const normalizedModel = resolveDatabaseModelFullName(event.model, null);
                    const price = resolvePricingForTimestamp(
                        options.prices[normalizedModel] ?? options.prices[matchPricingKeys(normalizedModel, extraPriceKeys)],
                        event.timestamp_seconds,
                        normalizedModel
                    );
                    const effectiveNewPrice = price ? resolveContextTierPricing(price, event.input_tokens + event.cached_tokens + cw) : null;
                    const newPriceMissingCw = cw > 0 && (!effectiveNewPrice || !Number.isFinite(effectiveNewPrice.cacheWrite) || effectiveNewPrice.cacheWrite! < 0);
                    const newPriceValid = Boolean(price && effectiveNewPrice && !newPriceMissingCw);
                    if (!newPriceValid) {
                        unknown++;
                    }
                    const unpriced = !canReuseBackupLock;
                    const willReprice = newPriceValid && (options.mode !== 'unpriced_only' || unpriced);

                    if (willReprice && price) {
                        deleteCandidateLock.run(eventKey);
                        if (typeof event.legacy_event_key === 'string' && event.legacy_event_key) {
                            deleteCandidateLock.run(event.legacy_event_key);
                        }
                        if (event.timestamp_seconds > 0) {
                            const nextUsd = calculateEstimatedUsd(event.input_tokens, event.output_tokens, event.cached_tokens, price, cw);
                            after += nextUsd;
                            upsertCandidateLock.run(eventKey, getCompactJson(price), nextUsd);
                        }
                        flushCandidateBatchIfNeeded();
                    } else if (event.timestamp_seconds > 0) {
                        if (canReuseBackupLock && locked) {
                            const nextUsd = !event.source_id && lockUsd !== null
                                ? lockUsd
                                : calculateEstimatedUsd(event.input_tokens, event.output_tokens, event.cached_tokens, locked, cw);
                            after += nextUsd;
                            if (lockUsd === null || lockUsd !== nextUsd) {
                                const targetLockKey = rawLockRow
                                    ? eventKey
                                    : (typeof event.legacy_event_key === 'string' && event.legacy_event_key ? event.legacy_event_key : eventKey);
                                upsertCandidateLock.run(targetLockKey, getCompactJson(locked), nextUsd);
                                flushCandidateBatchIfNeeded();
                            }
                        } else if (newPriceValid && price) {
                            const nextUsd = calculateEstimatedUsd(event.input_tokens, event.output_tokens, event.cached_tokens, price, cw);
                            after += nextUsd;
                            upsertCandidateLock.run(eventKey, getCompactJson(price), nextUsd);
                            flushCandidateBatchIfNeeded();
                        }
                    }
                }
                candidateDb.exec('COMMIT; PRAGMA synchronous=FULL;');
            } catch (err) {
                safeRollback(candidateDb);
                throw err;
            } finally {
                backupDb.close();
                candidateDb.close();
            }

            // Compute exact changedCount & top-100 diff samples cleanly inside SQLite (O(1) JS memory).
            const diffDb = new DatabaseSync(candidate, { readOnly: true });
            const changes: { key: string; before: number | null; after: number | null }[] = [];
            let changedCount = 0;
            try {
                diffDb.exec(`ATTACH DATABASE '${backup.replace(/'/g, "''")}' AS bk`);
                changedCount = Number(
                    diffDb.prepare(`
                        SELECT (
                            SELECT COUNT(*) FROM main.rate_locks c LEFT JOIN bk.rate_locks b ON b.event_key=c.event_key
                            WHERE b.event_key IS NULL OR b.usd <> c.usd
                        ) + (
                            SELECT COUNT(*) FROM bk.rate_locks b LEFT JOIN main.rate_locks c ON c.event_key=b.event_key
                            WHERE c.event_key IS NULL
                        ) AS n
                    `).get()?.n ?? 0
                );
                const sampleRows = diffDb.prepare(`
                    SELECT key, before_usd, after_usd FROM (
                        SELECT c.event_key AS key, b.usd AS before_usd, c.usd AS after_usd
                        FROM main.rate_locks c
                        LEFT JOIN bk.rate_locks b ON b.event_key=c.event_key
                        WHERE b.event_key IS NULL OR b.usd <> c.usd
                        UNION ALL
                        SELECT b.event_key AS key, b.usd AS before_usd, NULL AS after_usd
                        FROM bk.rate_locks b
                        LEFT JOIN main.rate_locks c ON c.event_key=b.event_key
                        WHERE c.event_key IS NULL
                    )
                    LIMIT 100
                `).all() as Array<{ key: unknown; before_usd: unknown; after_usd: unknown }>;
                for (const s of sampleRows) {
                    changes.push({
                        key: String(s.key),
                        before: s.before_usd !== null && s.before_usd !== undefined ? Number(s.before_usd) : null,
                        after: s.after_usd !== null && s.after_usd !== undefined ? Number(s.after_usd) : null,
                    });
                }
            } finally {
                try { diffDb.exec('DETACH DATABASE bk'); } catch {}
                diffDb.close();
            }

            if (revision(db) !== sourceRevision || feesDigest(db) !== sourceFeesDigest)
                throw Error(bt('revalue.err.usage_changed'));
            const roundedBefore = Math.round(before * 1e8) / 1e8;
            const roundedAfter = Math.round(after * 1e8) / 1e8;
            const receipt = { schema: 1, previewId: id, sourceRevision, sourceFeesDigest, rateDigest, priceDigest: digest(options.prices), backup, candidate, mode: options.mode ?? 'force_all', before: roundedBefore, after: roundedAfter, changedCount, unverifiableCount: unknown, samples: changes, requiresConfirmation: true };
            writeFileSync(receiptFile, JSON.stringify(receipt, null, 2), { mode: 0o600, flag: 'wx' });
            return receipt;
        } catch (err) {
            cleanupPreviewArtifacts();
            throw err;
        }
    }
    if (!options.confirmed || !options.previewId || !/^[a-f0-9-]{36}$/.test(options.previewId))
        throw Error(bt('revalue.err.confirm_required'));
    const receiptPath = join(reviews, options.previewId + '.json');
    const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
    const ratesPath = join(dirname(path), 'usage-rate-locks.json');
    let journal: {
        previewId?: string;
        phase?: 'applied' | 'restored';
        sourceRevision?: number;
        sourceFeesDigest?: string;
        appliedFeesDigest?: string;
        completedAt?: string;
    } | null = null;
    try {
        const jRow = db.prepare("SELECT value FROM ledger_meta WHERE key='revalue_journal'").get() as { value?: unknown } | undefined;
        if (typeof jRow?.value === 'string' && jRow.value) {
            journal = JSON.parse(jRow.value);
        }
    } catch {
        journal = null;
    }

    const currentRev = revision(db);
    const currentFeesDigest = feesDigest(db);
    if (receipt.schema !== 1 || receipt.sourceRevision !== currentRev || (options.action === 'apply' && receipt.priceDigest !== digest(options.prices)))
        throw Error(bt('revalue.err.changed_after_preview'));

    const writeReceiptAndMirror = (phase: 'applied' | 'restored', appliedFeesDigestValue: string, completedAtValue: string) => {
        const tmpReceipt = `${receiptPath}.${process.pid}.${randomUUID()}.tmp`;
        writeFileSync(tmpReceipt, JSON.stringify({
            ...receipt,
            phase,
            appliedFeesDigest: appliedFeesDigestValue,
            completedAt: completedAtValue,
        }, null, 2), { mode: 0o600 });
        if (process.platform !== 'win32') chmodSync(tmpReceipt, 0o600);
        renameFileSyncWithRetry(tmpReceipt, receiptPath);
        if (phase === 'restored') {
            const beforeRatesPath = join(reviews, options.previewId + '-rates-before.json');
            if (existsSync(beforeRatesPath)) {
                const tmpRates = `${ratesPath}.${process.pid}.${randomUUID()}.tmp`;
                writeFileSync(tmpRates, readFileSync(beforeRatesPath), { mode: 0o600 });
                if (process.platform !== 'win32') chmodSync(tmpRates, 0o600);
                renameFileSyncWithRetry(tmpRates, ratesPath);
            } else if (receipt.rateDigest === null && existsSync(ratesPath)) {
                unlinkSync(ratesPath);
            }
        } else if (existsSync(ratesPath)) {
            syncRateLocksJsonMirrorBounded(db, ratesPath);
        }
    };

    // Idempotent recovery: if SQLite already committed this exact operation but receipt/mirror write previously failed, replay file side-effects cleanly.
    if (
        options.action === 'apply' &&
        journal?.previewId === options.previewId &&
        journal.phase === 'applied' &&
        journal.appliedFeesDigest === currentFeesDigest
    ) {
        writeReceiptAndMirror('applied', currentFeesDigest, journal.completedAt ?? new Date().toISOString());
        return { before: receipt.before, after: receipt.after, previewId: receipt.previewId, backupPath: receipt.backup, message: bt('revalue.msg.applied') };
    }
    if (
        options.action === 'restore' &&
        journal?.previewId === options.previewId &&
        journal.phase === 'restored' &&
        journal.appliedFeesDigest === currentFeesDigest
    ) {
        writeReceiptAndMirror('restored', currentFeesDigest, journal.completedAt ?? new Date().toISOString());
        return { before: receipt.before, after: receipt.before, previewId: receipt.previewId, backupPath: receipt.backup, message: bt('revalue.msg.restored') };
    }

    const effectivePhase = journal?.previewId === options.previewId ? journal.phase : receipt.phase;
    const effectiveAppliedDigest = journal?.previewId === options.previewId ? journal.appliedFeesDigest : receipt.appliedFeesDigest;
    if (options.action === 'restore' && (effectivePhase !== 'applied' || effectiveAppliedDigest !== currentFeesDigest))
        throw Error(bt('revalue.err.rates_changed_after_confirm'));
    if (options.action === 'apply' && receipt.sourceFeesDigest !== currentFeesDigest)
        throw Error(bt('revalue.err.history_changed_after_preview'));

    const selected = options.action === 'restore' ? receipt.backup : receipt.candidate;
    if (selected !== join(reviews, options.previewId + (options.action === 'restore' ? '-before.sqlite' : '-candidate.sqlite')))
        throw Error(bt('revalue.err.restore_path_invalid'));

    const targetPhase: 'applied' | 'restored' = options.action === 'restore' ? 'restored' : 'applied';
    const completedAt = new Date().toISOString();
    let nextFeesDigest = currentFeesDigest;

    db.exec(`ATTACH DATABASE '${selected.replace(/'/g, "''")}' AS reviewed`);
    try {
        db.exec("BEGIN IMMEDIATE; DELETE FROM rate_locks; INSERT INTO rate_locks SELECT * FROM reviewed.rate_locks; INSERT INTO rate_changes VALUES((SELECT COALESCE(MAX(version),0)+1 FROM rate_changes),0); DELETE FROM ledger_meta WHERE key='rates_reconciled_rev';");
        nextFeesDigest = feesDigest(db);
        db.prepare("INSERT OR REPLACE INTO ledger_meta(key,value) VALUES('revalue_journal',?)").run(
            JSON.stringify({
                previewId: options.previewId,
                phase: targetPhase,
                sourceRevision: receipt.sourceRevision,
                sourceFeesDigest: receipt.sourceFeesDigest,
                appliedFeesDigest: nextFeesDigest,
                completedAt,
            })
        );
        db.exec('COMMIT;');
    }
    catch (error) {
        safeRollback(db);
        throw error;
    }
    finally {
        try {
            db.exec('DETACH DATABASE reviewed');
        } catch {
            // 忽略 DETACH 二次异常，避免掩盖原始事务错误
        }
    }
    writeReceiptAndMirror(targetPhase, nextFeesDigest, completedAt);
    return { before: receipt.before, after: options.action === 'restore' ? receipt.before : receipt.after, previewId: receipt.previewId, backupPath: receipt.backup,
        message: options.action === 'restore' ? bt('revalue.msg.restored') : bt('revalue.msg.applied') };
}
