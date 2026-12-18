// Rendering guarantees that don't need a browser.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'vitest';

import { PickScreen } from '../src/components/Screens';
import { MONEY, maskText } from '../src/hooks/usePrivacy';
import { ToastCard } from '../src/components/Toast';
import { Holdings } from '../src/components/dashboard/Holdings';
import { Positions } from '../src/components/dashboard/Positions';
import { RatesInputs } from '../src/components/dashboard/RatesInputs';
import { buildViews, holdersIn, jewelleryByLocation, rowsFor } from '../src/components/dashboard/holdingViews';
import { Summary } from '../src/components/dashboard/Summary';
import { GoldValuation } from '../src/components/dashboard/GoldValuation';
import { JEWELLERY_TAB, readJewellery } from '../src/lib/jewellery';
import { DemoSheets, type Fixture } from '../src/lib/demoSheets';
import { isoToSerial, moneyTick, n0, num, pct } from '../src/lib/format';
import { inRange, rangesFor } from '../src/components/charts/range';
import { axisTicks } from '../src/components/charts/PriceChart';
import { sheetUrl } from '../src/lib/sheets';
import { makeLinker } from '../src/lib/links';
import { loadAll } from '../src/lib/writer';
import { withNpsSchemes, withoutNpsSchemes } from './layouts';

const FIX = new URL('../demo/fixture.json', import.meta.url);

test('the sheet chooser offers a paste-a-link path for iPhone', () => {
  const html = renderToStaticMarkup(<PickScreen onPick={() => {}} onLink={() => {}} />);
  assert.ok(html.includes('Choose from Google Drive'));
  assert.ok(html.includes('On iPhone or iPad?'));
  assert.ok(/<input[^>]*type="url"/.test(html), 'a link field');
});

test('sheet text is escaped, never interpreted as markup', async () => {
  if (!existsSync(FIX)) return;
  const fixture = JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
  const evil = '<img src=x onerror=alert(1)>';

  // Plant hostile text in the first Net Worth line's name
  const { model: m0 } = await loadAll(new DemoSheets(fixture));
  const line = m0.rows.networth[0];
  fixture.values['Net Worth'][line._row][m0.tables.networth.cols.asset] = evil;

  const { model } = await loadAll(new DemoSheets(fixture));
  const html = renderToStaticMarkup(<Positions model={model} linkOf={makeLinker(model)} onDrill={() => {}} />);

  assert.ok(!html.includes('<img'), 'no element was injected');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'), 'the text is shown literally');
});

test('summary renders without a sheet-specific layout', async () => {
  if (!existsSync(FIX)) return;
  const { model } = await loadAll(new DemoSheets(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture));
  const html = renderToStaticMarkup(<Summary model={model} />);
  for (const label of ['Invested capital', 'now worth', 'Unrealised', 'Liquid cash', 'Equity exposure', 'Held in UAE']) {
    assert.ok(html.includes(label), label);
  }
});

test('an open ledger offers add in its bar, not inside the header, and delete on every entry, to editors only', async () => {
  if (!existsSync(FIX)) return;
  const { model } = await loadAll(new DemoSheets(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture));
  const L = Object.values(model.ledgers)[0];
  if (!L) return;
  const render = (canEdit: boolean) => renderToStaticMarkup(
    <Holdings model={model} canEdit={canEdit} onEdit={() => {}} open={new Set([`ledger:${L.sheet}`] as const)} onToggle={() => {}} flash={null} sectionRef={() => {}} only="Money lent" />,
  );
  const count = (html: string, needle: string) => html.split(needle).length - 1;

  const html = render(true);
  assert.equal(count(html, `aria-label="Add to ${L.title.replace(/&/g, '&amp;')}"`), 1, 'add button in the open section');
  // No button inside any section header: it would be invalid, and a near miss toggles the section
  for (const summary of html.match(/<summary[^]*?<\/summary>/g) ?? []) assert.ok(!summary.includes('<button'), summary.slice(0, 80));
  // Each entry is drawn twice: as a card for phones and as a table row for wider screens
  assert.equal(count(html, 'aria-label="Delete"'), L.rows.length * 2, 'a delete button per entry');

  const viewer = render(false);
  assert.equal(count(viewer, 'aria-label="Delete"'), 0);
  assert.equal(count(viewer, 'aria-label="Add to'), 0);
});

