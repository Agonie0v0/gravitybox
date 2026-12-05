import type { ModelUsageRaw, UsageEventRow, UsageSummaryReply } from './types';

const UTF8_BOM = '\uFEFF';
const FORMULA_PREFIX_RE = /^[=+\-@]/;
const FORMULA_RAW_CONTROL_RE = /^[\t\r\n]/;
const LEADING_WS_RE = /^[\s\u00A0\uFEFF]+/;

const EMAIL_PATTERN_SRC = String.raw`[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}`;
const EMAIL_ONLY_RE = new RegExp(EMAIL_PATTERN_SRC, 'gi');
const PRIVATE_ACCOUNT_FIELDS = new Set([
  'accountId', 'account_id', 'selectedAccountId', 'selected_account_id', 'matchedLocalAccountId',
  'accountEmail', 'account_email', 'email', 'accountName', 'account_name', 'accountNickname', 'account_nickname', 'ownerEmail',
]);
const ACCOUNT_OBJECT_MARKERS = new Set([
  'email', 'accountEmail', 'account_email', 'accountName', 'account_name',
  'accountNickname', 'account_nickname', 'ownerEmail',
]);
const ACCOUNT_EXTRA_KEYS = new Set(['id', 'name', 'nickname', 'displayName', 'label']);
const TECHNICAL_EXPORT_FIELDS = new Set([
  'timestamp', 'createdAt', 'created_at', 'timeLabel', 'period',
  'startDate', 'endDate', 'start_date', 'end_date', 'snapshotId', 'snapshot_id',
  'thinkingEffort', 'thinking_effort', 'pricingKey', 'pricing_key',
  'pricingStatus', 'pricingProvenance', 'availability', 'view_mode',
]);
const ACCOUNT_SENTINELS = new Set(['', 'all', 'unattributed', 'local']);
const REDACTED = '•••';

function redactAccount(raw: string): string {
  return ACCOUNT_SENTINELS.has(raw) ? raw : REDACTED;
}

export function createUsageExportMask(accounts: readonly object[], accountId: string): (text: string) => string {
  const keys = ['id', 'email', 'name', 'label', 'accountId', 'accountEmail', 'accountName', 'displayName', 'nickname', 'account_id', 'account_email', 'account_name'];
  const values = accounts.flatMap((account) => {
    const rec = account as Record<string, unknown>;
    const typeLower = typeof rec.type === 'string' ? rec.type.trim().toLowerCase() : '';
    const idLower = typeof rec.id === 'string' ? rec.id.trim().toLowerCase() : '';
    if (typeLower === 'all' || idLower === 'all') return [];
    return keys.map((key) => rec[key]);
  });
  const tokens = [...new Set([accountId, ...values].filter((value): value is string => typeof value === 'string').map((value) => value.trim()))]
    .filter((value) => {
      if (ACCOUNT_SENTINELS.has(value.toLowerCase())) return false;
      const isAscii = /^[\x00-\x7F]+$/.test(value);
      return isAscii ? value.length >= 3 : value.length >= 2;
    })
    .sort((a, b) => b.length - a.length)
    .map((value) => {
      const escaped = value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      return /^[A-Za-z0-9._-]+$/.test(value) ? `(?<![A-Za-z0-9_-])${escaped}(?![A-Za-z0-9_-])` : escaped;
    });
  const pattern = new RegExp([EMAIL_PATTERN_SRC, ...tokens].join('|'), 'gi');
  return (text) => text.replace(pattern, REDACTED);
}

export function redactUsageExport<T>(value: T, maskText?: (text: string) => string): T {
  if (!maskText) return value;
  const mask = maskText;
  function redact(item: unknown, inAvailableAccounts = false): unknown {
    if (typeof item === 'string') return mask(item);
    if (Array.isArray(item)) return item.map((entry) => redact(entry, inAvailableAccounts));
    if (item && typeof item === 'object') {
      const fields = Object.entries(item);
      const record = item as Record<string, unknown>;
      const typeLower = typeof record.type === 'string' ? record.type.trim().toLowerCase() : '';
      const isAccountObject =
        typeLower === 'account' ||
        (inAvailableAccounts && typeLower !== 'all') ||
        fields.some(([key]) => ACCOUNT_OBJECT_MARKERS.has(key));
      return Object.fromEntries(fields.map(([key, field]) => {
        const nextInAccounts = key === 'availableAccounts' || key === 'available_accounts';
        return [
          key,
          typeof field === 'string' && (PRIVATE_ACCOUNT_FIELDS.has(key) || (isAccountObject && ACCOUNT_EXTRA_KEYS.has(key)))
            ? redactAccount(field)
            : key === 'query' && typeof field === 'string' && field
              ? REDACTED
              : typeof field === 'string' && TECHNICAL_EXPORT_FIELDS.has(key)
                ? field.replace(EMAIL_ONLY_RE, REDACTED)
                : redact(field, nextInAccounts),
        ];
      }));
    }
    return item;
  }
  return redact(value, false) as T;
}

