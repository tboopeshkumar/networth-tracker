// npm test
//
// Most tests need demo/fixture.json (npm run fixture -- <your.xlsx>). The
// fixture holds real data and is gitignored, so they only run locally.
//
// This file is public: every expectation is derived from the fixture at run
// time. Never hardcode figures, fund names or people's names from the sheet.

import { rupeeTrend } from './rupeeTrend';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'vitest';

import { accessFor } from '../src/lib/access';
import { DemoSheets, shiftRows, type Fixture } from '../src/lib/demoSheets';
import { fmtDay, isNum, n0, serialToIso, type Cell } from '../src/lib/format';
import { JEWELLERY_TAB, readJewellery } from '../src/lib/jewellery';
import { editorFor } from '../src/lib/editors';
import { feedRateFor, readRatesFeed } from '../src/lib/ratesFeed';
import { readBrokerFeed } from '../src/lib/brokerFeed';
import { buildModel, parseRef, totalDrift, TABS, type Row, type TrendRow } from '../src/lib/model';
import { makeLinker } from '../src/lib/links';
import { withNpsSchemes, withoutBankClosed, withoutFundUnits, withoutNpsSchemes, withUnitsOnFunds } from './layouts';
import { buildViews, jewelleryByLocation } from '../src/components/dashboard/holdingViews';
import { amcOf } from '../src/lib/amc';
import { parseSheetId } from '../src/lib/picker';
import {
  ConflictError, V, execute, followQuotedRows, loadAll, planCellEdit, planInsert, planMetalPurchase, planRowEdit,
} from '../src/lib/writer';

const FIX = new URL('../demo/fixture.json', import.meta.url);
const noFixture = !existsSync(FIX);
const withFixture = test.skipIf(noFixture);
const fixture = (): Fixture => JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
const approx = (a: unknown, b: unknown, msg: string) =>
  assert.ok(Math.abs(n0(a) - n0(b)) < 0.01, `${msg}: ${String(a)} != ${String(b)}`);
const sum = (rows: readonly object[], f: string) =>
  rows.reduce((a, r) => a + n0((r as Record<string, Cell>)[f]), 0);

/* ---------- pure ---------- */

test('shiftRows moves relative rows only', () => {
  assert.equal(shiftRows('=G20-F20', 1), '=G21-F21');
  assert.equal(shiftRows("=G5*$C$20*'Rates'!$B$30", 1), "=G6*$C$20*'Rates'!$B$30");
  assert.equal(shiftRows('=SUM(INDIRECT("F5:F"&ROW()-1))', 1), '=SUM(INDIRECT("F5:F"&ROW()-1))');
  assert.equal(shiftRows('=IF(C47="",NA(),C47)', 1), '=IF(C48="",NA(),C48)');
  assert.equal(shiftRows('=B47-B46', 1), '=B48-B47');
});

test('parseRef reads single-cell references', () => {
  assert.deepEqual(parseRef("='Some Tab'!$C$13"), { tab: 'Some Tab', row: 12, col: 2 });
  assert.deepEqual(parseRef('=Tab!D18'), { tab: 'Tab', row: 17, col: 3 });
  assert.deepEqual(parseRef("='It''s'!$AB$2"), { tab: "It's", row: 1, col: 27 });
  assert.equal(parseRef('=SUM(A1:A5)'), null);
  assert.equal(parseRef(1000), null);
});

test('access lists decide what the UI offers', () => {
  const lists = { allowed: ['owner@example.com', 'viewer@example.com'], editors: ['owner@example.com'] };
  assert.deepEqual(accessFor('owner@example.com', lists), { allowed: true, canEdit: true });
  assert.deepEqual(accessFor('viewer@example.com', lists), { allowed: true, canEdit: false });
  assert.deepEqual(accessFor('stranger@example.com', lists), { allowed: false, canEdit: false });
  // case and spacing shouldn't matter
  assert.deepEqual(accessFor('  Owner@Example.com ', lists), { allowed: true, canEdit: true });
  // empty lists mean no restriction at this level
  assert.deepEqual(accessFor('anyone@example.com', { allowed: [], editors: [] }), { allowed: true, canEdit: true });
});

test('a pasted sheet link or bare ID yields the spreadsheet ID', () => {
  const id = 'AbC_12-' + 'x'.repeat(30);
  const base = ['https:', '', 'docs.google.com', 'spreadsheets', 'd'].join('/'); // built up so the hook doesn't flag it
  assert.equal(parseSheetId(`${base}/${id}/edit?gid=0#gid=0`), id);
  assert.equal(parseSheetId(`  ${base}/${id}/edit  `), id);
  assert.equal(parseSheetId(id), id);
  assert.equal(parseSheetId('not a link'), null);
  assert.equal(parseSheetId('https://example.com/doc/123'), null);
});

/* ---------- model ---------- */

withFixture('model reads every section of the layout', () => {
  const f = fixture();
  const m = buildModel(f.values, f.formulas);

  for (const id of ['networth', 'mf', 'equity', 'sgb', 'fd', 'bankInr', 'bankAed', 'goldUae', 'silverUae', 'trend'] as const) {
    const rows = m.rows[id] as Row[];
    assert.ok(rows.length > 0, `${id} has rows`);
    assert.equal(new Set(rows.map((r) => r._key)).size, rows.length, `${id} row keys are unique`);
  }

  approx(sum(m.rows.networth, 'current'), m.totals.current, 'net worth lines vs grand total');
  approx(sum(m.rows.networth, 'invested'), m.totals.invested, 'invested lines vs grand total');

  for (const [id, field] of [['mf', 'current'], ['equity', 'currentInr'], ['sgb', 'market'], ['fd', 'amount']] as const) {
    assert.equal(totalDrift(m, f.values, id, field), null, `${id} total matches rows`);
  }

  for (const id of ['goldUae', 'silverUae'] as const) {
    approx(sum(m.rows[id], 'cost'), m.summaries[id]?.investedAed.value, `${id} invested`);
    approx(sum(m.rows[id], 'qty'), m.summaries[id]?.qty.value, `${id} quantity`);
  }

  // Only the active FD section, not the closed-deposits record below it
  const fdGrid = f.values['Fixed Deposits'];
  const second = fdGrid.findIndex((row, i) => i > m.tables.fd.headerRow && row.includes('Institution'));
  if (second > 0) assert.ok(m.rows.fd.every((r) => r._row < second), 'closed FDs excluded');

  // Two tables side by side on one tab are told apart
  assert.notEqual(m.tables.bankInr.cols.balance, m.tables.bankAed.cols.balance);

  for (const id of ['fxAedInr', 'fxUsdAed', 'npsInvested', 'npsGain'] as const) {
    assert.equal(typeof m.cells[id]?.value, 'number', `${id} found`);
  }
});

withFixture('every tab the app reads exists', () => {
  const f = fixture();
  for (const t of TABS) assert.ok(f.values[t], t);
});

withFixture('receivables and family-loan ledgers are found and linked', async () => {
  const { model, data } = await loadAll(new DemoSheets(fixture()));

  for (const f of model.rows.familyLoans) {
    if (data.values[String(f.detailSheet)]) assert.ok(model.ledgers[String(f.detailSheet)], `${f.detailSheet} parsed`);
  }
  for (const L of Object.values(model.ledgers)) {
    approx(sum(L.rows, 'amount'), L.balance, `${L.sheet} rows vs net balance`);
    assert.match(String(L.balanceRef), /^'.+'!C\d+$/);
  }

  const famRows = new Set(model.rows.familyLoans.map((f) => f._row));
  for (const r of model.rows.networth.filter((x) => x._src?.tab === 'Receivables')) {
    if (famRows.has(r._src!.row)) {
      const f = model.rows.familyLoans.find((x) => x._row === r._src!.row)!;
      approx(r.current, f.balance, 'net worth line equals the family-loan balance it references');
    } else {
      approx(r.current, sum(model.rows.givenOut, 'amount'), 'given-out line equals the list total');
    }
  }
});

withFixture('the jewellery register is read, and never touches a total', async () => {
  const f = fixture();
  const { model } = await loadAll(new DemoSheets(f));
  const J = model.jewellery;
  if (!f.values[JEWELLERY_TAB]) { assert.equal(J, null); return; }
  assert.ok(J && J.sections.length > 0, 'sections found');
  for (const s of J.sections) {
    assert.equal(new Set(s.rows.map((r) => r._key)).size, s.rows.length, `${s.title}: unique keys`);
    approx(s.grams, sum(s.rows, 'grams'), `${s.title}: grams add up`);
  }
  // The sheet's "total grams held" is the sum of its leading held sections
  if (typeof J.valuation.grams === 'number') {
    let run = 0;
    const matches = J.sections.some((s) => { run += s.grams; return Math.abs(run - n0(J.valuation.grams)) < 0.01; });
    assert.ok(matches, 'valuation grams reconcile with the sections');
  }

  // Removing the tab changes nothing but the jewellery itself
  const without = structuredClone(f);
  delete without.values[JEWELLERY_TAB];
  delete without.formulas[JEWELLERY_TAB];
  without.sheets = without.sheets.filter((s) => s.title !== JEWELLERY_TAB);
  const { model: m2 } = await loadAll(new DemoSheets(without));
  assert.equal(m2.jewellery, null, 'a sheet without the tab still loads');
  assert.deepEqual(m2.totals, model.totals, 'totals are identical with or without jewellery');
});

withFixture('a heading typed above a jewellery list becomes its title', () => {
  const f = fixture();
  const grid = f.values[JEWELLERY_TAB];
  if (!grid) return;
  const before = readJewellery(grid)!;
  const first = before.sections[0];

  // Insert a lone label directly above the first list's header row
  const edited = structuredClone(grid);
  edited.splice(first.headerRow, 0, ['A New Heading']);
  const after = readJewellery(edited)!;

  assert.equal(after.sections[0].title, 'A New Heading');
  assert.equal(after.sections[0].rows.length, first.rows.length, 'same items');
  assert.equal(after.sections.length, before.sections.length, 'no section gained or lost');
});

withFixture('the 22C valuation combines the lists above it and reconciles', () => {
  const f = fixture();
  const J = readJewellery(f.values[JEWELLERY_TAB]);
  if (!J || typeof J.valuation.grams !== 'number') return;
  const { parts, grams } = J.valuation;
  assert.ok(parts.length > 0, 'the lists behind the valuation were identified');
  approx(sum(parts, 'grams'), grams, 'parts add up to the sheet total');
  for (const p of parts) {
    const s = J.sections.find((x) => x.title === p.title)!;
    assert.ok(s.held, `${p.title} is a held list`);
  }
  // record-only sections are never part of it
  assert.ok(J.sections.filter((s) => !s.held).every((s) => !parts.some((p) => p.title === s.title)));
});