test('sections that record a holder can be narrowed to one, and only those', async () => {
  if (!existsSync(FIX)) return;
  const { model } = await loadAll(new DemoSheets(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture));
  const views = buildViews(model);
  const withHolders = views.filter((v) => v.holders).map((v) => v.id).sort();
  assert.deepEqual(withHolders, ['bankAed', 'bankInr', 'fd', 'mf', 'sgb']);

  for (const v of views.filter((x) => x.holders)) {
    const names = holdersIn(v);
    // Every row belongs to exactly one name; the parts add back up to the whole
    assert.equal(names.reduce((a, h) => a + rowsFor(v, h).length, 0), v.recs.filter((r) => v.holders!.of(r)).length, v.id);
    for (const h of names) {
      assert.ok(!/\(/.test(h), 'a note after the name is not part of it');
      assert.ok(rowsFor(v, h).every((r) => v.holders!.of(r) === h));
    }
    assert.equal(rowsFor(v, null).length, v.recs.length);
    assert.equal(rowsFor(v, 'Nobody By This Name').length, v.recs.length, 'an unknown name shows everything');

    // Chips are drawn only where there is a choice to make
    const html = renderToStaticMarkup(
      <Holdings model={model} canEdit={false} onEdit={() => {}} open={new Set([v.id])} onToggle={() => {}} flash={null} sectionRef={() => {}} only={v.group} />,
    );
    const chips = html.split('aria-pressed=').length - 1;
    assert.equal(chips, names.length > 1 ? names.length + 1 : 0, `${v.id}: All plus one chip per holder`);
  }
});

test('jewellery by location is one table across all the lists: pieces, grams and sovereigns per place', async () => {
  if (!existsSync(FIX)) return;
  const { model } = await loadAll(new DemoSheets(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture));
  const views = buildViews(model);
  const lists = views.filter((v) => v.id.startsWith('jewels:'));
  const places = jewelleryByLocation(views);
  if (!places) return;
  const b = places.breakdown;
  assert.deepEqual(b.figures.map((f) => f.head), ['Pieces', 'Grams', 'Sovereigns']);
  assert.equal(places.recs.length, lists.reduce((a, v) => a + v.recs.length, 0), 'every list\'s pieces, once each');
  assert.equal(new Set(places.recs.map((r) => r._key)).size, places.recs.length, 'keys stay apart across lists');
  const grams = places.recs.reduce((a, r) => a + n0(r.grams), 0);
  assert.equal(b.figures[2].value(places.recs), num(grams / 8, 2), 'a sovereign is 8 g');

  // One row at the end of the group, closed until asked for; no per-list tabs
  const html = renderToStaticMarkup(
    <Holdings model={model} canEdit={false} onEdit={() => {}} open={new Set(lists.map((v) => v.id))} onToggle={() => {}} flash={null} sectionRef={() => {}} only={lists[0].group} />,
  );
  assert.equal(html.split('>By location<').length - 1, 1);
  assert.ok(!html.includes('role="tablist"'));

  // Each piece: where it's kept beside its name, and its weight in sovereigns too
  const piece = lists.flatMap((v) => v.recs).find((r) => r.location && typeof r.grams === 'number')!;
  const card = renderToStaticMarkup(<>{lists[0].card(piece).title}{lists[0].card(piece).value}</>);
  assert.ok(card.includes(` · ${num(Number(piece.grams) / 8, 2)} s · ${String(piece.location)}`), 'sovereigns, then the place, follow the name');
  assert.ok(String(lists[0].card(piece).value).endsWith(' g'), 'only the grams on the right');
  assert.ok(!html.includes('Kept at '), 'no separate "Kept at" line');
});

test('when Total Grams can\'t be read, the valuation adds up the lists above it and says so', () => {
  if (!existsSync(FIX)) return;
  const f = JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
  const ok = readJewellery(f.values[JEWELLERY_TAB])!;
  if (!ok || typeof ok.valuation.grams !== 'number' || !ok.valuation.parts.length) return;
  assert.equal(ok.valuation.fromLists, false);
  // Break the sheet's total, as a deleted row would (#REF!)
  const grid = structuredClone(f.values[JEWELLERY_TAB]);
  const r = grid.findIndex((row) => row.some((v) => /total grams/i.test(String(v))));
  const c = grid[r].findIndex((v, j) => j > grid[r].findIndex((x) => /total grams/i.test(String(x))) && typeof v === 'number');
  grid[r][c] = '#REF!';
  for (let j = c + 1; j < grid[r].length; j++) if (typeof grid[r][j] === 'number') grid[r][j] = '#REF!';
  const v = readJewellery(grid)!.valuation;
  assert.equal(v.fromLists, true);
  assert.ok(Math.abs(v.grams! - ok.valuation.grams!) < 0.01, 'same grams, from the lists');
  if (typeof v.rate === 'number') assert.ok(Math.abs(v.value! - v.grams! * v.rate) < 0.01, 'value = grams × rate');
  const html = renderToStaticMarkup(<GoldValuation v={v} />);
  assert.ok(html.includes('sovereigns') && html.includes("couldn&#x27;t be read"), 'the banner stays, with a note to check the sheet');
  assert.ok(!renderToStaticMarkup(<GoldValuation v={ok.valuation} />).includes('be read'), 'no note when the total reads fine');

  // Not part of net worth: the banner shows the two together, and all gold's share of that
  const value = ok.valuation.value;
  if (typeof value === 'number') {
    const both = renderToStaticMarkup(<GoldValuation v={ok.valuation} worth={1_000_000} goldInWorth={100_000} />);
    assert.ok(both.includes('With net worth'));
    assert.ok(both.includes(pct((100_000 + value) / (1_000_000 + value))), 'gold share of the combined total');
    assert.ok(both.includes('10.0% without this'));
    assert.ok(!renderToStaticMarkup(<GoldValuation v={ok.valuation} />).includes('With net worth'), 'nothing without a net worth');
  }
});

test('messages can be dismissed, and a problem is announced as an alert', () => {
  const err = renderToStaticMarkup(<ToastCard message="<b>Sheets API 500</b>" kind="err" onDismiss={() => {}} />);
  assert.ok(err.includes('role="alert"'));
  assert.ok(err.includes('aria-label="Dismiss"'));
  assert.ok(err.includes('&lt;b&gt;Sheets API 500'), 'the text is shown literally');
  assert.ok(renderToStaticMarkup(<ToastCard message="Signed out." kind="info" onDismiss={() => {}} />).includes('role="status"'));
});

test('table defaults sit in a layer, so emphasis on a cell (up, down, strong) can win', () => {
  // An unlayered ".tbl td { color }" beats every Tailwind utility, whatever its specificity
  const css = readFileSync(new URL('../src/styles/app.css', import.meta.url), 'utf8');
  const layer = css.indexOf('@layer components {');
  assert.ok(layer >= 0 && layer < css.indexOf('.tbl td {'), '.tbl rules are inside @layer components');
});

test('with NPS scheme holdings, contributions are edited in the NPS section, not among the inputs', async () => {
  if (!existsSync(FIX)) return;
  const f = withNpsSchemes(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture,
    [['Scheme ID', 'Scheme', 'Units', 'NAV', 'Value', 'NAV date'], ['SM000001', 'Example Scheme C', 100, 10, 1000, 46288]]);
  const { model } = await loadAll(new DemoSheets(f));
  if (!model.cells.npsInvested) return;
  const inputs = renderToStaticMarkup(<RatesInputs model={model} canEdit onEdit={() => {}} />);
  assert.ok(!inputs.includes('NPS contributions') && !inputs.includes('NPS gain'));
  const nps = buildViews(model).find((v) => v.id === 'nps')!;
  assert.deepEqual(nps.leadEdit, { kind: 'cell', path: 'cells.npsInvested' });
  // Without the scheme table, the tiles stay: there's nowhere else to edit them
  const plain = (await loadAll(new DemoSheets(withoutNpsSchemes(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture)))).model;
  assert.ok(renderToStaticMarkup(<RatesInputs model={plain} canEdit onEdit={() => {}} />).includes('NPS contributions'));
});

test('hiding balances: amounts are recognised in every form the app prints them, rates and plain numbers are not', () => {
  for (const s of ['₹5,000', '-₹72,667', '+₹8.45 L', '−$120', '$1,234', 'AED 9,500', 'AED −40', 'USD 12', '8.5 Cr', '12 L', '120 AED'])
    assert.ok(MONEY.test(s), s);
  for (const s of ['AED 3.21M', '1.5M', '500K']) assert.ok(MONEY.test(s), s);
  for (const s of ['58.0%', '25.3212', '12.345 g', '3 s', 'AED → INR', 'AED / g', 'Nov \'26', 'Liquid', '16 lines'])
    assert.ok(!MONEY.test(s), s);
});

test('hiding balances: amounts become a fixed row of dots, currency and sign kept', () => {
  const cases: [string, string][] = [
    ['₹5,000', '₹•••••'], ['₹8.10 Cr', '₹•••••'], ['+₹45.87 L', '+₹•••••'], ['−₹35,000', '−₹•••••'],
    ['−$120', '−$•••••'], ['AED 9,500', 'AED •••••'], ['AED −40', 'AED −•••••'], ['120 AED', '••••• AED'],
    ['8.5 Cr', '•••••'], ['12 L', '•••••'],
    ['16 lines · ₹78.46 Cr', '16 lines · ₹•••••'], ['Low AED 1.25 · High AED 3.50', 'Low AED ••••• · High AED •••••'],
    ['AED 3.21M', 'AED •••••'], ['-AED 45.6K', '-AED •••••'], ['1.5M', '•••••'],
  ];
  for (const [s, want] of cases) assert.equal(maskText(s), want, s);
  // A number printed apart from its currency, AED {amount} in JSX, is hidden only beside one
  assert.equal(maskText('9,500', 'AED '), '•••••');
  assert.equal(maskText('9,500', '', ' L'), '•••••');
  assert.equal(maskText('16'), '16');
  assert.equal(maskText('58.0%'), '58.0%');
});

test('hiding balances: market rates are kept visible, holdings are not', async () => {
  if (!existsSync(FIX)) return;
  const { model } = await loadAll(new DemoSheets(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture));
  const open = renderToStaticMarkup(<RatesInputs model={model} canEdit onEdit={() => {}} />);
  if (model.cells.fxAedInr) assert.ok(/data-public=""[^>]*>(?:(?!data-public)[^])*?AED → INR/.test(open), 'the exchange rate stays visible');
  if (model.cells.npsInvested && !model.rows.nps.length) assert.ok(!/data-public=""[^>]*>(?:(?!<\/div><\/div>)[^])*?NPS contributions/.test(open), 'NPS stays hidden');
});

test('the header links to the sheet', async () => {
  assert.equal(sheetUrl('abc_123-XYZ'), 'https://docs.google.com/spreadsheets/d/abc_123-XYZ/edit');

  // The header reads the device's light/dark setting; give it one
  const g = globalThis as { window?: unknown };
  const had = 'window' in g;
  g.window ??= { matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }) };
  try {
    const { Header } = await import('../src/components/Header');
    const props = { canEdit: true, showActions: true, demo: false, onRefresh: async () => true,
      onDisconnect() {}, onSignOut() {}, onExport() {}, onImportCas() {} };
    const html = renderToStaticMarkup(<Header {...props} sheetTitle="Sheet" sheetUrl={sheetUrl('abc')} />);
    assert.ok(/<a href="https:\/\/docs\.google\.com\/spreadsheets\/d\/abc\/edit" target="_blank" rel="noopener noreferrer"[^>]*>Open in Google Sheets/.test(html));
    assert.ok(/aria-label="Hide balances"/.test(html), 'the hide-balances switch');
    assert.ok(!html.includes('Choose a different sheet'), 'one sheet for now: no switching from the menu');
    // One circular arrow in the bar, Refresh (the sheet); reloading the app is a menu item
    assert.ok(!html.includes('aria-label="Reload the app"'));
    assert.ok(/<button[^>]*>Reload the app<\/button>/.test(html) && !html.includes('New version'));
    const update = renderToStaticMarkup(<Header {...props} updateReady />);
    assert.ok(update.includes('New version') && update.includes('aria-label="More: a newer version of the app is available"'));
    // Nothing to open before a sheet is loaded
    assert.ok(!renderToStaticMarkup(<Header {...props} />).includes('Open in Google Sheets'));
  } finally {
    if (!had) delete g.window;
  }
});

