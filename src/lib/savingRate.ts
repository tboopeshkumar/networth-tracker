// How much of each month's income was saved, in AED as the income is. What's
// saved is the rise in invested capital: cash, deposits and what was paid for
// investments, so market moves are left out, and AED → INR moves too. From:
//   the records     Monthly Trend's Savings MoM in AED, where the sheet has one:
//                   one figure for the month, the same on every card;
//   the daily log   else, for months it covers in full: invested capital at the
//                   end of the month before and at the end of the month, UAE
//                   holdings at one AED → INR rate both times;
//   the records     else: the change between two of them, taken in AED.
// The month in progress shows once its snapshot is recorded: until then its
// spending has gone out and its salary may not have come in.
import { isNum, isoToSerial, n0, serialToIso, todaySerial } from './format';
import type { DaySnapshot } from './dailyLog';
import type { Model, TrendRow } from './model';

export interface SavingMonth {
  /** yyyy-mm */
  month: string;
  incomeAed: number | null;
  /** the month's rise in invested capital, in AED */
  savedAed: number | null;
  /** where savedAed came from */
  from: 'log' | 'records' | null;
}

const monthOf = (day: number) => serialToIso(day).slice(0, 7);

/** Total invested capital on a logged day, with UAE holdings at today's AED rate. */
function investedOn(model: Model, s: DaySnapshot, rateNow: number): number | null {
  const uae = new Set(model.rows.networth.filter((r) => r.location === 'UAE').map((r) => String(r.asset)));
  const rateThen = s.rates['AED → INR'];
  let total = 0;
  let any = false;
  for (const [asset, line] of Object.entries(s.lines)) {
    if (!isNum(line.invested)) continue;
    any = true;
    total += uae.has(asset) && isNum(rateThen) && rateThen > 0 && rateNow > 0 ? line.invested * (rateNow / rateThen) : line.invested;
  }
  return any ? total : null;
}

/**
 * Money put away each month, from the log: invested capital at the end of the
 * month before to the end of the month (today, for this one), with UAE holdings
 * at today's rate both times. Months the log covers in full, keyed yyyy-mm.
 */
export function putAwayByMonth(model: Model, today = todaySerial()): Map<string, number> {
  const rate = n0(model.cells.fxAedInr?.value);
  const thisMonth = monthOf(today);
  const putAway = new Map<string, number>();
  const log = model.daily.filter((s) => s.day < today);
  if (!log.length) return putAway;
  const nowInvested = model.totals.invested;
  const months = [...new Set([...log.map((s) => monthOf(s.day)), thisMonth])];
  for (const m of months) {
    const start = isoToSerial(`${m}-01`);
    const base = log.filter((s) => s.day < start).at(-1);
    if (!base) continue; // the log began during this month: no full month to compare
    const endSnap = log.filter((s) => monthOf(s.day) === m).at(-1);
    const end = m === thisMonth ? nowInvested : endSnap ? investedOn(model, endSnap, rate) : null;
    const from = investedOn(model, base, rate);
    if (isNum(end) && isNum(from)) putAway.set(m, end - from);
  }
  return putAway;
}

/** A record in AED: as the sheet keeps it, or its rupees at its own month's rate (at `rateNow` without one). */
export function recordAed(t: TrendRow, rateNow = 0): number | null {
  if (isNum(t.networthAed)) return t.networthAed;
  if (!isNum(t.networth)) return null;
  const rate = isNum(t.aedInr) && t.aedInr > 0 ? t.aedInr : rateNow;
  return rate > 0 ? t.networth / rate : null;
}

/** How far from a record's date the log may be and still stand for that day */
const LOG_NEAR = 3;

/** The record a snapshot dated `day` belongs to: the latest in the same month, if there is one. */
export const recordOfMonth = (model: Model, day: number) =>
  (model.rows.trend as TrendRow[]).filter((t) => isNum(t.month) && monthOf(t.month) === monthOf(day)).at(-1);

