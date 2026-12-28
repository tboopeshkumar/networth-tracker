// Saving against income. Made-up income and log; the fixture's other tabs.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'vitest';

import { DAILY_TAB } from '../src/lib/dailyLog';
import { isoToSerial, n0, type Cell } from '../src/lib/format';
import { INCOME_TAB, readIncome } from '../src/lib/income';
import { buildModel } from '../src/lib/model';
import { savingByMonth } from '../src/lib/savingRate';
import type { Fixture } from '../src/lib/demoSheets';
import { editorFor } from '../src/lib/editors';
import { savedByMonth, savedSinceRecord } from '../src/lib/savingRate';
import { DemoSheets } from '../src/lib/demoSheets';
import { execute, loadAll } from '../src/lib/writer';
import { runChecks } from '../src/lib/checks';
import { rupeeTrend } from './rupeeTrend';

const FIX = new URL('../demo/fixture.json', import.meta.url);
const withFixture = test.skipIf(!existsSync(FIX));

test('income is read by month: extra lines add to their month, a blank year carries on', () => {
  const income = readIncome([
    ['Monthly Income (AED)'], [],
    ['Year', 'Month / Note', 'Amount (AED)'],
    ['2026', 'Feb', 1000],
    ['', 'Mar', 1000],
    ['2026', 'Mar - Bonus', 500],
    ['', 'Joining Bonus', 200], // no month named: the month of the row above
    [2026, 'Apr', 1100],
    ['', 'Apr — Final Sett.', 50],
    ['', 'TOTAL (all periods)', 3850],
    ['2027', 'Jan', 999], // below the total: not part of the list
  ]);
  assert.deepEqual([...income], [['2026-02', 1000], ['2026-03', 1700], ['2026-04', 1150]]);
  assert.equal(readIncome(undefined).size, 0);
});

withFixture('each finished month: what was saved, in AED, from the log where it covers the month, else the records', () => {
  const f = rupeeTrend(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture);
  const set = (tab: string, rows: Cell[][]) => { f.values[tab] = rows; f.formulas[tab] = rows; };
  // records up to October only: nothing recorded yet for the month in progress
  const early = (r: Cell[]) => !(Number(r[0]) >= isoToSerial('2026-11-01')!);
  set('Monthly Trend', f.values['Monthly Trend'].filter(early));
  const m0 = buildModel(f.values, f.formulas);
  const rate = n0(m0.cells.fxAedInr?.value);
  set(INCOME_TAB, [['Year', 'Month / Note', 'Amount (AED)'], ['2026', 'Sep', 10000], ['', 'Oct', 10000], ['', 'Nov', 10000]]);
  // Put away: invested on 30 Sep and 31 Oct; UAE holdings are revalued at today's rate
  const india = m0.rows.networth.find((r) => r.location === 'India')!;
  const uae = m0.rows.networth.find((r) => r.location === 'UAE')!;
  set(DAILY_TAB, [
    ['Date', 'Line', 'Invested (INR)', 'Current (INR)'],
    ['2026-09-30', String(india.asset), 100000, 1], ['2026-09-30', String(uae.asset), 50 * rate, 1], ['2026-09-30', 'Rate: AED → INR', '', rate],
    // October: 20,000 more in India; the UAE holding unchanged in AED, though the rate rose 10%
    ['2026-10-31', String(india.asset), 120000, 1], ['2026-10-31', String(uae.asset), 50 * rate * 1.1, 1], ['2026-10-31', 'Rate: AED → INR', '', rate * 1.1],
  ]);
  const months = savingByMonth(buildModel(f.values, f.formulas), isoToSerial('2026-11-03'))!;
  const oct = months.find((m) => m.month === '2026-10')!;
  assert.equal(oct.from, 'log');
  assert.ok(Math.abs(oct.savedAed! - 20000 / rate) < 0.01, 'the rate rise is not counted as saving; in AED');
  assert.equal(oct.incomeAed, 10000);
  const sep = months.find((m) => m.month === '2026-09')!;
  assert.equal(sep.from, 'records', 'no day before September in the log: the records');
  assert.equal(months[0].month, '2026-10', 'newest first; this month (November) not shown');
  assert.ok(months.every((m) => m.month < '2026-11'));
});

withFixture('without an Income tab there is no card', () => {
  const f = JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
  delete f.values[INCOME_TAB];
  assert.equal(savingByMonth(buildModel(f.values, f.formulas)), null);
});

