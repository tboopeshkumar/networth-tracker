// "What changed since the last daily record". Pure parts use made-up data;
// the rest derives its expectations from the fixture at run time.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'vitest';

import { runChecks } from '../src/lib/checks';
import { DAILY_TAB, changesSince, isPending, lastDay, readDailyLog } from '../src/lib/dailyLog';
import { isoToSerial, n0, type Cell } from '../src/lib/format';
import { STATUS_TAB } from '../src/lib/feedStatus';
import { buildModel } from '../src/lib/model';
import type { Fixture } from '../src/lib/demoSheets';

const FIX = new URL('../demo/fixture.json', import.meta.url);
const withFixture = test.skipIf(!existsSync(FIX));
const fixture = (): Fixture => JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
const HEAD = ['Date', 'Line', 'Invested (INR)', 'Current (INR)'];

test('the log is read day by day, rates apart from lines', () => {
  const days = readDailyLog([
    HEAD,
    ['2026-03-02', 'Line A', 100, 130],
    ['2026-03-01', 'Line A', 100, 120],
    ['2026-03-01', 'Line B', '', 500],
    ['2026-03-01', 'Rate: AED → INR', '', 25.5],
    ['not a date', 'Line C', 1, 1],
    [isoToSerial('2026-03-03') + 0.5, 'Line A', 100, 140], // a cell reformatted as a date-time still reads
  ]);
  assert.deepEqual(days.map((d) => d.day), ['2026-03-01', '2026-03-02', '2026-03-03'].map(isoToSerial), 'oldest first');
  assert.deepEqual(days[0].lines, { 'Line A': { invested: 100, current: 120 }, 'Line B': { invested: null, current: 500 } });
  assert.deepEqual(days[0].rates, { 'AED → INR': 25.5 });
  assert.deepEqual(readDailyLog(undefined), []);
  assert.deepEqual(readDailyLog([['Something else']]), []);
});

/** The fixture as a sheet that keeps no log, whether or not the local copy has one. */
function noLog() {
  const f = fixture();
  delete f.values[DAILY_TAB];
  delete f.formulas[DAILY_TAB];
  return f;
}
const plainModel = () => buildModel(noLog().values, noLog().formulas);

/** The fixture with a Daily Log tab holding the given rows. */
function withLog(rows: Cell[][], adjust?: (f: Fixture) => void) {
  const f = fixture();
  adjust?.(f);
  f.values[DAILY_TAB] = [HEAD, ...rows];
  f.formulas[DAILY_TAB] = [HEAD, ...rows];
  return buildModel(f.values, f.formulas);
}

withFixture('without a log there is nothing to compare; with only today there is nothing yet', () => {
  const plain = plainModel();
  assert.deepEqual(plain.daily, []);
  assert.equal(changesSince(plain), null);

  const today = isoToSerial('2026-05-10');
  const m = withLog(plain.rows.networth.map((r) => ['2026-05-10', String(r.asset), r.invested, r.current]));
  assert.deepEqual(changesSince(m, today), { pending: today + 1 }, 'tomorrow there will be a day to compare with');
  // The same rows read the next day are yesterday's: nothing has moved
  const next = changesSince(m, today + 1);
  assert.ok(next && !isPending(next));
  assert.deepEqual([next.lines.length, Math.round(next.invested), Math.round(next.current), next.rates.length], [0, 0, 0, 0]);
});