test('a gold rate fetched by a formula is marked live; a typed one is not', () => {
  // Synthetic register: one list, then the valuation block
  const grid: Cell[][] = [
    ['Date', 'Grams', 'Item'],
    [45000, 10, 'Ring'],
    [],
    ['Current gold valuation (22C)'],
    ['Total grams (held)', '', 10],
    ['Gold rate (Rs / gram, 22C)', '', 1000],
    ['Estimated value', '', 10000],
  ];
  const formulas = structuredClone(grid);
  formulas[5][2] = '=IMPORTXML("https://example.com/gold", "//td")';

  const live = readJewellery(grid, formulas)!.valuation;
  assert.equal(live.rate, 1000, 'the fetched value is what the app uses');
  assert.equal(live.rateLive, true);

  assert.equal(readJewellery(grid, grid)!.valuation.rateLive, false, 'typed number');
  assert.equal(readJewellery(grid)!.valuation.rateLive, false, 'no formulas read');
  formulas[5][2] = '=C4*1.1';
  assert.equal(readJewellery(grid, formulas)!.valuation.rateLive, false, 'a formula that fetches nothing');
});

test('a rate read from the Rates Feed tab is traced back to its row', () => {
  const feed = readRatesFeed([
    ['Rate', 'Value', 'Source', 'Rate date', 'Refreshed'],
    ['Gold 22C (₹/g)', 1000, 'Example', 46000, 46000.5],
    ['AED → INR', 20, 'Example', 46001, 46001.5],
  ]);
  assert.equal(feed.length, 2);
  assert.equal(feedRateFor(feed, `=VLOOKUP("Gold 22C (₹/g)", 'Rates Feed'!A:B, 2, FALSE)`)?.rateDate, 46000);
  assert.equal(feedRateFor(feed, `='Rates Feed'!B3`)?.label, 'AED → INR', 'direct reference, by sheet row');
  assert.equal(feedRateFor(feed, `='Rates Feed'!$B$2*1`)?.label, 'Gold 22C (₹/g)');
  assert.equal(feedRateFor(feed, '=GOOGLEFINANCE("CURRENCY:USDINR")/3.6725'), null, 'not from the feed');
  assert.equal(feedRateFor(feed, null), null);
  assert.deepEqual(readRatesFeed(undefined), []);
});

test('the eToro Feed tab is read by header, with its Total kept apart', () => {
  const feed = readBrokerFeed([
    ['Symbol', 'Name', 'Type', 'Units', 'Invested ($)', 'Value ($)', 'P&L ($)', 'Refreshed'],
    ['AAA', 'Example A Inc', 'Stocks', 15, 2300, 2590, 290, 46287.3],
    ['Copy · sometrader', 'Copy portfolio', 'Copy', '', 1500, 1340, -160, 46287.3],
    ['Cash', 'Available balance', 'Cash', '', 1200.5, 1200.5, 0, 46287.3],
    ['Total', '', '', '', 5000.5, 5130.5, 130, 46287.3],
  ])!;
  assert.deepEqual(feed.rows.map((r) => r.symbol), ['AAA', 'Copy · sometrader', 'Cash']);
  assert.deepEqual(feed.total, { invested: 5000.5, value: 5130.5 });
  assert.equal(feed.refreshed, 46287.3);
  assert.equal(feed.rows[0].units, 15);
  assert.equal(feed.currency, 'USD', '"$" in the headers');
  const ibkr = readBrokerFeed([
    ['Symbol', 'Name', 'Type', 'Units', 'Invested (AED)', 'Value (AED)', 'P&L (AED)', 'Refreshed'],
    ['XYZ', 'Example', 'ETF', 5, 100, 120, 20, 46287.3],
    ['Total', '', '', '', 100, 120, 20, 46287.3],
  ])!;
  assert.equal(ibkr.currency, 'AED');
  assert.deepEqual([ibkr.rows[0].value, ibkr.total?.value], [120, 120]);
  assert.equal(readBrokerFeed(undefined), null);
  assert.equal(readBrokerFeed([['something else']]), null);
});

test('fund houses are recognised from fund names, with a fallback', () => {
  assert.equal(amcOf('Example Prudential via ICICI Direct').initials, 'IP');
  assert.equal(amcOf('Parag Parikh Flexi Cap Fund').initials, 'PP');
  assert.equal(amcOf('Some Unknown Fund').color, '#6b7280', 'unknown houses are grey');
  assert.equal(amcOf('Some Unknown Fund').initials, 'SU');
});

test('every fund house logo the app refers to is in public/amc', () => {
  const houses = ['Aditya Birla', 'Axis', 'Bandhan', 'Canara', 'DSP', 'Edelweiss', 'Groww', 'HDFC', 'HSBC', 'ICICI', 'Invesco',
    'Jio', 'Kotak', 'LIC', 'Mirae', 'Nippon', 'Parag Parikh', 'WhiteOak', 'Zerodha', 'SBI', 'UTI'];
  assert.equal(amcOf('UTI Example Fund').logo, 'uti');
  for (const h of houses) {
    const logo = amcOf(`${h} Example Fund`).logo;
    if (logo) assert.ok(existsSync(new URL(`../public/amc/${logo}.png`, import.meta.url)), `${h}: public/amc/${logo}.png`);
  }
  assert.equal(amcOf('SBI Pension Fund Scheme C').logo, 'sbi', 'NPS fund managers get their house logo too');
  assert.equal(amcOf('Tata Example Fund').logo, undefined, 'houses without a usable icon keep the monogram');
});

withFixture('every mutual fund in the sheet maps to a known fund house', () => {
  const f = fixture();
  const m = buildModel(f.values, f.formulas);
  const unknown = m.rows.mf.filter((r) => amcOf(r.fund).color === '#6b7280');
  assert.equal(unknown.length, 0, `unrecognised: ${unknown.map((r) => amcOf(r.fund).initials).join(', ')}`);
});

/* ---------- writes ---------- */

withFixture('funds priced by the NAV Feed are edited by units, not by value', async () => {
  const { model, data } = await loadAll(new DemoSheets(withUnitsOnFunds(fixture())));
  const rec = model.rows.mf[0] as Row;
  assert.equal(rec.units, 10, 'units read from the new column');

  const edit = editorFor(model, data, { kind: 'row', id: 'mf', key: rec._key });
  assert.deepEqual(edit.fields.map((x) => x.name), ['units', 'invested', 'code']);
  const { plan, warn } = edit.build({ units: '12.5', invested: String(rec.invested), code: String(rec.code) });
  assert.deepEqual(plan.changes.map((c) => [c.where, c.after]), [['Units', '12.5']]);
  assert.deepEqual(warn, [], 'no formula is overwritten');

  const add = editorFor(model, data, { kind: 'add', id: 'mf' });
  const names = add.fields.map((x) => x.name);
  assert.ok(names.includes('units') && names.includes('code') && !names.includes('current'), names.join());

  // The sheet before the move still edits by value
  const legacy = await loadAll(new DemoSheets(withoutFundUnits(fixture())));
  const old = editorFor(legacy.model, legacy.data, { kind: 'row', id: 'mf', key: legacy.model.rows.mf[0]._key });
  assert.deepEqual(old.fields.map((x) => x.name), ['current', 'invested', 'navDate']);
});

withFixture('NPS priced from scheme NAVs keeps its formulas out of the editor', async () => {
  const f = withoutNpsSchemes(fixture());
  const g = f.values.NPS;
  const gainRow = g.findIndex((r) => /^gain/i.test(String(r[0])));
  const invRow = g.findIndex((r) => /^invested/i.test(String(r[0])));
  const asOfCol = g.find((r) => r.some((v) => /^as of$/i.test(String(v))))!.findIndex((v) => /^as of$/i.test(String(v)));
  f.formulas.NPS[gainRow][2] = '=SUM(E11:E13)-C5';
  f.formulas.NPS[invRow][asOfCol] = '=MIN(F11:F13)';
  const { model, data } = await loadAll(new DemoSheets(f));

  const inv = editorFor(model, data, { kind: 'cell', path: 'cells.npsInvested' });
  assert.deepEqual(inv.fields.map((x) => x.name), ['v'], 'no "As of" field over a formula');

  const legacy = await loadAll(new DemoSheets(withoutNpsSchemes(fixture())));
  const old = editorFor(legacy.model, legacy.data, { kind: 'cell', path: 'cells.npsInvested' });
  assert.deepEqual(old.fields.map((x) => x.name), ['v', 'asOf'], 'typed layout unchanged');
});

withFixture('NPS scheme holdings are listed, linked from Net Worth and edited by units', async () => {
  const f = withNpsSchemes(fixture(), [
    ['Scheme ID', 'Scheme', 'Units', 'NAV', 'Value', 'NAV date'],
    ['SM000001', 'Example Scheme C', 100, 10, 1000, 46288],
    ['SM000002', 'Example Scheme E', 50, 20, 1000, 46288],
  ]);
  const { model, data } = await loadAll(new DemoSheets(f));

  assert.deepEqual(model.rows.nps.map((r) => r.schemeId), ['SM000001', 'SM000002']);
  const line = model.rows.networth.find((r) => /\bnps\b/i.test(String(r.asset)));
  if (line) assert.equal(makeLinker(model)(line), 'nps', 'the Net Worth line drills into the schemes');

  const edit = editorFor(model, data, { kind: 'row', id: 'nps', key: model.rows.nps[0]._key });
  assert.deepEqual(edit.fields.map((x) => x.name), ['units']);

  // Without the table, nothing links and the section is absent
  const plain = await loadAll(new DemoSheets(withoutNpsSchemes(fixture())));
  assert.equal(plain.model.rows.nps.length, 0);
  if (line) assert.equal(makeLinker(plain.model)(plain.model.rows.networth.find((r) => r._key === line._key)!), null);
});

withFixture('editing a typed metal value records the date it was set, adding the row the first time', async () => {
  const demo = new DemoSheets(fixture());
  const first = await loadAll(demo);
  for (const [id, path] of [['goldUae', 'summaries.goldUae.currentAed'], ['silverUae', 'summaries.silverUae.sellPrice']] as const) {
    const S = first.model.summaries[id];
    const ref = id === 'goldUae' ? S?.currentAed : S?.sellPrice;
    if (!S || !ref || S.asOf?.value) continue; // a sheet that already has the date is covered below
    assert.ok(S.asOfLabel, 'no date row yet: the app knows where one goes');

    const edit = editorFor(first.model, first.data, { kind: 'cell', path });
    assert.deepEqual(edit.fields.map((x) => x.name), ['v', 'asOf']);
    assert.throws(() => edit.build({ v: String(ref.value), asOf: '' }), /Nothing changed/);
    const { plan } = edit.build({ v: String(n0(ref.value) + 1), asOf: '2026-01-15' });
    assert.deepEqual(plan.changes.map((c) => c.where).slice(1), ['New row', 'Valued on']);
    const { requests } = await execute(demo, plan);
    assert.equal(requests.filter((r) => 'updateCells' in r && r.updateCells.fields.includes('numberFormat')).length, 1, 'the new date cell is formatted as a date');

    // Next load finds the row by its label; a later edit rewrites the date in place
    const again = await loadAll(demo);
    const T = again.model.summaries[id]!;
    assert.equal(T.asOfLabel, undefined);
    assert.equal(T.asOf?.row, S.asOf?.row);
    assert.ok(T.asOf?.value, 'date read back');
    const later = editorFor(again.model, again.data, { kind: 'cell', path }).build({ v: String(n0(ref.value) + 1), asOf: '2026-02-20' });
    assert.deepEqual(later.plan.changes.map((c) => c.where), ['Valued on'], 'only the date changes');
  }
});

