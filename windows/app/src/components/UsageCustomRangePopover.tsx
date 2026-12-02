import { useMemo, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { countInclusiveDays, getCustomDatePresetRange, type CustomDatePreset } from '../lib/date';
import { formatLocalIsoDate } from '../lib/format';
import type { ResolvedLocale } from '../lib/i18n';
import type { UsageQuotaCycleOption } from '../lib/usage-cycles';

const MAX_CUSTOM_DATE_RANGE_DAYS = 3660;

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function parseIsoYmd(iso: string): { year: number; month: number; day: number } | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso.trim());
  if (!m) return null;
  return { year: Number(m[1]), month: Number(m[2]) - 1, day: Number(m[3]) };
}

export function UsageCustomRangePopover({
  startDate,
  endDate,
  cycleOptions,
  activeCycleId,
  activeCalendarPreset,
  locale,
  t,
  onSelectCycle,
  onSelectPreset,
  onApplyDates,
}: {
  startDate: string;
  endDate: string;
  cycleOptions: UsageQuotaCycleOption[];
  activeCycleId: string | null;
  activeCalendarPreset: CustomDatePreset | null;
  locale: ResolvedLocale;
  t: (key: string, params?: Record<string, string | number>) => string;
  onSelectCycle: (option: UsageQuotaCycleOption) => void;
  onSelectPreset: (preset: CustomDatePreset) => void;
  onApplyDates: (start: string, end: string) => void;
}) {
  const [draftStart, setDraftStart] = useState(startDate);
  const [draftEnd, setDraftEnd] = useState(endDate);
  const [pickingStart, setPickingStart] = useState(true);
  const initialAnchor = parseIsoYmd(endDate) ?? parseIsoYmd(startDate);
  const today = new Date();
  const [calYear, setCalYear] = useState(initialAnchor?.year ?? today.getFullYear());
  const [calMonth, setCalMonth] = useState(initialAnchor?.month ?? today.getMonth());

  const activeCycle = useMemo(
    () => (activeCycleId ? cycleOptions.find((o) => o.id === activeCycleId && o.isAvailable) ?? null : null),
    [activeCycleId, cycleOptions],
  );

  const dayCount = useMemo(() => countInclusiveDays(draftStart, draftEnd), [draftStart, draftEnd]);
  const isReversed = !draftStart || !draftEnd || draftStart > draftEnd;
  const isTooLarge = !isReversed && dayCount !== null && dayCount > MAX_CUSTOM_DATE_RANGE_DAYS;
  const isValid = !isReversed && !isTooLarge && dayCount !== null;

  const calendarCells = useMemo(() => {
    const firstDowRaw = new Date(calYear, calMonth, 1).getDay();
    const firstWeekday = locale === 'en' ? 0 : 1; // Sunday for EN, Monday for ZH
    const leading = (firstDowRaw - firstWeekday + 7) % 7;
    const daysInMonth = new Date(calYear, calMonth + 1, 0).getDate();
    const cells: Array<{ iso: string | null; day: number | null }> = [];
    for (let i = 0; i < leading; i++) cells.push({ iso: null, day: null });
    for (let d = 1; d <= daysInMonth; d++) {
      cells.push({ iso: `${calYear}-${pad2(calMonth + 1)}-${pad2(d)}`, day: d });
    }
    return cells;
  }, [calYear, calMonth, locale]);

  const monthTitle =
    locale === 'en'
      ? `${new Date(calYear, calMonth, 1).toLocaleString('en-US', { month: 'short' })} ${calYear}`
      : `${calYear} 年 ${calMonth + 1} 月`;

  const dows = locale === 'en' ? ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa'] : ['一', '二', '三', '四', '五', '六', '日'];

  const handleDayClick = (iso: string) => {
    if (pickingStart) {
      setDraftStart(iso);
      if (draftEnd < iso) setDraftEnd(iso);
      setPickingStart(false);
    } else {
      if (iso < draftStart) {
        setDraftEnd(draftStart);
        setDraftStart(iso);
      } else {
        setDraftEnd(iso);
      }
      setPickingStart(true);
    }
  };

  const stepMonth = (delta: number) => {
    const next = new Date(calYear, calMonth + delta, 1);
    setCalYear(next.getFullYear());
    setCalMonth(next.getMonth());
  };

  const handleTodayClick = () => {
    const iso = formatLocalIsoDate(new Date());
    const parsed = parseIsoYmd(iso);
    if (parsed) {
      setCalYear(parsed.year);
      setCalMonth(parsed.month);
    }
    handleDayClick(iso);
  };

  const presets: Array<[CustomDatePreset, string]> = [
    ['this_month', t('usage.custom.preset.this_month')],
    ['last_month', t('usage.custom.preset.last_month')],
    ['last_90d', t('usage.custom.preset.last_90d')],
  ];

  return (
    <div
      role="dialog"
      aria-label={t('usage.period.custom')}
      data-testid="win-usage-custom-popover"
      style={{
        position: 'absolute',
        right: 0,
        top: 'calc(100% + 6px)',
        width: 524,
        maxWidth: 'calc(100vw - 32px)',
        display: 'flex',
        borderRadius: 12,
        background: 'var(--card-elevated, var(--surface))',
        border: '1px solid var(--border)',
        boxShadow: '0 18px 44px rgba(0, 0, 0, 0.24)',
        zIndex: 50,
        overflow: 'hidden',
      }}
    >
      {/* Left column: Official Quota Cycles + Calendar Presets */}
      <div
        style={{
          width: 244,
          flexShrink: 0,
          borderRight: '1px solid var(--border)',
          padding: '8px 6px',
          display: 'flex',
          flexDirection: 'column',
          gap: 2,
        }}
      >
        <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)', padding: '4px 8px 3px' }}>
          {t('usage.custom.section.quota_cycles')}
        </div>
        {cycleOptions.map((opt) => {
          const isSelected = opt.isAvailable && opt.id === activeCycleId;
          return (
            <button
              key={opt.id}
              type="button"
              disabled={!opt.isAvailable}
              data-testid={`win-usage-cycle-${opt.id}`}
              onClick={() => opt.isAvailable && onSelectCycle(opt)}
              style={{
                width: '100%',
                border: 'none',
                borderRadius: 7,
                padding: '6px 8px',
                background: isSelected ? 'var(--blue-soft)' : 'transparent',
                color: isSelected ? 'var(--accent)' : 'var(--text)',
                opacity: opt.isAvailable ? 1 : 0.48,
                cursor: opt.isAvailable ? 'pointer' : 'not-allowed',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                textAlign: 'left',
              }}
            >
              <span style={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
                <span style={{ fontSize: 12, fontWeight: isSelected ? 600 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {opt.menuTitle}
                </span>
                {opt.subtitle && (
                  <span style={{ fontSize: 10, color: isSelected ? 'var(--accent)' : 'var(--text-secondary)', opacity: 0.88, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {opt.subtitle}
                  </span>
                )}
              </span>
              <span className="tabular" style={{ fontSize: 10.5, color: isSelected ? 'var(--accent)' : 'var(--text-secondary)', whiteSpace: 'nowrap', flexShrink: 0 }}>
                {opt.metaText}
              </span>
            </button>
          );
        })}

        <div style={{ height: 1, background: 'var(--border)', margin: '5px 6px' }} />

        <div style={{ fontSize: 10.5, fontWeight: 600, color: 'var(--text-secondary)', padding: '3px 8px' }}>
          {t('usage.custom.section.calendar_presets')}
        </div>
        {presets.map(([key, label]) => {
          const isSelected = activeCycleId === null && activeCalendarPreset === key;
          const previewRange = getCustomDatePresetRange(key);
          return (
            <button
              key={key}
              type="button"
              onClick={() => onSelectPreset(key)}
              style={{
                width: '100%',
                border: 'none',
                borderRadius: 7,
                padding: '6px 8px',
                background: isSelected ? 'var(--blue-soft)' : 'transparent',
                color: isSelected ? 'var(--accent)' : 'var(--text)',
                cursor: 'pointer',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: 8,
                textAlign: 'left',
              }}
            >
              <span style={{ fontSize: 12, fontWeight: isSelected ? 600 : 500 }}>{label}</span>
              <span className="tabular" style={{ fontSize: 10.5, color: isSelected ? 'var(--accent)' : 'var(--text-secondary)' }}>
                {previewRange.start.slice(5)}–{previewRange.end.slice(5)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Right column: Date inputs + Embedded calendar */}
      <div style={{ flex: 1, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6 }}>
          <span style={{ fontSize: 12, fontWeight: 600 }}>{t('usage.custom.section.date_range')}</span>
          {isValid && dayCount !== null && (
            <span className={`gb-pill ${activeCycle ? 'gb-pill-neutral' : 'gb-pill-blue'} tabular`} style={{ fontSize: 10.5 }}>
              {dayCount === 1 ? t('usage.custom.single_day') : t('usage.custom.days_count', { days: dayCount })}
            </span>
          )}
        </div>

        {activeCycle && (
          <div
            style={{
              background: 'var(--blue-soft)',
              border: '1px solid rgba(59, 130, 246, 0.25)',
              borderRadius: 8,
              padding: '6px 9px',
              fontSize: 11,
              lineHeight: 1.45,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
              <strong style={{ fontSize: 11.5 }}>{activeCycle.trendTitle}</strong>
              <span className="tabular" style={{ fontSize: 10, color: 'var(--accent)' }}>
                {activeCycle.countdownText}
              </span>
            </div>
            <div className="tabular" style={{ color: 'var(--text-secondary)', marginTop: 1 }}>
              {activeCycle.rangeSummaryText}
            </div>
          </div>
        )}

        <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
          <input
            type="date"
            aria-label={t('usage.custom.start_date')}
            data-testid="win-usage-start-picker"
            className="gb-input tabular"
            style={{
              flex: 1,
              minWidth: 0,
              height: 26,
              fontSize: 11.5,
              padding: '0 6px',
              borderColor: (!activeCycle && pickingStart) ? 'var(--accent)' : undefined,
            }}
            value={draftStart}
            onFocus={() => setPickingStart(true)}
            onChange={(e) => setDraftStart(e.target.value)}
          />
          <span style={{ color: 'var(--text-secondary)', fontSize: 11 }}>→</span>
          <input
            type="date"
            aria-label={t('usage.custom.end_date')}
            data-testid="win-usage-end-picker"
            className="gb-input tabular"
            style={{
              flex: 1,
              minWidth: 0,
              height: 26,
              fontSize: 11.5,
              padding: '0 6px',
              borderColor: (!activeCycle && !pickingStart) ? 'var(--accent)' : undefined,
            }}
            value={draftEnd}
            onFocus={() => setPickingStart(false)}
            onChange={(e) => setDraftEnd(e.target.value)}
          />
        </div>

        {!isValid && (
          <div style={{ fontSize: 11, color: 'var(--warning)', fontWeight: 500 }}>
            {isTooLarge
              ? t('usage.custom.range_too_large', { max: MAX_CUSTOM_DATE_RANGE_DAYS })
              : t('usage.custom.invalid_range')}
          </div>
        )}

        {/* Embedded single-layer calendar */}
        <div
          style={{
            background: 'var(--surface-muted, var(--bg))',
            border: '1px solid var(--border)',
            borderRadius: 8,
            padding: '7px 8px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 5 }}>
            <span className="tabular" style={{ fontSize: 11.5, fontWeight: 600 }}>
              {monthTitle}
            </span>
            <div style={{ display: 'flex', alignItems: 'center', gap: 2 }}>
              <button
                type="button"
                className="gb-btn gb-btn-ghost gb-btn-sm"
                style={{ height: 22, width: 22, padding: 0 }}
                aria-label={t('usage.custom.prev_month')}
                onClick={() => stepMonth(-1)}
              >
                <ChevronLeft size={13} />
              </button>
              <button
                type="button"
                className="gb-btn gb-btn-ghost gb-btn-sm"
                style={{ height: 20, padding: '0 6px', fontSize: 10.5 }}
                onClick={handleTodayClick}
              >
                {t('usage.custom.today')}
              </button>
              <button
                type="button"
                className="gb-btn gb-btn-ghost gb-btn-sm"
                style={{ height: 22, width: 22, padding: 0 }}
                aria-label={t('usage.custom.next_month')}
                onClick={() => stepMonth(1)}
              >
                <ChevronRight size={13} />
              </button>
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 2, textAlign: 'center' }}>
            {dows.map((d) => (
              <span key={d} style={{ fontSize: 9.5, color: 'var(--text-secondary)', paddingBottom: 2 }}>
                {d}
              </span>
            ))}
            {calendarCells.map((cell, idx) => {
              if (!cell.iso || cell.day === null) {
                return <span key={`empty-${idx}`} style={{ height: 22 }} />;
              }
              const isEdge = cell.iso === draftStart || cell.iso === draftEnd;
              const inRange = isValid && cell.iso > draftStart && cell.iso < draftEnd;
              return (
                <button
                  key={cell.iso}
                  type="button"
                  className="tabular"
                  onClick={() => handleDayClick(cell.iso!)}
                  style={{
                    border: 'none',
                    height: 22,
                    borderRadius: isEdge ? 5 : inRange ? 3 : 5,
                    fontSize: 10.5,
                    fontWeight: isEdge ? 600 : 400,
                    cursor: 'pointer',
                    background: isEdge ? 'var(--accent)' : inRange ? 'var(--blue-soft)' : 'transparent',
                    color: isEdge ? '#fff' : inRange ? 'var(--accent)' : 'var(--text)',
                  }}
                >
                  {cell.day}
                </button>
              );
            })}
          </div>
        </div>

        <div style={{ marginTop: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 6, borderTop: '1px solid var(--border)' }}>
          <span style={{ fontSize: 10.5, color: 'var(--text-secondary)' }}>{t('usage.custom.calendar_hint')}</span>
          <button
            type="button"
            className="gb-btn gb-btn-primary gb-btn-sm"
            disabled={!isValid}
            style={{ height: 25, padding: '0 11px', fontSize: 11.5 }}
            onClick={() => isValid && onApplyDates(draftStart, draftEnd)}
          >
            {t('usage.custom.apply')}
          </button>
        </div>
      </div>
    </div>
  );
}
