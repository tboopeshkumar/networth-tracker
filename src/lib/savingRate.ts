// How much of each month's income was saved, in AED as the income is. What's
// saved is the month's rise in invested capital: cash, deposits and what was
// paid for investments, so market moves are left out. Two sources:
//   the daily log   for months it covers in full: invested capital at the end of
//                   the month before and at the end of the month, holdings in the
//                   UAE at one AED → INR rate both times, so a rate move isn't
//                   counted. In AED at today's rate.
//   the records     before that: the Monthly Trend's month-on-month change in
//                   AED (its Savings MoM (AED) column, or each record in AED).
// The month in progress isn't shown: its salary usually comes in at the end.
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

/** Each record's month-on-month change in AED, keyed yyyy-mm. */
function recordsInAed(model: Model, rateNow: number): Map<string, number> {
  const out = new Map<string, number>();
  const trend = model.rows.trend.filter((t) => isNum(t.month)) as TrendRow[];
  const aedOf = (t: TrendRow) => (isNum(t.networthAed) ? t.networthAed
    : isNum(t.networth) && isNum(t.aedInr) && t.aedInr > 0 ? t.networth / t.aedInr
      : isNum(t.networth) && rateNow > 0 ? t.networth / rateNow : null);
  trend.forEach((t, i) => {
    const prev = trend[i - 1];
    const a = aedOf(t);
    const b = prev ? aedOf(prev) : null;
    const change = isNum(t.savingsAed) ? t.savingsAed : isNum(a) && isNum(b) ? a - b : null;
    if (change !== null) out.set(monthOf(t.month as number), change);
  });
  return out;
}

/** Finished months, newest first; null when the sheet has no income. */
export function savingByMonth(model: Model, today = todaySerial()): SavingMonth[] | null {
  if (!model.income.size) return null;
  const rate = n0(model.cells.fxAedInr?.value);
  const thisMonth = monthOf(today);
  const records = recordsInAed(model, rate);
  const log = putAwayByMonth(model, today);
  const keys = [...new Set([...records.keys(), ...log.keys(), ...model.income.keys()])]
    .filter((m) => m < thisMonth).sort().reverse();
  return keys.map((month) => {
    const put = log.get(month);
    const fromLog = isNum(put) && rate > 0;
    const rec = records.get(month);
    return {
      month,
      incomeAed: model.income.get(month) ?? null,
      savedAed: fromLog ? put / rate : rec ?? null,
      from: fromLog ? 'log' : isNum(rec) ? 'records' : null,
    };
  });
}