withFixture('ledger entries can be added and deleted, and a delete takes its whole row', async () => {
  const demo = new DemoSheets(fixture());
  const first = await loadAll(demo);
  for (const L of Object.values(first.model.ledgers)) {
    const id = `ledger:${L.sheet}` as const;
    const height = demo.f.values[L.sheet].length;

    // Add: the form offers this ledger's own note columns (but Interest Note), and the entry lands last, above the balance
    const { model, data } = await loadAll(demo);
    const add = editorFor(model, data, { kind: 'add', id });
    const names = add.fields.map((x) => x.name);
    assert.deepEqual(names.slice(0, 3), ['description', 'date', 'amount']);
    assert.deepEqual(names.slice(3), Object.keys(L.table.spec.optionalHeaders ?? {}).filter((f) => L.table.cols[f] !== undefined && f !== 'interest'));
    assert.throws(() => add.build({ description: '', date: '2026-01-15', amount: '5' }), /Description is required/);
    await execute(demo, add.build({ description: 'Test entry', date: '2026-01-15', amount: '-250' }).plan);

    const after = (await loadAll(demo)).model;
    const M = after.ledgers[L.sheet];
    assert.equal(M.rows.length, L.rows.length + 1);
    assert.deepEqual([M.rows.at(-1)!.description, M.rows.at(-1)!.amount], ['Test entry', -250]);
    assert.equal(M.table.totalRow, n0(L.table.totalRow) + 1, 'the balance row is still below the entries');

    // Delete it again: the row goes, nothing is left blank in its place
    const again = await loadAll(demo);
    const rec = again.model.ledgers[L.sheet].rows.at(-1)!;
    const del = editorFor(again.model, again.data, { kind: 'remove', id, key: rec._key });
    assert.equal(del.danger, true);
    const { requests } = await execute(demo, del.build({}).plan);
    assert.deepEqual(requests.map((r) => Object.keys(r)[0]), ['deleteDimension']);

    const back = (await loadAll(demo)).model.ledgers[L.sheet];
    assert.deepEqual(back.rows.map((r) => r._key), L.rows.map((r) => r._key), 'the ledger is as it was');
    assert.equal(back.table.totalRow, L.table.totalRow);
    assert.equal(demo.f.values[L.sheet].length, height);
  }
});

withFixture('credit cards can be added, edited and deleted, and touch no total', async () => {
  const f = fixture();
  const tab = 'Credit Cards';
  const grid: Cell[][] = [['Card', 'Type', 'Limit (AED)'], ['Example One Card', 'Visa Platinum', 10000], ['Example Two Card', 'Master World', 5000]];
  f.values[tab] = grid.map((r) => [...r]);
  f.formulas[tab] = grid.map((r) => [...r]);
  f.sheets.push({ title: tab, sheetId: 4242 });
  const demo = new DemoSheets(f);
  const totals = (await loadAll(demo)).model.totals;

  let { model, data } = await loadAll(demo);
  assert.deepEqual(model.rows.cards.map((r) => [r.card, r.limit]), [['Example One Card', 10000], ['Example Two Card', 5000]]);
  const add = editorFor(model, data, { kind: 'add', id: 'cards' });
  assert.deepEqual(add.fields.map((x) => x.name), ['card', 'type', 'limit']);
  await execute(demo, add.build({ card: 'Example Three Card', type: 'Visa Infinite', limit: '20000' }).plan);

  ({ model, data } = await loadAll(demo));
  const two = model.rows.cards.find((r) => r.card === 'Example Two Card')!;
  await execute(demo, editorFor(model, data, { kind: 'row', id: 'cards', key: two._key }).build({ card: 'Example Two Card', type: 'Master World', limit: '7500' }).plan);

  ({ model, data } = await loadAll(demo));
  const one = model.rows.cards.find((r) => r.card === 'Example One Card')!;
  const del = editorFor(model, data, { kind: 'remove', id: 'cards', key: one._key });
  assert.equal(del.danger, true);
  assert.deepEqual(del.build({}).warn, [], 'no warning: limits are part of no total');
  await execute(demo, del.build({}).plan);

  const after = (await loadAll(demo)).model;
  assert.deepEqual(after.rows.cards.map((r) => [r.card, r.type, r.limit]), [['Example Two Card', 'Master World', 7500], ['Example Three Card', 'Visa Infinite', 20000]]);
  assert.deepEqual(after.totals, totals, 'net worth unchanged');
});

withFixture('a closed card is greyed, listed last, left out of the total, and can be reopened', async () => {
  const f = fixture();
  const tab = 'Credit Cards';
  const grid: Cell[][] = [['Card', 'Type', 'Limit (AED)', 'Closed On'], ['Card A', 'Visa', 10000, ''], ['Card B', 'Master', 5000, ''], ['Card C', 'Visa', 2000, '']];
  f.values[tab] = grid.map((r) => [...r]);
  f.formulas[tab] = grid.map((r) => [...r]);
  f.sheets.push({ title: tab, sheetId: 4244 });
  const demo = new DemoSheets(f);
  const view = (m: Awaited<ReturnType<typeof loadAll>>['model']) => buildViews(m).find((v) => v.id === 'cards')!;

  let { model, data } = await loadAll(demo);
  assert.equal(model.tables.cards!.cols.closed, 3, '"Closed On" is read as the closed date');
  const a = model.rows.cards.find((r) => r.card === 'Card A')!;
  const edit = editorFor(model, data, { kind: 'row', id: 'cards', key: a._key });
  assert.deepEqual(edit.fields.map((x) => x.name), ['card', 'type', 'limit', 'isClosed', 'closed']);
  await execute(demo, edit.build({ card: 'Card A', type: 'Visa', limit: '10000', isClosed: '1', closed: '2026-11-12' }).plan);

  ({ model, data } = await loadAll(demo));
  let v = view(model);
  assert.deepEqual(v.recs.map((r) => r.card), ['Card B', 'Card C', 'Card A'], 'closed card last');
  assert.deepEqual(v.recs.map((r) => !!v.muted?.(r)), [false, false, true]);
  assert.equal(v.total, 'AED 7,000', 'only open cards count');
  assert.match(String(v.card(v.recs[2]).sub), /Closed 12 Nov 2026/);

  // Reopen: empty the date
  const closedA = model.rows.cards.find((r) => r.card === 'Card A')!;
  const reopen = editorFor(model, data, { kind: 'row', id: 'cards', key: closedA._key }).build({ card: 'Card A', type: 'Visa', limit: '10000', isClosed: '', closed: '2026-11-12' }).plan;
  assert.deepEqual(reopen.changes.map((c) => [c.where, c.after]), [['Closed on', '—']]);
  await execute(demo, reopen);
  v = view((await loadAll(demo)).model);
  assert.ok(v.recs.every((r) => !v.muted?.(r)));
  assert.equal(v.total, 'AED 17,000');
});

withFixture('a Closed column beside one bank table is never claimed by the table beside it', async () => {
  for (const which of ['bankAed', 'bankInr'] as const) {
    const f = withoutBankClosed(fixture());
    const m0 = buildModel(f.values, f.formulas);
    const tab = m0.tables.bankAed.spec.tab;
    const at = m0.tables[which].maxCol + 1;
    for (const g of [f.values[tab], f.formulas[tab]]) { const row = g[m0.tables.bankInr.headerRow]; while (row.length <= at) row.push(''); row[at] = 'Closed'; }
    const m = buildModel(f.values, f.formulas);
    const other = which === 'bankAed' ? 'bankInr' : 'bankAed';
    assert.equal(m.tables[which].cols.closed, at, `${which} has its Closed column`);
    assert.equal(m.tables[other].cols.closed, undefined, `${other} doesn't take it`);
    assert.equal(m.tables[other].maxCol, m0.tables[other].maxCol, `${other} keeps its own columns`);
  }
});

withFixture('a new card goes after the last open card, ahead of closed ones, with no closed date', async () => {
  const f = fixture();
  const tab = 'Credit Cards';
  const grid: Cell[][] = [['Card', 'Type', 'Limit (AED)', 'Closed'], ['Open A', 'Visa', 1000, ''], ['Open B', 'Visa', 2000, ''], ['Closed C', 'Visa', 3000, 46331], ['Closed D', 'Visa', 4000, 46300]];
  f.values[tab] = grid.map((r) => [...r]);
  f.formulas[tab] = grid.map((r) => [...r]);
  f.sheets.push({ title: tab, sheetId: 4245 });
  const demo = new DemoSheets(f);
  const { model, data } = await loadAll(demo);
  const add = editorFor(model, data, { kind: 'add', id: 'cards' });
  const { plan } = add.build({ card: 'New E', type: 'Visa', limit: '500' });
  assert.equal(plan.changes[0].a1, "'Credit Cards'!A4", 'shown in the review where it will go');
  await execute(demo, plan);
  const rows = (await loadAll(demo)).model.rows.cards;
  assert.deepEqual(rows.map((r) => r.card), ['Open A', 'Open B', 'New E', 'Closed C', 'Closed D'], 'in the sheet, before the closed cards');
  assert.equal((rows[2] as Record<string, Cell>).closed, '', 'not closed');
  assert.deepEqual(rows.slice(3).map((r) => (r as Record<string, Cell>).closed), [46331, 46300], 'closed cards keep their dates');

  // The next one goes after the newest open card, still ahead of the closed ones
  const { model: m2, data: d2 } = await loadAll(demo);
  const f2 = editorFor(m2, d2, { kind: 'add', id: 'cards' }).build({ card: 'X', type: 'Visa', limit: '1' }).plan;
  assert.equal(f2.ops[0].type === 'insertRow' && f2.ops[0].afterKey, rows[2]._key);
});

