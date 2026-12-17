// Where net worth is heading at its recent pace. Pure: no DOM, no React.
//
// Deliberately simple and explainable rather than clever:
// - the pace is a typical month: the median change per month over the last 12
//   recorded months, so a one-off (a big transfer, a currency conversion) doesn't
//   drag the whole projection with it;
// - recent months count most: each month's weight halves every 3 months back, so
//   a lasting change in saving shows within about 3 months rather than 6 or 7;
// - the range carries forward the slower and faster months: the 25th and 75th
//   percentiles of those same monthly changes, weighted the same way;
// - gaps between records are spread evenly over the months they cover;
// - or the pace is your own monthly figure, when you've set one: the range then
//   varies it as much, in proportion, as your recorded months have varied.
// It's the recent pace continued, not a market forecast.

import { dateToSerial, isNum, serialToDate } from './format';

export interface ProjectedPoint {
  /** months after the latest record */
  ahead: number;
  month: number;
  mid: number;
  low: number;
  high: number;
}

export interface Projection {
  /** the latest recorded month and value, where the projection starts */
  from: { month: number; value: number };
  /** what the pace is drawn from: recorded months, or your own figure (`own`) */
  basis: { months: number; typical: number; slow: number; fast: number; own: boolean; history: number | null };
  points: ProjectedPoint[];
  /** the next round figure the pace reaches within three years */
  milestone: { value: number; month: number; ahead: number } | null;
}

/** Fewer monthly changes than this, and there's no pace to speak of */
export const MIN_MONTHS = 6;
const WINDOW = 12;
/** Months back at which a month counts half as much as the latest */
export const HALF_LIFE = 3;

const monthIndex = (serial: number) => { const d = serialToDate(serial)!; return d.getUTCFullYear() * 12 + d.getUTCMonth(); };

/** `serial` moved by whole calendar months, the day kept where the month has it (31 Jan + 1 → 28/29 Feb). */
export function addMonths(serial: number, n: number): number {
  const d = serialToDate(serial)!;
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return dateToSerial(new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last))));
}

/**
 * The q-quantile of weighted values: the smallest value at which the weight
 * counted from the bottom reaches q of the whole. With the median, the newer
 * months win as soon as they carry more than half the weight.
 */
export function weightedQuantile(items: { v: number; w: number }[], q: number): number {
  const sorted = [...items].sort((a, b) => a.v - b.v);
  const total = sorted.reduce((t, x) => t + x.w, 0);
  let run = 0;
  for (const x of sorted) {
    run += x.w;
    if (run >= q * total - 1e-9) return x.v;
  }
  return sorted.at(-1)!.v;
}

/** A round step for milestones at this size: whole crores from 5 Cr, half crores from 1 Cr, then 10 lakhs, then lakhs. */
function stepFor(v: number): number {
  return v >= 5e7 ? 1e7 : v >= 1e7 ? 5e6 : v >= 1e6 ? 1e6 : 1e5;
}

/** The typical, slower and faster month over the last year of records, or null with too few. */
function historyPace(pts: { month: number; networth: number }[]) {
  if (pts.length < MIN_MONTHS + 1) return null;
  // Change per month between consecutive records, over the last year of them
  const recent = pts.slice(-(WINDOW + 1));
  const perMonth: number[] = [];
  for (let i = 1; i < recent.length; i++) {
    const gap = monthIndex(recent[i].month) - monthIndex(recent[i - 1].month);
    if (gap <= 0) continue;
    const each = (recent[i].networth - recent[i - 1].networth) / gap;
    for (let k = 0; k < gap; k++) perMonth.push(each);
  }
  const window = perMonth.slice(-WINDOW);
  if (window.length < MIN_MONTHS) return null;
  // the latest month weighs 1, three months before it ½, six before ¼ …
  const changes = window.map((v, i) => ({ v, w: 0.5 ** ((window.length - 1 - i) / HALF_LIFE) }));
  return { months: changes.length, typical: weightedQuantile(changes, 0.5), slow: weightedQuantile(changes, 0.25), fast: weightedQuantile(changes, 0.75) };
}

/**
 * The next `horizon` months from records of month and net worth (oldest first):
 * at the recent pace, or at `own` a month when given. Null without enough months
 * to judge a pace by, unless there's your own figure to go on.
 */
export function project(records: { month?: unknown; networth?: unknown }[], horizon = 12, own: number | null = null): Projection | null {
  const pts = records.filter((r): r is { month: number; networth: number } => isNum(r.month) && isNum(r.networth));
  if (!pts.length) return null;
  const past = historyPace(pts);
  if (!past && !isNum(own)) return null;
  // Your own figure varies in proportion as your recorded months did: half again, say, either way
  const scaled = isNum(own) && past && past.typical > 0;
  const { typical, slow, fast } = isNum(own)
    ? (scaled ? { typical: own, slow: (own * past.slow) / past.typical, fast: (own * past.fast) / past.typical } : { typical: own, slow: own, fast: own })
    : past!;
  // with a negative figure the ends swap round
  const [lo, hi] = slow <= fast ? [slow, fast] : [fast, slow];
  const last = pts.at(-1)!;
  const points = Array.from({ length: horizon }, (_, i) => {
    const ahead = i + 1;
    return { ahead, month: addMonths(last.month, ahead), mid: last.networth + typical * ahead, low: last.networth + lo * ahead, high: last.networth + hi * ahead };
  });

  let milestone: Projection['milestone'] = null;
  if (typical > 0 && last.networth > 0) {
    const step = stepFor(last.networth);
    const value = (Math.floor(last.networth / step) + 1) * step;
    const ahead = Math.ceil((value - last.networth) / typical);
    if (ahead <= 36) milestone = { value, ahead, month: addMonths(last.month, ahead) };
  }

  return {
    from: { month: last.month, value: last.networth },
    basis: { months: past?.months ?? 0, typical, slow: lo, fast: hi, own: isNum(own), history: past?.typical ?? null },
    points, milestone,
  };
}

/**
 * A monthly figure as typed: 150000, 1,50,000, ₹1.5 L, 1.5 lakh, 80k, 0.2 Cr,
 * with a minus for a month that goes backwards. Null when it isn't one.
 */
export function parseMonthly(input: string): number | null {
  const m = input.replace(/[₹,\s]/g, '').replace('−', '-').match(/^([+-]?)(\d+(?:\.\d+)?|\.\d+)(k|l|lac|lacs|lakh|lakhs|cr|crore|crores)?$/i);
  if (!m) return null;
  const unit = (m[3] ?? '').toLowerCase();
  const scale = unit === 'k' ? 1e3 : unit.startsWith('l') ? 1e5 : unit.startsWith('c') ? 1e7 : 1;
  const v = Number(m[2]) * scale;
  return Math.round(m[1] === '-' ? -v : v);
}