test('the Year | Month | Type | Description | Amount layout, with TOTAL in any column', () => {
  const head = ['Year', 'Month', 'Type', 'Description', 'Amount (AED)'];
  const rows: (string | number)[][] = [
    ['Monthly Income (AED)'],
    ['Income log — add new entries above the TOTAL row. Type: Salary / Bonus / Other'],
    [],
    head,
    [2026, 'Feb', 'Salary', '', 1000],
    [2026, 'Mar', 'Salary', '', 1000],
    [2026, 'Mar', 'Bonus', 'Annual bonus', 500],
    [2026, 'Apr', 'Other', 'Total settlement from old job', 50], // a month's own row, though it says total
  ];
  for (const [label, total] of [['TOTAL in Year', ['TOTAL', '', '', '', 2550]], ['TOTAL in Description', ['', '', '', 'TOTAL (all periods)', 2550]], ['TOTAL in Month', ['', 'TOTAL', '', '', 2550]]] as const) {
    const income = readIncome([...rows, [...total], [2027, 'Jan', 'Salary', '', 999]]);
    assert.deepEqual([...income], [['2026-02', 1000], ['2026-03', 1500], ['2026-04', 50]], label);
  }
});

withFixture('a new snapshot starts from invested capital, as the monthly records are', () => {
  const f = rupeeTrend(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture);
  const model = buildModel(f.values, f.formulas);
  const def = editorFor(model, f as never, { kind: 'add', id: 'trend' });
  assert.equal(def.fields.find((x) => x.name === 'networth')?.value, Math.round(model.totals.invested));
});

/** The demo's sheet with a made-up Monthly Trend kept in dirhams, its Savings MoM typed, and a made-up log */
function aedSheet(savings: Cell, logDay = '2026-11-27', typedRate = false) {
  const f = JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
  const m0 = buildModel(f.values, f.formulas);
  const rate = n0(m0.cells.fxAedInr?.value);
  const then = rate * 1.25;
  const [india, uae] = ['India', 'UAE'].map((l) => String(m0.rows.networth.find((r) => r.location === l)!.asset));
  const head = ['Month', 'Net Worth', 'Savings MoM', 'Note', 'AED/INR', 'Net Worth (INR)', 'Savings MoM (INR)'];
  const rec = (n: number, iso: string, worth: number, saved: Cell) => ({
    v: [isoToSerial(iso)!, worth, saved, '', then, worth * then, n0(saved) * then],
    f: [isoToSerial(iso)!, worth, saved, '', typedRate ? then : '=25', `=B${n}*E${n}`, `=IFERROR(C${n}*E${n},"")`],
  });
  const rows = [rec(2, '2026-10-27', 1000, ''), rec(3, '2026-11-27', 1500, savings)];
  f.values['Monthly Trend'] = [head, ...rows.map((r) => r.v)] as Cell[][];
  f.formulas['Monthly Trend'] = [head, ...rows.map((r) => r.f)] as Cell[][];
  const log: Cell[][] = [['Date', 'Line', 'Invested (INR)', 'Current (INR)'],
    [logDay, india, 400 * then, 1], [logDay, uae, 1100 * then, 1], [logDay, 'Rate: AED → INR', '', then]];
  f.values[DAILY_TAB] = log; f.formulas[DAILY_TAB] = log;
  f.values[INCOME_TAB] = f.formulas[INCOME_TAB] = [['Year', 'Month / Note', 'Amount (AED)'], ['2026', 'Nov', 1000]];
  return f;
}

