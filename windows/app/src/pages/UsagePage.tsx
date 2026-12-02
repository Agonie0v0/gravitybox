import { useEffect, useMemo, useRef, useState } from 'react';
import { BarChart2, ChevronDown, Download, FileText, RotateCw, Server, Tag, Users } from 'lucide-react';
import { DonutChart, getDonutPalette, type DonutSlice } from '../components/DonutChart';
import { BrandIcons } from '../components/ModelIcon';
import { TrendChart, type TrendBarPoint } from '../components/TrendChart';
import { UsageCustomRangePopover } from '../components/UsageCustomRangePopover';
import { useApp } from '../context/AppContext';
import { countInclusiveDays, getCustomDatePresetRange, type CustomDatePreset } from '../lib/date';
import { buildUsageSummaryCsv, createUsageExportMask, redactUsageExport } from '../lib/csv';
import {
  bucketDailyTrends,
  defaultCustomDateRange,
  foldThinkingVariants,
  formatAccountOptionLabel,
  formatCompactCount,
  formatCompactTokens,
  formatInteger,
  formatLocalIsoDate,
  formatOutputTps,
  formatUsd,
  localizedModelLabel,
  normalizeEffortModelRows,
  parseHourIndex,
  sortModelsByUsage,
  thinkingEffortDisplayLabel,
  usageScopeText,
} from '../lib/format';
import { parseQuotaContract } from '../lib/quota';
import {
  normalizeSshEnvironment,
  sshStateSortOrder,
} from '../lib/ssh';
import { pickSaveCsvPath, pickSaveJsonPath, saveCsvFile, saveJsonFile } from '../lib/tauri';
import type {
  AvailableAccountUsageOption,
  FixedUsagePeriodKey,
  UsagePeriodKey,
  UsageSummaryReply,
} from '../lib/types';
import { buildQuotaCycleOptions, type UsageQuotaCycleOption } from '../lib/usage-cycles';
import { PricingSyncModal } from '../sheets/PricingSyncModal';
import { UsageLogModal } from '../sheets/UsageLogModal';

const FIXED_PERIODS: FixedUsagePeriodKey[] = ['today', '7d', '30d', 'all'];
const SUPPRESSED_PRICING_WARNING_CODES = new Set([
  'legacy_json_migrated',
  'legacy_ledger_migrated',
  'historical_receipts_locked',
]);

function isLegacyWarningText(text: string): boolean {
  return (
    text.startsWith('旧JSON') ||
    text.startsWith('旧账本') ||
    text.startsWith('历史金额凭据') ||
    text.startsWith('Legacy JSON') ||
    text.startsWith('Legacy ledger') ||
    text.startsWith('Historical cost')
  );
}