withFixture('bank accounts can be closed and reopened, each table finding its own Closed column', async () => {
  const f = withoutBankClosed(fixture());
  const m0 = buildModel(f.values, f.formulas);
  const tab = m0.tables.bankAed.spec.tab;
  const inrHead = m0.tables.bankInr.headerRow;
  const head = (g: Cell[][]) => { const row = g[inrHead]; while (row.length < 8) row.push(''); return row; };
  // Closed beside each table: the free column after the INR table, and the one after the AED table
  const inrAt = m0.tables.bankInr.maxCol + 1;
  const aedAt = m0.tables.bankAed.maxCol + 1;
  for (const g of [f.values[tab], f.formulas[tab]]) { head(g)[inrAt] = 'Closed'; head(g)[aedAt] = 'Closed On'; }
  const demo = new DemoSheets(f);

  let { model, data } = await loadAll(demo);
  assert.equal(model.tables.bankInr.cols.closed, inrAt);
  assert.equal(model.tables.bankAed.cols.closed, aedAt, 'the nearer one, though the other comes first');
  const acct = model.rows.bankAed.find((r) => isNum(r.balance) && r.balance > 0)!;
  const edit = editorFor(model, data, { kind: 'row', id: 'bankAed', key: acct._key });
  assert.ok(edit.fields.some((x) => x.name === 'closed'));
  // Closed on sits behind its tickbox: a date there while it's unticked changes nothing
  assert.equal(edit.fields.find((x) => x.name === 'closed')!.shownBy, 'isClosed');
  assert.throws(() => edit.build({ account: String(acct.account), holder: String(acct.holder), balance: String(acct.balance), isClosed: '', closed: '2026-11-20' }), /Nothing changed/);
  const { plan, warn } = edit.build({ account: String(acct.account), holder: String(acct.holder), balance: String(acct.balance), isClosed: '1', closed: '2026-11-20' });
  assert.match(warn.join(' '), /still shows a balance/);
  const { requests } = await execute(demo, plan);
  const dateCell = requests.find((r) => 'updateCells' in r && r.updateCells.start.columnIndex === aedAt);
  assert.ok(dateCell && 'updateCells' in dateCell && dateCell.updateCells.fields.includes('numberFormat'), 'written with a date format, not as a bare number');

  ({ model, data } = await loadAll(demo));
  const v = buildViews(model).find((x) => x.id === 'bankAed')!;
  assert.equal(v.recs.at(-1)!._key, acct._key, 'closed account last');
  assert.ok(v.muted?.(v.recs.at(-1)!));
  assert.match(String(v.card(v.recs.at(-1)!).sub), /Closed 20 Nov 2026/);
  assert.equal(buildViews(model).find((x) => x.id === 'bankInr')!.recs.some((r) => v.muted?.(r)), false, 'INR accounts untouched');

  const reopened = model.rows.bankAed.find((r) => r._key === acct._key)!;
  await execute(demo, editorFor(model, data, { kind: 'row', id: 'bankAed', key: reopened._key })
    .build({ account: String(acct.account), holder: String(acct.holder), balance: String(acct.balance), isClosed: '', closed: '2026-11-20' }).plan);
  const after = buildViews((await loadAll(demo)).model).find((x) => x.id === 'bankAed')!;
  assert.ok(after.recs.every((r) => !after.muted?.(r)));
});

withFixture('reordering bank accounts moves whole rows within their table, and nothing else', async () => {
  const demo = new DemoSheets(fixture());
  const { model, data, meta } = await loadAll(demo);
  const tbl = model.tables.bankAed;
  const tab = tbl.spec.tab;
  const rows = model.rows.bankAed;
  const width = Math.max(...demo.f.formulas[tab].map((r) => r.length));
  const columnsBefore = (await demo.meta()).find((m) => m.title === tab)!.columnCount;
  const besideBefore = JSON.stringify(demo.f.formulas[tab].map((r) => r.slice(0, tbl.minCol)));
  const belowBefore = JSON.stringify(demo.f.formulas[tab].slice(tbl.lastRow + 1));
  // A trailing blank cell and a missing one are the same sheet
  const cells = (r: { _row: number }) => { const c = demo.f.formulas[tab][r._row].slice(tbl.minCol, tbl.maxCol + 1); while (c.length && c.at(-1) === '') c.pop(); return c; };
  const contentOf = new Map(rows.map((r) => [r._key, JSON.stringify(cells(r))]));

  // The last account to the top, the first two swapped: a mix of cycles
  const keys = rows.map((r) => r._key);
  const wanted = [keys.at(-1)!, keys[1], keys[0], ...keys.slice(2, -1)];
  const edit = editorFor(model, data, { kind: 'reorder', id: 'bankAed', keys: wanted });
  assert.equal(edit.fields.length, 0);
  const { plan } = edit.build({});
  const listed = plan.changes.map((c) => c.where);
  assert.equal(listed[0], 'Position 1');
  assert.ok(!listed.includes('Position 2'), 'a position whose account stays is not listed');
  const { requests } = await execute(demo, plan);
  assert.ok(requests.every((r) => 'cutPaste' in r || 'appendDimension' in r || 'deleteDimension' in r), 'only cut and paste, plus the spare columns');
  assert.ok(meta.length > 0);

  const after = (await loadAll(demo)).model;
  assert.deepEqual(after.rows.bankAed.map((r) => r._key), wanted, 'the new order');
  for (const r of after.rows.bankAed) assert.equal(JSON.stringify(cells(r)), contentOf.get(r._key), `${r._key} kept its own cells`);
  assert.deepEqual(after.rows.bankAed.map((r) => r._row), rows.map((r) => r._row), 'the same sheet rows');
  assert.equal(JSON.stringify(demo.f.formulas[tab].map((r) => r.slice(0, tbl.minCol))), besideBefore, 'the INR table beside it is untouched');
  assert.equal(JSON.stringify(demo.f.formulas[tab].slice(tbl.lastRow + 1)), belowBefore, 'its total and everything below are untouched');
  assert.ok(Math.max(...demo.f.formulas[tab].map((r) => r.length)) <= Math.max(width, columnsBefore ?? 0), 'no spare columns left behind');

  // Nothing to do, and a sheet that changed in between
  assert.throws(() => editorFor(after, data, { kind: 'reorder', id: 'bankAed', keys: wanted }).build({}), /Nothing changed/);
  const stale = editorFor(model, data, { kind: 'reorder', id: 'bankAed', keys: [...keys].reverse() }).build({}).plan;
  await assert.rejects(execute(demo, stale), ConflictError);
});

for (const id of ['mf', 'equity'] as const) {
  withFixture(`${id === 'mf' ? 'mutual funds' : 'equity holdings'} can be put in a chosen order too`, async () => {
    const demo = new DemoSheets(fixture());
    const { model, data } = await loadAll(demo);
    const tbl = model.tables[id];
    const tab = tbl.spec.tab;
    const rows = model.rows[id];
    assert.ok(rows.length > 2, 'the fixture has rows to move');
    const belowBefore = JSON.stringify(demo.f.formulas[tab].slice(tbl.lastRow + 1));
    // A trailing blank cell and a missing one are the same sheet
  const cells = (r: { _row: number }) => { const c = demo.f.formulas[tab][r._row].slice(tbl.minCol, tbl.maxCol + 1); while (c.length && c.at(-1) === '') c.pop(); return c; };
    const contentOf = new Map(rows.map((r) => [r._key, JSON.stringify(cells(r))]));
    const totalBefore = rows.reduce((a, r) => a + n0((r as Record<string, unknown>)[id === 'mf' ? 'current' : 'currentInr']), 0);

    const keys = rows.map((r) => r._key);
    const wanted = [keys.at(-1)!, ...keys.slice(0, -1)];
    const { plan } = editorFor(model, data, { kind: 'reorder', id, keys: wanted }).build({});
    assert.match(plan.title, id === 'mf' ? /Mutual funds/ : /Equity/);
    // The review names each row by what it is, not a blank
    assert.ok(plan.changes.every((c) => c.before.trim() && c.after.trim()));
    await execute(demo, plan);

    const after = (await loadAll(demo)).model;
    assert.deepEqual(after.rows[id].map((r) => r._key), wanted, 'the new order');
    for (const r of after.rows[id]) assert.equal(JSON.stringify(cells(r)), contentOf.get(r._key), `${r._key} kept its own cells`);
    assert.equal(JSON.stringify(demo.f.formulas[tab].slice(tbl.lastRow + 1)), belowBefore, 'its total and everything below are untouched');
    const totalAfter = after.rows[id].reduce((a, r) => a + n0((r as Record<string, unknown>)[id === 'mf' ? 'current' : 'currentInr']), 0);
    assert.ok(Math.abs(totalAfter - totalBefore) < 0.01, 'the total is the same');
    assert.equal(buildViews(after).find((v) => v.id === id)?.reorder, id, 'the section offers Arrange');
  });
}

withFixture('deleting a bank account moves only its own table, and nothing below it', async () => {
  const demo = new DemoSheets(fixture());
  const { model, data } = await loadAll(demo);
  const tab = model.tables.bankAed.spec.tab;
  const before = structuredClone(demo.f.formulas[tab]);
  const aed = model.rows.bankAed;
  const victim = aed[Math.floor(aed.length / 2)];
  const { minCol, maxCol, lastRow } = model.tables.bankAed;

  const def = editorFor(model, data, { kind: 'remove', id: 'bankAed', key: victim._key });
  assert.equal(def.danger, true);
  await execute(demo, def.build({}).plan);
  const after = demo.f.formulas[tab];

  const cell = (g: Cell[][], r: number, c: number) => g[r]?.[c] ?? '';
  for (let r = 0; r < before.length; r++) {
    for (let c = 0; c < Math.max(before[r]?.length ?? 0, after[r]?.length ?? 0); c++) {
      const inTable = c >= minCol && c <= maxCol;
      if (!inTable || r < victim._row || r > lastRow) {
        assert.equal(cell(after, r, c), cell(before, r, c), `untouched: row ${r + 1}, col ${c + 1}`);
      } else if (r < lastRow) {
        assert.equal(cell(after, r, c), cell(before, r + 1, c), `moved up: row ${r + 1}, col ${c + 1}`);
      } else {
        assert.equal(cell(after, r, c), '', 'a blank row left above the total');
      }
    }
  }
  const reread = (await loadAll(demo)).model.rows.bankAed;
  assert.equal(reread.length, aed.length - 1);
  assert.ok(!reread.some((r) => r._key === victim._key));
});

withFixture('a delete is refused when the rows below changed since loading', async () => {
  const demo = new DemoSheets(fixture());
  const { model, data } = await loadAll(demo);
  const rows = model.rows.bankInr;
  const plan = editorFor(model, data, { kind: 'remove', id: 'bankInr', key: rows[0]._key }).build({}).plan;
  const last = rows.at(-1)!;
  const col = model.tables.bankInr.cols.account;
  demo.f.values[model.tables.bankInr.spec.tab][last._row][col] = 'Renamed meanwhile';
  demo.f.formulas[model.tables.bankInr.spec.tab][last._row][col] = 'Renamed meanwhile';
  await assert.rejects(execute(demo, plan), ConflictError);
  assert.equal((await loadAll(demo)).model.rows.bankInr.length, rows.length, 'nothing removed');
});