withFixture('each moved line is reported, and the parts add up to the change in the totals', () => {
  const plain = plainModel();
  const [a, b, c, ...rest] = plain.rows.networth;
  const rate = n0(plain.cells.fxAedInr?.value);
  const day = '2026-05-09';
  const m = withLog([
    ['2026-05-01', String(a.asset), 1, 1], // an older day is not the one compared against
    [day, String(a.asset), a.invested, n0(a.current) - 1000], // worth 1,000 more today
    [day, String(b.asset), n0(b.invested) + 500, n0(b.current) + 500], // 500 taken out
    // c is missing from that day: a new line since
    ...rest.map((r) => [day, String(r.asset), r.invested, n0(r.current) + 0.4] as Cell[]), // under a rupee: not a change
    [day, 'A line that was removed', 700, 900],
    [day, 'Rate: AED → INR', '', rate - 0.05],
  ]);
  const ch = changesSince(m, isoToSerial('2026-05-10'));
  assert.ok(ch && !isPending(ch));
  assert.equal(ch.since, isoToSerial(day));

  const by = Object.fromEntries(ch.lines.map((x) => [x.asset, x]));
  // UAE lines whose rupee value held while the dirham rose: currency up, market down as much, so they're listed too
  const held = rest.filter((r) => r.location === 'UAE' && Math.abs(n0(r.current) / rate * 0.05) >= 1).map((r) => String(r.asset));
  assert.ok(held.length > 0, 'the fixture has UAE lines');
  for (const name of held) assert.ok(by[name].currency > 0 && Math.abs(by[name].currency + by[name].market) < 1, name);
  assert.deepEqual(Object.keys(by).sort(), [String(a.asset), String(b.asset), String(c.asset), 'A line that was removed', ...held].sort());
  assert.deepEqual([by[String(a.asset)].status, Math.round(by[String(a.asset)].invested), Math.round(by[String(a.asset)].current)], ['changed', 0, 1000]);
  assert.deepEqual([Math.round(by[String(b.asset)].invested), Math.round(by[String(b.asset)].current)], [-500, -500]);
  assert.deepEqual([by[String(c.asset)].status, by[String(c.asset)].current], ['new', n0(c.current)]);
  assert.deepEqual([by['A line that was removed'].status, by['A line that was removed'].row, by['A line that was removed'].current], ['gone', null, -900]);

  // Largest move first
  const sizes = ch.lines.map((x) => Math.max(Math.abs(x.current), Math.abs(x.invested)));
  assert.deepEqual(sizes, [...sizes].sort((x, y) => y - x));

  const sum = (f: 'invested' | 'current') => plain.rows.networth.reduce((t, r) => t + n0(r[f]), 0);
  assert.ok(Math.abs(ch.current - (sum('current') - (sum('current') - n0(c.current) - 1000 + 500 + rest.length * 0.4 + 900))) < 0.01, 'current');
  assert.ok(Math.abs(ch.invested - (sum('invested') - (sum('invested') - n0(c.invested) + 500 + 700))) < 0.01, 'invested');

  assert.equal(ch.rates.length, 1);
  assert.ok(Math.abs(ch.rates[0].to - ch.rates[0].from - 0.05) < 1e-9);
});

withFixture('a log that stopped recording is flagged', () => {
  const plain = plainModel();
  // A sheet whose script reports its runs gets the Feed Status check instead: take that tab away
  const m = withLog([['2020-01-01', String(plain.rows.networth[0].asset), 1, 1]], (f) => { delete f.values[STATUS_TAB]; delete f.formulas[STATUS_TAB]; });
  assert.ok(runChecks(m, fixture().values, true).some((c) => c.id === 'daily-log'));
  assert.ok(!runChecks(plain, noLog().values, true).some((c) => c.id === 'daily-log'), 'no log, no nag');
});

withFixture('a week, a month or a year back uses the last record on or before that day', () => {
  const plain = plainModel();
  const a = plain.rows.networth[0];
  const today = isoToSerial('2026-05-31');
  const row = (day: string, current: number) => [day, String(a.asset), a.invested, current] as Cell[];
  const m = withLog([
    row('2026-05-01', n0(a.current) - 300), // 30 days back
    row('2026-05-20', n0(a.current) - 200), // the night of the 24th was missed: a week back falls to this one
    row('2026-05-28', n0(a.current) - 100),
    row('2026-05-30', n0(a.current) - 10),
  ]);
  const moved = (back: number) => {
    const c = changesSince(m, today, back);
    assert.ok(c && !isPending(c), `${back} days`);
    return [c.since, Math.round(c.lines.find((x) => x.asset === String(a.asset))!.current)];
  };
  assert.deepEqual(moved(1), [isoToSerial('2026-05-30'), 10]);
  assert.deepEqual(moved(7), [isoToSerial('2026-05-20'), 200]);
  assert.deepEqual(moved(30), [isoToSerial('2026-05-01'), 300]);
  // The log is 30 days old: a year back isn't there yet, and says when it will be
  assert.deepEqual(changesSince(m, today, 365), { pending: isoToSerial('2026-05-01') + 365 });
  assert.equal(changesSince(plain, today, 7), null);
});