withFixture('a snapshot fills in a typed Savings MoM (AED), without the exchange rate\'s part', () => {
  const f = aedSheet(480);
  const model = buildModel(f.values, f.formulas);
  // India's 400 is worth 500 at today's rate, 1.25 times stronger: 100 of the 700 is the rate, not saving
  const s = savedSinceRecord(model, 2200, isoToSerial('2026-12-27')!)!;
  assert.deepEqual([Math.round(s.saved), Math.round(s.fx!), s.since], [600, 100, isoToSerial('2026-11-27')]);

  const def = editorFor(model, f as never, { kind: 'add', id: 'trend' });
  assert.deepEqual(def.fields.map((x) => x.name), ['month', 'networthAed', 'note'], 'nothing more to type');
  const { plan, warn } = def.build({ month: '2026-12-27', networthAed: '2200', note: '' });
  assert.deepEqual(warn, []);
  assert.deepEqual((plan.ops[0] as { cells: Record<string, unknown> }).cells.savingsAed, { number: 600 });
  assert.ok(plan.changes.some((c) => c.where.startsWith('Savings MoM') && c.after.startsWith('600 since')));

  assert.equal('aedInr' in (plan.ops[0] as { cells: Record<string, unknown> }).cells, false, 'a rate formula is copied, not overwritten');

  // The rate typed on the row above: today's goes in, or the rupee columns would come to 0
  const t = aedSheet(480, '2026-11-27', true);
  const mt = buildModel(t.values, t.formulas);
  const typed = editorFor(mt, t as never, { kind: 'add', id: 'trend' }).build({ month: '2026-12-27', networthAed: '2200', note: '' });
  assert.deepEqual((typed.plan.ops[0] as { cells: Record<string, unknown> }).cells.aedInr, { number: mt.cells.fxAedInr!.value });

  // Nothing in the log near that record: the whole change, and it says so
  const g = aedSheet(480, '2026-12-05');
  const far = editorFor(buildModel(g.values, g.formulas), g as never, { kind: 'add', id: 'trend' }).build({ month: '2026-12-27', networthAed: '2200', note: '' });
  assert.deepEqual((far.plan.ops[0] as { cells: Record<string, unknown> }).cells.savingsAed, { number: 700 });
  assert.equal(far.warn.length, 1);
});

withFixture('Saving vs income takes the sheet\'s Savings MoM over the log, and this month once it is recorded', () => {
  const today = isoToSerial('2026-11-28')!;
  const given = aedSheet(480);
  const model = buildModel(given.values, given.formulas);
  assert.deepEqual(savingByMonth(model, today)![0], { month: '2026-11', incomeAed: 1000, savedAed: 480, from: 'records' });
  assert.equal(savedByMonth(model, today).get('2026-11'), 480);
  // left blank: the change between the two records, and not counted as a figure free of the exchange rate
  const blank = aedSheet('');
  const m2 = buildModel(blank.values, blank.formulas);
  assert.equal(savingByMonth(m2, today)![0].savedAed, 500);
  assert.equal(savedByMonth(m2, today).has('2026-11'), false);
});

withFixture('a second snapshot in a month updates that month\'s row, its saving still counted from the month before', async () => {
  const demo = new DemoSheets(aedSheet(480, '2026-11-27', true));
  const snap = async (month: string, networthAed: string, note = '') => {
    const { model, data } = await loadAll(demo);
    const r = editorFor(model, data, { kind: 'add', id: 'trend' }).build({ month, networthAed, note });
    await execute(demo, r.plan);
    return { ...r, trend: (await loadAll(demo)).model.rows.trend as unknown as Record<string, Cell>[] };
  };
  const first = await snap('2026-12-27', '2200', 'mine');
  assert.equal(first.trend.length, 3);
  assert.equal(first.trend[2].savingsAed, 600);

  const again = await snap('2026-12-28', '2150');
  assert.match(again.plan.title, /^Update the 27 Dec 2026/);
  assert.equal(again.trend.length, 3, 'no second row for December');
  const { month, networthAed, savingsAed, note } = again.trend[2];
  assert.deepEqual([month, networthAed, savingsAed, note], [isoToSerial('2026-12-28'), 2150, 550, 'mine'], 'since November, not since the 27th');
  assert.equal(again.trend[1].networthAed, 1500, 'November as it was');

  assert.equal((await snap('2027-01-27', '2300')).trend.length, 4, 'the next month gets its own row');
});

withFixture('a month already recorded twice: its two parts add up, and Worth a look says so', () => {
  const f = aedSheet(480);
  for (const g of [f.values, f.formulas]) g['Monthly Trend'].push([isoToSerial('2026-11-28')!, 1520, 20, '', 25, 1, 1]);
  const model = buildModel(f.values, f.formulas);
  assert.equal(savingByMonth(model, isoToSerial('2026-11-29')!)![0].savedAed, 500);
  assert.ok(runChecks(model, f.values, true).some((c) => c.title.startsWith("Nov '26 is recorded twice")));
  const once = aedSheet(480);
  assert.ok(!runChecks(buildModel(once.values, once.formulas), once.values, true).some((c) => c.id.startsWith('snapshot-twice')));
});