test('monthly charts: ranges count back from the newest month, and only those shorter than the history are offered', () => {
  // Month-ends from Jan 2022 to Dec 2026: five years
  const rows = Array.from({ length: 60 }, (_, i) => ({ month: isoToSerial(`${2022 + Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}-01`) }));
  assert.deepEqual(rangesFor(rows), ['6M', '1Y', '3Y', 'All']);
  assert.equal(inRange(rows, '6M').length, 7, 'a line starts from the month the range begins on');
  assert.equal(inRange(rows, '6M', 'after').length, 6, 'six months of change are six bars');
  assert.equal(inRange(rows, '1Y', 'after').length, 12);
  assert.equal(inRange(rows, '3Y', 'after').length, 36);
  assert.equal(inRange(rows, 'All').length, 60);
  assert.deepEqual(rangesFor(rows.slice(-10)), ['6M', 'All']);
  assert.deepEqual(rangesFor(rows.slice(-1)), ['All']);
});

test('chart axes read in K, L or Cr at any size, and hide with the balances', () => {
  assert.deepEqual([0, 50_000, 4.5e5, 1e7, 1.5e7, -2e5].map(moneyTick), ['0', '50K', '4.5 L', '1 Cr', '1.5 Cr', '−2 L']);
  // Under ₹2 Cr the axis still gets several round steps, not just 0 and 2 Cr
  assert.deepEqual(axisTicks(0, 1.2e7, 3e6).ticks.map(moneyTick), ['0', '50 L', '1 Cr']);
  assert.deepEqual(axisTicks(0, 6.36e6, 1.59e6).ticks.map(moneyTick), ['0', '20 L', '40 L', '60 L']);
  for (const s of ['50K', '−2 L', '1.5 Cr']) assert.equal(maskText(s).includes('•'), true, s);
});

