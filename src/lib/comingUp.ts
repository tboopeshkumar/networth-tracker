// What falls due in the next few weeks, from dates already in the sheet:
// fixed deposits, gold bonds and Net Worth lines with a Maturity date (PPF, a
// policy) maturing, and dues to pay. Anything past its
// date is Worth a look's to flag, and so are keys about to expire.

import { isNum, n0, todaySerial } from './format';
import { makeLinker, type ViewId } from './links';
import type { Model } from './model';

/** How far ahead Coming up looks */
export const COMING_DAYS = 30;

export interface Upcoming {
  name: string;
  /** what happens on the date, and whose it is ('' when the sheet doesn't say) */
  what: string;
  holder: string;
  /** date serial, and whole days from today */
  date: number;
  days: number;
  amount: number | null;
  aed: boolean;
  /** the holdings section it's in, if it has one */
  view: ViewId | null;
}

const text = (v: unknown) => String(v ?? '').trim();

/** Soonest first; on the same day, in the order the sheet lists them. */
export function comingUp(model: Model, today = todaySerial()): Upcoming[] {
  const out: Upcoming[] = [];
  const add = (what: string, view: ViewId | null, name: unknown, holder: unknown, date: unknown, amount: unknown, aed = false) => {
    if (!isNum(date)) return;
    const day = Math.floor(date);
    const days = day - today;
    if (days < 0 || days > COMING_DAYS) return;
    out.push({ what, view, name: text(name) || '—', holder: text(holder), date: day, days, amount: isNum(amount) ? amount : null, aed });
  };
  const R = model.rows;
  // What the deposit pays out, or what went in when the sheet doesn't say
  for (const r of R.fd) add('Fixed deposit matures', 'fd', r.institution, r.holder, r.maturityDate, n0(r.maturityAmount) > 0 ? r.maturityAmount : r.amount);
  for (const r of R.sgb) add('Gold bond matures', 'sgb', r.holding, r.holder, r.maturity, r.market);
  // A line's own date on the Net Worth tab. Deposits and gold bonds are already in, row by row.
  const linkOf = makeLinker(model);
  for (const r of R.networth) {
    const view = linkOf(r);
    if (view !== 'fd' && view !== 'sgb') add('Matures', view, r.asset, r.holder, r.maturity, r.current);
  }
  for (const r of R.duesInr) if (n0(r.amount) > 0) add('Due', 'duesInr', r.item, '', r.dueDate, r.amount);
  for (const r of R.duesAed) if (n0(r.amount) > 0) add('Due', 'duesAed', r.item, '', r.dueDate, r.amount, true);
  return out.sort((a, b) => a.date - b.date);
}

/** "today", "tomorrow", "in 12 days" */
export const inDays = (n: number) => (n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`);