/** RFC 4180 escaping with spreadsheet formula-injection neutralization for text cells. */
export function escapeCsvCell(raw: string | number | null | undefined, numeric = false): string {
  let value = raw === null || raw === undefined ? '' : String(raw);
  if (!numeric) {
    const trimmed = value.replace(LEADING_WS_RE, '');
    if (FORMULA_RAW_CONTROL_RE.test(value) || (trimmed.length > 0 && FORMULA_PREFIX_RE.test(trimmed))) {
      value = `'${value}`;
    }
  }
  if (/[",\n\r]/.test(value)) {
    return `"${value.replace(/"/g, '""')}"`;
  }
  return value;
}

function formatDecimal(value: unknown, places: number): string {
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(num)) return '';
  return num.toFixed(places);
}

function intField(obj: Record<string, unknown> | undefined, keys: string[]): number {
  if (!obj) return 0;
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'number' && Number.isFinite(v)) return Math.round(v);
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      if (Number.isFinite(n)) return Math.round(n);
    }
  }
  return 0;
}

function strField(obj: Record<string, unknown> | undefined, keys: string[]): string {
  if (!obj) return '';
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'string' && v.length > 0) return v;
  }
  return '';
}

function numFieldOpt(obj: Record<string, unknown> | undefined, keys: string[]): number | null {
  if (!obj) return null;
  for (const key of keys) {
    const v = obj[key];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
    if (typeof v === 'string' && v.trim() !== '') {
      const n = Number(v);
      if (Number.isFinite(n)) return n;
    }
  }
  return null;
}

