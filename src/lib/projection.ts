// Where net worth is heading at its recent pace. Pure: no DOM, no React.
//
// Deliberately simple and explainable rather than clever:
// - the pace is a typical month: the median change per month over the last 12
//   recorded months, so a one-off (a big transfer, a currency conversion) doesn't
//   drag the whole projection with it;
// - the range carries forward the slower and faster months: the 25th and 75th
//   percentiles of those same monthly changes;
// - gaps between records are spread evenly over the months they cover.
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
  /** what the pace is drawn from */
  basis: { months: number; typical: number; slow: number; fast: number };
  points: ProjectedPoint[];
  /** the next round figure the pace reaches within three years */
  milestone: { value: number; month: number; ahead: number } | null;
}

/** Fewer monthly changes than this, and there's no pace to speak of */
export const MIN_MONTHS = 6;
const WINDOW = 12;

const monthIndex = (serial: number) => { const d = serialToDate(serial)!; return d.getUTCFullYear() * 12 + d.getUTCMonth(); };

/** `serial` moved by whole calendar months, the day kept where the month has it (31 Jan + 1 → 28/29 Feb). */
export function addMonths(serial: number, n: number): number {
  const d = serialToDate(serial)!;
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth() + n;
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return dateToSerial(new Date(Date.UTC(y, m, Math.min(d.getUTCDate(), last))));
}

/** The q-quantile of sorted numbers, interpolating between neighbours. */
export function quantile(sorted: number[], q: number): number {
  const at = (sorted.length - 1) * q;
  const lo = Math.floor(at);
  const hi = Math.ceil(at);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** A round step for milestones at this size: whole crores from 5 Cr, half crores from 1 Cr, then 10 lakhs, then lakhs. */
function stepFor(v: number): number {
  return v >= 5e7 ? 1e7 : v >= 1e7 ? 5e6 : v >= 1e6 ? 1e6 : 1e5;
}

/**
 * The next `horizon` months at the recent pace, from records of month and net
 * worth (oldest first). Null until there are enough months to judge a pace by.
 */
export function project(records: { month?: unknown; networth?: unknown }[], horizon = 12): Projection | null {
  const pts = records.filter((r): r is { month: number; networth: number } => isNum(r.month) && isNum(r.networth));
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
  const changes = perMonth.slice(-WINDOW).sort((a, b) => a - b);
  if (changes.length < MIN_MONTHS) return null;

  const typical = quantile(changes, 0.5);
  const slow = quantile(changes, 0.25);
  const fast = quantile(changes, 0.75);
  const last = pts.at(-1)!;
  const points = Array.from({ length: horizon }, (_, i) => {
    const ahead = i + 1;
    return { ahead, month: addMonths(last.month, ahead), mid: last.networth + typical * ahead, low: last.networth + slow * ahead, high: last.networth + fast * ahead };
  });

  let milestone: Projection['milestone'] = null;
  if (typical > 0 && last.networth > 0) {
    const step = stepFor(last.networth);
    const value = (Math.floor(last.networth / step) + 1) * step;
    const ahead = Math.ceil((value - last.networth) / typical);
    if (ahead <= 36) milestone = { value, ahead, month: addMonths(last.month, ahead) };
  }

  return { from: { month: last.month, value: last.networth }, basis: { months: changes.length, typical, slow, fast }, points, milestone };
}
