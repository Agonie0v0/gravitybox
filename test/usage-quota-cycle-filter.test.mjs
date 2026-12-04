import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { formatCustomRangeCacheKey, parseCustomTimeRange, parseLocalDateRange } from '../dist/usage-speed.js';
import { buildUsageSummaryReport } from '../dist/usage-report.js';
import { projectUsagePeriodSummary } from '../dist/ipc-projections.js';
import { DEFAULT_API_PRICES } from '../dist/pricing.js';

const execFileAsync = promisify(execFile);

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

test('D4-1: buildUsageSummaryReport small-ledger exact 5h cycle uses 900s steps in half-hour TZ (Asia/Kolkata)', async () => {
  const distBase = new URL('../dist/', import.meta.url).href;
  const script = `
    import assert from 'node:assert/strict';
    import { parseCustomTimeRange } from ${JSON.stringify(`${distBase}usage-speed.js`)};
    import { buildUsageSummaryReport } from ${JSON.stringify(`${distBase}usage-report.js`)};
    import { DEFAULT_API_PRICES } from ${JSON.stringify(`${distBase}pricing.js`)};

    // UTC+05:30: 09:45Z..14:45Z == 15:15..20:15 IST (crosses 15:00..20:00, never 14:00)
    const startSec = Math.floor(Date.UTC(2026, 11, 1, 9, 45, 0) / 1000);
    const endExclusiveSec = startSec + 5 * 3600;
    const customRange = parseCustomTimeRange({
      startSec,
      endExclusiveSec,
      cycleWindow: '5h',
      cycleFamily: 'gemini',
    });

    const events = [
      {
        event_key: 'ist-before',
        model: 'gemini-3.8-flash',
        input_tokens: 500,
        output_tokens: 100,
        cached_tokens: 0,
        total_tokens: 600,
        timestamp_seconds: startSec - 1800, // 09:15Z -> 14:45 IST (outside)
        account_id: 'acc-ist',
      },
      {
        event_key: 'ist-inside-start',
        model: 'gemini-3.8-flash',
        input_tokens: 1000,
        output_tokens: 200,
        cached_tokens: 0,
        total_tokens: 1200,
        timestamp_seconds: startSec + 900, // 10:00Z -> 15:30 IST (15:00 slot)
        account_id: 'acc-ist',
      },
      {
        event_key: 'ist-after',
        model: 'gemini-3.8-flash',
        input_tokens: 700,
        output_tokens: 300,
        cached_tokens: 0,
        total_tokens: 1000,
        timestamp_seconds: endExclusiveSec + 300, // 14:50Z -> 20:20 IST (outside)
        account_id: 'acc-ist',
      },
    ];

    const summary = buildUsageSummaryReport({
      allEvents: events,
      effectiveEvents: events,
      knownReceiptKeys: new Set(),
      unattributedRequests: 0,
      unattributedTokens: 0,
      accountMap: new Map([['acc-ist', { id: 'acc-ist', label: 'acc-ist', total_tokens: 2800, request_count: 3 }]]),
      accountId: 'acc-ist',
      accKey: 'acc-ist',
      now: endExclusiveSec,
      rawPricing: DEFAULT_API_PRICES,
      pricing: DEFAULT_API_PRICES,
      calKey: '2026-12-01',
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

    const hours = (summary.custom_hourly || []).map((h) => h.hour);
    assert.deepEqual(hours, [
      '2026-12-01 15:00',
      '2026-12-01 16:00',
      '2026-12-01 17:00',
      '2026-12-01 18:00',
      '2026-12-01 19:00',
      '2026-12-01 20:00',
    ]);
    assert.equal(summary.custom_hourly?.[0]?.total_tokens, 1200);
    assert.equal(summary.custom_hourly?.[5]?.total_tokens, 0);
    assert.equal(summary.custom?.totals.request_count, 1);
  `;
  await execFileAsync(process.execPath, ['--input-type=module', '-e', script], {
    env: { ...process.env, TZ: 'Asia/Kolkata' },
  });
});
