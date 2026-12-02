import type { ResolvedLocale } from './i18n';
import { translate } from './i18n';
import type { QuotaContractView, QuotaWindowView } from './quota';

export interface UsageQuotaCycleOption {
  id: string;
  window: '5h' | 'weekly';
  familyKey: string;
  familyTitle: string;
  menuTitle: string;
  buttonShortTitle: string;
  trendTitle: string;
  subtitle: string;
  metaText: string;
  rangeSummaryText: string;
  countdownText: string;
  startSec: number | null;
  endExclusiveSec: number | null;
  resetTimeIso: string | null;
  isAvailable: boolean;
  targetAccountId: string | null;
}

const FIVE_HOUR_SEC = 5 * 3600;
const WEEKLY_SEC = 7 * 86_400;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatDateTime(sec: number): string {
  const d = new Date(sec * 1000);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatTimeOnly(sec: number): string {
  const d = new Date(sec * 1000);
  return `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}

function formatMonthDay(sec: number): string {
  const d = new Date(sec * 1000);
  return `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
}

function formatCountdown(targetMs: number, nowMs: number, locale: ResolvedLocale): string {
  const diffSec = Math.max(0, Math.floor((targetMs - nowMs) / 1000));
  if (diffSec < 60) {
    return locale === 'en' ? 'Resets soon' : '即将重置';
  }
  const totalMin = Math.floor(diffSec / 60);
  const days = Math.floor(totalMin / (24 * 60));
  const hours = Math.floor((totalMin % (24 * 60)) / 60);
  const mins = totalMin % 60;
  if (locale === 'en') {
    if (days > 0) return hours > 0 ? `resets in ${days}d ${hours}h` : `resets in ${days}d`;
    if (hours > 0) return mins > 0 ? `resets in ${hours}h ${mins}m` : `resets in ${hours}h`;
    return `resets in ${mins}m`;
  }
  if (days > 0) return hours > 0 ? `${days}天 ${hours}小时后重置` : `${days}天后重置`;
  if (hours > 0) return mins > 0 ? `${hours}小时 ${mins}分后重置` : `${hours}小时后重置`;
  return `${mins}分后重置`;
}

function normalizeFamilyNames(key: string, rawTitle: string): { key: string; display: string; short: string } {
  const lowKey = key.trim().toLowerCase();
  const lowTitle = rawTitle.trim().toLowerCase();
  if (lowKey === 'gemini' || (lowTitle.includes('gemini') && !lowTitle.includes('argon') && !lowTitle.includes('carbon'))) {
    return { key: 'gemini', display: 'Gemini', short: 'Gemini' };
  }
  if (lowKey === 'claude' || lowTitle.includes('claude') || lowTitle.includes('gpt')) {
    return { key: 'claude', display: 'Claude/GPT', short: 'Claude' };
  }
  const label = rawTitle.trim() || key;
  return {
    key: lowKey || label.toLowerCase(),
    display: label,
    short: label.length > 10 ? label.slice(0, 10) : label,
  };
}

interface RawCandidate {
  familyKey: string;
  familyDisplay: string;
  familyShort: string;
  windowKind: '5h' | 'weekly';
  win: QuotaWindowView;
  resetMs: number | null;
}

function parseResetMs(raw: string | null | undefined): number | null {
  if (!raw) return null;
  const parsed = Date.parse(raw);
  return Number.isFinite(parsed) ? parsed : null;
}

function unavailableOption(
  windowKind: '5h' | 'weekly',
  expired: boolean,
  targetAccountId: string | null,
  locale: ResolvedLocale,
): UsageQuotaCycleOption {
  const is5h = windowKind === '5h';
  return {
    id: `${expired ? 'expired' : 'unavailable'}:${windowKind}`,
    window: windowKind,
    familyKey: 'all',
    familyTitle: '',
    menuTitle: translate(locale, is5h ? 'usage.custom.cycle.5h_full' : 'usage.custom.cycle.weekly_full'),
    buttonShortTitle: translate(locale, is5h ? 'usage.custom.cycle.5h' : 'usage.custom.cycle.weekly'),
    trendTitle: translate(locale, is5h ? 'usage.custom.cycle.5h_full' : 'usage.custom.cycle.weekly_full'),
    subtitle: translate(locale, expired ? 'usage.custom.cycle.expired_hint' : 'usage.custom.cycle.unavailable_hint'),
    metaText: translate(locale, expired ? 'usage.custom.cycle.expired_badge' : 'usage.custom.cycle.unavailable_badge'),
    rangeSummaryText: '',
    countdownText: '',
    startSec: null,
    endExclusiveSec: null,
    resetTimeIso: null,
    isAvailable: false,
    targetAccountId,
  };
}

function buildWindowOptions(
  windowKind: '5h' | 'weekly',
  durationSec: number,
  candidates: RawCandidate[],
  targetAccountId: string | null,
  locale: ResolvedLocale,
  nowMs: number,
): UsageQuotaCycleOption[] {
  const matching = candidates.filter((c) => c.windowKind === windowKind);
  const nowSec = nowMs / 1000;
  const available: Array<{ item: RawCandidate; resetMs: number; startSec: number; endSec: number }> = [];
  const idle: RawCandidate[] = [];
  let hasExpired = false;

  for (const item of matching) {
    if (item.resetMs !== null) {
      const endSec = Math.round(item.resetMs / 1000);
      const startSec = endSec - durationSec;
      if (item.resetMs > nowMs && startSec <= nowSec + 180) {
        available.push({ item, resetMs: item.resetMs, startSec, endSec });
      } else {
        hasExpired = true;
      }
    } else if (item.win.known && item.win.percentage === 100) {
      idle.push(item);
    }
  }

  const is5h = windowKind === '5h';
  if (available.length === 0) {
    if (idle.length > 0) {
      return [
        {
          id: `idle:${windowKind}`,
          window: windowKind,
          familyKey: 'all',
          familyTitle: '',
          menuTitle: translate(locale, is5h ? 'usage.custom.cycle.5h_full' : 'usage.custom.cycle.weekly_full'),
          buttonShortTitle: translate(locale, is5h ? 'usage.custom.cycle.5h' : 'usage.custom.cycle.weekly'),
          trendTitle: translate(locale, is5h ? 'usage.custom.cycle.5h_full' : 'usage.custom.cycle.weekly_full'),
          subtitle: translate(locale, 'usage.custom.cycle.idle_hint'),
          metaText: translate(locale, 'usage.custom.cycle.idle_badge'),
          rangeSummaryText: '',
          countdownText: '',
          startSec: null,
          endExclusiveSec: null,
          resetTimeIso: null,
          isAvailable: false,
          targetAccountId,
        },
      ];
    }
    return [unavailableOption(windowKind, hasExpired, targetAccountId, locale)];
  }

  const minEnd = Math.min(...available.map((x) => x.endSec));
  const maxEnd = Math.max(...available.map((x) => x.endSec));
  const allSynchronized = maxEnd - minEnd <= 60 && idle.length === 0;

  if (allSynchronized) {
    const first = available[0]!;
    const countdown = formatCountdown(first.resetMs, nowMs, locale);
    const meta = is5h
      ? `${formatTimeOnly(first.startSec)}–${formatTimeOnly(first.endSec)}`
      : `${formatMonthDay(first.startSec)}–${formatMonthDay(first.endSec)}`;
    const pcts = available.map((x) => x.item.win.percentage).filter((p): p is number => typeof p === 'number');
    const lowestPct = pcts.length > 0 ? Math.min(...pcts) : null;
    const subtitle =
      lowestPct !== null
        ? translate(locale, 'usage.custom.cycle.remaining_hint', { pct: lowestPct, countdown })
        : countdown;
    return [
      {
        id: `merged:${windowKind}`,
        window: windowKind,
        familyKey: 'all',
        familyTitle: '',
        menuTitle: translate(locale, is5h ? 'usage.custom.cycle.5h_full' : 'usage.custom.cycle.weekly_full'),
        buttonShortTitle: translate(locale, is5h ? 'usage.custom.cycle.5h' : 'usage.custom.cycle.weekly'),
        trendTitle: translate(locale, is5h ? 'usage.custom.cycle.5h_full' : 'usage.custom.cycle.weekly_full'),
        subtitle,
        metaText: meta,
        rangeSummaryText: `${formatDateTime(first.startSec)} → ${formatDateTime(first.endSec)}`,
        countdownText: countdown,
        startSec: first.startSec,
        endExclusiveSec: first.endSec,
        resetTimeIso: first.item.win.resetTime,
        isAvailable: true,
        targetAccountId,
      },
    ];
  }

  const rows: UsageQuotaCycleOption[] = [];
  for (const { item, resetMs, startSec, endSec } of available) {
    const countdown = formatCountdown(resetMs, nowMs, locale);
    const meta = is5h
      ? `${formatTimeOnly(startSec)}–${formatTimeOnly(endSec)}`
      : `${formatMonthDay(startSec)}–${formatMonthDay(endSec)}`;
    const subtitle =
      item.win.percentage !== null
        ? translate(locale, 'usage.custom.cycle.remaining_hint', { pct: item.win.percentage, countdown })
        : countdown;
    const baseFull = translate(locale, is5h ? 'usage.custom.cycle.5h_full' : 'usage.custom.cycle.weekly_full');
    rows.push({
      id: `${item.familyKey}:${windowKind}`,
      window: windowKind,
      familyKey: item.familyKey,
      familyTitle: item.familyDisplay,
      menuTitle: translate(locale, is5h ? 'usage.custom.cycle.family_5h' : 'usage.custom.cycle.family_weekly', {
        family: item.familyDisplay,
      }),
      buttonShortTitle: translate(
        locale,
        is5h ? 'usage.custom.cycle.family_5h_short' : 'usage.custom.cycle.family_weekly_short',
        { family: item.familyShort },
      ),
      trendTitle: `${item.familyDisplay} · ${baseFull}`,
      subtitle,
      metaText: meta,
      rangeSummaryText: `${formatDateTime(startSec)} → ${formatDateTime(endSec)}`,
      countdownText: countdown,
      startSec,
      endExclusiveSec: endSec,
      resetTimeIso: item.win.resetTime,
      isAvailable: true,
      targetAccountId,
    });
  }
  for (const item of idle) {
    const menuTitle = translate(locale, is5h ? 'usage.custom.cycle.family_5h' : 'usage.custom.cycle.family_weekly', {
      family: item.familyDisplay,
    });
    rows.push({
      id: `idle:${item.familyKey}:${windowKind}`,
      window: windowKind,
      familyKey: item.familyKey,
      familyTitle: item.familyDisplay,
      menuTitle,
      buttonShortTitle: translate(
        locale,
        is5h ? 'usage.custom.cycle.family_5h_short' : 'usage.custom.cycle.family_weekly_short',
        { family: item.familyShort },
      ),
      trendTitle: menuTitle,
      subtitle: translate(locale, 'usage.custom.cycle.idle_hint'),
      metaText: translate(locale, 'usage.custom.cycle.idle_badge'),
      rangeSummaryText: '',
      countdownText: '',
      startSec: null,
      endExclusiveSec: null,
      resetTimeIso: null,
      isAvailable: false,
      targetAccountId,
    });
  }
  return rows;
}

export function buildQuotaCycleOptions(
  contract: QuotaContractView | null,
  targetAccountId: string | null,
  locale: ResolvedLocale,
  nowMs = Date.now(),
): UsageQuotaCycleOption[] {
  if (!contract || !contract.hasContract) {
    return [
      unavailableOption('5h', false, targetAccountId, locale),
      unavailableOption('weekly', false, targetAccountId, locale),
    ];
  }
  const candidates: RawCandidate[] = [];
  const seen = new Set<string>();
  for (const group of contract.displayGroups) {
    const names = normalizeFamilyNames(group.key, group.displayName);
    for (const win of group.windows) {
      const norm = win.period.trim().toLowerCase();
      const windowKind: '5h' | 'weekly' | null =
        norm === '5h' || norm === 'fivehour' || norm === 'five_hour'
          ? '5h'
          : norm === 'weekly' || norm === 'week'
          ? 'weekly'
          : null;
      if (!windowKind) continue;
      const dedupKey = `${names.key}|${windowKind}`;
      if (seen.has(dedupKey)) continue;
      seen.add(dedupKey);
      candidates.push({
        familyKey: names.key,
        familyDisplay: names.display,
        familyShort: names.short,
        windowKind,
        win,
        resetMs: parseResetMs(win.resetTime),
      });
    }
  }

  return [
    ...buildWindowOptions('5h', FIVE_HOUR_SEC, candidates, targetAccountId, locale, nowMs),
    ...buildWindowOptions('weekly', WEEKLY_SEC, candidates, targetAccountId, locale, nowMs),
  ];
}
