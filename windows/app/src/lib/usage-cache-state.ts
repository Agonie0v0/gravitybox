import type { FixedUsagePeriodKey, UsagePeriodKey, UsageSummaryReply } from './types';

export interface UsageCacheEntry {
  seq: number;
  data: UsageSummaryReply;
  fetchedAt: number;
  remoteSyncRevision: string | number;
}

export interface UsageFetchToken {
  cacheKey: string;
  period: UsagePeriodKey;
  force: boolean;
  seq: number;
  forceEpoch: number;
}

const FIXED_PERIOD_KEYS: readonly FixedUsagePeriodKey[] = ['today', '7d', '30d', 'all'];
type DashboardUsageToken = Pick<UsageFetchToken, 'seq' | 'forceEpoch'>;

function stripNestedPeriods(reply: UsageSummaryReply): UsageSummaryReply {
  if (!reply || !('periods' in reply) || reply.periods === undefined) return reply;
  const { periods: _periods, ...rest } = reply;
  return rest;
}

export class UsageCacheCoordinator {
  readonly cache = new Map<string, UsageCacheEntry>();
  readonly inFlight = new Map<string, Promise<UsageSummaryReply | null>>();
  readonly latestSeqByKey = new Map<string, number>();
  private readonly activeCountByPeriod = new Map<UsagePeriodKey, number>();
  private seqCounter = 0;
  private forceEpoch = 0;
  private readonly maxEntries: number;
  private readonly ttlMs: number;

  constructor(options?: { maxEntries?: number; ttlMs?: number }) {
    this.maxEntries = Math.max(4, options?.maxEntries ?? 24);
    this.ttlMs = Math.max(1000, options?.ttlMs ?? 15_000);
  }

  getFreshCache(cacheKey: string, remoteSyncRevision: string | number, nowMs = Date.now()): UsageSummaryReply | null {
    const cached = this.cache.get(cacheKey);
    if (!cached) return null;
    const failedCount = cached.data?.summary?.failedDatabasesCount ?? 0;
    if (
      cached.remoteSyncRevision === remoteSyncRevision &&
      failedCount === 0 &&
      nowMs - cached.fetchedAt < this.ttlMs
    ) {
      // Refresh LRU position
      this.cache.delete(cacheKey);
      this.cache.set(cacheKey, cached);
      return cached.data;
    }
    return null;
  }

  beginRequest(cacheKey: string, period: UsagePeriodKey, force: boolean): UsageFetchToken {
    const seq = ++this.seqCounter;
    if (force) {
      this.forceEpoch += 1;
    }
    this.latestSeqByKey.set(cacheKey, seq);
    this.activeCountByPeriod.set(period, (this.activeCountByPeriod.get(period) ?? 0) + 1);
    return {
      cacheKey,
      period,
      force,
      seq,
      forceEpoch: this.forceEpoch,
    };
  }

  isTokenCurrent(token: UsageFetchToken): boolean {
    if (token.forceEpoch < this.forceEpoch) return false;
    return this.latestSeqByKey.get(token.cacheKey) === token.seq;
  }

  beginDashboardRequest(): DashboardUsageToken {
    return { seq: ++this.seqCounter, forceEpoch: this.forceEpoch };
  }

  commitDashboardPeriods(
    token: DashboardUsageToken,
    periods: Partial<Record<FixedUsagePeriodKey, UsageSummaryReply>>,
    remoteSyncRevision: string | number,
  ): Partial<Record<FixedUsagePeriodKey, UsageSummaryReply>> {
    const accepted = this.storeFixedPeriods(token, periods, remoteSyncRevision, Date.now());
    this.enforceMaxEntries();
    return accepted;
  }