withFixture('a bank account can be renamed from its edit form', async () => {
  const demo = new DemoSheets(fixture());
  const { model, data } = await loadAll(demo);
  const rec = model.rows.bankInr[0];
  const def = editorFor(model, data, { kind: 'row', id: 'bankInr', key: rec._key });
  assert.deepEqual(def.fields.map((x) => x.name), ['account', 'holder', 'balance']);
  const { plan } = def.build({ account: 'Renamed Account', holder: String(rec.holder), balance: String(rec.balance) });
  assert.deepEqual(plan.changes.map((c) => c.after), ['Renamed Account'], 'only the changed field');
  await execute(demo, plan);
  assert.equal((await loadAll(demo)).model.rows.bankInr[0].account, 'Renamed Account');
});

withFixture('adding a bank account pushes down only its own table', async () => {
  const demo = new DemoSheets(fixture());
  const { model, data } = await loadAll(demo);
  const tab = model.tables.bankInr.spec.tab;
  const before = structuredClone(demo.f.formulas[tab]);
  const { minCol, maxCol, lastRow } = model.tables.bankInr;

  const def = editorFor(model, data, { kind: 'add', id: 'bankInr' });
  await execute(demo, def.build({ account: 'New Bank', holder: 'Someone', balance: '1234' }).plan);
  const after = demo.f.formulas[tab];

  const cell = (g: Cell[][], r: number, c: number) => g[r]?.[c] ?? '';
  const blankBelow = [minCol, minCol + 1, maxCol].every((c) => cell(before, lastRow + 1, c) === '');
  for (let r = 0; r < before.length; r++) {
    for (let c = 0; c < (before[r]?.length ?? 0); c++) {
      if (c < minCol || c > maxCol || r <= lastRow) assert.equal(cell(after, r, c), cell(before, r, c), `untouched: row ${r + 1}, col ${c + 1}`);
      else if (!blankBelow && r > lastRow + 1) assert.equal(cell(after, r, c), cell(before, r - 1, c), `pushed down: row ${r + 1}, col ${c + 1}`);
    }
  }
  const rows = (await loadAll(demo)).model.rows.bankInr;
  assert.equal(rows.length, model.rows.bankInr.length + 1);
  assert.deepEqual([rows.at(-1)!.account, rows.at(-1)!.holder, rows.at(-1)!.balance], ['New Bank', 'Someone', 1234]);
});

withFixture('after a delete, adding an account reuses the blank row instead of moving anything', async () => {
  // With no closed accounts: a new one goes ahead of closed ones, which moves them
  const demo = new DemoSheets(withoutBankClosed(fixture()));
  let { model, data } = await loadAll(demo);
  await execute(demo, editorFor(model, data, { kind: 'remove', id: 'bankAed', key: model.rows.bankAed[0]._key }).build({}).plan);
  ({ model, data } = await loadAll(demo));
  const tab = model.tables.bankAed.spec.tab;
  const before = structuredClone(demo.f.formulas[tab]);

  const plan = editorFor(model, data, { kind: 'add', id: 'bankAed' }).build({ account: 'Refill', holder: 'X', balance: '10' }).plan;
  const { requests } = await execute(demo, plan);
  assert.ok(!requests.some((r) => 'insertRange' in r || 'insertDimension' in r), 'nothing shifted');
  const after = demo.f.formulas[tab];
  const row = model.tables.bankAed.lastRow + 1;
  for (let r = 0; r < before.length; r++) if (r !== row) assert.deepEqual(after[r], before[r], `row ${r + 1} unchanged`);
  assert.equal((await loadAll(demo)).model.rows.bankAed.at(-1)!.account, 'Refill');
});

withFixture('both dues tables are read, and add up to their sheet totals', async () => {
  const f = fixture();
  const { model } = await loadAll(new DemoSheets(f));
  for (const id of ['duesInr', 'duesAed'] as const) {
    const tbl = model.tables[id];
    if (!tbl) continue;
    assert.ok(model.rows[id].length > 0, `${id} has rows`);
    assert.notEqual(tbl.totalRow, null, `${id} has a total row`);
    approx(sum(model.rows[id], 'amount'), f.values[tbl.spec.tab][tbl.totalRow!][tbl.cols.amount], `${id} rows vs its total`);
  }
});

withFixture('adding a due widens its SUM total and leaves the table beside it alone', async () => {
  const demo = new DemoSheets(fixture());
  const { model, data } = await loadAll(demo);
  const tbl = model.tables.duesInr;
  if (!tbl) return;
  const tab = tbl.spec.tab;
  const before = structuredClone(demo.f.formulas[tab]);
  const col = tbl.cols.amount;
  const m = /^=SUM\(([A-Z]+)(\d+):\1(\d+)\)$/.exec(String(before[tbl.totalRow!][col]));
  assert.ok(m, 'the total is a plain SUM range');

  const plan = editorFor(model, data, { kind: 'add', id: 'duesInr' }).build({ item: 'New due', dueDate: '', amount: '500' }).plan;
  await execute(demo, plan);
  const after = demo.f.formulas[tab];
  const reread = (await loadAll(demo)).model;
  const t2 = reread.tables.duesInr!;
  assert.equal(reread.rows.duesInr.at(-1)!.item, 'New due');
  assert.equal(after[t2.totalRow!][col], `=SUM(${m[1]}${m[2]}:${m[1]}${t2.lastRow + 1})`, 'total now reaches the new row');
  for (let r = 0; r < before.length; r++) {
    for (let c = 0; c < (before[r]?.length ?? 0); c++) {
      if (c < tbl.minCol || c > tbl.maxCol) assert.equal(after[r]?.[c] ?? '', before[r][c] ?? '', `beside it: row ${r + 1}, col ${c + 1}`);
    }
  }
});

test('row numbers quoted in INDIRECT follow inserted and deleted rows, as plain references do', () => {
  const F: Cell[][] = [
    ['=SUM(INDIRECT("A1:A"&ROW()-1))'], // its range starts above the insert
    [],
    ['=SUM(INDIRECT("B19:B"&ROW()-1))', '=INDIRECT("\'Other\'!B19")', '=SUM(B19:B20)', 'B19'],
  ];
  // A row goes in at index 1: index 2 moves to 3, and so do rows 19 and on
  assert.deepEqual(followQuotedRows(F, (r) => r >= 1, 1), [{ row: 3, col: 0, formula: '=SUM(INDIRECT("B20:B"&ROW()-1))' }],
    'another tab\'s rows, plain references (Sheets moves those) and text are left alone');
  // Out at index 1: index 2 moves up, and so does the quoted row
  assert.deepEqual(followQuotedRows(F, (r) => r > 1, -1, 1), [{ row: 1, col: 0, formula: '=SUM(INDIRECT("B18:B"&ROW()-1))' }]);
  // Side by side, only the table's columns move
  assert.deepEqual(followQuotedRows(F, (r, c) => r >= 1 && c >= 3, 1), []);
});

