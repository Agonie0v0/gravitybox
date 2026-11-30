import {
  USAGE_EVENTS_CSV_BOM,
  USAGE_EVENTS_CSV_HEADER,
  formatUsageEventsCsvChunk,
} from './csv';
import type { UsageEventsReply, UsagePeriodKey } from './types';

export const USAGE_EXPORT_PAGE_SIZE = 500;

export interface ExportStreamSink {
  open: (path: string, format: 'json' | 'csv') => Promise<string>;
  write: (sessionId: string, chunk: string) => Promise<void>;
  commit: (sessionId: string) => Promise<void>;
  abort: (sessionId: string) => Promise<void>;
}

export interface UsageEventsExportOptions {
  format: 'json' | 'csv';
  targetPath: string;
  period: UsagePeriodKey;
  customRange?: { startDate: string; endDate: string } | null;
  environmentId: string;
  accountId: string;
  query: string;
  initialSnapshotId: string | null;
  defaultScope: string;
  maskAccountText?: (value: string) => string;
  pageSize?: number;
  signal?: AbortSignal;
  fetchPage: (payload: Record<string, unknown>) => Promise<UsageEventsReply>;
  stream: ExportStreamSink;
  messages: {
    snapshotChanged: string;
    incomplete: (loaded: number, total: number) => string;
    cancelled?: string;
  };
  onSnapshotId?: (snapshotId: string) => void;
  onProgress?: (loaded: number, total: number) => void;
}

export interface UsageEventsExportResult {
  count: number;
  total: number;
  scope: string;
  snapshotId: string | null;
}

