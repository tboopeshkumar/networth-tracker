// The month's figures for the monthly review, and the plan that asks for one.
// See review.ts for how the review gets written.

import { changesOverMonth } from './dailyLog';
import { isNum, n0, serialToIso, todaySerial } from './format';
import type { Model, TrendRow } from './model';
import { REVIEW_TAB, monthName, readReviews, reviewLayout } from './review';
import { savingByMonth } from './savingRate';
import type { SheetData } from './sheets';
import { V, type CellValue, type Plan, type SetOp } from './writer';

const r0 = (n: number) => Math.round(n);
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : null);

/**
 * The month's figures for Claude, from the same calculations as the cards:
 * saving against income in AED, the month's moves from the daily log, the
 * monthly record, and what Worth a look flags now. Amounts are whole AED or ₹.
 */
export function reviewFacts(model: Model, month: string, flagged: string[], today = todaySerial()): Record<string, unknown> {
  const rate = n0(model.cells.fxAedInr?.value);
  const facts: Record<string, unknown> = {
    month: monthName(month),
    currencies: 'AED is the owner’s earning currency. ₹ is Indian rupees. Holdings are split between the UAE and India.',
  };

  // Saving against income, finished months, newest first
  const months = savingByMonth(model, today) ?? [];
  const at = months.findIndex((m) => m.month === month);
  const it = months[at];
  if (it) {
    const before = months.slice(at + 1, at + 13).filter((m) => isNum(m.savedAed) && isNum(m.incomeAed) && m.incomeAed > 0);
    const avg = (k: 'savedAed' | 'incomeAed') => (before.length ? r0(before.reduce((a, m) => a + (m[k] as number), 0) / before.length) : null);
    facts.saving = {
      incomeAed: isNum(it.incomeAed) ? r0(it.incomeAed) : null,
      savedAed: isNum(it.savedAed) ? r0(it.savedAed) : null,
      savedPercentOfIncome: isNum(it.savedAed) && isNum(it.incomeAed) ? pct(it.savedAed, it.incomeAed) : null,
      howSavedIsMeasured: 'The month’s rise in invested capital (cash, deposits and what was paid for investments), so market and AED → INR moves are left out.'
        + (it.from === 'log' ? ' From the nightly log, with UAE holdings at one rate.' : ' From the monthly records.'),
      previousMonths: before.length ? { count: before.length, averageIncomeAed: avg('incomeAed'), averageSavedAed: avg('savedAed'), averageSavedPercent: pct(avg('savedAed') ?? 0, avg('incomeAed') ?? 0) } : null,
    };
  }

  // The monthly record, and the one before it
  const trend = (model.rows.trend as TrendRow[]).filter((t) => isNum(t.month) && isNum(t.networth));
  const i = trend.findIndex((t) => serialToIso(t.month as number).slice(0, 7) === month);
  if (i >= 0) {
    const aed = (t: TrendRow) => (isNum(t.networthAed) ? t.networthAed : isNum(t.aedInr) && t.aedInr > 0 ? (t.networth as number) / t.aedInr : null);
    const t = trend[i], p = trend[i - 1];
    const a = aed(t), b = p ? aed(p) : null;
    facts.monthlyRecord = {
      investedCapitalInr: r0(t.networth as number),
      investedCapitalAed: isNum(a) ? r0(a) : null,
      changeFromPreviousRecordInr: p ? r0((t.networth as number) - (p.networth as number)) : null,
      changeFromPreviousRecordAed: isNum(a) && isNum(b) ? r0(a - b) : null,
      note: String(t.note ?? '').trim() || null,
    };
  }

  // What moved over the month, line by line, from the nightly log (₹)
  const moves = changesOverMonth(model, month);
  if (moves) {
    facts.monthMovesInr = {
      explanation: 'Each line’s change in value over the month, split into new money in (or out), market moves and the AED → INR move. The three add up to the change.',
      totals: { valueChange: r0(moves.current), moneyIn: r0(moves.moneyIn), market: r0(moves.market), currency: r0(moves.currency) },
      aedInrRate: moves.rates[0] ? { from: +moves.rates[0].from.toFixed(4), to: +moves.rates[0].to.toFixed(4) } : null,
      biggestLines: moves.lines.slice(0, 8).map((l) => ({
        line: l.asset, heldIn: l.row?.location ?? null, status: l.status,
        valueChange: r0(l.current), moneyIn: r0(l.moneyIn), market: r0(l.market), currency: r0(l.currency),
      })),
    };
  }
  if (rate > 0) facts.aedInrToday = +rate.toFixed(4);
  facts.flaggedInTheAppNow = flagged;
  return facts;
}

/**
 * Asks for a month's review: its figures into the AI Review tab, and any
 * review already there cleared, so the sheet's script writes it afresh.
 */
export function planReview(data: SheetData, month: string, facts: Record<string, unknown>): Plan {
  const grid = data.values[REVIEW_TAB];
  const at = reviewLayout(grid);
  if (!at || !grid) throw new Error('The sheet has no AI Review tab yet. In the sheet, use Net Worth → Set Claude key, which adds it.');
  const { cols } = at;
  const json = JSON.stringify(facts);
  const existing = readReviews(grid)?.find((r) => r.month === month);
  const row = existing?._row ?? Math.max(at.head + 1, ...((readReviews(grid) ?? []).map((r) => r._row + 1)));
  const cell = (c: number) => grid[row]?.[c] ?? '';
  const set = (col: number, label: string, value: CellValue): SetOp =>
    ({ type: 'set', where: `${REVIEW_TAB} › ${label}`, target: { kind: 'grid', tab: REVIEW_TAB, row, col }, expect: cell(col), value });
  const ops: SetOp[] = [];
  if (!existing) ops.push(set(cols.month, 'Month', V.string(month)));
  ops.push(set(cols.facts, 'Facts', V.string(json)));
  if (existing?.review) ops.push(set(cols.review, 'Review', V.clear()));
  if (existing && cols.written >= 0 && cell(cols.written) !== '') ops.push(set(cols.written, 'Written', V.clear()));
  const title = `${existing?.review ? 'Write again' : 'Write'}: the review of ${monthName(month)}`;
  return {
    title,
    changes: [
      { where: `${REVIEW_TAB} › ${monthName(month)}`, a1: `'${REVIEW_TAB}'!A${row + 1}`, before: existing ? 'there' : '—', after: `the month’s figures (${(json.length / 1000).toFixed(1)}K characters), for the sheet’s script to send to Claude` },
      ...(existing?.review ? [{ where: 'The review there now', a1: `'${REVIEW_TAB}'!${String.fromCharCode(65 + cols.review)}${row + 1}`, before: `${existing.review.slice(0, 60)}…`, after: 'cleared, to be written again' }] : []),
    ],
    ops,
  };
}