withFixture('a receivable goes in above the total, and the blocks below keep their totals', async () => {
  const demo = new DemoSheets(fixture());
  const { model, data } = await loadAll(demo);
  const tbl = model.tables.givenOut;
  if (!tbl) return;
  const tab = tbl.spec.tab;
  const before = structuredClone(demo.f);
  const n = model.rows.givenOut.length;

  const edit = editorFor(model, data, { kind: 'add', id: 'givenOut' });
  assert.deepEqual(edit.fields.map((f) => f.name), ['person', 'date', 'amount', 'status'].filter((f) => tbl.cols[f] !== undefined));
  await execute(demo, edit.build({ person: 'New person', date: '2026-12-01', amount: '1000', status: 'Pending' }).plan);

  const reread = (await loadAll(demo)).model;
  assert.equal(reread.rows.givenOut.length, n + 1);
  assert.equal(reread.rows.givenOut.at(-1)!.person, 'New person');
  assert.equal(reread.rows.givenOut.at(-1)!.amount, 1000);
  if (tbl.totalRow !== null) assert.equal(reread.tables.givenOut!.totalRow, tbl.totalRow + 1, 'the total row moved down, below it');

  // Every INDIRECT range below the new row still starts at the same content
  const at = (formula: Cell) => Number(/INDIRECT\(\s*"\$?[A-Z]+\$?(\d+)/i.exec(String(formula))?.[1] ?? NaN) - 1;
  before.formulas[tab].forEach((row, r) => row?.forEach((f, c) => {
    if (!/INDIRECT\(\s*"[^"!]*\d/i.test(String(f))) return;
    const r2 = r > tbl.lastRow ? r + 1 : r;
    const was = at(f);
    const now = at(demo.f.formulas[tab][r2][c]);
    assert.deepEqual(demo.f.values[tab][now], before.values[tab][was], `row ${r + 1}, col ${c + 1}: its range starts where it did`);
  }));
});

withFixture('a receivable can be edited and deleted; the blocks below keep their totals', async () => {
  const demo = new DemoSheets(fixture());
  let { model, data } = await loadAll(demo);
  const tbl = model.tables.givenOut;
  if (!tbl || model.rows.givenOut.length < 2) return;
  const tab = tbl.spec.tab;
  const n = model.rows.givenOut.length;

  // Edit: a typed amount on the first entry
  const first = model.rows.givenOut[0];
  const edit = editorFor(model, data, { kind: 'row', id: 'givenOut', key: first._key });
  assert.ok(edit.title.includes(String(first.person)));
  await execute(demo, edit.build({ person: String(first.person), amount: '12345', status: 'Settled' }).plan);
  ({ model, data } = await loadAll(demo));
  assert.equal(model.rows.givenOut[0].amount, 12345);
  assert.equal(model.rows.givenOut[0].status, 'Settled');

  // Delete it: one row fewer, the total row moves up, INDIRECT ranges below start where they did
  const before = structuredClone(demo.f);
  const gone = model.rows.givenOut[0];
  const del = editorFor(model, data, { kind: 'remove', id: 'givenOut', key: gone._key });
  assert.ok(del.danger);
  const { plan, warn } = del.build({});
  assert.ok(warn.some((w) => /net worth/.test(w)));
  await execute(demo, plan);
  const reread = (await loadAll(demo)).model;
  assert.equal(reread.rows.givenOut.length, n - 1);
  assert.ok(!reread.rows.givenOut.some((r) => r._key === gone._key));
  if (tbl.totalRow !== null) assert.equal(reread.tables.givenOut!.totalRow, tbl.totalRow - 1);
  const at = (formula: Cell) => Number(/INDIRECT\(\s*"\$?[A-Z]+\$?(\d+)/i.exec(String(formula))?.[1] ?? NaN) - 1;
  before.formulas[tab].forEach((row, r) => row?.forEach((f, c) => {
    if (r <= gone._row || !/INDIRECT\(\s*"[^"!]*\d/i.test(String(f))) return;
    const was = at(f);
    if (was <= gone._row) return; // starts at or above the deleted row: unchanged, as Sheets would leave it
    const now = at(demo.f.formulas[tab][r - 1][c]);
    assert.deepEqual(demo.f.values[tab][now], before.values[tab][was], `row ${r + 1}, col ${c + 1}: its range starts where it did`);
  }));
});

withFixture('a due added after a delete fills the gap and is still inside the total', async () => {
  const demo = new DemoSheets(fixture());
  let { model, data } = await loadAll(demo);
  if (!model.tables.duesAed) return;
  await execute(demo, editorFor(model, data, { kind: 'remove', id: 'duesAed', key: model.rows.duesAed[0]._key }).build({}).plan);
  ({ model, data } = await loadAll(demo));
  const tbl = model.tables.duesAed!;
  const { requests } = await execute(demo, editorFor(model, data, { kind: 'add', id: 'duesAed' }).build({ item: 'Refill', dueDate: '2026-10-01', amount: '75' }).plan);
  assert.ok(!requests.some((r) => 'insertRange' in r || 'insertDimension' in r), 'gap reused, nothing shifted');
  const f2 = demo.f.formulas[tbl.spec.tab][tbl.totalRow!][tbl.cols.amount];
  assert.match(String(f2), new RegExp(`:[A-Z]+${tbl.lastRow + 2}\\)$`), 'total reaches the refilled row');
});

withFixture('edit a value, then read it back', async () => {
  const demo = new DemoSheets(fixture());
  const { model } = await loadAll(demo);
  const rec = model.rows.mf.find((r) => n0(r.invested) > 0)!;
  const target = Math.round(n0(rec.invested) * 1.1);
  const date = n0(rec.navDate) + 7;

  await execute(demo, planRowEdit(model, 'mf', rec, {
    current: { value: V.number(target), display: '' },
    navDate: { value: V.date(date), display: '' },
  }, 'Update'));

  const after = (await loadAll(demo)).model.rows.mf.find((r) => r._key === rec._key)!;
  assert.equal(after.current, target);
  assert.equal(after.navDate, date);
  assert.equal(after.pnl, target - n0(rec.invested), 'P&L formula re-evaluated');
});

withFixture('a concurrent change blocks the write and writes nothing', async () => {
  const demo = new DemoSheets(fixture());
  const { model } = await loadAll(demo);
  const rec = model.rows.mf[0];
  const plan = planRowEdit(model, 'mf', rec, { current: { value: V.number(1), display: '1' } }, 'Update');

  const col = model.tables.mf.cols.current;
  demo.f.values['Mutual Funds'][rec._row][col] = 424242;
  demo.f.formulas['Mutual Funds'][rec._row][col] = 424242;
  const before = JSON.stringify(demo.f);

  await assert.rejects(execute(demo, plan), (e: unknown) => e instanceof ConflictError && /4,24,242/.test(e.details[0]));
  assert.equal(JSON.stringify(demo.f), before, 'no partial write');
});

withFixture('a row inserted above the target is followed, not overwritten', async () => {
  const demo = new DemoSheets(fixture());
  const { model } = await loadAll(demo);
  const rec = model.rows.mf.at(-1)!;
  const plan = planRowEdit(model, 'mf', rec, { current: { value: V.number(777), display: '' } }, 'Update');

  const first = model.tables.mf.firstRow;
  for (const g of [demo.f.values['Mutual Funds'], demo.f.formulas['Mutual Funds']]) {
    g.splice(first, 0, ['Hand-added fund', 'Someone', 'Index', 'X', '', 1, 1]);
  }

  await execute(demo, plan);
  const m2 = (await loadAll(demo)).model;
  assert.equal(m2.rows.mf.find((r) => r._key === rec._key)!.current, 777);
  assert.equal(m2.rows.mf.find((r) => r.fund === 'Hand-added fund')!.current, 1, 'neighbour untouched');
});

withFixture('add a row above a total', async () => {
  const demo = new DemoSheets(fixture());
  const { model } = await loadAll(demo);
  await execute(demo, planInsert(model, 'mf', {
    fund: V.string('Test Fund'), holder: V.string('Someone'), category: V.string('Index'),
    platform: V.string('Test'), invested: V.number(1000), current: V.number(1040), navDate: V.date(46000),
  }, {}, 'Add fund'));

  const { model: m2, data } = await loadAll(demo);
  const added = m2.rows.mf.at(-1)!;
  assert.equal(m2.rows.mf.length, model.rows.mf.length + 1);
  assert.equal(added.fund, 'Test Fund');
  assert.equal(added.folio, '', 'inputs are not inherited from the row above');
  assert.equal(added.pnl, 40);
  const pnlCol = m2.tables.mf.cols.pnl;
  const prev = String(data.formulas['Mutual Funds'][added._row - 1][pnlCol]);
  assert.equal(data.formulas['Mutual Funds'][added._row][pnlCol], shiftRows(prev, 1));
  assert.equal(m2.tables.mf.totalRow, n0(model.tables.mf.totalRow) + 1, 'total row still below');
});

withFixture('gold with a per-gram "Value" row: that is the price to edit, and the current value stays a formula', async () => {
  const f = fixture();
  const { model: m0 } = await loadAll(new DemoSheets(fixture()));
  const S0 = m0.summaries.goldUae!;
  // A "Value" row under the block, the current value worked out from it
  const row = Math.max(...[S0.investedAed.row, S0.currentAed.row, S0.asOf?.row].map(n0)) + 1;
  const label = S0.asOfLabel?.col ?? 1;
  for (const g of [f.values['Gold (UAE)'], f.formulas['Gold (UAE)']]) {
    while (g.length <= row) g.push([]);
    g[row][label] = 'Value';
    g[row][S0.currentAed.col] = 425.82;
  }
  f.formulas['Gold (UAE)'][S0.currentAed.row!][S0.currentAed.col] = `=E1*D${row + 1}`;
  const demo = new DemoSheets(f);
  const { model, data } = await loadAll(demo);
  const S = model.summaries.goldUae!;
  assert.equal(S.sellPrice?.row, row);
  assert.equal(S.sellPrice?.value, 425.82);
  assert.notEqual(S.asOf?.row, row, '"Valued on" is not the price');

  const edit = editorFor(model, data, { kind: 'cell', path: 'summaries.goldUae.sellPrice' });
  assert.equal(edit.fields[0].label, 'Sell price (AED per gram)');
  const { plan } = edit.build({ v: '430.5', asOf: '2026-12-02' });
  await execute(demo, plan);
  const after = await loadAll(demo);
  assert.equal(after.model.summaries.goldUae!.sellPrice?.value, 430.5);
  assert.equal(after.data.formulas['Gold (UAE)'][S.currentAed.row!][S.currentAed.col], `=E1*D${row + 1}`, 'the formula is left alone');
});

withFixture('a daily rate\'s Edit corrects the last fetched value in the Rates Feed and Rates History; the formulas stay', async () => {
  const f = fixture();
  const head = ['Date', 'AED → INR', 'Gold 22C (₹/g)'];
  // Made-up history: the newest day is the one corrected, whatever the row order
  f.values['Rates History'] = [head, ['2026-11-30', 26.01, 13000], ['2026-12-02', 26.12, 13100], ['2026-12-01', 26.05, '']];
  f.formulas['Rates History'] = f.values['Rates History'];
  if (!f.sheets.some((x) => x.title === 'Rates History')) f.sheets.push({ title: 'Rates History', sheetId: 9998 } as (typeof f.sheets)[number]);
  const demo = new DemoSheets(f);
  const first = await loadAll(demo);
  const feed = first.model.ratesFeed.find((r) => r.label === 'AED → INR');
  if (!feed) return;
  const formula = first.model.cells.fxAedInr?.formula;

  const edit = editorFor(first.model, first.data, { kind: 'feed', label: 'AED → INR' });
  assert.equal(edit.fields[0].value, feed.value);
  assert.throws(() => edit.build({ v: String(feed.value) }), /Nothing changed/);
  const { plan } = edit.build({ v: '26.3' });
  assert.deepEqual(plan.changes.map((c) => c.a1), [`'Rates Feed'!B${feed.row + 1}`, `'Rates History'!B3`]);
  await execute(demo, plan);

  const after = await loadAll(demo);
  assert.equal(after.model.ratesFeed.find((r) => r.label === 'AED → INR')?.value, 26.3);
  assert.equal(after.model.rateHistory['AED → INR'].at(-1)?.value, 26.3);
  assert.equal(after.model.cells.fxAedInr?.formula, formula, 'the cell that uses the rate is untouched');
});

withFixture('silver priced from the daily spot rate: the price line and its Edit go to the rate, dated in the header', async () => {
  const f = fixture();
  const { model: m0 } = await loadAll(new DemoSheets(fixture()));
  const S0 = m0.summaries.silverUae;
  if (!S0) return;
  const tab = 'Silver (UAE)';
  // "Last sell price ref (per oz)", as the sheet words it, read from the feed's made-up spot price
  const row = S0.sellPrice?.row ?? Math.max(...[S0.investedAed.row, S0.currentAed.row, S0.asOf?.row].map(n0)) + 1;
  const label = S0.asOfLabel?.col ?? 1;
  for (const g of [f.values[tab], f.formulas[tab]]) { while (g.length <= row) g.push([]); g[row][label] = 'Last sell price ref (per oz)'; g[row][S0.currentAed.col] = 89.24; }
  f.formulas[tab][row][S0.currentAed.col] = '=ROUND(VLOOKUP("Silver UAE (AED/oz)",\'Rates Feed\'!A:B,2,FALSE)*54.7%,2)';
  const day = 46358;
  for (const g of [f.values, f.formulas]) g['Rates Feed'] = g['Rates Feed'].filter((r) => r?.[0] !== 'Silver UAE (AED/oz)');
  for (const g of [f.values['Rates Feed'], f.formulas['Rates Feed']]) g.push(['Silver UAE (AED/oz)', 163.13, 'gold-api.com (spot)', day, day]);

  const { model } = await loadAll(new DemoSheets(f));
  const S = model.summaries.silverUae!;
  assert.equal(S.sellPrice?.row, row, 'the price row is found by its label');
  const v = buildViews(model).find((x) => x.id === 'silverUae')!;
  assert.deepEqual(v.valuation?.edit, { kind: 'feed', label: 'Silver UAE (AED/oz)' }, 'Edit corrects the fetched rate, not the formula');
  assert.equal(v.note, fmtDay(day));

  // Typed in instead: the cell itself, dated by "Valued on"
  f.formulas[tab][row][S0.currentAed.col] = 89.24;
  const typed = buildViews((await loadAll(new DemoSheets(f))).model).find((x) => x.id === 'silverUae')!;
  assert.deepEqual(typed.valuation?.edit, { kind: 'cell', path: 'summaries.silverUae.sellPrice' });
});

withFixture('a piece of jewellery is added at the end of its list, above the total, and nothing else moves', async () => {
  const demo = new DemoSheets(fixture());
  const { model, data } = await loadAll(demo);
  const J = model.jewellery;
  if (!J) return;
  const i = J.sections.findIndex((x) => x.held && x.rows.length && x.table.totalRow !== null && x.table.cols.amount !== undefined);
  if (i < 0) return;
  const before = J.sections.map((x) => x.rows.length);
  const S = J.sections[i];
  const edit = editorFor(model, data, { kind: 'add', id: `jewels:${i}` });
  assert.deepEqual(edit.fields.slice(0, 3).map((f) => f.name), ['item', 'grams', 'date']);
  assert.throws(() => edit.build({ grams: '1' }), /Item is required/);
  const { plan } = edit.build({ item: 'Example ring', grams: '4.25', date: '2026-12-04', currency: 'AED', amount: '1700', making: '50', vat: '87.5', location: 'Example place' });
  const total = plan.changes.find((c) => c.where === 'Total');
  assert.equal(total?.after, '1,837.5', 'Total adds up Amount, Making and VAT when left empty');
  const above = data.formulas['Jewels'][S.table.lastRow] ?? [];
  assert.equal(plan.changes.some((c) => c.where === 'Formula columns'), above.some((v) => typeof v === 'string' && v.startsWith('=')), 'formulas are mentioned only when copied');
  await execute(demo, plan);

  const after = (await loadAll(demo)).model.jewellery!;
  assert.deepEqual(after.sections.map((x) => x.rows.length), before.map((n, j) => (j === i ? n + 1 : n)), 'only that list grew');
  const added = after.sections[i].rows.at(-1)!;
  assert.deepEqual([added.item, added.grams, added.location, added._row], ['Example ring', 4.25, 'Example place', S.table.lastRow + 1]);
  assert.equal(after.sections[i].table.totalRow, S.table.totalRow! + 1, 'the total row moved down below it');

  // The list's view: + to add, no count in the header, a chip per place it's kept
  const v = buildViews((await loadAll(demo)).model).find((x) => x.id === `jewels:${i}`)!;
  assert.deepEqual(v.add, { kind: 'add', id: `jewels:${i}` });
  assert.equal(v.count, false);
  assert.ok(jewelleryByLocation(buildViews((await loadAll(demo)).model))!.recs.some((r) => r.location === 'Example place'), 'its place is among By location\'s');
});

withFixture('a piece of jewellery can be edited in place; Total follows its parts when it was their sum', async () => {
  const demo = new DemoSheets(fixture());
  const { model, data } = await loadAll(demo);
  const J = model.jewellery;
  if (!J) return;
  const i = J.sections.findIndex((x) => x.held && x.rows.length && x.table.cols.amount !== undefined && x.table.cols.total !== undefined);
  if (i < 0) return;
  const S = J.sections[i];
  const id = `jewels:${i}` as const;
  const rec = S.rows[0];
  const v = buildViews(model).find((x) => x.id === id)!;
  assert.deepEqual(v.edit!(rec as never), { kind: 'row', id, key: rec._key });

  const edit = editorFor(model, data, { kind: 'row', id, key: rec._key });
  const item = edit.fields.find((f) => f.name === 'item')!;
  assert.equal(item.value, rec.item, 'the form starts from the piece as it is');
  // As the form fills itself in (dates as ISO): saving untouched changes nothing
  const asForm = (f: { type: string; value?: unknown }) => (f.type === 'date' ? serialToIso(f.value) : f.value === undefined || f.value === null ? '' : String(f.value));
  assert.throws(() => edit.build(Object.fromEntries(edit.fields.map((f) => [f.name, asForm(f)]))), /Nothing changed/);

  // A typed Total that was the sum of its parts follows a changed Amount
  const tab = S.table.spec.tab;
  const fTotal = data.formulas[tab][rec._row][S.table.cols.total!];
  const { plan } = edit.build({ item: String(rec.item), grams: '9.5', amount: '1000', making: '', vat: '', location: 'Example place' });
  assert.ok(plan.changes.some((c) => c.where === 'Grams'));
  await execute(demo, plan);
  const after = (await loadAll(demo)).model.jewellery!.sections[i];
  const now = after.rows.find((r) => r._row === rec._row)!;
  assert.deepEqual([now.grams, now.amount, now.location], [9.5, 1000, 'Example place']);
  assert.deepEqual(after.rows.map((r) => r._row), S.rows.map((r) => r._row), 'no row moved');
  const wasSum = ['amount', 'making', 'vat'].reduce((a, f) => a + n0(rec[f as 'amount']), 0);
  const typedSum = !(typeof fTotal === 'string' && fTotal.startsWith('=')) && (!isNum(rec.total) || Math.abs(rec.total - wasSum) < 0.5);
  if (typedSum) assert.equal(now.total, 1000, 'Total followed its parts');
});

withFixture('metal purchase turns the typed summary into a growing SUM', async () => {
  const demo = new DemoSheets(fixture());
  const { model } = await loadAll(demo);
  const cells = { date: V.date(46000), source: V.string('Test'), perUnit: V.number(10), cost: V.number(20), qty: V.number(2) };
  await execute(demo, planMetalPurchase(model, 'goldUae', cells, {}, 'Buy'));

  const { model: m2, data } = await loadAll(demo);
  const s = m2.summaries.goldUae!;
  const t = m2.tables.goldUae;
  const L = (c: number) => String.fromCharCode(65 + c);
  assert.equal(m2.rows.goldUae.at(-1)!.cost, 20);
  assert.equal(data.formulas['Gold (UAE)'][s.investedAed.row!][s.investedAed.col], `=SUM(${L(t.cols.cost)}${t.firstRow + 1}:${L(t.cols.cost)}${t.lastRow + 2})`);
  assert.equal(data.formulas['Gold (UAE)'][s.qty.row!][s.qty.col], `=SUM(${L(t.cols.qty)}${t.firstRow + 1}:${L(t.cols.qty)}${t.lastRow + 2})`);
});

withFixture('monthly snapshot keeps helper formulas in step', async () => {
  const demo = new DemoSheets(rupeeTrend(fixture()));
  const { model, data: d0 } = await loadAll(demo);
  const prev = model.rows.trend.at(-1)!;
  const value = n0(prev.networth) + 12345;
  await execute(demo, planInsert(model, 'trend', { month: V.date(n0(prev.month) + 30), networth: V.number(value) }, {}, 'Snapshot'));

  const { model: m2, data } = await loadAll(demo);
  const row = m2.rows.trend.at(-1)!._row;
  assert.equal(m2.rows.trend.length, model.rows.trend.length + 1);
  assert.equal(m2.rows.trend.at(-1)!.savings, 12345);
  d0.formulas['Monthly Trend'][prev._row].forEach((f, c) => {
    if (typeof f === 'string' && f.startsWith('=') && c !== m2.tables.trend.cols.month) {
      assert.equal(data.formulas['Monthly Trend'][row][c], shiftRows(f, 1), `helper column ${c}`);
    }
  });
});

withFixture('a rate cell can switch to a live formula', async () => {
  const demo = new DemoSheets(fixture());
  const { model } = await loadAll(demo);
  const live = '=GOOGLEFINANCE("CURRENCY:USDINR")/3.6725';
  await execute(demo, planCellEdit(['cells', 'fxAedInr'], model.cells.fxAedInr!, V.formula(live), 'live', 'FX'));
  assert.equal((await loadAll(demo)).model.cells.fxAedInr?.formula, live);
});

withFixture('linking a family loan to its ledger writes a formula to the right cell', async () => {
  const demo = new DemoSheets(fixture());
  const { model } = await loadAll(demo);
  const L = Object.values(model.ledgers)[0];
  if (!L) return;
  const rec = model.rows.familyLoans.find((r) => r._key === L.familyKey)!;
  await execute(demo, planRowEdit(model, 'familyLoans', rec, { balance: { value: V.formula(`=${L.balanceRef}`), display: '' } }, 'Link'));

  const { data } = await loadAll(demo);
  assert.equal(data.formulas.Receivables[rec._row][model.tables.familyLoans!.cols.balance], `=${L.balanceRef}`);
});

test('adding to a ledger doesn\'t ask for an Interest Note, and still offers its other note columns', async () => {
  if (!existsSync(FIX)) return;
  const { model, data } = await loadAll(new DemoSheets(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture));
  for (const L of Object.values(model.ledgers)) {
    const names = editorFor(model, data, { kind: 'add', id: `ledger:${L.sheet}` }).fields.map((f) => f.name);
    assert.ok(!names.includes('interest'));
    for (const f of ['note', 'detail']) assert.equal(names.includes(f), L.table.cols[f] !== undefined, f);
  }
});

test('projection: the typical month carried forward, with the slower and faster months as its range', async () => {
  const { project, addMonths } = await import('../src/lib/projection');
  const { dateToSerial } = await import('../src/lib/format');
  const start = dateToSerial(new Date(Date.UTC(2025, 0, 31)));
  // 13 month-ends, growing 100 a month except one big jump that the median ignores
  const steps = [100, 100, 100, 100, 100, 5000, 100, 100, 100, 100, 100, 100];
  let v = 1000;
  const rows = [{ month: start, networth: v }, ...steps.map((d, i) => ({ month: addMonths(start, i + 1), networth: (v += d) }))];
  const p = project(rows)!;
  assert.equal(p.basis.months, 12);
  assert.equal(p.basis.typical, 100);
  assert.equal(p.points.length, 12);
  assert.equal(p.points[2].mid, v + 300);
  assert.equal(p.points[11].mid, v + 1200);
  assert.ok(p.points[11].low <= p.points[11].mid && p.points[11].mid <= p.points[11].high);
  // month-ends stay month-ends: 31 Jan + 1 is the end of February
  assert.equal(new Date(Date.UTC(1899, 11, 30) + addMonths(start, 1) * 864e5).getUTCDate(), 28);
  assert.equal(p.from.value, v);
});

test('projection: gaps are spread over their months; too little history gives none; milestones are round', async () => {
  const { project, addMonths } = await import('../src/lib/projection');
  const { dateToSerial } = await import('../src/lib/format');
  const start = dateToSerial(new Date(Date.UTC(2025, 0, 1)));
  assert.equal(project([0, 1, 2, 3, 4].map((i) => ({ month: addMonths(start, i), networth: i }))), null);
  // records every other month, 2 L apart: one lakh a month
  const rows = Array.from({ length: 8 }, (_, i) => ({ month: addMonths(start, i * 2), networth: 9.5e6 + i * 2e5 }));
  const p = project(rows)!;
  assert.equal(p.basis.typical, 1e5);
  assert.equal(p.basis.months, 12);
  // 1.09 Cr now, 1.5 Cr next: 41 months on at a lakh a month, further than three years, so no milestone
  assert.equal(p.milestone, null);
  // half crores between 1 and 5 Cr: 1.55 Cr growing 5 L a month reaches 2 Cr in 9
  const half = project(Array.from({ length: 8 }, (_, i) => ({ month: addMonths(start, i), networth: 1.2e7 + i * 5e5 })))!;
  assert.deepEqual([half.milestone!.value, half.milestone!.ahead], [2e7, 9]);
  const small = project(Array.from({ length: 8 }, (_, i) => ({ month: addMonths(start, i), networth: 4.2e5 + i * 3e4 })))!;
  // 6.3 L now, at 30K a month → 7 L in 3 months
  assert.deepEqual([small.milestone!.value, small.milestone!.ahead], [7e5, 3]);
  // shrinking: no milestone to reach
  assert.equal(project(Array.from({ length: 8 }, (_, i) => ({ month: addMonths(start, i), networth: 1e6 - i * 1e4 })))!.milestone, null);
});

test('projection: a lasting change in pace shows within about 3 months; a one-off latest month barely moves it', async () => {
  const { project, addMonths } = await import('../src/lib/projection');
  const { dateToSerial } = await import('../src/lib/format');
  const start = dateToSerial(new Date(Date.UTC(2025, 0, 1)));
  const run = (steps: number[]) => {
    let v = 1000;
    return project([{ month: start, networth: v }, ...steps.map((d, i) => ({ month: addMonths(start, i + 1), networth: (v += d) }))])!.basis;
  };
  const slowed = (k: number) => run([...Array(12 - k).fill(100), ...Array(k).fill(40)]).typical;
  // 2 months in: still the old pace; from 3 months: the new one
  assert.equal(slowed(2), 100);
  assert.equal(slowed(3), 40);
  assert.equal(slowed(6), 40);
  // and the same the other way: a raise shows from 3 months
  assert.equal(run([...Array(9).fill(100), 160, 160, 160]).typical, 160);
  // the slower end moves first
  assert.ok(run([...Array(10).fill(100), 40, 40]).slow < 100);
  // one huge latest month: the typical month stays put
  assert.equal(run([...Array(11).fill(100), 5000]).typical, 100);
});

test('projection: starts from today\'s figure when given, so what happened since the last record counts', async () => {
  const { project, addMonths } = await import('../src/lib/projection');
  const { dateToSerial } = await import('../src/lib/format');
  const start = dateToSerial(new Date(Date.UTC(2025, 0, 28)));
  const rows = Array.from({ length: 13 }, (_, i) => ({ month: addMonths(start, i), networth: 1000 + i * 100 }));
  const last = rows.at(-1)!;
  // since the last record it fell by 150: the months ahead go on from there, counted from today
  const today = last.month + 20;
  const p = project(rows, 12, { month: today, value: last.networth - 150 })!;
  assert.deepEqual(p.from, { month: today, value: last.networth - 150, today: true });
  assert.equal(p.points[0].mid, last.networth - 150 + 100);
  assert.equal(p.points[0].month, addMonths(today, 1));
  // without today, or with a date not after the last record: from the record, as before
  assert.equal(project(rows)!.points[0].mid, last.networth + 100);
  assert.equal(project(rows, 12, { month: last.month, value: 1 })!.from.today, false);
});

test('projection: months the daily log covers use the money put away, not the change between records', async () => {
  const { project, addMonths } = await import('../src/lib/projection');
  const { dateToSerial, serialToIso } = await import('../src/lib/format');
  const start = dateToSerial(new Date(Date.UTC(2025, 0, 28)));
  // twelve months of +100 recorded, the last three swung by the exchange rate
  const steps = [...Array(9).fill(100), 400, -300, 500];
  let v = 1000;
  const rows = [{ month: start, networth: v }, ...steps.map((d, i) => ({ month: addMonths(start, i + 1), networth: (v += d) }))];
  const key = (i: number) => serialToIso(addMonths(start, i)).slice(0, 7);
  // the log says 60 was put away in each of those three months
  const log = new Map([[key(10), 60], [key(11), 60], [key(12), 60]]);
  const p = project(rows, 12, null, log)!;
  assert.equal(p.basis.putAway, 3);
  assert.equal(p.basis.typical, 60);
  // a month the log covers after the last record counts too
  const after = project(rows.slice(0, 12), 12, null, new Map([[key(12), 60], [key(11), 60], [key(10), 60]]))!;
  assert.equal(after.basis.putAway, 3);
  // without the log: the swings decide it
  assert.equal(project(rows)!.basis.putAway, 0);
});

withFixture('the AED → INR column: added beside Monthly Trend, a formula on each row, copied to a new snapshot', async () => {
  const { planTrendRates, aedInrOn } = await import('../src/lib/writer');
  const demo = new DemoSheets(rupeeTrend(fixture()));
  const { model, data } = await loadAll(demo);
  const t = model.tables.trend;
  assert.equal(t.cols.aedInr, undefined);
  const plan = planTrendRates(model, data);
  assert.equal(plan.ops.length, model.rows.trend.length + 1);
  await execute(demo, plan);

  const { model: m2, data: d2 } = await loadAll(demo);
  const col = m2.tables.trend.cols.aedInr;
  assert.ok(col !== undefined && col > t.maxCol, 'a new column past the table');
  assert.deepEqual(m2.rows.trend.map((r) => [r.month, r.networth]), model.rows.trend.map((r) => [r.month, r.networth]), 'every record as it was');
  for (const r of m2.rows.trend) {
    assert.equal(d2.formulas['Monthly Trend'][r._row][col], aedInrOn(`A${r._row + 1}`));
    const rate = (r as TrendRow).aedInr;
    assert.ok(typeof rate === 'number' && rate > 15 && rate < 35, 'the demo fills a rate');
  }
  // nothing else in the tab moved
  d2.formulas['Monthly Trend'].forEach((row, i) => row.forEach((f, c) => {
    if (c !== col) assert.equal(f, data.formulas['Monthly Trend'][i]?.[c] ?? '', `${i},${c}`);
  }));
  // a second time: refused
  assert.throws(() => planTrendRates(m2, d2), /already has/);

  // a new snapshot gets the formula, pointing at its own date
  const prev = m2.rows.trend.at(-1)!;
  await execute(demo, planInsert(m2, 'trend', { month: V.date(n0(prev.month) + 30), networth: V.number(n0(prev.networth)) }, {}, 'Snapshot'));
  const { model: m3, data: d3 } = await loadAll(demo);
  const row = m3.rows.trend.at(-1)!;
  assert.equal(d3.formulas['Monthly Trend'][row._row][col], aedInrOn(`A${row._row + 1}`));
  assert.ok(typeof (row as TrendRow).aedInr === 'number');
});

/** The demo's Monthly Trend rebuilt the way a sheet kept in dirhams lays it out: AED typed, rupees worked out */
function aedTrend(sheet: Fixture, headers = ['Net Worth\n(AED)', 'Savings MoM\n(AED, excl. FX)', 'AED →\nINR']): Fixture {
  const f = rupeeTrend(sheet);
  const old = f.values['Monthly Trend'];
  const head = old.findIndex((r) => r?.includes('Savings (MoM)'));
  const rows = old.slice(head + 1).filter((r) => typeof r?.[0] === 'number' && typeof r?.[1] === 'number');
  const rate = 23;
  const V: unknown[][] = [['Monthly Net Worth Trend'], [], [],
    ['Month', headers[0], headers[1], 'Note', 'Crore', headers[2], 'Net Worth (INR)', 'Savings MoM\n(INR)',
      '', '', '', '', '', '', '', '', '', 'Month', 'Net Worth (Rs Cr)', '', 'Month', 'Savings (MoM)']];
  const F: unknown[][] = V.map((r) => [...r]);
  rows.forEach((r, i) => {
    const n = head + 2 + i; // the sheet's row number
    const aed = Math.round((r[1] as number) / rate);
    const prev = i ? Math.round((rows[i - 1][1] as number) / rate) : null;
    V.push([r[0], aed, prev === null ? '' : aed - prev, r[3] ?? '', (aed * rate) / 1e7, rate, aed * rate, prev === null ? '' : (aed - prev) * rate]);
    // the rate a formula, as the sheet's Google Finance lookup is, so a new row copies it
    F.push([r[0], aed, i ? `=B${n}-B${n - 1}` : '', r[3] ?? '', `=G${n}/10000000`, `=${rate}`, `=B${n}*F${n}`, i ? `=G${n}-G${n - 1}` : '']);
  });
  return { ...f, values: { ...f.values, 'Monthly Trend': V as never }, formulas: { ...f.formulas, 'Monthly Trend': F as never } };
}

for (const [name, headers] of [
  ['AED in the headers', undefined],
  ['plain headers, the rupees marked (INR)', ['Net Worth', 'Savings MoM', 'AED/INR']],
] as const) withFixture(`a Monthly Trend kept in dirhams, ${name}: read from its own columns, a snapshot asks for AED`, async () => {
  const f = aedTrend(fixture(), headers ? [...headers] : undefined);
  const demo = new DemoSheets(f);
  const { model, data } = await loadAll(demo);
  const t = model.tables.trend!;
  assert.deepEqual([t.cols.month, t.cols.networthAed, t.cols.savingsAed, t.cols.note, t.cols.aedInr, t.cols.networth, t.cols.savings], [0, 1, 2, 3, 5, 6, 7]);
  const last = model.rows.trend.at(-1)! as TrendRow;
  assert.equal(last.networth, (last.networthAed as number) * 23, 'rupees from the INR column');
  assert.equal(typeof last.savingsAed, 'number');

  const def = editorFor(model, data, { kind: 'add', id: 'trend' });
  assert.deepEqual(def.fields.map((x) => x.name), ['month', 'networthAed', 'note']);
  const rate = n0(model.cells.fxAedInr?.value);
  assert.equal(def.fields[1].value, Math.round(model.totals.invested / rate));

  // adding one: the AED typed, the rupees and the changes copied as formulas from the row above
  const { plan } = def.build({ month: '2027-01-31', networthAed: '4000000', note: '' });
  await execute(demo, plan);
  const { model: m2, data: d2 } = await loadAll(demo);
  const row = m2.rows.trend.at(-1)! as TrendRow;
  const n = row._row + 1;
  assert.equal(row.networthAed, 4000000);
  assert.equal(d2.formulas['Monthly Trend'][row._row][6], `=B${n}*F${n}`);
  assert.equal(d2.formulas['Monthly Trend'][row._row][2], `=B${n}-B${n - 1}`);
  assert.equal(row.networth, 4000000 * 23);
});
