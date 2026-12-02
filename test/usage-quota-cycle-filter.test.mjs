import test from 'node:test';
import assert from 'node:assert/strict';
import { formatCustomRangeCacheKey, parseCustomTimeRange, parseLocalDateRange } from '../dist/usage-speed.js';
import { buildUsageSummaryReport } from '../dist/usage-report.js';
import { projectUsagePeriodSummary } from '../dist/ipc-projections.js';
import { DEFAULT_API_PRICES } from '../dist/pricing.js';

test('parseCustomTimeRange: supports exact 5h cross-midnight cycle and distinct cache keys', () => {
  const start = new Date(2026, 11, 1, 22, 15, 0, 0); // 2026-12-01 22:15 local
  const end = new Date(start.getTime() + 5 * 3600 * 1000); // 2026-12-02 03:15 local
  const startSec = Math.floor(start.getTime() / 1000);
  const endExclusiveSec = Math.floor(end.getTime() / 1000);

  const range = parseCustomTimeRange({
    startSec,
    endExclusiveSec,
    cycleWindow: '5h',
    cycleFamily: 'gemini',
    cycleResetTime: end.toISOString(),
  });

  assert.equal(range.isExactTimestamp, true);
  assert.equal(range.useHourly, true);
  assert.equal(range.isSingleDay, false);
  assert.equal(range.dayCount, 2);
  assert.equal(range.startDate, '2026-12-01');
  assert.equal(range.endDate, '2026-12-02');
  assert.equal(range.cycleWindow, '5h');
  assert.equal(range.cycleFamily, 'gemini');

  const secondWindow = parseCustomTimeRange({
    startSec: startSec + 3600,
    endExclusiveSec: endExclusiveSec + 3600,
    cycleWindow: '5h',
    cycleFamily: 'claude',
  });
  assert.notEqual(
    formatCustomRangeCacheKey(range),
    formatCustomRangeCacheKey(secondWindow),
    'two different 5h windows spanning the same calendar days must not collide in cache keys',
  );

  const calendarRange = parseLocalDateRange('2026-12-01', '2026-12-02');
  assert.equal(calendarRange.isExactTimestamp, false);
  assert.equal(calendarRange.useHourly, false);
  assert.equal(formatCustomRangeCacheKey(calendarRange), 'custom:2026-12-01:2026-12-02');
});

test('parseCustomTimeRange: rejects inverted or oversized exact bounds', () => {
  assert.throws(() => parseCustomTimeRange({ startSec: 1700000500, endExclusiveSec: 1700000500 }));
  assert.throws(() => parseCustomTimeRange({ startSec: 1700000500, endExclusiveSec: 1700000100 }));
  assert.throws(() =>
    parseCustomTimeRange({ startSec: 1700000000, endExclusiveSec: 1700000000 + 3661 * 86400 }),
  );
});

test('buildUsageSummaryReport & projectUsagePeriodSummary: exact cross-midnight 5h cycle generates continuous hourly buckets', () => {
  const start = new Date(2026, 11, 1, 22, 15, 0, 0);
  const end = new Date(start.getTime() + 5 * 3600 * 1000); // 03:15 next day
  const startSec = Math.floor(start.getTime() / 1000);
  const endExclusiveSec = Math.floor(end.getTime() / 1000);
  const customRange = parseCustomTimeRange({
    startSec,
    endExclusiveSec,
    cycleWindow: '5h',
    cycleFamily: 'gemini',
  });

  const events = [
    // Outside before window (21:50)
    {
      event_key: 'e-before',
      model: 'gemini-3.8-flash',
      input_tokens: 1000,
      output_tokens: 500,
      cached_tokens: 0,
      total_tokens: 1500,
      timestamp_seconds: startSec - 1500,
      account_id: 'acc-1',
    },
    // Inside window (22:30)
    {
      event_key: 'e-in-1',
      model: 'gemini-3.8-flash',
      input_tokens: 2000,
      output_tokens: 1000,
      cached_tokens: 0,
      total_tokens: 3000,
      timestamp_seconds: startSec + 900,
      account_id: 'acc-1',
    },
    // Inside window after midnight (01:20)
    {
      event_key: 'e-in-2',
      model: 'claude-sonnet-4-6',
      input_tokens: 4000,
      output_tokens: 1000,
      cached_tokens: 0,
      total_tokens: 5000,
      timestamp_seconds: startSec + 3 * 3600 + 300,
      account_id: 'acc-1',
    },
    // Outside after window (03:20)
    {
      event_key: 'e-after',
      model: 'gemini-3.8-flash',
      input_tokens: 9000,
      output_tokens: 1000,
      cached_tokens: 0,
      total_tokens: 10000,
      timestamp_seconds: endExclusiveSec + 300,
      account_id: 'acc-1',
    },
  ];

  const summary = buildUsageSummaryReport({
    allEvents: events,
    effectiveEvents: events,
    knownReceiptKeys: new Set(),
    unattributedRequests: 0,
    unattributedTokens: 0,
    accountMap: new Map([['acc-1', { id: 'acc-1', label: 'acc-1', total_tokens: 19500, request_count: 4 }]]),
    accountId: 'acc-1',
    accKey: 'acc-1',
    now: endExclusiveSec,
    rawPricing: DEFAULT_API_PRICES,
    pricing: DEFAULT_API_PRICES,
    calKey: '2026-12-02',
    rateLocks: {},
    resolvePricing: () => null,
    lockedCost: () => 0,
    dbPathsCount: 1,
    archivedDbCount: 0,
    lastDiscoveredDatabaseCount: 1,
    cachedDatabasesCount: 0,
    liveEventsCount: events.length,
    generationsScanned: events.length,
    skippedLargeRecords: 0,
    failedDatabasesCount: 0,
    diagnostics: [],
    ledgerCorrupt: false,
    archivedUnavailable: false,
    storageWarnings: new Set(),
    pricingWarnings: [],
    customRange,
  });

  assert.equal(summary.custom?.totals.request_count, 2);
  assert.equal(summary.custom?.totals.total_tokens, 8000);
  assert.ok(Array.isArray(summary.custom_hourly));
  assert.equal(summary.custom_hourly?.length, 6, '22:00..03:00 should produce 6 continuous hourly slots');
  assert.equal(summary.custom_hourly?.[0]?.hour, '2026-12-01 22:00');
  assert.equal(summary.custom_hourly?.[0]?.total_tokens, 3000);
  assert.equal(summary.custom_hourly?.[5]?.hour, '2026-12-02 03:00');

  const projected = projectUsagePeriodSummary(summary, 'custom');
  assert.equal(projected.todayHourly.length, 6, 'IPC projection must expose custom_hourly when useHourly=true even across midnight');
  assert.equal(projected.customRange?.isExactTimestamp, true);
  assert.equal(projected.customRange?.useHourly, true);
});