withFixture('each change is split into market, currency and money in, which add up to it', () => {
  const plain = plainModel();
  const rateNow = n0(plain.cells.fxAedInr?.value);
  const rateThen = rateNow / 1.04; // the dirham up 4% since then
  const k = rateThen / rateNow;
  const rows = plain.rows.networth;
  const uaeCash = rows.find((r) => r.location === 'UAE' && n0(r.invested) === n0(r.current) && n0(r.current) > 0)!;
  const uaeHeld = rows.find((r) => r.location === 'UAE' && n0(r.invested) !== n0(r.current))!;
  const india = rows.find((r) => r.location === 'India' && n0(r.invested) !== n0(r.current))!;
  const day = '2026-05-09';
  const log: Cell[][] = rows.map((r) => {
    // UAE cash: the same AED as now, less 10,000 AED put in since; invested moves with the rate
    if (r === uaeCash) { const aedThen = n0(r.current) / rateNow - 10000; return [day, String(r.asset), aedThen * rateThen, aedThen * rateThen]; }
    // A UAE holding with a fixed invested amount: the same AED value as now, nothing put in
    if (r === uaeHeld) return [day, String(r.asset), r.invested, n0(r.current) * k];
    // An Indian holding: nothing put in, prices up 5,000
    if (r === india) return [day, String(r.asset), r.invested, n0(r.current) - 5000];
    return [day, String(r.asset), r.invested, r.current];
  });
  const m = withLog([...log, [day, 'Rate: AED → INR', '', rateThen]]);
  const ch = changesSince(m, isoToSerial('2026-05-10'));
  assert.ok(ch && !isPending(ch));
  const line = (r: typeof rows[number]) => ch.lines.find((x) => x.asset === String(r.asset))!;
  const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 0.5, `${what}: ${a} vs ${b}`);

  const cash = line(uaeCash);
  near(cash.moneyIn, 10000 * rateNow, 'cash put in, at today\'s rate');
  near(cash.currency, (n0(uaeCash.current) / rateNow - 10000) * (rateNow - rateThen), 'cash: the rate move on what was there');
  near(cash.market, 0, 'cash has no market move');

  const held = line(uaeHeld);
  near(held.moneyIn, 0, 'nothing put in');
  near(held.market, 0, 'no price move in AED');
  near(held.currency, n0(uaeHeld.current) - n0(uaeHeld.current) * k, 'all of it is the rate');

  const ind = line(india);
  assert.deepEqual([Math.round(ind.market), Math.round(ind.currency), Math.round(ind.moneyIn)], [5000, 0, 0]);

  for (const x of ch.lines) near(x.market + x.currency + x.moneyIn, x.current, `${x.asset} adds up`);
  near(ch.market + ch.currency + ch.moneyIn, ch.current, 'the totals add up');
});

withFixture('overnight, with nothing moved since the last record, the last full day is there to show', () => {
  const plain = plainModel();
  const rows = plain.rows.networth;
  const rate = n0(plain.cells.fxAedInr?.value);
  const uae = rows.find((r) => r.location === 'UAE' && n0(r.current) > 0)!;
  const india = rows.find((r) => r.location === 'India' && n0(r.invested) !== n0(r.current))!;
  // Last night's record is the sheet as it is now; the night before, the Indian line was 3,000 lower and the dirham 1% weaker
  // (UAE lines worth the same in AED)
  const record = (day: string, r: typeof rows[number], before: boolean): Cell[] =>
    [day, String(r.asset), r.invested, before && r === india ? n0(r.current) - 3000 : before && r.location === 'UAE' ? n0(r.current) / 1.01 : r.current];
  const m = withLog([
    ...rows.map((r) => record('2026-05-08', r, true)), ['2026-05-08', 'Rate: AED → INR', '', rate / 1.01],
    ...rows.map((r) => record('2026-05-09', r, false)), ['2026-05-09', 'Rate: AED → INR', '', rate],
  ]);
  const today = isoToSerial('2026-05-10');

  const live = changesSince(m, today);
  assert.ok(live && !isPending(live));
  assert.equal(live.lines.length, 0, 'nothing has moved since last night');

  const day = lastDay(m, today);
  assert.ok(day);
  assert.deepEqual([day.since, day.until], [isoToSerial('2026-05-08'), isoToSerial('2026-05-09')]);
  const by = Object.fromEntries(day.lines.map((x) => [x.asset, x]));
  const uaeMoved = rows.filter((r) => r.location === 'UAE' && Math.abs(n0(r.current) - n0(r.current) / 1.01) >= 1).map((r) => String(r.asset));
  assert.ok(uaeMoved.includes(String(uae.asset)));
  assert.deepEqual(Object.keys(by).sort(), [String(india.asset), ...uaeMoved].sort());
  assert.equal(Math.round(by[String(india.asset)].market), 3000);
  assert.ok(Math.abs(by[String(uae.asset)].currency - (n0(uae.current) - n0(uae.current) / 1.01)) < 0.5, 'the rate move, from the records\' own rates');
  assert.ok(Math.abs(by[String(uae.asset)].market) < 0.5);
  assert.equal(by[String(india.asset)].row?._key, india._key, 'a line opens to its section as now');

  // Today's own record doesn't count, and one record alone has nothing to compare
  assert.equal(lastDay(withLog(rows.map((r) => record('2026-05-09', r, false))), today), null);
});