test('the summary points at Worth a look when a check flags something, and says nothing otherwise', async () => {
  if (!existsSync(FIX)) return;
  const { model } = await loadAll(new DemoSheets(JSON.parse(readFileSync(FIX, 'utf8')) as Fixture));
  const pill = (flagged: number) => renderToStaticMarkup(<Summary model={model} flagged={flagged} onFlagged={() => {}} />);
  assert.ok(pill(1).includes('1 thing<!-- --> worth a look') || pill(1).includes('1 thing worth a look'));
  assert.ok(pill(3).includes('3 things'));
  assert.ok(!pill(0).includes('worth a look'));
});

test('monthly review: the note, a month being written, and the button to ask for one', async () => {
  const { MonthlyReview } = await import('../src/components/dashboard/MonthlyReview');
  const { lastFinishedMonth } = await import('../src/lib/review');
  const { todaySerial } = await import('../src/lib/format');
  const month = lastFinishedMonth(todaySerial());
  const before = lastFinishedMonth(isoToSerial(`${month}-01`));
  const note = (m: string, review: string) => ({ month: m, facts: '{}', review, written: review ? 46300 : null, model: '', _row: 1 });
  const show = (reviews: ReturnType<typeof note>[] | null, feeds: unknown[] = []) =>
    renderToStaticMarkup(<MonthlyReview model={{ reviews, feeds } as never} canEdit onEdit={() => {}} />).replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

  const written = show([note(month, 'Saved AED 6,000, 60% of income.\n- More than usual.\n- Mostly the UAE bank.'), note(before, 'Older.')]);
  assert.match(written, /in review/);
  assert.match(written, /Saved AED 6,000, 60% of income\. More than usual\. Mostly the UAE bank\./);
  assert.match(written, /Write again/);
  assert.match(written, /Earlier reviews \(1\)/);

  assert.match(show([note(month, '')]), /being written in the sheet/);
  assert.match(show([note(month, '')], [{ feed: 'Claude review', status: 'Error', message: 'Claude is busy (529); the next check tries again.' }]), /couldn’t write .* busy/);
  assert.match(show([note(before, 'Older.')]), /Write \w+’s review/, 'last month not asked for yet: the button, with the latest note there is');
  assert.match(show(null), /Set Claude key/);
});
