// The "Daily Log" tab, filled each night by apps-script/DailyLog.gs: one row
// per Net Worth line per day (Date, Line, Invested, Current), plus the day's
// AED → INR rate as a line named "Rate: AED → INR", and each broker's total
// invested as "Invested: eToro (USD)". Comparing what the sheet
// says now with the last day before today shows what moved, and why a total did.

import { isNum, isoToSerial, n0, serialToIso, todaySerial, type Cell } from './format';
import type { Grid, Model, NetWorthRow } from './model';

export const DAILY_TAB = 'Daily Log';
const RATE = /^rate:\s*/i;
const BROKER = /^invested:\s*(.+?)\s*(?:\(([^)]+)\))?$/i;

export interface DaySnapshot {
  /** date serial */
  day: number;
  lines: Record<string, { invested: number | null; current: number | null }>;
  rates: Record<string, number>;
  /** each broker feed's total invested that day, in its own currency */
  brokers: Record<string, { amount: number; currency: string }>;
}

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();
/** The log writes its dates as text (yyyy-mm-dd); a cell someone reformatted as a date still reads. */
const dayOf = (v: Cell | undefined): number | null =>
  (isNum(v) ? Math.floor(v) : /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '').trim()) ? isoToSerial(String(v).trim()) : null);

/** Every recorded day, oldest first. */
export function readDailyLog(grid: Grid | undefined): DaySnapshot[] {
  if (!grid?.length) return [];
  const head = grid.findIndex((r) => r?.some((v) => norm(v) === 'date') && r.some((v) => norm(v) === 'line'));
  if (head < 0) return [];
  const col = (re: RegExp) => grid[head].findIndex((v) => re.test(norm(v)));
  const [date, line, invested, current] = [col(/^date$/), col(/^line$/), col(/^invested/), col(/^current/)];
  if (current < 0) return [];

  const days = new Map<number, DaySnapshot>();
  for (const r of grid.slice(head + 1)) {
    const day = dayOf(r?.[date]);
    const name = String(r?.[line] ?? '').trim();
    if (day === null || !name) continue;
    let snap = days.get(day);
    if (!snap) days.set(day, snap = { day, lines: {}, rates: {}, brokers: {} });
    const cur = r[current];
    const inv = invested >= 0 ? r[invested] : undefined;
    const broker = BROKER.exec(name);
    if (RATE.test(name)) {
      if (isNum(cur)) snap.rates[name.replace(RATE, '')] = cur;
    } else if (broker) {
      if (isNum(inv)) snap.brokers[broker[1]] = { amount: inv, currency: (broker[2] ?? 'USD').toUpperCase() };
    } else {
      snap.lines[name] = { invested: isNum(inv) ? inv : null, current: isNum(cur) ? cur : null };
    }
  }
  return [...days.values()].sort((a, b) => a.day - b.day);
}

export interface LineChange {
  asset: string;
  /** the Net Worth line as it is now; null for one that has since been removed */
  row: NetWorthRow | null;
  /** new on the Net Worth tab since that day, or gone from it */
  status: 'changed' | 'new' | 'gone';
  invested: number;
  current: number;
  /** what the change in value is made of: these three add up to `current` */
  moneyIn: number;
  market: number;
  currency: number;
}

export interface Changes {
  /** the day being compared against */
  since: number;
  /** the record compared with it, when that isn't the sheet as it is now */
  until?: number;
  invested: number;
  current: number;
  moneyIn: number;
  market: number;
  currency: number;
  /** only the lines that moved, largest move first */
  lines: LineChange[];
  rates: { label: string; from: number; to: number }[];
}

/** Under a rupee is rounding, not a change. */
const moved = (n: number) => Math.abs(n) >= 1;

/**
 * Splits one line's change in value into three parts that add up to it:
 *   currency  what the AED → INR move alone did: the line's value then, in AED,
 *             at today's rate less at that day's (UAE lines only; USD is pegged to AED)
 *   money in  new money put in or taken out: the change in its invested amount,
 *             with UAE amounts compared in AED, so a rate move isn't counted as money in
 *   market    the rest: what prices did
 */
function split(was: { invested: number; current: number }, now: { invested: number; current: number }, uae: boolean, rateThen: number, rateNow: number) {
  const change = now.current - was.current;
  const fx = uae && rateThen > 0 && rateNow > 0;
  const currency = fx ? (was.current / rateThen) * (rateNow - rateThen) : 0;
  // An invested amount that didn't move at all is no new money, whatever the rate did (it may be a fixed cost)
  const moneyIn = !moved(now.invested - was.invested) ? 0
    : fx ? now.invested - was.invested * (rateNow / rateThen) : now.invested - was.invested;
  return { moneyIn, currency, market: change - currency - moneyIn };
}

