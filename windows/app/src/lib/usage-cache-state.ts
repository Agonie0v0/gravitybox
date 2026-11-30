import type { FixedUsagePeriodKey, UsagePeriodKey, UsageSummaryReply } from './types';

export interface UsageCacheEntry {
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
      this.cache.clear();
    }
    if (res) {
      this.cache.delete(token.cacheKey);
      this.cache.set(token.cacheKey, {
        data: res,
        fetchedAt,
        remoteSyncRevision: opts.remoteSyncRevision,
      });
    }
    const acceptedPeriods: Partial<Record<FixedUsagePeriodKey, UsageSummaryReply>> = {};
    if (token.period !== 'custom' && opts.isAllEnv && opts.isAllAcc && res?.periods) {
      for (const fixedKey of FIXED_PERIOD_KEYS) {
        const item = res.periods[fixedKey];
        if (!item) continue;
        const latestSeqForPeriod = this.latestSeqByKey.get(fixedKey) ?? 0;
        const periodAccepted = token.force || token.seq >= latestSeqForPeriod;
        if (!periodAccepted) continue;
        this.latestSeqByKey.set(fixedKey, token.seq);
        this.cache.delete(fixedKey);
        this.cache.set(fixedKey, {
          data: item,
          fetchedAt,
          remoteSyncRevision: opts.remoteSyncRevision,
        });
        acceptedPeriods[fixedKey] = item;
      }
      // Keep the requested cacheKey freshest in LRU order
      if (this.cache.has(token.cacheKey)) {
        const entry = this.cache.get(token.cacheKey)!;
        this.cache.delete(token.cacheKey);
        this.cache.set(token.cacheKey, entry);
      }
    }
    this.enforceMaxEntries();
    return { accepted: true, latestCached: res, acceptedPeriods };
  }

  finishRequest(token: UsageFetchToken, promise: Promise<UsageSummaryReply | null>): boolean {
    if (this.inFlight.get(token.cacheKey) === promise) {
      this.inFlight.delete(token.cacheKey);
    }
    if (!this.cache.has(token.cacheKey) && !this.inFlight.has(token.cacheKey)) {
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
      if (!this.inFlight.has(oldest)) {
        this.latestSeqByKey.delete(oldest);
      }
    }
    const maxSeqEntries = this.maxEntries * 3;
    if (this.latestSeqByKey.size > maxSeqEntries) {
      for (const key of this.latestSeqByKey.keys()) {
        if (this.latestSeqByKey.size <= maxSeqEntries) break;
        if (!this.cache.has(key) && !this.inFlight.has(key)) {
          this.latestSeqByKey.delete(key);
        }
      }
    }
  }
}