export async function exportUsageEventsStream(
  opts: UsageEventsExportOptions,
): Promise<UsageEventsExportResult> {
  const pageSize = Math.max(1, Math.min(500, Math.floor(opts.pageSize ?? USAGE_EXPORT_PAGE_SIZE)));
  let snapId = opts.initialSnapshotId;
  let lockedSnapshotId: string | null = snapId;
  let lockedGeneratedAt: number | null = null;
  let lockedTotal: number | null = null;
  let exportScope = opts.defaultScope;
  let nextCursor: string | null = null;
  let writtenCount = 0;
  let headerWritten = false;

  const sessionId = await opts.stream.open(opts.targetPath, opts.format);
  let committed = false;

  const checkCancelled = () => {
    if (opts.signal?.aborted) {
      throw new Error(opts.messages.cancelled || opts.messages.snapshotChanged);
    }
  };

  try {
    let page = 0;
    while (true) {
      checkCancelled();
      if (lockedTotal !== null && writtenCount >= lockedTotal) {
        break;
      }

      const payload: Record<string, unknown> = {
        command: 'usage_events',
        period: opts.period,
        query: opts.query,
        offset: writtenCount,
        limit: pageSize,
      };
      if (nextCursor) {
        payload.cursor = nextCursor;
      }
      if (opts.period === 'custom' && opts.customRange) {
        payload.startDate = opts.customRange.startDate;
        payload.endDate = opts.customRange.endDate;
      }
      if (opts.environmentId && opts.environmentId !== 'all') payload.environmentId = opts.environmentId;
      if (opts.accountId && opts.accountId !== 'all' && opts.accountId !== 'unattributed') {
        payload.accountId = opts.accountId;
      }
      if (snapId) {
        payload.snapshotId = snapId;
      } else {
        payload.pinSnapshot = true;
      }

      const pageRes = await opts.fetchPage(payload);
      checkCancelled();

      const retPeriod = typeof pageRes.period === 'string' ? pageRes.period.trim() : '';
      const retEnv = String(pageRes.selectedEnvironmentId ?? pageRes.selected_environment_id ?? '').trim();
      const retAcc = String(pageRes.selectedAccountId ?? pageRes.selected_account_id ?? '').trim();
      if (
        (retPeriod && retPeriod !== opts.period) ||
        (retEnv && opts.environmentId !== 'all' && retEnv !== opts.environmentId) ||
        (retAcc && opts.accountId !== 'all' && opts.accountId !== 'unattributed' && retAcc !== opts.accountId)
      ) {
        throw new Error(opts.messages.snapshotChanged);
      }

      if (page === 0) {
        if (pageRes.snapshot_id) {
          if (lockedSnapshotId && pageRes.snapshot_id !== lockedSnapshotId) {
            throw new Error(opts.messages.snapshotChanged);
          }
          lockedSnapshotId = pageRes.snapshot_id;
          snapId = pageRes.snapshot_id;
          opts.onSnapshotId?.(pageRes.snapshot_id);
        }
        if (typeof pageRes.generated_at === 'number' && Number.isFinite(pageRes.generated_at)) {
          lockedGeneratedAt = pageRes.generated_at;
        }
        if (typeof pageRes.total !== 'number' || !Number.isSafeInteger(pageRes.total) || pageRes.total < 0) {
          throw new Error(opts.messages.snapshotChanged);
        }
        lockedTotal = pageRes.total;
      } else {
        const snapshotChanged = Boolean(
          lockedSnapshotId && pageRes.snapshot_id && pageRes.snapshot_id !== lockedSnapshotId,
        );
        const generatedChanged = Boolean(
          lockedGeneratedAt !== null &&
            typeof pageRes.generated_at === 'number' &&
            Number.isFinite(pageRes.generated_at) &&
            pageRes.generated_at !== lockedGeneratedAt,
        );
        const totalChanged =
          typeof pageRes.total !== 'number' ||
          !Number.isSafeInteger(pageRes.total) ||
          pageRes.total !== lockedTotal;
        if (snapshotChanged || generatedChanged || totalChanged) {
          throw new Error(opts.messages.snapshotChanged);
        }
      }

      if (pageRes.scope) exportScope = pageRes.scope;
      const batch = Array.isArray(pageRes.rows) ? pageRes.rows : [];
      const nextCount = writtenCount + batch.length;

      if (nextCount > lockedTotal!) {
        throw new Error(opts.messages.snapshotChanged);
      }
      if (lockedTotal! > 0 && batch.length === 0 && writtenCount < lockedTotal!) {
        throw new Error(opts.messages.incomplete(writtenCount, lockedTotal!));
      }
      if (nextCount < lockedTotal! && batch.length < pageSize) {
        throw new Error(opts.messages.incomplete(nextCount, lockedTotal!));
      }

      if (!headerWritten) {
        headerWritten = true;
        if (opts.format === 'csv') {
          await opts.stream.write(sessionId, `${USAGE_EVENTS_CSV_BOM}${USAGE_EVENTS_CSV_HEADER}\r\n`);
        } else {
          const meta: Record<string, unknown> = {
            period: opts.period,
            ...(opts.period === 'custom' && opts.customRange
              ? { startDate: opts.customRange.startDate, endDate: opts.customRange.endDate }
              : {}),
            environmentId: opts.environmentId,
            accountId: opts.accountId,
            query: opts.query,
            scope: exportScope,
            total: lockedTotal!,
          };
          const metaEntries = Object.entries(meta)
            .map(([k, v]) => `  ${JSON.stringify(k)}: ${JSON.stringify(v)}`)
            .join(',\n');
          await opts.stream.write(sessionId, `{\n${metaEntries},\n  "rows": [\n`);
        }
      }

      if (batch.length > 0) {
        if (opts.format === 'csv') {
          const csvChunk = formatUsageEventsCsvChunk({
            rows: batch,
            period: opts.period,
            environmentId: opts.environmentId,
            accountId: opts.accountId,
            maskAccountText: opts.maskAccountText,
          });
          await opts.stream.write(sessionId, csvChunk);
        } else {
          const parts: string[] = [];
          for (let i = 0; i < batch.length; i += 1) {
            const prefix = writtenCount + i > 0 ? ',\n    ' : '    ';
            parts.push(`${prefix}${JSON.stringify(batch[i])}`);
          }
          await opts.stream.write(sessionId, parts.join(''));
        }
        writtenCount = nextCount;
      }

      opts.onProgress?.(writtenCount, lockedTotal!);
      nextCursor = typeof pageRes.next_cursor === 'string' && pageRes.next_cursor.trim()
        ? pageRes.next_cursor.trim()
        : null;

      if (writtenCount === lockedTotal!) {
        break;
      }
      page += 1;
    }

    if (lockedTotal === null || writtenCount !== lockedTotal) {
      throw new Error(opts.messages.incomplete(writtenCount, lockedTotal ?? 0));
    }

    if (opts.format === 'json') {
      await opts.stream.write(sessionId, writtenCount > 0 ? '\n  ]\n}\n' : '  ]\n}\n');
    }

    checkCancelled();
    await opts.stream.commit(sessionId);
    committed = true;

    return {
      count: writtenCount,
      total: lockedTotal,
      scope: exportScope,
      snapshotId: lockedSnapshotId,
    };
  } finally {
    if (!committed) {
      await opts.stream.abort(sessionId).catch(() => {});
    }
  }
}
