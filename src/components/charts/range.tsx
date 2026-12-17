import { useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { dateToSerial, isNum, serialToDate } from '../../lib/format';
import { cx } from '../ui';

// The time range the monthly charts show, and the parts they share: the
// picker, the readout above the plot, and touch handling that keeps a tapped
// month selected after the finger lifts.

export type Range = '6M' | '1Y' | '3Y' | 'All';
const MONTHS = { '6M': 6, '1Y': 12, '3Y': 36 } as const;
const SHORT = ['6M', '1Y', '3Y'] as const;
const KEY = 'networth.chartRange';

/** The date `months` calendar months before `serial`. */
function monthsBefore(serial: number, months: number): number {
  const d = serialToDate(serial)!;
  return dateToSerial(new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() - months, d.getUTCDate())));
}

const monthsOf = (rows: { month?: unknown }[]) => rows.map((r) => r.month).filter(isNum);

/**
 * The rows in the last stretch of the history, counted back from its newest
 * month. `from: 'start'` keeps the month the range starts on, which a line
 * needs to begin from; changes (one per month) leave it out, so 6M is six bars.
 */
export function inRange<T extends { month?: unknown }>(rows: T[], range: Range, from: 'start' | 'after' = 'start'): T[] {
  const months = monthsOf(rows);
  if (range === 'All' || !months.length) return rows;
  const cut = monthsBefore(Math.max(...months), MONTHS[range]);
  return rows.filter((r) => isNum(r.month) && (from === 'start' ? r.month >= cut : r.month > cut));
}

/** The ranges worth offering: those shorter than the history, then All. */
export function rangesFor(rows: { month?: unknown }[]): Range[] {
  const months = monthsOf(rows);
  if (months.length < 2) return ['All'];
  const first = Math.min(...months);
  const last = Math.max(...months);
  return [...SHORT.filter((r) => monthsBefore(last, MONTHS[r]) > first), 'All'];
}

/** The range chosen on this device if it still applies, else three years for a long history. */
export function initialRange(rows: { month?: unknown }[]): Range {
  const offered = rangesFor(rows);
  try {
    const v = localStorage.getItem(KEY) as Range | null;
    if (v && offered.includes(v)) return v;
  } catch { /* no storage: the default */ }
  return offered.includes('3Y') ? '3Y' : 'All';
}

export function rememberRange(range: Range) {
  try { localStorage.setItem(KEY, range); } catch { /* lasts for this visit */ }
}

/** 6M · 1Y · 3Y · All, as a small segmented switch. Nothing when the history is short. */
export function RangePicker<T extends string = Range>({ ranges, value, onChange, label = 'Time range' }: {
  ranges: T[]; value: T; onChange: (r: T) => void; label?: string;
}) {
  if (ranges.length < 2) return null;
  return (
    <div role="group" aria-label={label} data-public className="inline-flex flex-none rounded-lg border border-line p-0.5 text-[11px] font-semibold">
      {ranges.map((r) => (
        <button
          key={r} type="button" aria-pressed={r === value} onClick={() => onChange(r)}
          className={cx('cursor-pointer rounded-md px-2 py-1 leading-none', r === value ? 'bg-sunk text-ink' : 'text-ink-3 hover:text-ink-2')}
        >
          {r}
        </button>
      ))}
    </div>
  );
}

/**
 * The selected month's figures, above the plot rather than over it, where a
 * finger would cover them. With nothing selected it shows the latest month.
 * `noteRow` keeps a line for notes, so the chart doesn't jump while scrubbing.
 */
export function Readout({ label, value, extra, note, noteRow, picker }: {
  label: string; value: ReactNode; extra?: ReactNode; note?: unknown; noteRow?: boolean; picker?: ReactNode;
}) {
  return (
    <div className="mb-2 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-xs text-ink-3">{label}</span>
          <span className="text-base font-semibold tabular-nums">{value}</span>
          {extra && <span className="text-xs tabular-nums">{extra}</span>}
        </div>
        {(noteRow || !!note) && <div className="min-h-4 truncate text-xs text-ink-3">{note ? String(note) : ''}</div>}
      </div>
      {picker}
    </div>
  );
}

/**
 * Pointer handling for a chart's hit area. A mouse selects what it's over and
 * lets go when it leaves. A finger selects where it touches and as it slides,
 * and the selection stays after it lifts; tapping the same month again clears it.
 */
export function useScrub(at: (e: PointerEvent<SVGRectElement>) => number | null) {
  const [selected, setSelected] = useState<number | null>(null);
  const clearing = useRef(false);
  return {
    selected,
    select: setSelected,
    handlers: {
      onPointerDown: (e: PointerEvent<SVGRectElement>) => {
        const v = at(e);
        clearing.current = e.pointerType !== 'mouse' && v !== null && v === selected;
        setSelected(clearing.current ? null : v);
      },
      onPointerMove: (e: PointerEvent<SVGRectElement>) => {
        if (clearing.current) return;
        if (e.pointerType === 'mouse' || e.buttons || e.pressure > 0) setSelected(at(e));
      },
      onPointerUp: () => { clearing.current = false; },
      onPointerLeave: (e: PointerEvent<SVGRectElement>) => { if (e.pointerType === 'mouse') setSelected(null); },
    },
  };
}

/** Where the pointer is across the plot, in the SVG's own units. */
export function svgX(e: PointerEvent<SVGRectElement>, width: number): number {
  const box = e.currentTarget.ownerSVGElement!.getBoundingClientRect();
  return (e.clientX - box.left) * (width / box.width);
}
