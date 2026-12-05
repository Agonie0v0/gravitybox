import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { Calendar as CalendarIcon, ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-react';
import {
  addDaysToIso,
  addMonthsToIso,
  buildMonthGrid,
  formatCalendarMonthTitle,
  getSystemFirstWeekday,
  parseIsoDay,
  todayIsoDay,
  type CalendarDayCell,
} from '../lib/date';
import type { ResolvedLocale } from '../lib/i18n';

export interface DatePickerProps {
  value: string;
  onChange: (nextIso: string) => void;
  role?: 'single' | 'rangeStart' | 'rangeEnd';
  rangeStart?: string;
  rangeEnd?: string;
  invalid?: boolean;
  disabled?: boolean;
  locale: ResolvedLocale;
  t: (key: string, params?: Record<string, string | number>, fallback?: string) => string;
  ariaLabel: string;
  open?: boolean;
  onOpenChange?: (next: boolean) => void;
  testId?: string;
}

export type CalendarPickerMode = 'days' | 'months' | 'years';

export interface CalendarMonthGridProps {
  viewYear: number;
  viewMonth0: number;
  onStepMonth: (delta: number) => void;
  onJumpMonth?: (year: number, month0: number) => void;
  onTodayClick: () => void;
  locale: ResolvedLocale;
  t: (key: string, params?: Record<string, string | number>, fallback?: string) => string;
  selectedIsos: string[];
  pairedIso?: string;
  rangeStart?: string;
  rangeEnd?: string;
  invalid?: boolean;
  focusedIso: string;
  onFocusedIsoChange: (nextIso: string) => void;
  onSelectDate: (iso: string) => void;
  onEscape?: () => void;
  pickerMode?: CalendarPickerMode;
  onPickerModeChange?: (mode: CalendarPickerMode) => void;
  gridRef?: RefObject<HTMLDivElement | null>;
}

function getYearPageStart(year: number): number {
  return year - (((year % 12) + 12) % 12);
}

const EN_SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

const POPOVER_WIDTH = 248;
const POPOVER_EST_HEIGHT = 252;
const VIEWPORT_PAD = 12;

export function computeFixedPopoverPosition(
  anchorRect: DOMRect,
  popoverWidth: number,
  popoverHeight: number,
  align: 'left' | 'right' = 'left',
  gap = 6,
): { top: number; left: number } {
  const effectiveWidth = Math.min(popoverWidth, Math.max(200, window.innerWidth - VIEWPORT_PAD * 2));
  const spaceBelow = window.innerHeight - anchorRect.bottom - VIEWPORT_PAD;
  const spaceAbove = anchorRect.top - VIEWPORT_PAD;
  let top: number;
  if (spaceBelow >= popoverHeight + gap) {
    top = anchorRect.bottom + gap;
  } else if (spaceAbove >= popoverHeight + gap) {
    top = anchorRect.top - popoverHeight - gap;
  } else if (spaceBelow >= spaceAbove) {
    top = Math.max(VIEWPORT_PAD, Math.min(window.innerHeight - popoverHeight - VIEWPORT_PAD, anchorRect.bottom + gap));
  } else {
    top = Math.max(VIEWPORT_PAD, anchorRect.top - popoverHeight - gap);
  }
  const preferredLeft = align === 'right' ? anchorRect.right - effectiveWidth : anchorRect.left;
  const left = Math.max(
    VIEWPORT_PAD,
    Math.min(window.innerWidth - effectiveWidth - VIEWPORT_PAD, preferredLeft),
  );
  return { top: Math.round(top), left: Math.round(left) };
}

export function CalendarMonthGrid({
  viewYear,
  viewMonth0,
  onStepMonth,
  onJumpMonth,
  onTodayClick,
  locale,
  t,
  selectedIsos,
  pairedIso,
  rangeStart,
  rangeEnd,
  invalid = false,
  focusedIso,
  onFocusedIsoChange,
  onSelectDate,
  onEscape,
  pickerMode: controlledMode,
  onPickerModeChange,
  gridRef,
}: CalendarMonthGridProps) {
  const todayIso = todayIsoDay();
  const todayParts = useMemo(() => {
    const dt = parseIsoDay(todayIso) ?? new Date();
    return { year: dt.getFullYear(), month0: dt.getMonth() };
  }, [todayIso]);
  const firstWeekday: 0 | 1 = getSystemFirstWeekday();

  const [uncontrolledMode, setUncontrolledMode] = useState<CalendarPickerMode>('days');
  const pickerMode = controlledMode ?? uncontrolledMode;
  const setPickerMode = useCallback(
    (next: CalendarPickerMode) => {
      if (controlledMode === undefined) setUncontrolledMode(next);
      onPickerModeChange?.(next);
    },
    [controlledMode, onPickerModeChange],
  );
  const [yearPageStart, setYearPageStart] = useState<number>(() => getYearPageStart(viewYear));
  const [focusedMonth0, setFocusedMonth0] = useState<number>(viewMonth0);
  const [focusedYear, setFocusedYear] = useState<number>(viewYear);
  const monthGridRef = useRef<HTMLDivElement>(null);
  const yearGridRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setYearPageStart(getYearPageStart(viewYear));
    setFocusedMonth0(viewMonth0);
    setFocusedYear(viewYear);
  }, [viewMonth0, viewYear]);

  const jumpToMonth = useCallback(
    (nextYear: number, nextMonth0: number) => {
      if (onJumpMonth) {
        onJumpMonth(nextYear, nextMonth0);
      } else {
        const delta = (nextYear - viewYear) * 12 + (nextMonth0 - viewMonth0);
        if (delta !== 0) onStepMonth(delta);
      }
    },
    [onJumpMonth, onStepMonth, viewMonth0, viewYear],
  );

  const cells = useMemo<CalendarDayCell[]>(
    () => buildMonthGrid(viewYear, viewMonth0, firstWeekday, todayIso),
    [firstWeekday, todayIso, viewMonth0, viewYear],
  );

  const weekdayLabels = useMemo(() => {
    const sunFirst =
      locale === 'en'
        ? ['Su', 'Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa']
        : ['日', '一', '二', '三', '四', '五', '六'];
    return firstWeekday === 0 ? sunFirst : [...sunFirst.slice(1), sunFirst[0]];
  }, [firstWeekday, locale]);

  const monthTitle = useMemo(
    () => formatCalendarMonthTitle(viewYear, viewMonth0, locale),
    [locale, viewMonth0, viewYear],
  );

  const headerTitle = useMemo(() => {
    if (pickerMode === 'months') {
      return locale === 'en' ? `${viewYear}` : `${viewYear} 年`;
    }
    if (pickerMode === 'years') {
      return `${yearPageStart} – ${yearPageStart + 11}`;
    }
    return monthTitle;
  }, [locale, monthTitle, pickerMode, viewYear, yearPageStart]);

  const selectedSet = useMemo(() => new Set(selectedIsos.filter(Boolean)), [selectedIsos]);

  const selectionRangeBounds = useMemo(() => {
    if (invalid) return null;
    const rawA = rangeStart || selectedIsos[0];
    const rawB = rangeEnd || rangeStart || selectedIsos[selectedIsos.length - 1] || rawA;
    if (!rawA || !rawB) return null;
    const da = parseIsoDay(rawA);
    const db = parseIsoDay(rawB);
    if (!da || !db) return null;
    const lo = da <= db ? da : db;
    const hi = da <= db ? db : da;
    return {
      loYear: lo.getFullYear(),
      loMonth0: lo.getMonth(),
      hiYear: hi.getFullYear(),
      hiMonth0: hi.getMonth(),
    };
  }, [invalid, rangeEnd, rangeStart, selectedIsos]);

  const rangeBands = useMemo(() => {
    if (invalid || !rangeStart || !rangeEnd || rangeStart >= rangeEnd) return [];
    const bands: Array<{ key: string; left: number; top: number; width: number; radius: string }> = [];
    for (let row = 0; row < 6; row += 1) {
      const rowCells = cells.filter((c) => c.row === row && c.iso >= rangeStart && c.iso <= rangeEnd);
      if (rowCells.length === 0) continue;
      const first = rowCells[0]!;
      const last = rowCells[rowCells.length - 1]!;
      const isStartEdge = first.iso === rangeStart;
      const isEndEdge = last.iso === rangeEnd;
      const left = first.col * 32 + (isStartEdge ? 4 : 0);
      const width = (last.col - first.col + 1) * 32 - (isStartEdge ? 4 : 0) - (isEndEdge ? 4 : 0);
      const leftR = isStartEdge ? '12px' : '3px';
      const rightR = isEndEdge ? '12px' : '3px';
      bands.push({
        key: `band-${row}`,
        left,
        top: row * 28 + 2,
        width: Math.max(0, width),
        radius: `${leftR} ${rightR} ${rightR} ${leftR}`,
      });
    }
    return bands;
  }, [cells, invalid, rangeEnd, rangeStart]);

  const handleGridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    let deltaDays = 0;
    if (e.key === 'ArrowLeft') deltaDays = -1;
    else if (e.key === 'ArrowRight') deltaDays = 1;
    else if (e.key === 'ArrowUp') deltaDays = -7;
    else if (e.key === 'ArrowDown') deltaDays = 7;
    else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelectDate(focusedIso || selectedIsos[0] || todayIso);
      return;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      onEscape?.();
      return;
    }
    if (deltaDays !== 0) {
      e.preventDefault();
      const nextIso = addDaysToIso(focusedIso || selectedIsos[0] || todayIso, deltaDays);
      onFocusedIsoChange(nextIso);
    }
  };

  const handleMonthGridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    let delta = 0;
    if (e.key === 'ArrowLeft') delta = -1;
    else if (e.key === 'ArrowRight') delta = 1;
    else if (e.key === 'ArrowUp') delta = -3;
    else if (e.key === 'ArrowDown') delta = 3;
    else if (e.key === 'PageUp') {
      e.preventDefault();
      jumpToMonth(viewYear - 1, viewMonth0);
      return;
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      jumpToMonth(viewYear + 1, viewMonth0);
      return;
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      jumpToMonth(viewYear, focusedMonth0);
      setPickerMode('days');
      window.requestAnimationFrame(() => gridRef?.current?.focus({ preventScroll: true }));
      return;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setPickerMode('days');
      window.requestAnimationFrame(() => gridRef?.current?.focus({ preventScroll: true }));
      return;
    }
    if (delta !== 0) {
      e.preventDefault();
      let nextM = focusedMonth0 + delta;
      let yearDelta = 0;
      while (nextM < 0) {
        nextM += 12;
        yearDelta -= 1;
      }
      while (nextM > 11) {
        nextM -= 12;
        yearDelta += 1;
      }
      setFocusedMonth0(nextM);
      if (yearDelta !== 0) {
        jumpToMonth(viewYear + yearDelta, viewMonth0);
      }
    }
  };

  const handleYearGridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    let delta = 0;
    if (e.key === 'ArrowLeft') delta = -1;
    else if (e.key === 'ArrowRight') delta = 1;
    else if (e.key === 'ArrowUp') delta = -3;
    else if (e.key === 'ArrowDown') delta = 3;
    else if (e.key === 'PageUp') {
      e.preventDefault();
      setYearPageStart((p) => p - 12);
      setFocusedYear((y) => y - 12);
      return;
    } else if (e.key === 'PageDown') {
      e.preventDefault();
      setYearPageStart((p) => p + 12);
      setFocusedYear((y) => y + 12);
      return;
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      jumpToMonth(focusedYear, viewMonth0);
      setPickerMode('months');
      window.requestAnimationFrame(() => monthGridRef.current?.focus({ preventScroll: true }));
      return;
    } else if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setPickerMode('months');
      window.requestAnimationFrame(() => monthGridRef.current?.focus({ preventScroll: true }));
      return;
    }
    if (delta !== 0) {
      e.preventDefault();
      const nextY = focusedYear + delta;
      setFocusedYear(nextY);
      if (nextY < yearPageStart || nextY >= yearPageStart + 12) {
        setYearPageStart(getYearPageStart(nextY));
      }
    }
  };

  const handleTitleClick = () => {
    if (pickerMode === 'days') {
      setFocusedMonth0(viewMonth0);
      setPickerMode('months');
      window.requestAnimationFrame(() => monthGridRef.current?.focus({ preventScroll: true }));
    } else if (pickerMode === 'months') {
      setYearPageStart(getYearPageStart(viewYear));
      setFocusedYear(viewYear);
      setPickerMode('years');
      window.requestAnimationFrame(() => yearGridRef.current?.focus({ preventScroll: true }));
    } else {
      setPickerMode('months');
      window.requestAnimationFrame(() => monthGridRef.current?.focus({ preventScroll: true }));
    }
  };

  const handleStepNav = (dir: -1 | 1) => {
    if (pickerMode === 'days') {
      onStepMonth(dir);
    } else if (pickerMode === 'months') {
      jumpToMonth(viewYear + dir, viewMonth0);
    } else {
      setYearPageStart((p) => p + dir * 12);
    }
  };

  const titleTooltip =
    pickerMode === 'days'
      ? t('usage.custom.pick_month_year')
      : pickerMode === 'months'
      ? t('usage.custom.pick_year')
      : t('usage.custom.back_to_months');

  const prevLabel =
    pickerMode === 'days'
      ? t('usage.custom.prev_month')
      : pickerMode === 'months'
      ? t('usage.custom.prev_year')
      : t('usage.custom.prev_years');

  const nextLabel =
    pickerMode === 'days'
      ? t('usage.custom.next_month')
      : pickerMode === 'months'
      ? t('usage.custom.next_year')
      : t('usage.custom.next_years');

  return (
    <div style={{ width: 224, margin: '0 auto' }}>
      <div className="gb-calendar-header">
        <button
          type="button"
          data-testid="win-calendar-title-btn"
          className="gb-calendar-title-btn tabular"
          aria-label={`${headerTitle} · ${titleTooltip}`}
          title={titleTooltip}
          onClick={handleTitleClick}
        >
          <span className="gb-calendar-title-text">{headerTitle}</span>
          {pickerMode === 'years' ? (
            <ChevronUp size={12} strokeWidth={2.2} className="gb-calendar-title-chevron" aria-hidden="true" />
          ) : (
            <ChevronDown size={12} strokeWidth={2.2} className="gb-calendar-title-chevron" aria-hidden="true" />
          )}
        </button>
        <div className="gb-calendar-nav">
          <button
            type="button"
            data-testid="win-calendar-prev-btn"
            className="gb-calendar-nav-btn"
            aria-label={prevLabel}
            onClick={() => handleStepNav(-1)}
          >
            <ChevronLeft size={13.5} strokeWidth={2.1} />
          </button>
          <button
            type="button"
            className="gb-calendar-today-btn"
            onClick={() => {
              setPickerMode('days');
              onTodayClick();
            }}
          >
            {t('usage.custom.today')}
          </button>
          <button
            type="button"
            data-testid="win-calendar-next-btn"
            className="gb-calendar-nav-btn"
            aria-label={nextLabel}
            onClick={() => handleStepNav(1)}
          >
            <ChevronRight size={13.5} strokeWidth={2.1} />
          </button>
        </div>
      </div>

      {pickerMode === 'days' && (
        <>
          <div className="gb-calendar-weekdays" aria-hidden="true">
            {weekdayLabels.map((wd) => (
              <span key={wd} className="gb-calendar-weekday">
                {wd}
              </span>
            ))}
          </div>

          <div
            ref={gridRef}
            className="gb-calendar-grid-wrap"
            tabIndex={0}
            role="grid"
            aria-label={monthTitle}
            onKeyDown={handleGridKeyDown}
          >
            {rangeBands.map((band) => (
              <div
                key={band.key}
                className="gb-calendar-range-band"
                aria-hidden="true"
                style={{
                  left: band.left,
                  top: band.top,
                  width: band.width,
                  borderRadius: band.radius,
                }}
              />
            ))}

            <div className="gb-calendar-grid">
              {cells.map((cell) => {
                const isSelected = selectedSet.has(cell.iso);
                const isPaired = !invalid && Boolean(pairedIso && cell.iso === pairedIso && !isSelected);
                const isKbdFocused = cell.iso === focusedIso && !isSelected;
                const cls = [
                  'gb-calendar-day',
                  'tabular',
                  cell.inCurrentMonth ? '' : 'is-outside',
                  cell.isToday ? 'is-today' : '',
                  isPaired ? 'is-paired' : '',
                  isKbdFocused ? 'is-kbd-focused' : '',
                  isSelected ? 'is-selected' : '',
                ]
                  .filter(Boolean)
                  .join(' ');
                return (
                  <button
                    key={cell.iso}
                    type="button"
                    tabIndex={-1}
                    className={cls}
                    aria-label={cell.iso}
                    aria-selected={isSelected}
                    onClick={() => onSelectDate(cell.iso)}
                  >
                    <span className="gb-calendar-day-circle">
                      <span className="gb-calendar-day-num">{cell.day}</span>
                      {cell.isToday && !isSelected && (
                        <span className="gb-calendar-today-dot" aria-hidden="true" />
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </>
      )}

      {pickerMode === 'months' && (
        <div
          ref={monthGridRef}
          data-testid="win-calendar-months-grid"
          className="gb-calendar-picker-grid"
          tabIndex={0}
          role="grid"
          aria-label={headerTitle}
          onKeyDown={handleMonthGridKeyDown}
        >
          {Array.from({ length: 12 }, (_, m0) => {
            const label = locale === 'en' ? EN_SHORT_MONTHS[m0]! : `${m0 + 1}月`;
            const isSelected = m0 === viewMonth0;
            const isCurrent = viewYear === todayParts.year && m0 === todayParts.month0;
            const ymKey = viewYear * 12 + m0;
            const inRange = selectionRangeBounds
              ? ymKey >= selectionRangeBounds.loYear * 12 + selectionRangeBounds.loMonth0 &&
                ymKey <= selectionRangeBounds.hiYear * 12 + selectionRangeBounds.hiMonth0
              : false;
            const isKbd = m0 === focusedMonth0;
            const cls = [
              'gb-calendar-picker-cell',
              'tabular',
              isSelected ? 'is-selected' : '',
              inRange && !isSelected ? 'is-in-range' : '',
              isCurrent ? 'is-current' : '',
              isKbd ? 'is-kbd-focused' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <button
                key={m0}
                type="button"
                tabIndex={-1}
                data-testid={`win-calendar-month-${m0 + 1}`}
                className={cls}
                aria-label={`${viewYear}-${String(m0 + 1).padStart(2, '0')}`}
                aria-selected={isSelected}
                onClick={() => {
                  jumpToMonth(viewYear, m0);
                  setPickerMode('days');
                }}
              >
                <span>{label}</span>
                {isCurrent && !isSelected && <span className="gb-calendar-picker-dot" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}

      {pickerMode === 'years' && (
        <div
          ref={yearGridRef}
          data-testid="win-calendar-years-grid"
          className="gb-calendar-picker-grid"
          tabIndex={0}
          role="grid"
          aria-label={headerTitle}
          onKeyDown={handleYearGridKeyDown}
        >
          {Array.from({ length: 12 }, (_, idx) => {
            const y = yearPageStart + idx;
            const isSelected = y === viewYear;
            const isCurrent = y === todayParts.year;
            const inRange = selectionRangeBounds
              ? y >= selectionRangeBounds.loYear && y <= selectionRangeBounds.hiYear
              : false;
            const isKbd = y === focusedYear;
            const cls = [
              'gb-calendar-picker-cell',
              'tabular',
              isSelected ? 'is-selected' : '',
              inRange && !isSelected ? 'is-in-range' : '',
              isCurrent ? 'is-current' : '',
              isKbd ? 'is-kbd-focused' : '',
            ]
              .filter(Boolean)
              .join(' ');
            return (
              <button
                key={y}
                type="button"
                tabIndex={-1}
                data-testid={`win-calendar-year-${y}`}
                className={cls}
                aria-label={`${y}`}
                aria-selected={isSelected}
                onClick={() => {
                  jumpToMonth(y, viewMonth0);
                  setPickerMode('months');
                }}
              >
                <span>{y}</span>
                {isCurrent && !isSelected && <span className="gb-calendar-picker-dot" aria-hidden="true" />}
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

export function DatePicker({
  value,
  onChange,
  role = 'single',
  rangeStart,
  rangeEnd,
  invalid = false,
  disabled = false,
  locale,
  t,
  ariaLabel,
  open: controlledOpen,
  onOpenChange,
  testId,
}: DatePickerProps) {
  const [uncontrolledOpen, setUncontrolledOpen] = useState(false);
  const isControlled = controlledOpen !== undefined;
  const isOpen = isControlled ? controlledOpen : uncontrolledOpen;

  const setOpen = useCallback(
    (next: boolean) => {
      if (disabled && next) return;
      if (!isControlled) {
        setUncontrolledOpen(next);
      }
      onOpenChange?.(next);
    },
    [disabled, isControlled, onOpenChange],
  );

  const rootRef = useRef<HTMLDivElement>(null);
  const mainBtnRef = useRef<HTMLButtonElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const gridRef = useRef<HTMLDivElement>(null);

  const valueRef = useRef(value);
  valueRef.current = value;
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const repeatDelayRef = useRef<number | null>(null);
  const repeatIntervalRef = useRef<number | null>(null);

  const clearRepeatTimers = useCallback(() => {
    if (repeatDelayRef.current !== null) {
      window.clearTimeout(repeatDelayRef.current);
      repeatDelayRef.current = null;
    }
    if (repeatIntervalRef.current !== null) {
      window.clearInterval(repeatIntervalRef.current);
      repeatIntervalRef.current = null;
    }
  }, []);

  useEffect(() => clearRepeatTimers, [clearRepeatTimers]);

  useEffect(() => {
    if (disabled) {
      clearRepeatTimers();
      setOpen(false);
    }
  }, [clearRepeatTimers, disabled, setOpen]);

  const parsedValue = useMemo(() => parseIsoDay(value) ?? new Date(), [value]);
  const [viewYM, setViewYM] = useState<{ year: number; month0: number }>(() => ({
    year: parsedValue.getFullYear(),
    month0: parsedValue.getMonth(),
  }));
  const { year: viewYear, month0: viewMonth0 } = viewYM;
  const [focusedIso, setFocusedIso] = useState(value);
  const [pickerMode, setPickerMode] = useState<CalendarPickerMode>('days');
  const pickerModeRef = useRef<CalendarPickerMode>(pickerMode);
  pickerModeRef.current = pickerMode;
  const [popoverPos, setPopoverPos] = useState<{ top: number; left: number }>({ top: 0, left: 0 });

  useEffect(() => {
    if (isOpen) {
      const dt = parseIsoDay(value) ?? new Date();
      setViewYM({ year: dt.getFullYear(), month0: dt.getMonth() });
      setFocusedIso(value || todayIsoDay());
      setPickerMode('days');
    }
  }, [isOpen, value]);

  const updatePopoverPosition = useCallback(() => {
    const anchor = rootRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const popHeight = popoverRef.current?.offsetHeight || POPOVER_EST_HEIGHT;
    setPopoverPos(computeFixedPopoverPosition(rect, POPOVER_WIDTH, popHeight, 'left'));
  }, []);

  useLayoutEffect(() => {
    if (!isOpen) return;
    updatePopoverPosition();
  }, [isOpen, updatePopoverPosition, viewYear, viewMonth0]);

  useEffect(() => {
    if (!isOpen) return;
    const raf = window.requestAnimationFrame(() => {
      updatePopoverPosition();
      gridRef.current?.focus({ preventScroll: true });
    });
    const onResizeOrScroll = () => updatePopoverPosition();
    const onOutsidePointerDown = (e: PointerEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (rootRef.current?.contains(target)) return;
      if (popoverRef.current?.contains(target)) return;
      setOpen(false);
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (pickerModeRef.current === 'years') {
          setPickerMode('months');
        } else if (pickerModeRef.current === 'months') {
          setPickerMode('days');
        } else {
          setOpen(false);
          mainBtnRef.current?.focus();
        }
      }
    };
    window.addEventListener('resize', onResizeOrScroll);
    window.addEventListener('scroll', onResizeOrScroll, true);
    document.addEventListener('pointerdown', onOutsidePointerDown, true);
    document.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResizeOrScroll);
      window.removeEventListener('scroll', onResizeOrScroll, true);
      document.removeEventListener('pointerdown', onOutsidePointerDown, true);
      document.removeEventListener('keydown', onKeyDown, true);
    };
  }, [isOpen, setOpen, updatePopoverPosition]);

  const stepByDirection = useCallback(
    (dir: 1 | -1, modifiers?: { altKey?: boolean; shiftKey?: boolean }) => {
      if (disabled) return;
      const cur = valueRef.current;
      const next = modifiers?.altKey
        ? addMonthsToIso(cur, dir)
        : addDaysToIso(cur, modifiers?.shiftKey ? dir * 7 : dir);
      onChangeRef.current(next);
    },
    [disabled],
  );

  const handleStepPointerDown = (dir: 1 | -1) => (e: ReactPointerEvent<HTMLButtonElement>) => {
    if (disabled || e.button !== 0) return;
    e.preventDefault();
    const mods = { altKey: e.altKey, shiftKey: e.shiftKey };
    stepByDirection(dir, mods);
    clearRepeatTimers();
    repeatDelayRef.current = window.setTimeout(() => {
      repeatIntervalRef.current = window.setInterval(() => {
        stepByDirection(dir, mods);
      }, 95);
    }, 380);
  };

  const handleMainKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>) => {
    if (disabled) return;
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      stepByDirection(1, { altKey: e.altKey, shiftKey: e.shiftKey });
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      stepByDirection(-1, { altKey: e.altKey, shiftKey: e.shiftKey });
    } else if (e.key === 'Escape' && isOpen) {
      e.preventDefault();
      setOpen(false);
    }
  };

  const stepMonth = useCallback((delta: number) => {
    setViewYM((prev) => {
      const nextDate = new Date(prev.year, prev.month0 + delta, 1, 12, 0, 0, 0);
      return { year: nextDate.getFullYear(), month0: nextDate.getMonth() };
    });
  }, []);

  const pickDate = useCallback(
    (iso: string) => {
      onChangeRef.current(iso);
      setOpen(false);
      mainBtnRef.current?.focus();
    },
    [setOpen],
  );

  const handleFocusedIsoChange = useCallback((nextIso: string) => {
    setFocusedIso(nextIso);
    const nextDate = parseIsoDay(nextIso);
    if (nextDate) {
      setViewYM((prev) =>
        nextDate.getFullYear() !== prev.year || nextDate.getMonth() !== prev.month0
          ? { year: nextDate.getFullYear(), month0: nextDate.getMonth() }
          : prev,
      );
    }
  }, []);

  const pairedIso = useMemo(() => {
    if (role === 'rangeStart') return rangeEnd;
    if (role === 'rangeEnd') return rangeStart;
    return undefined;
  }, [rangeEnd, rangeStart, role]);

  const selectedIsos = useMemo(() => (value ? [value] : []), [value]);

  const rootClassName = [
    'gb-datepicker',
    isOpen ? 'is-open' : '',
    invalid ? 'is-invalid' : '',
    disabled ? 'is-disabled' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div ref={rootRef} className={rootClassName} data-testid={testId}>
      <button
        ref={mainBtnRef}
        type="button"
        className="gb-datepicker-main"
        disabled={disabled}
        aria-label={`${ariaLabel}: ${value}`}
        aria-description={t('usage.custom.open_calendar')}
        aria-haspopup="dialog"
        aria-expanded={isOpen}
        onClick={() => setOpen(!isOpen)}
        onKeyDown={handleMainKeyDown}
      >
        <CalendarIcon size={12} strokeWidth={1.9} className="gb-datepicker-icon" aria-hidden="true" />
        <span className="gb-datepicker-text tabular">{value || '----/--/--'}</span>
      </button>

      <div className="gb-datepicker-stepper" aria-hidden={disabled}>
        <button
          type="button"
          className="gb-datepicker-step-btn"
          tabIndex={-1}
          disabled={disabled}
          aria-label={`${ariaLabel} · ${t('usage.custom.step_up')}`}
          onPointerDown={handleStepPointerDown(1)}
          onPointerUp={clearRepeatTimers}
          onPointerLeave={clearRepeatTimers}
          onPointerCancel={clearRepeatTimers}
        >
          <svg width="9" height="5.5" viewBox="0 0 9 5.5" fill="none" aria-hidden="true">
            <path
              d="M1.6 4.15L4.5 1.35L7.4 4.15"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
        <div className="gb-datepicker-step-sep" aria-hidden="true" />
        <button
          type="button"
          className="gb-datepicker-step-btn"
          tabIndex={-1}
          disabled={disabled}
          aria-label={`${ariaLabel} · ${t('usage.custom.step_down')}`}
          onPointerDown={handleStepPointerDown(-1)}
          onPointerUp={clearRepeatTimers}
          onPointerLeave={clearRepeatTimers}
          onPointerCancel={clearRepeatTimers}
        >
          <svg width="9" height="5.5" viewBox="0 0 9 5.5" fill="none" aria-hidden="true">
            <path
              d="M1.6 1.35L4.5 4.15L7.4 1.35"
              stroke="currentColor"
              strokeWidth="1.35"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </div>

      {isOpen &&
        typeof document !== 'undefined' &&
        createPortal(
          <div
            ref={popoverRef}
            className="gb-calendar-popover"
            role="dialog"
            aria-label={ariaLabel}
            style={{ top: popoverPos.top, left: popoverPos.left }}
          >
            <CalendarMonthGrid
              viewYear={viewYear}
              viewMonth0={viewMonth0}
              onStepMonth={stepMonth}
              onJumpMonth={(y, m0) => setViewYM({ year: y, month0: m0 })}
              onTodayClick={() => pickDate(todayIsoDay())}
              locale={locale}
              t={t}
              selectedIsos={selectedIsos}
              pairedIso={pairedIso}
              rangeStart={rangeStart}
              rangeEnd={rangeEnd}
              invalid={invalid}
              focusedIso={focusedIso}
              onFocusedIsoChange={handleFocusedIsoChange}
              onSelectDate={pickDate}
              pickerMode={pickerMode}
              onPickerModeChange={setPickerMode}
              onEscape={() => {
                setOpen(false);
                mainBtnRef.current?.focus();
              }}
              gridRef={gridRef}
            />
          </div>,
          document.body,
        )}
    </div>
  );
}
