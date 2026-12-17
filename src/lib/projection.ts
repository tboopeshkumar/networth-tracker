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
// - it starts from today's figure when given, not the last record, so whatever
//   has happened since that record (a drop in the AED rate, a big spend) counts.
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
  /** where the projection starts: today's figure, or else the latest record */
  from: { month: number; value: number; today: boolean };
  /** what the pace is drawn from */
  basis: { months: number; typical: number; slow: number; fast: number };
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

/**
 * The next `horizon` months at the recent pace, from records of month and net
 * worth (oldest first), counted on from `now` (today's date and figure) when
 * given, else from the latest record. Null until there are enough months to
 * judge a pace by.
 */
export function project(records: { month?: unknown; networth?: unknown }[], horizon = 12, now: { month: number; value: number } | null = null): Projection | null {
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
  const window = perMonth.slice(-WINDOW);
  if (window.length < MIN_MONTHS) return null;
  // the latest month weighs 1, three months before it ½, six before ¼ …
  const changes = window.map((v, i) => ({ v, w: 0.5 ** ((window.length - 1 - i) / HALF_LIFE) }));

  const typical = weightedQuantile(changes, 0.5);
  const slow = weightedQuantile(changes, 0.25);
  const fast = weightedQuantile(changes, 0.75);
  const today = !!now && isNum(now.month) && isNum(now.value) && now.month > pts.at(-1)!.month;
  const last = today ? { month: now!.month, networth: now!.value } : pts.at(-1)!;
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

  return { from: { month: last.month, value: last.networth, today }, basis: { months: changes.length, typical, slow, fast }, points, milestone };
}