/** The log doesn't reach that far back yet; `pending` is the day it will. */
export interface Pending { pending: number }
export const isPending = (c: Changes | Pending): c is Pending => 'pending' in c;

/**
 * What changed between the sheet as it is now and the record from `back` days
 * ago: the last one on or before that day, so a night the log missed falls
 * back to the one before. One day back is "since yesterday". `null` when the
 * sheet keeps no log.
 */
export function changesSince(model: Model, today = todaySerial(), back = 1): Changes | Pending | null {
  const log = model.daily;
  if (!log.length) return null;
  const base = log.filter((d) => d.day <= today - back).at(-1);
  if (!base) return { pending: log[0].day + back };
  const now = model.rows.networth.map((row) => ({ asset: String(row.asset), row, invested: n0(row.invested), current: n0(row.current) }));
  return compare(base, now, n0(model.cells.fxAedInr?.value));
}

/**
 * The last full day the log has: the last night's record against the one
 * before it. What "since yesterday" falls back to before the morning feeds
 * have moved anything. `null` without two records to compare.
 */
export function lastDay(model: Model, today = todaySerial()): Changes | null {
  const done = model.daily.filter((d) => d.day < today);
  const [base, latest] = done.slice(-2);
  if (!base || !latest) return null;
  // The lines as they are now say where each one is held, and where it opens to
  const rowOf = new Map(model.rows.networth.map((r) => [String(r.asset), r]));
  const now = Object.entries(latest.lines).map(([asset, l]) => ({ asset, row: rowOf.get(asset) ?? null, invested: n0(l.invested), current: n0(l.current) }));
  return { ...compare(base, now, n0(latest.rates['AED → INR'])), until: latest.day };
}

/**
 * What changed over a calendar month (yyyy-mm): the last record before it
 * began against the last one in it. `null` unless the log covers the month.
 */
export function changesOverMonth(model: Model, month: string): Changes | null {
  const start = isoToSerial(`${month}-01`);
  const base = model.daily.filter((d) => d.day < start).at(-1);
  const end = model.daily.filter((d) => serialMonth(d.day) === month).at(-1);
  if (!base || !end) return null;
  const rowOf = new Map(model.rows.networth.map((r) => [String(r.asset), r]));
  const now = Object.entries(end.lines).map(([asset, l]) => ({ asset, row: rowOf.get(asset) ?? null, invested: n0(l.invested), current: n0(l.current) }));
  return { ...compare(base, now, n0(end.rates['AED → INR'])), until: end.day };
}

const serialMonth = (day: number) => serialToIso(day).slice(0, 7);

/** The lines as they were on `base` against `now`, each change split into its parts. */
function compare(base: DaySnapshot, now: { asset: string; row: NetWorthRow | null; invested: number; current: number }[], rateNow: number): Changes {
  const rateThen = n0(base.rates['AED → INR']);
  const lines: LineChange[] = [];
  const seen = new Set<string>();
  for (const { asset, row, ...cur } of now) {
    seen.add(asset);
    const was = base.lines[asset];
    const then = { invested: n0(was?.invested), current: n0(was?.current) };
    // A line new since then: all of it is money put in, plus what it has made since
    const parts = was ? split(then, cur, row?.location === 'UAE', rateThen, rateNow)
      : { moneyIn: cur.invested, market: cur.current - cur.invested, currency: 0 };
    lines.push({ asset, row, status: was ? 'changed' : 'new', invested: cur.invested - then.invested, current: cur.current - then.current, ...parts });
  }
  for (const [asset, was] of Object.entries(base.lines)) {
    if (seen.has(asset)) continue;
    const then = { invested: n0(was.invested), current: n0(was.current) };
    lines.push({ asset, row: null, status: 'gone', invested: -then.invested, current: -then.current, moneyIn: -then.invested, market: -(then.current - then.invested), currency: 0 });
  }

  const rates: Changes['rates'] = [];
  if (rateNow > 0 && rateThen > 0 && Math.abs(rateNow - rateThen) > 1e-6) rates.push({ label: 'AED → INR', from: rateThen, to: rateNow });

  const total = (k: 'invested' | 'current' | 'moneyIn' | 'market' | 'currency') => lines.reduce((a, c) => a + c[k], 0);
  return {
    since: base.day,
    invested: total('invested'), current: total('current'),
    moneyIn: total('moneyIn'), market: total('market'), currency: total('currency'),
    // A line whose value held but whose parts moved (the rupee rose, prices fell as much) is still a story
    lines: lines.filter((c) => [c.current, c.invested, c.market, c.currency, c.moneyIn].some(moved))
      .sort((a, b) => Math.abs(b.current) - Math.abs(a.current) || Math.abs(b.currency) - Math.abs(a.currency)),
    rates,
  };
}
