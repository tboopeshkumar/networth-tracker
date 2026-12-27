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
// - a month whose saving is known on its own (the sheet's Savings MoM in AED, or
//   the daily log) uses that instead of the change between records: it leaves out
//   AED → INR and market moves, so the pace is what was saved, not what the rate did;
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
  /** what the pace is drawn from: `months` months, `putAway` of them from what was saved */
  basis: { months: number; putAway: number; typical: number; slow: number; fast: number };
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

/**
 * A round step for milestones at this size. In rupees: whole crores from 5 Cr,
 * half crores from 1 Cr, then 10 lakhs, then lakhs. In dirhams: a million from
 * 5M, half a million from 1M, then 100K, then 10K.
 */
function stepFor(v: number, unit: 'INR' | 'AED'): number {
  if (unit === 'AED') return v >= 5e6 ? 1e6 : v >= 1e6 ? 5e5 : v >= 1e5 ? 1e5 : 1e4;
  return v >= 5e7 ? 1e7 : v >= 1e7 ? 5e6 : v >= 1e6 ? 1e6 : 1e5;
}

const keyOf = (index: number) => `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, '0')}`;
const indexOf = (key: string) => { const [y, m] = key.split('-').map(Number); return y * 12 + m - 1; };

/**
 * The next `horizon` months at the recent pace, from records of month and net
 * worth (oldest first), counted on from `now` (today's date and figure) when
 * given, else from the latest record. `putAway` is what was saved in a month
 * (yyyy-mm), where that's known, used in place of those records. Null
 * until there are enough months to judge a pace by.
 */
export function project(
  records: { month?: unknown; networth?: unknown }[], horizon = 12,
  now: { month: number; value: number } | null = null, putAway: ReadonlyMap<string, number> = new Map(),
  unit: 'INR' | 'AED' = 'INR',
): Projection | null {
  const pts = records.filter((r): r is { month: number; networth: number } => isNum(r.month) && isNum(r.networth));
  if (!pts.length) return null;

  // Change in each month between consecutive records, a gap spread over its months
  const byMonth = new Map<number, number>();
  for (let i = 1; i < pts.length; i++) {
    const gap = monthIndex(pts[i].month) - monthIndex(pts[i - 1].month);
    if (gap <= 0) continue;
    const each = (pts[i].networth - pts[i - 1].networth) / gap;
    for (let k = 0; k < gap; k++) byMonth.set(monthIndex(pts[i].month) - k, each);
  }
  // What was saved, where that's known, in their place (and after the last record)
  for (const [key, v] of putAway) if (isNum(v)) byMonth.set(indexOf(key), v);
  const months = [...byMonth.keys()].sort((a, b) => a - b).slice(-WINDOW);
  if (months.length < MIN_MONTHS) return null;
  const latest = months.at(-1)!;
  // the latest month weighs 1, three months before it ½, six before ¼ …
  const changes = months.map((m) => ({ v: byMonth.get(m)!, w: 0.5 ** ((latest - m) / HALF_LIFE) }));
  const fromLog = months.filter((m) => putAway.has(keyOf(m))).length;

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
    const step = stepFor(last.networth, unit);
    const value = (Math.floor(last.networth / step) + 1) * step;
    const ahead = Math.ceil((value - last.networth) / typical);
    if (ahead <= 36) milestone = { value, ahead, month: addMonths(last.month, ahead) };
  }

  return { from: { month: last.month, value: last.networth, today }, basis: { months: changes.length, putAway: fromLog, typical, slow, fast }, points, milestone };
}
