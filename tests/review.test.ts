// The monthly review: the figures the app hands the sheet's script, and the
// AI Review tab it reads back. Made-up review text; the fixture's other tabs.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'vitest';

import { DemoSheets, type Fixture } from '../src/lib/demoSheets';
import { editorFor } from '../src/lib/editors';
import { isoToSerial } from '../src/lib/format';
import { REVIEW_TAB, lastFinishedMonth, readReviews } from '../src/lib/review';
import { reviewFacts } from '../src/lib/reviewFacts';
import { execute, loadAll } from '../src/lib/writer';

const FIX = new URL('../demo/fixture.json', import.meta.url);
const withFixture = test.skipIf(!existsSync(FIX));
const fixture = (): Fixture => JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
const HEAD = ['Month', 'Facts', 'Review', 'Written', 'Model'];

test('the tab is read newest first; no tab, no reviews; the last finished month rolls over the year', () => {
  assert.equal(readReviews(undefined), null);
  const r = readReviews([HEAD, ['2026-10', '{}', 'Oct note', 46300.5, 'm'], ['2026-11', '{}', '', '', '']])!;
  assert.deepEqual(r.map((x) => [x.month, x.review, x._row]), [['2026-11', '', 2], ['2026-10', 'Oct note', 1]]);
  assert.equal(r[1].written, 46300.5);
  assert.equal(lastFinishedMonth(isoToSerial('2027-01-05')), '2026-12');
  assert.equal(lastFinishedMonth(isoToSerial('2026-12-18')), '2026-11');
});

withFixture('asking for a review puts the month’s figures in the tab, and asking again clears the old one', async () => {
  const f = fixture();
  f.values[REVIEW_TAB] = [HEAD];
  f.formulas[REVIEW_TAB] = [HEAD];
  f.sheets.push({ ...f.sheets[0], title: REVIEW_TAB, sheetId: 999 });
  const demo = new DemoSheets(f);
  const { model, data } = await loadAll(demo);
  const month = lastFinishedMonth(isoToSerial('2026-12-10'));

  // The figures: the same as the cards, and nothing that isn't about the money
  const facts = reviewFacts(model, month, ['A feed is stale'], isoToSerial('2026-12-10'));
  assert.equal(facts.month, 'November 2026');
  assert.deepEqual(facts.flaggedInTheAppNow, ['A feed is stale']);
  assert.ok(facts.monthlyRecord, 'the monthly record for the month');

  const def = editorFor(model, data, { kind: 'review', month });
  await execute(demo, def.build({}).plan);
  let after = await loadAll(demo);
  let mine = after.model.reviews!.find((r) => r.month === month)!;
  assert.equal(mine.review, '');
  assert.equal(JSON.parse(mine.facts).month, 'November 2026');

  // The sheet's script writes it; asking again clears it for a fresh one, in the same row
  const sheet = demo.f;
  for (const g of [sheet.values[REVIEW_TAB], sheet.formulas[REVIEW_TAB]]) g[mine._row][2] = 'A note.';
  after = await loadAll(demo);
  assert.equal(after.model.reviews!.find((r) => r.month === month)!.review, 'A note.');
  await execute(demo, editorFor(after.model, after.data, { kind: 'review', month }).build({}).plan);
  after = await loadAll(demo);
  const rows = after.model.reviews!.filter((r) => r.month === month);
  assert.equal(rows.length, 1);
  mine = rows[0];
  assert.equal(mine.review, '');
});

withFixture('without the tab, asking says how to set it up', async () => {
  const { model, data } = await loadAll(new DemoSheets(fixture()));
  assert.equal(model.reviews, null);
  assert.throws(() => editorFor(model, data, { kind: 'review', month: '2026-11' }).build({}), /Set Claude key/);
});
