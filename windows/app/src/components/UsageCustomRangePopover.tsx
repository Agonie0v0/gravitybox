import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  countInclusiveDays,
  getCustomDatePresetRange,
  parseIsoDay,
  todayIsoDay,
  type CustomDatePreset,
} from '../lib/date';
import type { ResolvedLocale } from '../lib/i18n';
import type { UsageQuotaCycleOption } from '../lib/usage-cycles';
import { CalendarMonthGrid, computeFixedPopoverPosition } from './DatePicker';

const MAX_CUSTOM_DATE_RANGE_DAYS = 3660;
const POPOVER_WIDTH = 524;
const POPOVER_EST_HEIGHT = 408;

export function UsageCustomRangePopover({
  anchorRef,
  onClose,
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
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
  startDate: string;
  endDate: string;
  cycleOptions: UsageQuotaCycleOption[];
  activeCycleId: string | null;
  activeCalendarPreset: CustomDatePreset | null;
  locale: ResolvedLocale;
  t: (key: string, params?: Record<string, string | number>, fallback?: string) => string;
  onSelectCycle: (option: UsageQuotaCycleOption) => void;
  onSelectPreset: (preset: CustomDatePreset) => void;
  onApplyDates: (start: string, end: string) => void;
}) {
  const [draftStart, setDraftStart] = useState(startDate);
  const [draftEnd, setDraftEnd] = useState(endDate);
  const [pickingStart, setPickingStart] = useState(true);
  const initialAnchor = parseIsoDay(endDate) ?? parseIsoDay(startDate) ?? new Date();
  const [viewYM, setViewYM] = useState<{ year: number; month0: number }>({
    year: initialAnchor.getFullYear(),
    month0: initialAnchor.getMonth(),
  });
  const [focusedIso, setFocusedIso] = useState(endDate || startDate || todayIsoDay());
  const popoverRef = useRef<HTMLDivElement>(null);
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>(() => {
    const anchor = anchorRef.current;
    if (anchor) {
      return computeFixedPopoverPosition(anchor.getBoundingClientRect(), POPOVER_WIDTH, POPOVER_EST_HEIGHT, 'right');
    }
    return { top: 64, left: 12 };
  });

  const updatePosition = useCallback(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const popWidth = popoverRef.current?.offsetWidth || POPOVER_WIDTH;
    const popHeight = popoverRef.current?.offsetHeight || POPOVER_EST_HEIGHT;
    setPopoverPos(computeFixedPopoverPosition(rect, popWidth, popHeight, 'right'));
  }, [anchorRef]);

  useLayoutEffect(() => {
    updatePosition();
  }, [updatePosition, viewYM.year, viewYM.month0, activeCycleId]);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => updatePosition());
    const onReposition = () => updatePosition();
    const onOutsidePointerDown = (ev: MouseEvent) => {
      const target = ev.target as Node | null;
      if (!target) return;
      if (anchorRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        onClose();
      }
    };
    window.addEventListener('resize', onReposition);
    window.addEventListener('scroll', onReposition, true);
    document.addEventListener('mousedown', onOutsidePointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onReposition);
      window.removeEventListener('scroll', onReposition, true);
      document.removeEventListener('mousedown', onOutsidePointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [anchorRef, onClose, updatePosition]);

  const activeCycle = useMemo(
    () => (activeCycleId ? cycleOptions.find((o) => o.id === activeCycleId && o.isAvailable) ?? null : null),
    [activeCycleId, cycleOptions],
  );

  const dayCount = useMemo(() => countInclusiveDays(draftStart, draftEnd), [draftStart, draftEnd]);
  const isReversed = !draftStart || !draftEnd || draftStart > draftEnd;
  const isTooLarge = !isReversed && dayCount !== null && dayCount > MAX_CUSTOM_DATE_RANGE_DAYS;
  const isValid = !isReversed && !isTooLarge && dayCount !== null;

  const handleDayClick = useCallback(
    (iso: string) => {
      setFocusedIso(iso);
      const parsed = parseIsoDay(iso);
      if (parsed) {
        setViewYM((prev) =>
          parsed.getFullYear() !== prev.year || parsed.getMonth() !== prev.month0
            ? { year: parsed.getFullYear(), month0: parsed.getMonth() }
            : prev,
        );
      }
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
    },
    [draftEnd, draftStart, pickingStart],
  );

  const stepMonth = useCallback((delta: number) => {
    setViewYM((prev) => {
      const next = new Date(prev.year, prev.month0 + delta, 1, 12, 0, 0, 0);
      return { year: next.getFullYear(), month0: next.getMonth() };
    });
  }, []);

  const handleTodayClick = useCallback(() => {
    handleDayClick(todayIsoDay());
  }, [handleDayClick]);

  const handleFocusedIsoChange = useCallback((nextIso: string) => {
    setFocusedIso(nextIso);
    const parsed = parseIsoDay(nextIso);
    if (parsed) {
      setViewYM((prev) =>
        parsed.getFullYear() !== prev.year || parsed.getMonth() !== prev.month0
          ? { year: parsed.getFullYear(), month0: parsed.getMonth() }
          : prev,
      );
    }
  }, []);

  const selectedIsos = useMemo(() => {
    const out: string[] = [];
    if (draftStart) out.push(draftStart);
    if (draftEnd && draftEnd !== draftStart) out.push(draftEnd);
    return out;
  }, [draftStart, draftEnd]);

  const presets: Array<[CustomDatePreset, string]> = [
    ['this_month', t('usage.custom.preset.this_month')],
    ['last_month', t('usage.custom.preset.last_month')],
    ['last_90d', t('usage.custom.preset.last_90d')],
  ];

  if (typeof document === 'undefined') return null;

  return createPortal(
    <div
      ref={popoverRef}
      role="dialog"
      aria-label={t('usage.period.custom')}
      data-testid="win-usage-custom-popover"
      className="gb-custom-range-popover"
      style={{
        top: popoverPos.top,
        left: popoverPos.left,
      }}
    >
      {/* Left column: Official Quota Cycles + Calendar Presets */}
      <div
        style={{
          width: 244,
          flexShrink: 0,
          borderRight: '1px solid var(--divider)',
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
              className={`gb-custom-range-item${isSelected ? ' is-selected' : ''}`}
              onClick={() => opt.isAvailable && onSelectCycle(opt)}
            >
              <span style={{ display: 'flex', flexDirection: 'column', gap: 1.5, minWidth: 0 }}>
                <span style={{ fontSize: 12, fontWeight: isSelected ? 600 : 500, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                  {opt.menuTitle}
                </span>
                {opt.subtitle && (
                  <span style={{ fontSize: 10, color: isSelected ? 'var(--blue-text)' : 'var(--text-secondary)', whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                    {opt.subtitle}
                  </span>
                )}
              </span>
              <span className="tabular" style={{ fontSize: 10.5, color: isSelected ? 'var(--blue-text)' : 'var(--text-secondary)', whiteSpace: 'nowrap', flexShrink: 0 }}>
                {opt.metaText}
              </span>
            </button>
          );
        })}

        <div style={{ height: 1, background: 'var(--divider)', margin: '5px 6px' }} />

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
              className={`gb-custom-range-item${isSelected ? ' is-selected' : ''}`}
              onClick={() => onSelectPreset(key)}
            >
              <span style={{ fontSize: 12, fontWeight: isSelected ? 600 : 500 }}>{label}</span>
              <span className="tabular" style={{ fontSize: 10.5, color: isSelected ? 'var(--blue-text)' : 'var(--text-secondary)' }}>
                {previewRange.start.slice(5)}–{previewRange.end.slice(5)}
              </span>
            </button>
          );
        })}
      </div>

      {/* Right column: Date inputs + shared DatePicker calendar grid */}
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
              border: '1px solid var(--blue-border)',
              borderRadius: 8,
              padding: '6px 9px',
              fontSize: 11,
              lineHeight: 1.45,
            }}
          >
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 6 }}>
              <strong style={{ fontSize: 11.5 }}>{activeCycle.trendTitle}</strong>
              <span className="tabular" style={{ fontSize: 10, color: 'var(--blue-text)', fontWeight: 600 }}>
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
              borderColor: (!activeCycle && pickingStart) ? 'var(--blue)' : undefined,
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
              borderColor: (!activeCycle && !pickingStart) ? 'var(--blue)' : undefined,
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

        {/* Shared DatePicker connected-pill calendar */}
        <div
          style={{
            background: 'var(--surface-muted)',
            border: '0.75px solid var(--border)',
            borderRadius: 9,
            padding: '8px 10px 6px',
          }}
        >
          <CalendarMonthGrid
            viewYear={viewYM.year}
            viewMonth0={viewYM.month0}
            onStepMonth={stepMonth}
            onTodayClick={handleTodayClick}
            locale={locale}
            t={t}
            selectedIsos={selectedIsos}
            rangeStart={isValid ? draftStart : undefined}
            rangeEnd={isValid ? draftEnd : undefined}
            invalid={!isValid}
            focusedIso={focusedIso}
            onFocusedIsoChange={handleFocusedIsoChange}
            onSelectDate={handleDayClick}
            onEscape={onClose}
          />
        </div>

        <div style={{ marginTop: 'auto', display: 'flex', alignItems: 'center', justifyContent: 'space-between', paddingTop: 6, borderTop: '1px solid var(--divider)' }}>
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
    </div>,
    document.body,
  );
}