  private storeFixedPeriods(
    token: DashboardUsageToken,
    periods: Partial<Record<FixedUsagePeriodKey, UsageSummaryReply>>,
    remoteSyncRevision: string | number,
    fetchedAt: number,
  ): Partial<Record<FixedUsagePeriodKey, UsageSummaryReply>> {
    const accepted: Partial<Record<FixedUsagePeriodKey, UsageSummaryReply>> = {};
    if (token.forceEpoch !== this.forceEpoch) return accepted;
    for (const key of FIXED_PERIOD_KEYS) {
      const data = periods[key];
      if (!data || token.seq < (this.latestSeqByKey.get(key) ?? 0)) continue;
      const sanitized = stripNestedPeriods(data);
      this.latestSeqByKey.set(key, token.seq);
      this.cache.delete(key);
      this.cache.set(key, { seq: token.seq, data: sanitized, fetchedAt, remoteSyncRevision });
      accepted[key] = sanitized;
    }
    return accepted;
  }

  commitSuccess(
    token: UsageFetchToken,
    res: UsageSummaryReply | null,
    opts: {
      isAllEnv: boolean;
      isAllAcc: boolean;
      remoteSyncRevision: string | number;
      fetchedAt?: number;
    },
  ): {
    accepted: boolean;
    latestCached: UsageSummaryReply | null;
    acceptedPeriods: Partial<Record<FixedUsagePeriodKey, UsageSummaryReply>>;
  } {
    if (!this.isTokenCurrent(token)) {
      return {
        accepted: false,
        latestCached: this.cache.get(token.cacheKey)?.data ?? null,
        acceptedPeriods: {},
      };
    }
    const fetchedAt = opts.fetchedAt ?? Date.now();
    if (token.force) {
      for (const [key, entry] of this.cache) {
        if (entry.seq <= token.seq) this.cache.delete(key);
      }
    }
    const sanitizedRes = res ? stripNestedPeriods(res) : null;
    if (sanitizedRes) {
      this.cache.delete(token.cacheKey);
      this.cache.set(token.cacheKey, {
        seq: token.seq,
        data: sanitizedRes,
        fetchedAt,
        remoteSyncRevision: opts.remoteSyncRevision,
      });
    }
    const acceptedPeriods = token.period !== 'custom' && opts.isAllEnv && opts.isAllAcc && res
      ? this.storeFixedPeriods(token, { ...res.periods, [token.period]: sanitizedRes ?? res }, opts.remoteSyncRevision, fetchedAt)
      : {};
    this.enforceMaxEntries();
    return { accepted: true, latestCached: sanitizedRes, acceptedPeriods };
  }

  invalidate(): void {
    this.forceEpoch += 1;
    this.cache.clear();
    this.inFlight.clear();
  }

  finishRequest(token: UsageFetchToken, promise: Promise<UsageSummaryReply | null>): boolean {
    if (this.inFlight.get(token.cacheKey) === promise) {
      this.inFlight.delete(token.cacheKey);
    }
    if (!FIXED_PERIOD_KEYS.includes(token.cacheKey as FixedUsagePeriodKey)
        && !this.cache.has(token.cacheKey) && !this.inFlight.has(token.cacheKey)) {
      this.latestSeqByKey.delete(token.cacheKey);
    }
    const nextCount = Math.max(0, (this.activeCountByPeriod.get(token.period) ?? 1) - 1);
    if (nextCount === 0) {
      this.activeCountByPeriod.delete(token.period);
      return false;
    }
    this.activeCountByPeriod.set(token.period, nextCount);
    return true;
  }

  private enforceMaxEntries(): void {
    while (this.cache.size > this.maxEntries) {
      const oldest = this.cache.keys().next().value;
      if (oldest === undefined) break;
      this.cache.delete(oldest);
      if (!FIXED_PERIOD_KEYS.includes(oldest as FixedUsagePeriodKey) && !this.inFlight.has(oldest)) {
        this.latestSeqByKey.delete(oldest);
      }
    }
    const maxSeqEntries = this.maxEntries * 3;
    if (this.latestSeqByKey.size > maxSeqEntries) {
      for (const key of this.latestSeqByKey.keys()) {
        if (this.latestSeqByKey.size <= maxSeqEntries) break;
        if (!FIXED_PERIOD_KEYS.includes(key as FixedUsagePeriodKey) && !this.cache.has(key) && !this.inFlight.has(key)) {
          this.latestSeqByKey.delete(key);
        }
      }
    }
  }
}