export function UsagePage() {
  const {
    t,
    locale,
    isDark,
    config,
    reachable,
    dashboard,
    accounts,
    activeAccountId,
    usageByPeriod,
    usageLoading,
    usageErrors,
    sshEnvironments,
    remoteSyncing,
    maskText,
    fetchUsage,
    refreshRemoteEnvironments,
    showToast,
  } = useApp();

  const [period, setPeriod] = useState<UsagePeriodKey>('today');
  const [{ startDate: defaultStart, endDate: defaultEnd }] = useState(() => defaultCustomDateRange());
  const [customStartDate, setCustomStartDate] = useState<string>(defaultStart);
  const [customEndDate, setCustomEndDate] = useState<string>(defaultEnd);
  const [activeQuotaCycle, setActiveQuotaCycle] = useState<UsageQuotaCycleOption | null>(null);
  const [effortSplit, setEffortSplit] = useState<boolean>(false);
  const [environmentId, setEnvironmentId] = useState<string>('all');
  const [accountId, setAccountId] = useState<string>('all');
  const [scopedReport, setScopedReport] = useState<UsageSummaryReply | null>(null);
  const [scopedQueryKey, setScopedQueryKey] = useState<string>('');
  const [chartMetric, setChartMetric] = useState<'tokens' | 'requests'>('tokens');
  const [hoveredPt, setHoveredPt] = useState<TrendBarPoint | null>(null);
  const [logOpen, setLogOpen] = useState(false);
  const [pricingOpen, setPricingOpen] = useState(false);
  const [customPopoverOpen, setCustomPopoverOpen] = useState(false);
  const [exportMenuOpen, setExportMenuOpen] = useState(false);
  const [isHeaderScrolled, setIsHeaderScrolled] = useState(false);
  const fetchSeqRef = useRef(0);
  const prevNonDateScopeRef = useRef<string>('');
  const stickyHeaderRef = useRef<HTMLDivElement>(null);
  const customPopoverRef = useRef<HTMLDivElement>(null);
  const exportMenuRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!exportMenuOpen && !customPopoverOpen) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (exportMenuOpen && exportMenuRef.current && !exportMenuRef.current.contains(ev.target as Node)) {
        setExportMenuOpen(false);
      }
      if (customPopoverOpen && customPopoverRef.current && !customPopoverRef.current.contains(ev.target as Node)) {
        setCustomPopoverOpen(false);
      }
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        setExportMenuOpen(false);
        setCustomPopoverOpen(false);
      }
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [exportMenuOpen, customPopoverOpen]);

  useEffect(() => {
    const scroller = stickyHeaderRef.current?.closest('.gb-page-scroll') as HTMLElement | null;
    if (!scroller) return;
    const onScroll = () => setIsHeaderScrolled(scroller.scrollTop > 2);
    onScroll();
    scroller.addEventListener('scroll', onScroll, { passive: true });
    return () => scroller.removeEventListener('scroll', onScroll);
  }, []);

  const MAX_CUSTOM_DATE_RANGE_DAYS = 3660;
  const hasExactCycle =
    period === 'custom' &&
    Boolean(activeQuotaCycle?.isAvailable) &&
    typeof activeQuotaCycle?.startSec === 'number' &&
    typeof activeQuotaCycle?.endExclusiveSec === 'number' &&
    activeQuotaCycle!.endExclusiveSec! > activeQuotaCycle!.startSec!;
  const customRangeDays = useMemo(
    () => (period === 'custom' && !hasExactCycle ? countInclusiveDays(customStartDate, customEndDate) : null),
    [period, hasExactCycle, customStartDate, customEndDate],
  );
  const isCustomReversed =
    period === 'custom' && !hasExactCycle && (!customStartDate || !customEndDate || customStartDate > customEndDate);
  const isCustomTooLarge =
    period === 'custom' && !hasExactCycle && !isCustomReversed && customRangeDays !== null && customRangeDays > MAX_CUSTOM_DATE_RANGE_DAYS;
  const isCustomInvalid = isCustomReversed || isCustomTooLarge;

  useEffect(() => {
    if (period !== 'custom') {
      setCustomPopoverOpen(false);
    }
  }, [period]);
  const isScoped = period === 'custom' || environmentId !== 'all' || accountId !== 'all';
  const currentQueryKey = `${period}|${environmentId}|${accountId}|${
    period === 'custom'
      ? hasExactCycle
        ? `ts:${activeQuotaCycle!.startSec}:${activeQuotaCycle!.endExclusiveSec}`
        : `${customStartDate}:${customEndDate}`
      : ''
  }`;

  const quotaCycleOptions = useMemo<UsageQuotaCycleOption[]>(() => {
    let targetAccId: string | null = accountId !== 'all' ? accountId : null;
    let rawQuota: Record<string, unknown> | null = null;

    if (environmentId !== 'all' && environmentId !== 'local') {
      const envNode = sshEnvironments.find((e) => (e.environmentId || e.id) === environmentId);
      if (envNode?.quota && typeof envNode.quota === 'object') {
        rawQuota = envNode.quota as Record<string, unknown>;
        if (!targetAccId) {
          const email = String(envNode.accountEmail ?? '').trim().toLowerCase();
          if (email) {
            const matched = accounts.find((a) => (a.email || '').trim().toLowerCase() === email);
            targetAccId = matched?.id || email;
          }
        }
      }
    }

    if (!rawQuota) {
      if (targetAccId) {
        const lower = targetAccId.toLowerCase();
        const matched = accounts.find((a) => a.id === targetAccId || (a.email || '').trim().toLowerCase() === lower);
        if (matched) rawQuota = matched as unknown as Record<string, unknown>;
      } else {
        const dashAcc = dashboard?.accounts?.activeAccount;
        const activeRec =
          (activeAccountId ? accounts.find((a) => a.id === activeAccountId) : undefined) ??
          accounts[0];
        if (dashAcc && typeof dashAcc === 'object') {
          rawQuota = dashAcc as unknown as Record<string, unknown>;
          const id = String((dashAcc as { id?: string }).id ?? '').trim();
          const email = String((dashAcc as { email?: string }).email ?? '').trim();
          targetAccId = id || activeRec?.id || email || null;
        } else if (activeRec) {
          rawQuota = activeRec as unknown as Record<string, unknown>;
          targetAccId = activeRec.id || activeRec.email || null;
        }
      }
    }

    const contract = rawQuota ? parseQuotaContract(rawQuota, locale, { compact: false }) : null;
    return buildQuotaCycleOptions(contract, targetAccId, locale, Date.now());
  }, [accountId, environmentId, sshEnvironments, accounts, activeAccountId, dashboard, locale]);

  const matchedCalendarPreset = useMemo<CustomDatePreset | null>(() => {
    if (activeQuotaCycle) return null;
    for (const preset of ['this_month', 'last_month', 'last_90d'] as const) {
      const r = getCustomDatePresetRange(preset);
      if (customStartDate === r.start && customEndDate === r.end) return preset;
    }
    return null;
  }, [activeQuotaCycle, customStartDate, customEndDate]);

  const normalizedSshHosts = useMemo(() => {
    const fallback = t('ssh.remote_fallback');
    const seen = new Map<string, ReturnType<typeof normalizeSshEnvironment>>();
    for (const env of sshEnvironments) {
      const norm = normalizeSshEnvironment(env, fallback);
      if (norm.id) seen.set(norm.id, norm);
    }
    const baseReport = period === 'custom' ? scopedReport : usageByPeriod[period];
    for (const av of baseReport?.availableEnvironments ?? baseReport?.available_environments ?? []) {
      const norm = normalizeSshEnvironment(av, fallback);
      if (norm.id && norm.id !== 'local' && norm.id !== 'all' && !seen.has(norm.id)) {
        seen.set(norm.id, norm);
      }
    }
    return Array.from(seen.values()).sort(
      (a, b) => sshStateSortOrder(b.state) - sshStateSortOrder(a.state) || a.hostLabel.localeCompare(b.hostLabel),
    );
  }, [period, scopedReport, sshEnvironments, t, usageByPeriod]);

  // VC-P1-23: Clear stale scopedReport immediately on scope switch and require scopedQueryKey === currentQueryKey
  useEffect(() => {
    if (!reachable) return;
    if (period === 'custom' && isCustomInvalid) return;
    const seq = ++fetchSeqRef.current;
    const nonDateScope = `${period}|${environmentId}|${accountId}`;
    const isCustomDateEditOnly = period === 'custom' && prevNonDateScopeRef.current === nonDateScope;
    prevNonDateScopeRef.current = nonDateScope;

    if (!isScoped) {
      setScopedReport(null);
      setScopedQueryKey('');
      void fetchUsage(period, false);
      return;
    }

    setScopedReport(null);
    setScopedQueryKey('');
    const targetKey = currentQueryKey;
    const runScopedFetch = () => {
      if (fetchSeqRef.current !== seq) return;
      void fetchUsage(
        period,
        false,
        environmentId,
        accountId,
        period === 'custom' ? customStartDate : undefined,
        period === 'custom' ? customEndDate : undefined,
        hasExactCycle
          ? {
              startSec: activeQuotaCycle!.startSec!,
              endExclusiveSec: activeQuotaCycle!.endExclusiveSec!,
              cycleWindow: activeQuotaCycle!.window,
              cycleFamily: activeQuotaCycle!.familyKey,
              cycleResetTime: activeQuotaCycle!.resetTimeIso ?? undefined,
            }
          : undefined,
      ).then((res) => {
        if (fetchSeqRef.current === seq && res) {
          setScopedReport(res);
          setScopedQueryKey(targetKey);
        }
      });
    };

    if (isCustomDateEditOnly) {
      const timer = window.setTimeout(runScopedFetch, 150);
      return () => window.clearTimeout(timer);
    }
    runScopedFetch();
    return undefined;
  }, [
    period,
    environmentId,
    accountId,
    customStartDate,
    customEndDate,
    hasExactCycle,
    activeQuotaCycle,
    isCustomInvalid,
    isScoped,
    currentQueryKey,
    reachable,
    fetchUsage,
  ]);

  const report = isScoped
    ? scopedQueryKey === currentQueryKey
      ? scopedReport
      : undefined
    : usageByPeriod[period];
  const selectedSshHost = useMemo(
    () => normalizedSshHosts.find((h) => h.id === environmentId) ?? null,
    [environmentId, normalizedSshHosts],
  );
  const loading = Boolean(usageLoading[period]);
  const readError = usageErrors[period];
  const summary = report?.summary ?? {};
  const isUnavailable = summary.availability === 'unavailable';

  // VC-P2-43: Align account dropdown with macOS Usage.swift (exclude 'unattributed' option)
  const availableAccountOptions = useMemo<AvailableAccountUsageOption[]>(() => {
    const seen = new Map<string, AvailableAccountUsageOption>();
    const fixedReport = period === 'custom' ? undefined : usageByPeriod[period];
    const rawLists = [
      fixedReport?.availableAccounts,
      fixedReport?.available_accounts,
      report?.availableAccounts,
      report?.available_accounts,
    ];
    for (const list of rawLists) {
      for (const item of list ?? []) {
        const id = String(item?.id ?? '').trim();
        if (!id || id === 'all' || id === 'unattributed' || seen.has(id)) continue;
        seen.set(id, item);
      }
    }
    if (seen.size === 0 && accounts.length > 0) {
      for (const acc of accounts) {
        if (!acc.id || seen.has(acc.id)) continue;
        seen.set(acc.id, {
          id: acc.id,
          label: acc.email || acc.name || acc.id,
          email: acc.email,
          name: acc.name ?? null,
          type: 'account',
        });
      }
    }
    return Array.from(seen.values());
  }, [accounts, period, report, usageByPeriod]);

  const totalTokens = summary.totalTokens ?? 0;
  const promptTokens = summary.promptTokens ?? 0;
  const outputTokens = summary.candidatesTokens ?? 0;
  const cachedTokens = summary.cachedTokens ?? 0;
  const cacheWriteTokens = summary.cacheWriteTokens ?? 0;
  const requestCount = summary.requestCount ?? 0;
  const estimatedUsd = summary.estimatedUsd ?? 0;
  const cacheDenom = promptTokens + cachedTokens + cacheWriteTokens;
  const cacheHitRate =
    summary.cacheHitRate ?? (cacheDenom > 0 ? (cachedTokens / cacheDenom) * 100 : 0);

  const avgOutputTps =
    summary.avgOutputTps ??
    summary.avg_output_tps ??
    summary.medianOutputTps ??
    summary.median_output_tps ??
    report?.avgOutputTps ??
    report?.avg_output_tps ??
    report?.medianOutputTps ??
    report?.median_output_tps ??
    null;
  const speedSampleCount =
    Number(
      summary.speedSampleCount ??
        summary.speed_sample_count ??
        report?.speedSampleCount ??
        report?.speed_sample_count ??
        0,
    ) || 0;
  const avgOutputTpsValue =
    typeof avgOutputTps === 'number' && Number.isFinite(avgOutputTps) && avgOutputTps > 0
      ? avgOutputTps.toFixed(1)
      : null;
  const speedOutputTokens =
    Number(
      summary.speedOutputTokens ??
        summary.speed_output_tokens ??
        report?.speedOutputTokens ??
        report?.speed_output_tokens ??
        0,
    ) || 0;
  const requestCountText = formatCompactCount(requestCount, locale, 100_000);
  const requestFullText = t('usage.requests.value', { count: requestCountText });
  const requestSuffix = requestFullText.startsWith(requestCountText)
    ? requestFullText.slice(requestCountText.length)
    : '';
  const requestsSubcardTooltip =
    !isUnavailable && requestCount > 0
      ? t('usage.requests.subcard_tooltip', {
          count: formatInteger(requestCount, locale),
          avg: formatCompactTokens(Math.round(totalTokens / requestCount), locale, true),
        })
      : undefined;
  const speedSubcardTooltip =
    !isUnavailable && avgOutputTpsValue && speedSampleCount > 0
      ? speedOutputTokens > 0
        ? t('usage.speed.subcard_tooltip_tokens', {
            count: formatInteger(speedSampleCount, locale),
            tokens: formatCompactTokens(speedOutputTokens, locale, true),
          })
        : t('usage.speed.subcard_tooltip', {
            count: formatInteger(speedSampleCount, locale),
          })
      : undefined;

  const foldedModelRows = useMemo(() => {
    const raw = report?.byModel ?? report?.models ?? [];
    return sortModelsByUsage(foldThinkingVariants(raw));
  }, [report]);

  const effortModelRows = useMemo(() => {
    const rawEffort = report?.byModelEffort ?? report?.by_model_effort ?? [];
    if (rawEffort.length > 0) {
      return normalizeEffortModelRows(rawEffort);
    }
    return foldedModelRows;
  }, [foldedModelRows, report]);

  const hasThinkingEffortVariants = useMemo(() => {
    const flag =
      report?.hasThinkingEffortVariants ??
      report?.has_thinking_effort_variants ??
      summary.hasThinkingEffortVariants ??
      summary.has_thinking_effort_variants;
    if (typeof flag === 'boolean') return flag;
    return effortModelRows.some((r) => Boolean(thinkingEffortDisplayLabel(r.thinkingEffort)));
  }, [effortModelRows, report, summary]);

  const showEffortSplit = hasThinkingEffortVariants && effortSplit;
  const modelRows = showEffortSplit ? effortModelRows : foldedModelRows;

  const trendPoints = useMemo<TrendBarPoint[]>(() => {
    if (period === 'today') {
      const hourly = report?.todayHourly ?? [];
      const map = new Map<number, { tokens: number; requests: number }>();
      for (const item of hourly) {
        const h = parseHourIndex(item);
        if (h !== null) {
          const prev = map.get(h) ?? { tokens: 0, requests: 0 };
          map.set(h, {
            tokens: prev.tokens + (Number(item.totalTokens ?? item.total_tokens ?? 0) || 0),
            requests: prev.requests + (Number(item.requestCount ?? item.request_count ?? 0) || 0),
          });
        }
      }
      const nowHour = new Date().getHours();
      return Array.from({ length: 24 }, (_, hour) => {
        const hh = String(hour).padStart(2, '0');
        const row = map.get(hour);
        const tokensVal = row?.tokens ?? 0;
        const val = chartMetric === 'requests' ? row?.requests ?? 0 : tokensVal;
        return {
          label: locale === 'en' ? `${hh}h` : `${hh}时`,
          tooltipLabel: t('menu_panel.trend.today_key', { time: `${hh}:00` }),
          value: val,
          isFuture: val === 0 && hour > nowHour,
        };
      });
    }

    if (period === 'custom') {
      const customRange = report?.customRange ?? report?.custom_range;
      const resolvedStart = (
        (customRange as { startDate?: string; start_date?: string } | undefined)?.startDate ??
        (customRange as { startDate?: string; start_date?: string } | undefined)?.start_date ??
        customStartDate
      ).trim();
      const isExactTimestamp =
        (customRange as { isExactTimestamp?: boolean; is_exact_timestamp?: boolean } | undefined)?.isExactTimestamp ??
        (customRange as { isExactTimestamp?: boolean; is_exact_timestamp?: boolean } | undefined)?.is_exact_timestamp ??
        hasExactCycle;
      const useHourly =
        (customRange as { useHourly?: boolean; use_hourly?: boolean } | undefined)?.useHourly ??
        (customRange as { useHourly?: boolean; use_hourly?: boolean } | undefined)?.use_hourly ??
        false;
      const isSingleDay =
        (customRange as { isSingleDay?: boolean; is_single_day?: boolean } | undefined)?.isSingleDay ??
        (customRange as { isSingleDay?: boolean; is_single_day?: boolean } | undefined)?.is_single_day ??
        (Boolean(customStartDate) && customStartDate === customEndDate);
      if (isExactTimestamp && useHourly) {
        const hourly = report?.todayHourly ?? [];
        const nowFloorHourMs = Math.floor(Date.now() / 3_600_000) * 3_600_000;
        return hourly.map((item) => {
          const raw = String(item.hour ?? '').trim();
          const parts = raw.split(/\s+/);
          const datePart = parts.length >= 2 ? parts[0]! : '';
          const timePart = parts[parts.length - 1] ?? raw;
          const hh = timePart.slice(0, 2);
          const tokensVal = Number(item.totalTokens ?? item.total_tokens ?? 0) || 0;
          const reqVal = Number(item.requestCount ?? item.request_count ?? 0) || 0;
          const val = chartMetric === 'requests' ? reqVal : tokensVal;
          const parsedMs = datePart && timePart ? Date.parse(`${datePart}T${timePart}:00`) : Number.NaN;
          const isFuture = val === 0 && Number.isFinite(parsedMs) && parsedMs > nowFloorHourMs;
          const shortDate = datePart.length >= 10 ? datePart.slice(5) : datePart;
          return {
            label: locale === 'en' ? `${hh}h` : `${hh}时`,
            tooltipLabel: shortDate ? `${shortDate} ${timePart}` : timePart,
            value: val,
            isFuture,
          };
        });
      }
      if (isSingleDay && !isExactTimestamp) {
        const hourly = report?.todayHourly ?? [];
        const map = new Map<number, { tokens: number; requests: number }>();
        for (const item of hourly) {
          const h = parseHourIndex(item);
          if (h !== null) {
            const prev = map.get(h) ?? { tokens: 0, requests: 0 };
            map.set(h, {
              tokens: prev.tokens + (Number(item.totalTokens ?? item.total_tokens ?? 0) || 0),
              requests: prev.requests + (Number(item.requestCount ?? item.request_count ?? 0) || 0),
            });
          }
        }
        const nowHour = new Date().getHours();
        const isToday = resolvedStart === formatLocalIsoDate(new Date());
        return Array.from({ length: 24 }, (_, hour) => {
          const hh = String(hour).padStart(2, '0');
          const row = map.get(hour);
          const tokensVal = row?.tokens ?? 0;
          const val = chartMetric === 'requests' ? row?.requests ?? 0 : tokensVal;
          return {
            label: locale === 'en' ? `${hh}h` : `${hh}时`,
            tooltipLabel: `${resolvedStart || ''} ${hh}:00`.trim(),
            value: val,
            isFuture: isToday && val === 0 && hour > nowHour,
          };
        });
      }
      const daily = report?.dailyTrends ?? [];
      const todayIso = formatLocalIsoDate(new Date());
      const pts = bucketDailyTrends(daily, chartMetric);
      if (isExactTimestamp) {
        return pts.map((pt) => ({
          ...pt,
          isFuture: pt.value === 0 && pt.tooltipLabel > todayIso,
        }));
      }
      return pts;
    }

    const daily = report?.dailyTrends ?? [];
    const sliced = period === '7d' ? daily.slice(-7) : period === '30d' ? daily.slice(-30) : daily;
    return bucketDailyTrends(sliced, chartMetric);
  }, [period, report, chartMetric, customStartDate, customEndDate, hasExactCycle, locale, t]);

  // Donut slices (top 4 + Other) with theme-aware palette (VC-P2-38)
  const { donutSlices, effectiveTotalUsd } = useMemo(() => {
    if (isUnavailable) return { donutSlices: [] as DonutSlice[], effectiveTotalUsd: 0 };
    const palette = getDonutPalette(isDark);
    const priced = modelRows
      .filter((m) => (m.priced || m.partiallyPriced) && m.estimatedUsd > 0)
      .sort((a, b) => b.estimatedUsd - a.estimatedUsd);
    const totalPriced = priced.reduce((s, m) => s + m.estimatedUsd, 0);
    const effTotal = Math.max(estimatedUsd, totalPriced);
    const slices: DonutSlice[] = [];
    let otherUsd = 0;
    let otherCount = 0;
    priced.forEach((m, idx) => {
      const baseLabel = localizedModelLabel(m.model, locale);
      const effortLabel = showEffortSplit ? thinkingEffortDisplayLabel(m.thinkingEffort) : null;
      const sliceLabel = effortLabel ? `${baseLabel} (${effortLabel})` : baseLabel;
      if (idx < 4 || priced.length <= 5) {
        slices.push({
          label: sliceLabel,
          usd: m.estimatedUsd,
          color: palette[idx % palette.length],
        });
      } else {
        otherUsd += m.estimatedUsd;
        otherCount += 1;
      }
    });
    if (otherCount > 0 && otherUsd > 0) {
      slices.push({
        label: t('usage.donut.other_models', { count: otherCount }),
        usd: otherUsd,
        color: isDark ? '#98989f' : '#8e8e93',
      });
    }
    return { donutSlices: slices, effectiveTotalUsd: effTotal };
  }, [isUnavailable, isDark, modelRows, estimatedUsd, showEffortSplit, locale, t]);

  // VC-P1-23: Cost completeness & pricing warnings parity with macOS evaluateCost / updateReadStatus
  const summaryPricedCount = summary.pricedModels ?? summary.priced_models;
  const summaryUnpricedCount = summary.unpricedModels ?? summary.unpriced_models ?? 0;
  const displayUnpricedCount =
    modelRows.length === 0
      ? summaryUnpricedCount
      : modelRows.filter((m) => !m.priced && !m.partiallyPriced && m.totalTokens > 0).length;
  const effectiveUnpricedCount = Math.max(
    displayUnpricedCount,
    modelRows.length === 0 && summaryUnpricedCount > 0 ? summaryUnpricedCount : 0,
  );
  const pricedCount =
    typeof summaryPricedCount === 'number'
      ? summaryPricedCount
      : modelRows.filter((m) => m.priced || m.partiallyPriced).length;
  const hasUnpriced = summaryUnpricedCount > 0 || displayUnpricedCount > 0;
  const isAllUnpriced = hasUnpriced && pricedCount === 0 && estimatedUsd === 0;
  const isPartialCost = hasUnpriced && !isAllUnpriced;
  const outdatedModelsCount = modelRows.filter((m) => m.pricingStatus === 'expired').length;

  const filteredPricingWarnings = useMemo(() => {
    const rawWarnings = Array.isArray(summary.pricing_warnings) ? summary.pricing_warnings : [];
    const warningCodes = Array.isArray(summary.pricing_warning_codes) ? summary.pricing_warning_codes : null;
    if (warningCodes && warningCodes.length === rawWarnings.length) {
      return rawWarnings.filter(
        (text, idx) => !SUPPRESSED_PRICING_WARNING_CODES.has(warningCodes[idx]) && !isLegacyWarningText(text),
      );
    }
    return rawWarnings.filter((text) => !isLegacyWarningText(text));
  }, [summary.pricing_warnings, summary.pricing_warning_codes]);

  const envBreakdown =
    report?.environmentBreakdown ??
    report?.environment_breakdown ??
    report?.environmentShareBreakdown ??
    summary.environmentBreakdown ??
    summary.environment_breakdown ??
    summary.environmentShareBreakdown;
  const envLocalSharePct = Number(envBreakdown?.localSharePct ?? envBreakdown?.local_share_pct ?? 0) || 0;
  const envSshSharePct = Number(envBreakdown?.sshSharePct ?? envBreakdown?.ssh_share_pct ?? 0) || 0;
  const envHasSshData =
    Boolean(envBreakdown?.hasSshData ?? envBreakdown?.has_ssh_data) ||
    envSshSharePct > 0 ||
    (Number(envBreakdown?.sshTokens ?? envBreakdown?.ssh_tokens ?? 0) || 0) > 0;
  const envOfflineHosts =
    envBreakdown?.offlineSshHosts ?? envBreakdown?.offline_ssh_hosts ?? [];

  const failedDbs = summary.failedDatabasesCount ?? summary.failed_databases_count ?? 0;
  const skippedRecs = summary.skippedLargeRecords ?? summary.skipped_large_records ?? 0;
  const unknownRecs = summary.unknownTimeRecords ?? 0;
  const scannedDbs = summary.databasesScanned ?? summary.databases_scanned ?? 0;
  const discoveredDbs = summary.databasesDiscovered ?? summary.databases_discovered ?? scannedDbs;
  const hasScopeIssue =
    failedDbs > 0 || skippedRecs > 0 || unknownRecs > 0 || (discoveredDbs > 0 && scannedDbs < discoveredDbs);
  const hasFooterNotice =
    Boolean(readError) ||
    isUnavailable ||
    summary.availability === 'cached' ||
    hasScopeIssue ||
    effectiveUnpricedCount > 0 ||
    filteredPricingWarnings.length > 0;

  const hasSnapshotId = Boolean(report && (report.snapshotId || report.snapshot_id));
  const canExport =
    Boolean(report) &&
    hasSnapshotId &&
    !isUnavailable &&
    !loading &&
    !isCustomInvalid &&
    (!isScoped || scopedQueryKey === currentQueryKey);

  const handleExport = async (format: 'json' | 'csv') => {
    setExportMenuOpen(false);
    if (!canExport || !report) return;
    const periodSlug =
      period === 'custom' && activeQuotaCycle
        ? activeQuotaCycle.familyKey === 'all'
          ? `cycle-${activeQuotaCycle.window}`
          : `cycle-${activeQuotaCycle.familyKey}-${activeQuotaCycle.window}`
        : period === 'custom' && customStartDate && customEndDate
        ? `custom-${customStartDate}-to-${customEndDate}`
        : period;
    const exportMask = config.privacyMaskAccounts
      ? createUsageExportMask([...availableAccountOptions, ...accounts, ...sshEnvironments], accountId)
      : undefined;
    try {
      if (format === 'csv') {
        const defaultName = t('usage.models.export_csv_filename', { period: periodSlug });
        const path = await pickSaveCsvPath(t('usage.title'), defaultName);
        if (!path) return;
        const csv = buildUsageSummaryCsv({
          report,
          period,
          startDate: period === 'custom' ? customStartDate : '',
          endDate: period === 'custom' ? customEndDate : '',
          environmentId,
          accountId,
          effortSplit: showEffortSplit,
          maskAccountText: exportMask,
        });
        await saveCsvFile(path, csv);
      } else {
        const defaultName = t('usage.models.export_filename', { period: periodSlug });
        const path = await pickSaveJsonPath(t('usage.title'), defaultName);
        if (!path) return;
        const payload =
          period === 'custom' && !report.customRange && !report.custom_range
            ? { ...report, customRange: { startDate: customStartDate, endDate: customEndDate } }
            : report;
        await saveJsonFile(path, redactUsageExport(payload, exportMask));
      }
      showToast(t('usage_log.export.done'));
    } catch (err) {
      showToast(t('usage_log.export.failed', { error: err instanceof Error ? err.message : String(err) }), true);
    }
  };

  const handleSelectQuotaCycle = (opt: UsageQuotaCycleOption) => {
    if (!opt.isAvailable || opt.startSec === null || opt.endExclusiveSec === null) return;
    setCustomPopoverOpen(false);
    if (accountId === 'all' && opt.targetAccountId) {
      setAccountId(opt.targetAccountId);
    }
    setActiveQuotaCycle(opt);
    setCustomStartDate(formatLocalIsoDate(new Date(opt.startSec * 1000)));
    setCustomEndDate(formatLocalIsoDate(new Date(Math.max(opt.startSec, opt.endExclusiveSec - 1) * 1000)));
    setPeriod('custom');
  };

  const applyCustomDatePreset = (preset: CustomDatePreset) => {
    const range = getCustomDatePresetRange(preset);
    setCustomPopoverOpen(false);
    setActiveQuotaCycle(null);
    setCustomStartDate(range.start);
    setCustomEndDate(range.end);
    setPeriod('custom');
  };

  const handleApplyCustomDates = (start: string, end: string) => {
    setCustomPopoverOpen(false);
    setActiveQuotaCycle(null);
    setCustomStartDate(start);
    setCustomEndDate(end);
    setPeriod('custom');
  };

  const handleAccountSelectChange = (nextAcc: string) => {
    setAccountId(nextAcc);
    if (nextAcc === 'all' && activeQuotaCycle) {
      setActiveQuotaCycle(null);
    }
  };

  const customButtonLabel =
    period === 'custom'
      ? activeQuotaCycle
        ? activeQuotaCycle.buttonShortTitle
        : matchedCalendarPreset
        ? t(`usage.custom.preset.${matchedCalendarPreset}`)
        : t('usage.period.custom')
      : t('usage.period.custom');

  const trendHeadingText =
    period === 'custom' && activeQuotaCycle
      ? activeQuotaCycle.trendTitle
      : t(`usage.trend_title.${period}`);

  const trendRangeSubtext =
    period === 'custom'
      ? activeQuotaCycle
        ? [activeQuotaCycle.rangeSummaryText, activeQuotaCycle.countdownText].filter(Boolean).join(' · ')
        : !isCustomInvalid && customRangeDays !== null
        ? `${customStartDate} → ${customEndDate} · ${
            customRangeDays === 1
              ? t('usage.custom.single_day')
              : t('usage.custom.days_count', { days: customRangeDays })
          }`
        : ''
      : '';

  const cacheWritePart =
    cacheWriteTokens > 0
      ? t('usage.tokens.cache_write_part', { count: formatCompactTokens(cacheWriteTokens, locale, true) })
      : '';

  return (
    <div className="gb-page-inner gb-fade-in">
      {/* Sticky Page Header & Context Bar */}
      <div
        ref={stickyHeaderRef}
        className={`gb-usage-sticky-header${isHeaderScrolled ? ' is-scrolled' : ''}`}
      >
        <div className="gb-page-header" style={{ flexWrap: 'wrap', marginBottom: 0 }}>
          <h1 className="gb-page-title">{t('usage.title')}</h1>
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <div className="gb-segmented">
              {FIXED_PERIODS.map((p) => (
                <button
                  key={p}
                  type="button"
                  className={`gb-segmented-btn ${period === p ? 'active' : ''}`}
                  onClick={() => {
                    setActiveQuotaCycle(null);
                    setPeriod(p);
                  }}
                >
                  {t(`usage.period.${p}`)}
                </button>
              ))}
            </div>
            <div ref={customPopoverRef} style={{ position: 'relative' }}>
              <button
                type="button"
                className="gb-btn gb-btn-sm"
                data-testid="win-usage-custom-trigger"
                aria-haspopup="dialog"
                aria-expanded={customPopoverOpen}
                style={{
                  gap: 4,
                  fontWeight: period === 'custom' ? 600 : 500,
                  color: period === 'custom' ? 'var(--accent)' : undefined,
                  background: period === 'custom' ? 'var(--blue-soft)' : undefined,
                  borderColor: period === 'custom' ? 'rgba(59, 130, 246, 0.32)' : undefined,
                }}
                onClick={() => setCustomPopoverOpen((prev) => !prev)}
              >
                <span>{customButtonLabel}</span>
                <ChevronDown size={12} />
              </button>
              {customPopoverOpen && (
                <UsageCustomRangePopover
                  startDate={customStartDate}
                  endDate={customEndDate}
                  cycleOptions={quotaCycleOptions}
                  activeCycleId={period === 'custom' ? activeQuotaCycle?.id ?? null : null}
                  activeCalendarPreset={period === 'custom' ? matchedCalendarPreset : null}
                  locale={locale}
                  t={t}
                  onSelectCycle={handleSelectQuotaCycle}
                  onSelectPreset={applyCustomDatePreset}
                  onApplyDates={handleApplyCustomDates}
                />
              )}
            </div>
            <button
              type="button"
              className="gb-btn gb-btn-sm"
              disabled={!reachable || loading || isCustomInvalid}
              onClick={() => {
                if (isCustomInvalid) return;
                const seq = ++fetchSeqRef.current;
                if (!isScoped) {
                  void fetchUsage(period, true);
                } else {
                  const targetKey = currentQueryKey;
                  void fetchUsage(
                    period,
                    true,
                    environmentId,
                    accountId,
                    period === 'custom' ? customStartDate : undefined,
                    period === 'custom' ? customEndDate : undefined,
                    hasExactCycle
                      ? {
                          startSec: activeQuotaCycle!.startSec!,
                          endExclusiveSec: activeQuotaCycle!.endExclusiveSec!,
                          cycleWindow: activeQuotaCycle!.window,
                          cycleFamily: activeQuotaCycle!.familyKey,
                          cycleResetTime: activeQuotaCycle!.resetTimeIso ?? undefined,
                        }
                      : undefined,
                  ).then((res) => {
                    if (fetchSeqRef.current === seq && res) {
                      setScopedReport(res);
                      setScopedQueryKey(targetKey);
                    }
                  });
                }
              }}
            >
              <RotateCw size={12} className={loading ? 'gb-spin' : undefined} />
              <span>{t('common.refresh')}</span>
            </button>
            <div ref={exportMenuRef} style={{ position: 'relative' }}>
              <button
                type="button"
                className="gb-btn gb-btn-sm"
                disabled={!canExport}
                aria-haspopup="menu"
                aria-expanded={exportMenuOpen}
                onClick={() => setExportMenuOpen((prev) => !prev)}
              >
                <Download size={12} />
                <span>{t('usage.export_btn')}</span>
              </button>
              {exportMenuOpen && canExport && (
                <div
                  role="menu"
                  style={{
                    position: 'absolute',
                    right: 0,
                    top: 'calc(100% + 4px)',
                    minWidth: 148,
                    padding: 4,
                    borderRadius: 10,
                    background: 'var(--card-elevated, var(--surface))',
                    border: '1px solid var(--border)',
                    boxShadow: '0 10px 28px rgba(0, 0, 0, 0.18)',
                    zIndex: 40,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 2,
                  }}
                >
                  <button
                    type="button"
                    role="menuitem"
                    className="gb-btn gb-btn-ghost gb-btn-sm"
                    style={{ justifyContent: 'flex-start', width: '100%' }}
                    onClick={() => void handleExport('json')}
                  >
                    {t('usage.export.json')}
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    className="gb-btn gb-btn-ghost gb-btn-sm"
                    style={{ justifyContent: 'flex-start', width: '100%' }}
                    onClick={() => void handleExport('csv')}
                  >
                    {t('usage.export.csv')}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        {(normalizedSshHosts.length > 0 || availableAccountOptions.length > 0 || hasThinkingEffortVariants) && (
          <div className="gb-usage-context-bar">
            {(normalizedSshHosts.length > 0 || availableAccountOptions.length > 0) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                {normalizedSshHosts.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                      <Server size={12} />
                      <span>{t('usage.env.label')}</span>
                    </span>
                    <div className="gb-segmented" role="tablist" aria-label={t('usage.env.a11y')}>
                      <button
                        type="button"
                        className={`gb-segmented-btn ${environmentId === 'all' ? 'active' : ''}`}
                        onClick={() => setEnvironmentId('all')}
                      >
                        {t('usage.env.all_chip')}
                      </button>
                      <button
                        type="button"
                        className={`gb-segmented-btn ${environmentId === 'local' ? 'active' : ''}`}
                        onClick={() => setEnvironmentId('local')}
                      >
                        {t('usage.env.local_label')}
                      </button>
                      {normalizedSshHosts.slice(0, 4).map((host) => (
                        <button
                          key={host.id}
                          type="button"
                          title={host.hostLabel}
                          className={`gb-segmented-btn ${environmentId === host.id ? 'active' : ''}`}
                          style={{ maxWidth: 150, minWidth: 0 }}
                          onClick={() => setEnvironmentId(host.id)}
                        >
                          <span className="gb-ellipsis-text">
                            {host.state === 'offline_recent' || host.state === 'historical_only'
                              ? t('usage.env.offline_suffix', { label: t('usage.env.ssh_label', { host: host.hostLabel }) })
                              : t('usage.env.ssh_label', { host: host.hostLabel })}
                          </span>
                        </button>
                      ))}
                    </div>
                    {normalizedSshHosts.length > 4 && (
                      <select
                        className="gb-select"
                        style={{ height: 26, fontSize: 11.5 }}
                        aria-label={t('usage.env.more_hosts_a11y', { count: normalizedSshHosts.length - 4 })}
                        value={normalizedSshHosts.slice(4).some((h) => h.id === environmentId) ? environmentId : ''}
                        onChange={(e) => {
                          if (e.target.value) setEnvironmentId(e.target.value);
                        }}
                      >
                        <option value="">
                          {normalizedSshHosts.length - 4 === 1
                            ? t('usage.env.more_hosts_one')
                            : t('usage.env.more_hosts_many', { count: normalizedSshHosts.length - 4 })}
                        </option>
                        {normalizedSshHosts.slice(4).map((host) => (
                          <option key={host.id} value={host.id}>
                            {t('usage.env.ssh_label', { host: host.hostLabel })}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                )}
                {availableAccountOptions.length > 0 && (
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5, fontSize: 11.5, fontWeight: 600, color: 'var(--text-secondary)' }}>
                      <Users size={12} />
                    </span>
                    <select
                      className="gb-select"
                      style={{ height: 26, fontSize: 11.5, maxWidth: 200 }}
                      aria-label={t('usage.account.a11y')}
                      value={accountId}
                      onChange={(e) => handleAccountSelectChange(e.target.value)}
                    >
                      <option value="all">{t('usage.account.all')}</option>
                      {availableAccountOptions.map((opt) => (
                        <option key={opt.id} value={opt.id}>
                          {opt.id === 'unattributed'
                            ? t('usage.account.unattributed')
                            : formatAccountOptionLabel(opt, Boolean(config.privacyMaskAccounts))}
                        </option>
                      ))}
                    </select>
                  </div>
                )}
              </div>
            )}
            {(normalizedSshHosts.length > 0 || hasThinkingEffortVariants) && (
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginLeft: 'auto', flexWrap: 'wrap' }}>
                {normalizedSshHosts.length > 0 && (
                  <button
                    type="button"
                    className="gb-btn gb-btn-ghost gb-btn-sm"
                    disabled={!reachable || remoteSyncing}
                    onClick={() => void refreshRemoteEnvironments(environmentId)}
                  >
                    <RotateCw size={11.5} className={remoteSyncing ? 'gb-spin' : undefined} />
                    <span>{locale === 'en' ? 'Sync SSH' : '同步 SSH'}</span>
                  </button>
                )}
                {hasThinkingEffortVariants && (
                  <div
                    className="gb-segmented"
                    role="tablist"
                    aria-label={t('usage.model_view.a11y')}
                    title={t('usage.model_view.tooltip')}
                  >
                    <button
                      type="button"
                      className={`gb-segmented-btn ${!effortSplit ? 'active' : ''}`}
                      style={{ height: 21, padding: '0 9px', fontSize: 11.5 }}
                      onClick={() => setEffortSplit(false)}
                    >
                      {t('usage.model_view.folded')}
                    </button>
                    <button
                      type="button"
                      className={`gb-segmented-btn ${effortSplit ? 'active' : ''}`}
                      style={{ height: 21, padding: '0 9px', fontSize: 11.5 }}
                      onClick={() => setEffortSplit(true)}
                    >
                      {t('usage.model_view.by_effort')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </div>

      {selectedSshHost && (selectedSshHost.state === 'offline_recent' || selectedSshHost.state === 'historical_only') && (
        <div className="gb-subcard" style={{ padding: '8px 12px', fontSize: 11.5, color: 'var(--text-secondary)' }}>
          {selectedSshHost.state === 'offline_recent'
            ? t('usage.env.offline_recent_notice', { host: selectedSshHost.hostLabel })
            : t('usage.env.historical_notice', { host: selectedSshHost.hostLabel })}
        </div>
      )}

      {/* VC-P1-23: Environment Share Breakdown Strip (Local vs SSH) */}
      {environmentId === 'all' && !isUnavailable && envHasSshData && (
        <div
          className="gb-subcard"
          style={{
            padding: '8px 13px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 10,
            flexWrap: 'wrap',
            fontSize: 11.5,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flex: 1, minWidth: 180 }}>
            <span className="tabular" style={{ color: 'var(--text-secondary)', fontWeight: 500, whiteSpace: 'nowrap' }}>
              {t('usage.env.share_note', {
                localPct: Math.round(envLocalSharePct),
                sshPct: Math.round(envSshSharePct),
              })}
            </span>
            <div
              style={{
                flex: 1,
                maxWidth: 220,
                height: 6,
                borderRadius: 999,
                background: 'var(--track)',
                overflow: 'hidden',
                display: 'flex',
              }}
            >
              {envLocalSharePct > 0 && (
                <div
                  className="gb-quota-fill"
                  style={{
                    width: `${Math.max(0, Math.min(100, envLocalSharePct))}%`,
                    height: '100%',
                    background: 'var(--blue-bright)',
                  }}
                />
              )}
              {envSshSharePct > 0 && (
                <div
                  className="gb-quota-fill"
                  style={{
                    width: `${Math.max(0, Math.min(100, envSshSharePct))}%`,
                    height: '100%',
                    background: 'var(--success)',
                  }}
                />
              )}
            </div>
          </div>
          {envOfflineHosts.length > 0 && (
            <span
              className="gb-pill gb-pill-neutral gb-pill-truncate"
              title={t('usage.env.offline_tooltip', { hosts: envOfflineHosts.join(', ') })}
            >
              {t('usage.env.offline_badge', { count: envOfflineHosts.length })}
            </span>
          )}
        </div>
      )}

      {/* Full-width Token Usage & Trend Card */}
      <div className="gb-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 12 }}>
          <div>
            <div style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
              {t('usage.section.token_usage')}
            </div>
            <div className="tabular" style={{ fontSize: 30, fontWeight: 700, lineHeight: 1.15, marginTop: 2 }}>
              {isUnavailable ? '—' : formatCompactTokens(totalTokens, locale, true)}
            </div>
            <div className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 4 }}>
              {isUnavailable
                ? t('usage.unavailable.tokens')
                : report
                ? t('usage.tokens.summary', {
                    input: formatCompactTokens(promptTokens, locale, true),
                    cached: formatCompactTokens(cachedTokens, locale, true),
                    cacheWrite: cacheWritePart,
                    output: formatCompactTokens(outputTokens, locale, true),
                  })
                : t('usage.tokens.placeholder')}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 4 }}>
            <button
              type="button"
              onClick={() => {
                if (period === 'custom') setCustomPopoverOpen(true);
              }}
              style={{
                border: 'none',
                background: 'transparent',
                padding: 0,
                color: 'var(--text)',
                fontSize: 13.5,
                fontWeight: 600,
                cursor: period === 'custom' ? 'pointer' : 'default',
                textAlign: 'right',
              }}
            >
              {trendHeadingText}
            </button>
            {trendRangeSubtext && (
              <div className="tabular" style={{ fontSize: 11, color: 'var(--text-secondary)' }}>
                {trendRangeSubtext}
              </div>
            )}
            <div className="gb-segmented">
              <button
                type="button"
                className={`gb-segmented-btn ${chartMetric === 'tokens' ? 'active' : ''}`}
                style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                onClick={() => setChartMetric('tokens')}
              >
                {t('menu_panel.dim.tokens')}
              </button>
              <button
                type="button"
                className={`gb-segmented-btn ${chartMetric === 'requests' ? 'active' : ''}`}
                style={{ height: 22, padding: '0 8px', fontSize: 11 }}
                onClick={() => setChartMetric('requests')}
              >
                {t('menu_panel.dim.requests')}
              </button>
            </div>
          </div>
        </div>

        {hoveredPt && (
          <div className="tabular" style={{ fontSize: 11.5, color: 'var(--blue)', fontWeight: 500 }}>
            {hoveredPt.tooltipLabel} ·{' '}
            {chartMetric === 'requests'
              ? `${formatInteger(hoveredPt.value, locale)} ${t('menu_panel.dim.requests')}`
              : `${formatCompactTokens(hoveredPt.value, locale, true)} Token`}
          </div>
        )}

        <TrendChart
          points={trendPoints}
          metric={chartMetric}
          locale={locale}
          height={138}
          onHover={setHoveredPt}
        />
      </div>

      {/* Middle 2-Column Row: API Cost Donut + Requests & Cache */}
      <div className="gb-usage-mid-grid">
        {/* Left: API Cost Estimation */}
        <div className="gb-card" style={{ padding: 15, display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 7, flexWrap: 'wrap' }}>
              <span style={{ fontSize: 13.5, fontWeight: 600 }}>{t('usage.section.cost')}</span>
              {!isUnavailable && isPartialCost && (
                <span className="gb-pill gb-pill-warning" style={{ height: 18, fontSize: 10 }}>
                  {t('usage.cost.partial_badge')}
                </span>
              )}
              <button
                type="button"
                className="gb-btn gb-btn-ghost gb-btn-sm"
                style={{ height: 22, padding: '0 7px', fontSize: 11 }}
                onClick={() => setPricingOpen(true)}
              >
                <Tag size={11} />
                <span>{t('pricing_sheet.title')}</span>
              </button>
            </div>
            <span className="tabular" style={{ fontSize: 23, fontWeight: 700 }}>
              {isUnavailable
                ? '—'
                : isAllUnpriced
                ? t('menu_panel.usage.unpriced')
                : formatUsd(estimatedUsd)}
            </span>
          </div>

          <div className="gb-divider" />

          {donutSlices.length > 0 ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: 16, flex: 1, minWidth: 0 }}>
              <DonutChart
                slices={donutSlices}
                totalUsd={effectiveTotalUsd}
                centerCaption={t('component.donut.equivalent_bill')}
              />
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 7 }}>
                {donutSlices.map((s) => {
                  const pct = effectiveTotalUsd > 0 ? Math.round((s.usd / effectiveTotalUsd) * 100) : 0;
                  const pctStr = s.usd > 0 && pct === 0 ? '<1%' : `${pct}%`;
                  return (
                    <div key={s.label} style={{ display: 'flex', alignItems: 'flex-start', gap: 7, minWidth: 0 }}>
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          borderRadius: '50%',
                          background: s.color,
                          marginTop: 4,
                          flexShrink: 0,
                        }}
                      />
                      <div style={{ minWidth: 0, flex: 1 }}>
                        <div
                          style={{
                            fontSize: 12,
                            fontWeight: 600,
                            overflow: 'hidden',
                            textOverflow: 'ellipsis',
                            whiteSpace: 'nowrap',
                          }}
                          title={s.label}
                        >
                          {s.label}
                        </div>
                        <div className="tabular" style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>
                          {t('usage.donut.value_share', { usd: formatUsd(s.usd), pct: pctStr })}
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : (
            <div style={{ fontSize: 12, color: 'var(--text-secondary)', padding: '24px 0', textAlign: 'center' }}>
              {isUnavailable
                ? t('usage.unavailable.cost')
                : modelRows.length === 0
                ? t('usage.donut.empty_calls')
                : isAllUnpriced
                ? t('usage.donut.no_pricing')
                : t('usage.donut.zero_cost')}
            </div>
          )}

          {!isUnavailable && (effectiveUnpricedCount > 0 || outdatedModelsCount > 0) && (
            <div style={{ fontSize: 11, color: 'var(--warning)' }}>
              {[
                effectiveUnpricedCount > 0
                  ? t('usage.cost.unpriced_models_note', { count: effectiveUnpricedCount })
                  : '',
                outdatedModelsCount > 0
                  ? t('usage.cost.outdated_models', { count: outdatedModelsCount })
                  : '',
              ]
                .filter(Boolean)
                .join(' · ')}
            </div>
          )}
        </div>

        {/* Right: Requests & Efficiency */}
        <div className="gb-card" style={{ padding: 15, display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
            <span style={{ fontSize: 13.5, fontWeight: 600 }}>{t('usage.section.requests_cache')}</span>
            <button
              type="button"
              className="gb-btn gb-btn-sm"
              disabled={isCustomInvalid || !reachable}
              onClick={() => {
                if (isCustomInvalid) return;
                setLogOpen(true);
              }}
            >
              <FileText size={12} />
              <span>{t('usage.request_details_btn')}</span>
            </button>
          </div>

          <div className="gb-divider" />

          <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 12 }}>
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', justifyContent: 'flex-start', gap: 9 }}>
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10 }}>
                <div>
                  <div style={{ fontSize: 12.5, fontWeight: 600 }}>{t('usage.section.cache_hit_rate')}</div>
                  <div className="tabular" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                    {isUnavailable
                      ? t('usage.unavailable.cache')
                      : t('usage.cache.read_detail', {
                          count: formatCompactTokens(cachedTokens, locale, true),
                        })}
                  </div>
                </div>
                <div className="tabular" style={{ fontSize: 22, fontWeight: 700 }}>
                  {isUnavailable ? '—' : `${cacheHitRate.toFixed(1)}%`}
                </div>
              </div>

              <div style={{ height: 7, borderRadius: 999, background: 'var(--track)', overflow: 'hidden' }}>
                {!isUnavailable && (
                  <div
                    className="gb-quota-fill"
                    style={{
                      width: `${Math.max(0, Math.min(100, cacheHitRate))}%`,
                      height: '100%',
                      borderRadius: 999,
                      background: 'var(--blue-bright)',
                      transition: 'width 260ms ease',
                    }}
                  />
                )}
              </div>
            </div>

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 10 }}>
              <div
                className="gb-subcard"
                title={requestsSubcardTooltip}
                style={{ padding: '10px 11px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}
              >
                <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {t('usage.section.total_requests')}
                </div>
                <div className="tabular" style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {isUnavailable ? (
                    '—'
                  ) : (
                    <>
                      <span>{requestSuffix ? requestCountText : requestFullText}</span>
                      {requestSuffix && (
                        <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-secondary)' }}>
                          {requestSuffix}
                        </span>
                      )}
                    </>
                  )}
                </div>
                <div className="tabular" style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {isUnavailable
                    ? t('usage.unavailable.requests')
                    : requestCount > 0
                    ? t('usage.requests.avg_per_call', {
                        count: formatCompactTokens(Math.round(totalTokens / requestCount), locale, true),
                      })
                    : t('usage.requests.none')}
                </div>
              </div>

              <div
                className="gb-subcard"
                title={speedSubcardTooltip}
                style={{ padding: '10px 11px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 4 }}
              >
                <div style={{ fontSize: 11, fontWeight: 500, color: 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {t('usage.section.output_speed')}
                </div>
                <div className="tabular" style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.2, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {isUnavailable || !avgOutputTpsValue ? (
                    '—'
                  ) : (
                    <>
                      <span>{avgOutputTpsValue}</span>
                      <span style={{ fontSize: 11.5, fontWeight: 500, color: 'var(--text-secondary)' }}> tok/s</span>
                    </>
                  )}
                </div>
                <div className="tabular" style={{ fontSize: 10.5, color: 'var(--text-secondary)', marginTop: 1, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {!isUnavailable && avgOutputTpsValue
                    ? speedSampleCount > 0
                      ? t('usage.speed.weighted_desc', { count: formatCompactCount(speedSampleCount, locale, 10_000) })
                      : ''
                    : t('usage.speed.no_samples')}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Model Breakdown List */}
      <div className="gb-card" style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' }}>
          <span style={{ fontSize: 13.5, fontWeight: 600 }}>{t('usage.section.model_breakdown')}</span>
          <span className="tabular" style={{ fontSize: 11.5, color: 'var(--text-secondary)' }}>
            {modelRows.length > 0
              ? showEffortSplit
                ? modelRows.length === 1
                  ? t('usage.models.entry_single')
                  : t('usage.models.entries_count', { count: modelRows.length })
                : t('usage.models.count', { count: modelRows.length })
              : ''}
          </span>
        </div>

        {modelRows.length === 0 ? (
          <div
            style={{
              padding: '28px 0',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: 8,
              color: 'var(--text-secondary)',
            }}
          >
            <BarChart2 size={22} />
            <span style={{ fontSize: 13 }}>{t('usage.models.empty')}</span>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
            {modelRows.map((item, idx) => {
              const name = localizedModelLabel(item.model, locale);
              const effortLabel = showEffortSplit ? thinkingEffortDisplayLabel(item.thinkingEffort) : null;
              const speedLabel = formatOutputTps(item.avgOutputTps ?? item.medianOutputTps);
              const sharePct =
                totalTokens > 0 ? Math.min(100, Math.max(0, Math.round((item.totalTokens / totalTokens) * 100))) : 0;
              const shareText = item.totalTokens > 0 && sharePct === 0 ? '<1%' : `${sharePct}%`;
              const costLabel =
                item.priced || item.partiallyPriced
                  ? `${item.partiallyPriced ? t('usage.models.partial_prefix') : ''}${formatUsd(item.estimatedUsd)}`
                  : item.totalTokens > 0
                  ? t('menu_panel.usage.unpriced')
                  : '$0.00';

              return (
                <div key={`${item.model}::${item.thinkingEffort ?? ''}::${idx}`}>
                  {idx > 0 && <div className="gb-divider" style={{ marginBottom: 12 }} />}
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                      <div
                        className="gb-subcard"
                        style={{
                          width: 30,
                          height: 30,
                          borderRadius: 8,
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                          flexShrink: 0,
                        }}
                      >
                        <BrandIcons modelId={item.modelId} fallbackName={name} size={16} isDark={isDark} />
                      </div>
                      <div style={{ minWidth: 0 }}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 }}>
                          <span
                            style={{
                              fontSize: 13.5,
                              fontWeight: 600,
                              overflow: 'hidden',
                              textOverflow: 'ellipsis',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {name}
                          </span>
                          {effortLabel && (
                            <span
                              className="gb-pill gb-pill-blue"
                              style={{ height: 17, fontSize: 10, padding: '0 6px', flexShrink: 0 }}
                            >
                              {effortLabel}
                            </span>
                          )}
                        </div>
                        <div
                          className="tabular"
                          style={{ fontSize: 11.5, color: 'var(--text-secondary)', marginTop: 2, display: 'flex', gap: 10 }}
                        >
                          <span style={{ color: 'var(--text)', fontWeight: 600 }}>
                            {t('usage.model_row.tokens', {
                              tokens: formatCompactTokens(item.totalTokens, locale, true),
                            })}
                          </span>
                          <span>
                            {t('usage.model_row.requests', { count: formatInteger(item.requestCount, locale) })}
                          </span>
                          {speedLabel && <span>{speedLabel}</span>}
                        </div>
                      </div>
                    </div>

                    <div style={{ textAlign: 'right', flexShrink: 0 }}>
                      <div className="tabular" style={{ fontSize: 14, fontWeight: 700 }}>
                        {costLabel}
                      </div>
                      <div className="tabular" style={{ fontSize: 11, color: 'var(--text-secondary)', marginTop: 2 }}>
                        {t('usage.model_row.share', { share: shareText })}
                      </div>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Warning / Scope Footer */}
      {hasFooterNotice && (
        <div
          className="gb-subcard"
          style={{
            padding: '10px 13px',
            fontSize: 11.5,
            color: 'var(--warning)',
          }}
        >
          {readError
            ? t('usage.error.read_keep_cached', {
                period: t(`usage.period.${period}`),
                error: maskText(readError),
              })
            : isUnavailable
            ? t('usage.unavailable.banner')
            : [
                summary.availability === 'cached' ? t('usage.status.cached_record') : '',
                hasScopeIssue || summary.availability === 'cached'
                  ? usageScopeText(scannedDbs, discoveredDbs, failedDbs, skippedRecs, unknownRecs, locale)
                  : '',
                effectiveUnpricedCount > 0
                  ? t('usage.status.unpriced_models', { count: effectiveUnpricedCount })
                  : '',
                filteredPricingWarnings.length > 0
                  ? maskText(filteredPricingWarnings.join(locale === 'en' ? '; ' : '；'))
                  : '',
              ]
                .filter(Boolean)
                .join(' · ')}
        </div>
      )}

      <UsageLogModal
        open={logOpen}
        initialPeriod={period}
        initialCustomStartDate={period === 'custom' ? customStartDate : undefined}
        initialCustomEndDate={period === 'custom' ? customEndDate : undefined}
        initialCustomStartSec={hasExactCycle ? activeQuotaCycle!.startSec! : undefined}
        initialCustomEndExclusiveSec={hasExactCycle ? activeQuotaCycle!.endExclusiveSec! : undefined}
        initialCustomRangeLabel={
          hasExactCycle && activeQuotaCycle
            ? `${activeQuotaCycle.buttonShortTitle} · ${activeQuotaCycle.rangeSummaryText}`
            : undefined
        }
        initialEnvironmentId={environmentId}
        initialAccountId={accountId}
        availableAccounts={availableAccountOptions}
        onClose={() => setLogOpen(false)}
      />
      <PricingSyncModal open={pricingOpen} onClose={() => setPricingOpen(false)} />
    </div>
  );
}