export function buildUsageSummaryCsv(params: {
  report: UsageSummaryReply;
  period: string;
  startDate: string;
  endDate: string;
  environmentId: string;
  accountId: string;
  effortSplit: boolean;
  maskAccountText?: (value: string) => string;
}): string {
  const { period, startDate, endDate, accountId, effortSplit, maskAccountText } = params;
  const report = redactUsageExport(params.report, maskAccountText);
  const environmentId = maskAccountText ? maskAccountText(params.environmentId) : params.environmentId;
  const summary = (report.summary ?? {}) as unknown as Record<string, unknown>;
  const reportRec = report as unknown as Record<string, unknown>;
  const rawByEffort: ModelUsageRaw[] = Array.isArray(report.byModelEffort)
    ? report.byModelEffort
    : Array.isArray(report.by_model_effort)
      ? report.by_model_effort
      : [];
  const rawFolded: ModelUsageRaw[] = Array.isArray(report.byModel)
    ? report.byModel
    : Array.isArray(report.models)
      ? report.models
      : [];
  const useEffort = effortSplit && rawByEffort.length > 0;
  const rows = useEffort ? rawByEffort : rawFolded;
  const viewMode = useEffort ? 'by_effort' : 'folded';
  const safeAccount = maskAccountText ? redactAccount(accountId) : accountId;

  const header = [
    'period',
    'start_date',
    'end_date',
    'environment_id',
    'account_id',
    'view_mode',
    'model_id',
    'model_name',
    'thinking_effort',
    'requests',
    'input_tokens',
    'cache_read_tokens',
    'cache_write_tokens',
    'output_tokens',
    'total_tokens',
    'cache_hit_rate_pct',
    'output_tok_per_sec',
    'estimated_usd',
    'pricing_status',
  ].join(',');

  const lines: string[] = [header];
  for (const item of rows) {
    const rec = item as unknown as Record<string, unknown>;
    const modelId = strField(rec, ['modelId', 'model_id', 'model']);
    const modelName = strField(rec, ['displayName', 'display_name', 'model']) || modelId;
    const effort = strField(rec, ['thinkingEffort', 'thinking_effort']);
    const requests = intField(rec, ['requestCount', 'request_count', 'requests', 'count']);
    const inputTokens = intField(rec, ['promptTokens', 'input_tokens', 'inputTokens']);
    const cacheRead = intField(rec, ['cachedTokens', 'cached_tokens', 'cacheReadTokens', 'cache_read_tokens']);
    const cacheWrite = intField(rec, ['cacheWriteTokens', 'cache_write_tokens']);
    const outputTokens = intField(rec, ['candidatesTokens', 'output_tokens', 'outputTokens']);
    const totalTokens = intField(rec, ['totalTokens', 'total_tokens']);
    const hitDenom = inputTokens + cacheRead + cacheWrite;
    const hitRate = hitDenom > 0 ? (cacheRead * 100) / hitDenom : null;
    const tps = numFieldOpt(rec, ['avgOutputTps', 'avg_output_tps', 'outputTps', 'output_tps', 'medianOutputTps', 'median_output_tps']);
    const usd = numFieldOpt(rec, ['estimatedUsd', 'estimated_usd']);
    let pricingStatus = strField(rec, ['pricingStatus', 'pricing_status']);
    if (!pricingStatus) {
      if (rec.partiallyPriced === true) pricingStatus = 'partial';
      else if (rec.priced === false) pricingStatus = 'unpriced';
      else if (rec.priced === true) pricingStatus = 'priced';
    }

    lines.push(
      [
        escapeCsvCell(period),
        escapeCsvCell(startDate),
        escapeCsvCell(endDate),
        escapeCsvCell(environmentId),
        escapeCsvCell(safeAccount),
        escapeCsvCell(viewMode),
        escapeCsvCell(modelId),
        escapeCsvCell(modelName),
        escapeCsvCell(effort),
        escapeCsvCell(requests, true),
        escapeCsvCell(inputTokens, true),
        escapeCsvCell(cacheRead, true),
        escapeCsvCell(cacheWrite, true),
        escapeCsvCell(outputTokens, true),
        escapeCsvCell(totalTokens, true),
        escapeCsvCell(formatDecimal(hitRate, 1), true),
        escapeCsvCell(formatDecimal(tps, 1), true),
        escapeCsvCell(formatDecimal(usd, 6), true),
        escapeCsvCell(pricingStatus),
      ].join(','),
    );
  }

  const totalRequests = intField(summary, ['requestCount', 'request_count', 'requests', 'totalRequests', 'total_requests']);
  const totalInput = intField(summary, ['promptTokens', 'input_tokens', 'inputTokens']);
  const totalCacheRead = intField(summary, ['cachedTokens', 'cached_tokens', 'cacheReadTokens', 'cache_read_tokens']);
  const totalCacheWrite = intField(summary, ['cacheWriteTokens', 'cache_write_tokens']);
  const totalOutput = intField(summary, ['candidatesTokens', 'output_tokens', 'outputTokens']);
  const totalAll = intField(summary, ['totalTokens', 'total_tokens']);
  const totalHitDenom = totalInput + totalCacheRead + totalCacheWrite;
  const totalHitRate = totalHitDenom > 0 ? (totalCacheRead * 100) / totalHitDenom : null;
  const totalTps =
    numFieldOpt(summary, ['avgOutputTps', 'avg_output_tps', 'outputTps', 'output_tps', 'medianOutputTps', 'median_output_tps']) ??
    numFieldOpt(reportRec, ['avgOutputTps', 'avg_output_tps', 'medianOutputTps', 'median_output_tps']);
  const totalUsd = numFieldOpt(summary, ['estimatedUsd', 'estimated_usd']);
  const totalStatus = strField(summary, ['availability']);

  lines.push(
    [
      escapeCsvCell(period),
      escapeCsvCell(startDate),
      escapeCsvCell(endDate),
      escapeCsvCell(environmentId),
      escapeCsvCell(safeAccount),
      escapeCsvCell(viewMode),
      escapeCsvCell('TOTAL'),
      escapeCsvCell('TOTAL'),
      escapeCsvCell(''),
      escapeCsvCell(totalRequests, true),
      escapeCsvCell(totalInput, true),
      escapeCsvCell(totalCacheRead, true),
      escapeCsvCell(totalCacheWrite, true),
      escapeCsvCell(totalOutput, true),
      escapeCsvCell(totalAll, true),
      escapeCsvCell(formatDecimal(totalHitRate, 1), true),
      escapeCsvCell(formatDecimal(totalTps, 1), true),
      escapeCsvCell(formatDecimal(totalUsd, 6), true),
      escapeCsvCell(totalStatus),
    ].join(','),
  );

  return `${UTF8_BOM}${lines.join('\r\n')}\r\n`;
}

export const USAGE_EVENTS_CSV_BOM = UTF8_BOM;

export const USAGE_EVENTS_CSV_HEADER = [
  'timestamp',
  'period',
  'environment_id',
  'environment_label',
  'account_id',
  'model_id',
  'model_name',
  'thinking_effort',
  'input_tokens',
  'cache_read_tokens',
  'cache_write_tokens',
  'output_tokens',
  'total_tokens',
  'output_tok_per_sec',
  'estimated_usd',
  'pricing_status',
  'trajectory_id',
].join(',');