/**
 * What was saved, in AED, between the latest record of an earlier month than
 * `day` and one of `worthAed` today, with the exchange rate's part taken out: what's held in
 * India is worth more or fewer dirhams when the rate moves, saved or not. That
 * part is what the daily log had in India around the record's date, at the two
 * rates. `fx` is null when the log doesn't reach back to it, and the change is
 * then the whole of it. Null without an earlier record.
 */
export function savedSinceRecord(model: Model, worthAed: number, day = todaySerial()): { saved: number; fx: number | null; since: number } | null {
  const rateNow = n0(model.cells.fxAedInr?.value);
  const prev = (model.rows.trend as TrendRow[]).filter((t) => isNum(t.month) && monthOf(t.month) < monthOf(day) && recordAed(t) !== null).at(-1);
  if (!prev) return null;
  const since = prev.month as number;
  const change = worthAed - (recordAed(prev) as number);
  const gap = (s: DaySnapshot) => Math.abs(s.day - since);
  const then = model.daily.filter((s) => gap(s) <= LOG_NEAR && n0(s.rates['AED → INR']) > 0).sort((a, b) => gap(a) - gap(b))[0];
  if (!then || !(rateNow > 0)) return { saved: change, fx: null, since };
  const uae = new Set(model.rows.networth.filter((r) => r.location === 'UAE').map((r) => String(r.asset)));
  const india = Object.entries(then.lines).reduce((t, [asset, l]) => t + (uae.has(asset) ? 0 : n0(l.invested)), 0);
  const fx = india / rateNow - india / then.rates['AED → INR'];
  return { saved: change - fx, fx, since };
}

/** Each month's change in AED, keyed yyyy-mm (two records in one month add up): `given` by the sheet's Savings MoM, or else the difference between records. */
function recordsInAed(model: Model, rateNow: number): Map<string, { change: number; given: boolean }> {
  const out = new Map<string, { change: number; given: boolean }>();
  const trend = model.rows.trend.filter((t) => isNum(t.month)) as TrendRow[];
  trend.forEach((t, i) => {
    const a = recordAed(t, rateNow);
    const b = i ? recordAed(trend[i - 1], rateNow) : null;
    const change = isNum(t.savingsAed) ? t.savingsAed : isNum(a) && isNum(b) ? a - b : null;
    const m = monthOf(t.month as number);
    const before = out.get(m);
    if (change !== null) out.set(m, { change: change + (before?.change ?? 0), given: isNum(t.savingsAed) && (before?.given ?? true) });
  });
  return out;
}

/** What was saved in each month there's an exchange-rate-free figure for, in AED: the projection's pace. */
export function savedByMonth(model: Model, today = todaySerial()): Map<string, number> {
  const rate = n0(model.cells.fxAedInr?.value);
  const out = new Map<string, number>();
  if (rate > 0) for (const [m, v] of putAwayByMonth(model, today)) if (m !== monthOf(today)) out.set(m, v / rate);
  for (const [m, r] of recordsInAed(model, rate)) if (r.given) out.set(m, r.change);
  return out;
}

/** Finished months, and this one once it's recorded, newest first; null when the sheet has no income. */
export function savingByMonth(model: Model, today = todaySerial()): SavingMonth[] | null {
  if (!model.income.size) return null;
  const thisMonth = monthOf(today);
  const records = recordsInAed(model, n0(model.cells.fxAedInr?.value));
  const clean = savedByMonth(model, today);
  const keys = [...new Set([...records.keys(), ...clean.keys(), ...model.income.keys()])]
    .filter((m) => m < thisMonth || (m === thisMonth && records.has(m))).sort().reverse();
  return keys.map((month) => {
    const rec = records.get(month);
    const saved = clean.get(month) ?? rec?.change ?? null;
    return {
      month,
      incomeAed: model.income.get(month) ?? null,
      savedAed: saved,
      from: saved === null ? null : clean.has(month) && !rec?.given ? 'log' : 'records',
    };
  });
}