export function formatUsageEventCsvRow(params: {
  row: UsageEventRow;
  period: string;
  environmentId: string;
  accountId: string;
  maskAccountText?: (value: string) => string;
}): string {
  const { period, accountId, maskAccountText } = params;
  const row = redactUsageExport(params.row, maskAccountText);
  const environmentId = maskAccountText ? maskAccountText(params.environmentId) : params.environmentId;
  const rec = row as unknown as Record<string, unknown>;
  let ts = strField(rec, ['timestamp', 'createdAt', 'created_at', 'timeLabel']);
  if (!ts) {
    const rawTs = numFieldOpt(rec, ['timestamp', 'timestamp_seconds', 'timestampMs', 'timestamp_ms', 'createdAtMs', 'created_at_ms', 'time']);
    if (rawTs !== null && rawTs > 0) {
      const epochMs = rawTs > 1e11 ? rawTs : rawTs * 1000;
      ts = new Date(epochMs).toISOString();
    }
  }
  const rowEnv = strField(rec, ['environmentId', 'environment_id']) || environmentId;
  const rowEnvLabel = strField(rec, ['environmentLabel', 'environment_label', 'hostLabel', 'host_label', 'remoteHostLabel', 'remote_host_label']);
  const rawAcc = strField(rec, ['accountEmail', 'account_email', 'accountId', 'account_id']) || accountId;
  const safeAcc = maskAccountText ? redactAccount(rawAcc) : rawAcc;
  const modelId = strField(rec, ['modelId', 'model_id', 'model', 'rawModel', 'raw_model']);
  const modelName = strField(rec, ['displayName', 'display_name', 'model']) || modelId;
  const effort = strField(rec, ['thinkingEffort', 'thinking_effort']);
  const inputTokens = intField(rec, ['inputTokens', 'input_tokens', 'promptTokens']);
  const cacheRead = intField(rec, ['cachedTokens', 'cached_tokens', 'cacheReadTokens', 'cache_read_tokens']);
  const cacheWrite = intField(rec, ['cacheWriteTokens', 'cache_write_tokens']);
  const outputTokens = intField(rec, ['outputTokens', 'output_tokens', 'candidatesTokens']);
  const totalTokens = intField(rec, ['totalTokens', 'total_tokens']);
  const tps = numFieldOpt(rec, ['outputTps', 'output_tps', 'tokensPerSecond', 'tokens_per_second']);
  const usd = numFieldOpt(rec, ['estimatedUsd', 'estimated_usd', 'costUsd', 'cost_usd']);
  let pricingStatus = strField(rec, ['pricingStatus', 'pricing_status']);
  if (!pricingStatus) {
    if (rec.priced === false) pricingStatus = 'unpriced';
    else if (rec.priced === true) pricingStatus = 'priced';
  }
  const trajectoryId = strField(rec, ['trajectoryId', 'trajectory_id', 'conversationId', 'conversation_id', 'id']);

  return [
    escapeCsvCell(ts),
    escapeCsvCell(period),
    escapeCsvCell(rowEnv),
    escapeCsvCell(rowEnvLabel),
    escapeCsvCell(safeAcc),
    escapeCsvCell(modelId),
    escapeCsvCell(modelName),
    escapeCsvCell(effort),
    escapeCsvCell(inputTokens, true),
    escapeCsvCell(cacheRead, true),
    escapeCsvCell(cacheWrite, true),
    escapeCsvCell(outputTokens, true),
    escapeCsvCell(totalTokens, true),
    escapeCsvCell(formatDecimal(tps, 1), true),
    escapeCsvCell(formatDecimal(usd, 6), true),
    escapeCsvCell(pricingStatus),
    escapeCsvCell(trajectoryId),
  ].join(',');
}

export function formatUsageEventsCsvChunk(params: {
  rows: UsageEventRow[];
  period: string;
  environmentId: string;
  accountId: string;
  maskAccountText?: (value: string) => string;
}): string {
  const { rows, period, environmentId, accountId, maskAccountText } = params;
  if (rows.length === 0) return '';
  const lines: string[] = [];
  for (const row of rows) {
    lines.push(formatUsageEventCsvRow({ row, period, environmentId, accountId, maskAccountText }));
  }
  return `${lines.join('\r\n')}\r\n`;
}

export function buildUsageEventsCsv(params: {
  rows: UsageEventRow[];
  period: string;
  environmentId: string;
  accountId: string;
  maskAccountText?: (value: string) => string;
}): string {
  const body = formatUsageEventsCsvChunk(params);
  return `${UTF8_BOM}${USAGE_EVENTS_CSV_HEADER}\r\n${body}`;
}
