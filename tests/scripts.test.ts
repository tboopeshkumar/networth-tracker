// The sheet scripts (apps-script/*.gs), run against a stand-in for Google's
// services. They hold no data; everything here is made up. What matters most:
// a failure never wipes a value the sheet already had.

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { test } from 'vitest';

type Cell = string | number | Date;
type Grid = Cell[][];

/** Just enough of a Google sheet for the scripts. */
class Sheet {
  rows: Grid;
  constructor(rows: Grid = []) { this.rows = rows.map((r) => [...r]); }
  getDataRange() { return { getValues: () => this.rows.map((r) => [...r]) }; }
  getLastRow() { let n = this.rows.length; while (n && this.rows[n - 1].every((v) => v === '')) n--; return n; }
  getLastColumn() { return Math.max(0, ...this.rows.map((r) => { let n = r.length; while (n && r[n - 1] === '') n--; return n; })); }
  cell(r: number, c: number): Cell { return this.rows[r - 1]?.[c - 1] ?? ''; }
  set(r: number, c: number, v: Cell) {
    while (this.rows.length < r) this.rows.push([]);
    const row = this.rows[r - 1];
    while (row.length < c) row.push('');
    row[c - 1] = v;
  }
  getRange(a: number | string, b = 1, h = 1, w = 1) {
    const self = this;
    if (typeof a === 'string') {
      const whole = { setFontWeight: () => whole, setNumberFormat: () => whole };
      return whole;
    }
    const each = <T>(f: (r: number, c: number) => T) => Array.from({ length: h }, (_, i) => Array.from({ length: w }, (_, j) => f(a + i, b + j)));
    const range = {
      setFontWeight: () => range,
      setNumberFormat: () => range,
      // A DATE() formula reads back as a date, as it would in Sheets
      getValues: () => each((r, c) => { const v = self.cell(r, c); return typeof v === 'string' && v.startsWith('=') ? new Date(2026, 0, 1) : v; }),
      getFormulas: () => each((r, c) => { const v = self.cell(r, c); return typeof v === 'string' && v.startsWith('=') ? v : ''; }),
      getValue: () => self.cell(a, b),
      setValues: (v: Grid) => { v.forEach((row, i) => row.forEach((x, j) => self.set(a + i, b + j, x))); return range; },
      setValue: (v: Cell) => { self.set(a, b, v); return range; },
      // One row onto the next: formulas move down with it, as they do in Sheets
      copyTo: (to: { setValues: (v: Grid) => unknown }) => to.setValues(each((r, c) => { const v = self.cell(r, c); return typeof v === 'string' && v.startsWith('=') ? v.replace(/([A-Z])(\d+)/g, (_, l, n) => l + (Number(n) + 1)) : v; })),
      clearContent: () => { each((r, c) => self.set(r, c, '')); return range; },
    };
    return range;
  }
  clearContents() { this.rows = []; }
  insertRowAfter(n: number) { this.rows.splice(n, 0, []); }
  setFrozenRows() {}
  deleteRows(at: number, n: number) { this.rows.splice(at - 1, n); }
}

type Fetch = (url: string) => { code?: number; text?: string };

/** All the scripts loaded together, as Apps Script would, over the given sheets and web. */
function scripts(sheets: Record<string, Sheet>, fetch: Fetch, props: Record<string, string> = {}) {
  const ctx: Record<string, unknown> = {
    SpreadsheetApp: {
      getActive: () => ({ getSheetByName: (n: string) => sheets[n] ?? null, insertSheet: (n: string) => (sheets[n] = new Sheet()), toast() {} }),
      flush() {},
    },
    UrlFetchApp: { fetch: (url: string) => { const r = fetch(url); return { getResponseCode: () => r.code ?? 200, getContentText: () => r.text ?? '' }; } },
    // The day as yyyy-mm-dd whatever the pattern, but for the hour (H) and ISO weekday (u)
    Utilities: { formatDate: (d: Date, zone: string, fmt?: string) => {
      if (fmt === 'H') return String(Number(new Intl.DateTimeFormat('en-GB', { timeZone: zone, hour: '2-digit', hourCycle: 'h23' }).format(d)));
      if (fmt === 'u') return String(['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].indexOf(new Intl.DateTimeFormat('en-US', { timeZone: zone, weekday: 'short' }).format(d)) + 1);
      return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
    }, sleep() {}, getUuid: () => 'id' },
    // Every key and token is 'key'; what a script saves for itself starts empty
    PropertiesService: { getUserProperties: () => ({
      getProperty: (k: string) => (k in props ? props[k] : /PENDING/.test(k) ? null : 'key'),
      setProperty: (k: string, v: string) => { props[k] = v; },
      deleteProperty: (k: string) => { delete props[k]; },
    }) },
    // Just enough XML for the Flex Web Service's replies: <Root><Child>text</Child></Root>
    XmlService: { parse: (text: string) => ({ getRootElement: () => {
      const name = /^\s*<(\w+)/.exec(text)?.[1] ?? '';
      return { getName: () => name, getChild: (c: string) => { const m = new RegExp(`<${c}>([^<]*)</${c}>`).exec(text); return m ? { getText: () => m[1] } : null; } };
    } }) },
    console: { warn() {}, log() {} },
  };
  const code = ['NavFeed', 'RatesFeed', 'EtoroFeed', 'IbkrFeed', 'DailyLog']
    .map((f) => readFileSync(new URL(`../apps-script/${f}.gs`, import.meta.url), 'utf8')).join('\n');
  // Top-level functions become properties of the context, so a test can call or replace them
  runInNewContext(code, ctx);
  return ctx as Record<string, (...a: unknown[]) => unknown>;
}

const status = (sheets: Record<string, Sheet>, feed: string) => sheets['Feed Status']?.rows.find((r) => r[0] === feed);

/* ---------- NPS ---------- */

const DAILY_HEAD = 'ID\tDATE OF NAV\tPFM NAME\tSCHEME ID\tSCHEME NAME\tNAV VALUE';
const HISTORY_HEAD = 'ID\tDATE OF NAV\tPFM ID\tPFM NAME\tSCHEME ID\tSCHEME NAME\tNAV VALUE';
// A weekend: the latest day only one other fund manager published
const weekendReport = `${DAILY_HEAD}\n1\t2026-10-17\tOther PFM\tSM099001\tOTHER SCHEME E - TIER I\t15.4\n`;
// One scheme that moved to a new ID on 1 April, one that didn't
const histories: Record<string, string> = {
  SM001004: `${HISTORY_HEAD}\n1\t2026-10-16\tPFM001\tA Pension\tSM001026\tNPS TRUST A/C A PENSION FUND SCHEME C - TIER I DIRECT\t46.38\n2\t2026-04-01\tPFM001\tA Pension\tSM001026\tNPS TRUST A/C A PENSION FUND SCHEME C - TIER I DIRECT\t45.27\n3\t2026-03-31\tPFM001\tA Pension\tSM001004\tA PENSION FUND SCHEME C - TIER I\t45.27\n4\t2026-10-15\tPFM001\tA Pension\tSM001099\tA PENSION FUND SCHEME E - TIER I\t99\n`,
  SM007001: `${HISTORY_HEAD}\n1\t2026-10-16\tPFM007\tB Pension\tSM007001\tB PENSION FUND SCHEME E - TIER I\t70.9\n2\t2026-10-15\tPFM007\tB Pension\tSM007001\tB PENSION FUND SCHEME E - TIER I\t70.5\n`,
};
const npsWeb: Fetch = (url) => {
  if (url.includes('scheme-wise')) {
    const id = /navsubdataxls=(SM\d+)/.exec(url)?.[1] ?? '';
    return histories[id] ? { text: histories[id] } : { code: 404 };
  }
  return { text: weekendReport };
};
const npsSheets = (feed: Grid) => ({
  NPS: new Sheet([['NPS'], [], ['Scheme ID', 'Scheme', 'Units', 'NAV', 'Value', 'NAV date'], ['SM001004', 'A C', 100], ['SM007001', 'B E', 50]]),
  'NPS Feed': new Sheet([['Scheme ID', 'NAV', 'NAV date', 'Scheme name', 'Refreshed'], ...feed]),
});

test('NPS: a weekend report without your schemes, and a scheme with a new ID, are filled from each scheme\'s history', () => {
  const sheets = npsSheets([['SM001004', '', '', 'Not found', 'x'], ['SM007001', '', '', 'Not found', 'x']]);
  scripts(sheets, npsWeb).refreshNps();
  const rows = sheets['NPS Feed'].rows.slice(1);
  assert.deepEqual(rows.map((r) => [r[0], r[1], r[2], r[5]]), [
    // The newest NAV of the same scheme under its new ID, not another scheme of that manager
    ['SM001004', 46.38, '=DATE(2026,10,16)', 'Now published as SM001026'],
    ['SM007001', 70.9, '=DATE(2026,10,16)', 'From the scheme\'s NAV history'],
  ]);
  assert.equal(status(sheets, 'NPS NAVs')?.[1], 'OK');
});

test('NPS: when nothing can be fetched, the existing NAVs stay exactly as they were', () => {
  const sheets = npsSheets([['SM001004', 45, '=DATE(2026,10,9)', 'A C', 'x'], ['SM007001', 70, '=DATE(2026,10,9)', 'B E', 'x']]);
  const before = JSON.stringify(sheets['NPS Feed'].rows);
  assert.throws(() => scripts(sheets, () => ({ code: 503 })).refreshNps(), /No NAVs could be refreshed/);
  assert.equal(JSON.stringify(sheets['NPS Feed'].rows), before);
  assert.equal(status(sheets, 'NPS NAVs')?.[1], 'Error');
});

test('NPS: a scheme that can\'t be found keeps its previous NAV and date', () => {
  const sheets = npsSheets([['SM001004', 45, '=DATE(2026,10,9)', 'A C', 'x'], ['SM007001', 70, '=DATE(2026,10,9)', 'B E', 'x']]);
  scripts(sheets, (url) => (url.includes('SM001004') ? { code: 500 } : npsWeb(url))).refreshNps();
  const [a, b] = sheets['NPS Feed'].rows.slice(1);
  assert.deepEqual([a[1], a[2], a[5]], [45, '=DATE(2026,10,9)', 'Kept: not in this refresh']);
  assert.deepEqual([b[1], b[2]], [70.9, '=DATE(2026,10,16)']);
  assert.equal(status(sheets, 'NPS NAVs')?.[1], 'Warning');
});

test('NPS: a NAV far from the previous one is held back as a likely wrong match', () => {
  const sheets = npsSheets([['SM001004', 45, '=DATE(2026,10,9)', 'A C', 'x'], ['SM007001', 20, '=DATE(2026,10,9)', 'B E', 'x']]);
  scripts(sheets, npsWeb).refreshNps();
  const [a, b] = sheets['NPS Feed'].rows.slice(1);
  assert.equal(a[1], 46.38);
  assert.deepEqual([b[1], b[2]], [20, '=DATE(2026,10,9)'], '70.9 is too far from 20 to be the same scheme');
  assert.match(String(b[5]), /looked wrong/);
  assert.equal(status(sheets, 'NPS NAVs')?.[1], 'Warning');
});

/* ---------- mutual funds ---------- */

test('Mutual funds: a code missing from AMFI\'s file keeps its NAV; a failed download changes nothing', () => {
  const sheets = {
    'Mutual Funds': new Sheet([['Mutual Funds'], [], [], ['Fund', 'Invested', 'Current', 'AMFI code', 'Units'], ['Fund A', 100, 120, 111111, 10], ['Fund B', 100, 120, 222222, 10], ['Total']]),
    'NAV Feed': new Sheet([['AMFI code', 'NAV', 'NAV date', 'AMFI scheme name', 'Refreshed'], [111111, 40, '=DATE(2026,10,15)', 'Fund A', 'x'], [222222, 55.5, '=DATE(2026,10,15)', 'Fund B', 'x']]),
  };
  const amfi = 'Scheme Code;ISIN Div Payout/ ISIN Growth;ISIN Div Reinvestment;Scheme Name;Net Asset Value;Date\n111111;a;b;Fund A;45.67;16-Oct-2026\n';
  scripts(sheets, () => ({ text: amfi })).refreshNav();
  assert.deepEqual(sheets['NAV Feed'].rows.slice(1).map((r) => [r[0], r[1], r[2]]), [[111111, 45.67, '=DATE(2026,10,16)'], [222222, 55.5, '=DATE(2026,10,15)']]);
  assert.equal(status(sheets, 'Mutual fund NAVs')?.[1], 'Warning');

  const before = JSON.stringify(sheets['NAV Feed'].rows);
  assert.throws(() => scripts(sheets, () => ({ code: 500 })).refreshNav());
  assert.equal(JSON.stringify(sheets['NAV Feed'].rows), before);
  assert.equal(status(sheets, 'Mutual fund NAVs')?.[1], 'Error');
});

/* ---------- rates ---------- */

test('Rates: a failed source or a far-off value keeps the previous rate', () => {
  const sheets = { 'Rates Feed': new Sheet([['Rate', 'Value', 'Source', 'Rate date', 'Refreshed'], ['Gold 22C (₹/g)', 10000, 's', 'x', 'x'], ['Gold 999 (₹/g)', 12000, 's', 'x', 'x'], ['AED → INR', 26.1, 's', 'x', 'x']]) };
  const s = scripts(sheets, () => ({ code: 500 }));
  s.fetchGold22_ = () => ({ value: 25000, ymd: [2026, 10, 17], source: 'page' }); // a misread page
  s.fetchAedInr_ = () => ({ value: 26.2, ymd: null, source: 'Google Finance' });
  runInNewContext('refreshRates()', s);
  const r = sheets['Rates Feed'].rows;
  assert.deepEqual([r[1][1], r[2][1], r[3][1]], [10000, 12000, 26.2]);
  assert.equal(status(sheets, 'Gold & AED rates')?.[1], 'Warning');
});

test('Rates: the early-morning run refreshes only the AED rate, and leaves gold for the 11am run', () => {
  const sheets = { 'Rates Feed': new Sheet([['Rate', 'Value', 'Source', 'Rate date', 'Refreshed'], ['Gold 22C (₹/g)', 10000, 's', 'x', 'x'], ['Gold 999 (₹/g)', 12000, 's', 'x', 'x'], ['AED → INR', 26.1, 's', 'x', 'x']]) };
  const s = scripts(sheets, () => ({ code: 500 }));
  let goldAsked = 0;
  s.fetchGold22_ = () => { goldAsked++; return { value: 10100, ymd: [2026, 10, 17], source: 'page' }; };
  s.fetchGold999_ = () => { goldAsked++; return { value: 12100, ymd: [2026, 10, 17], source: 'IBJA' }; };
  s.fetchAedInr_ = () => ({ value: 26.25, ymd: null, source: 'Google Finance' });
  s.fetchAedHistory_ = () => [];
  runInNewContext('refreshAedRate()', s);
  const r = sheets['Rates Feed'].rows;
  assert.deepEqual([r[1][1], r[2][1], r[3][1]], [10000, 12000, 26.25]);
  assert.equal(goldAsked, 0, 'gold is not fetched');
  assert.equal(status(sheets, 'AED rate (morning)')?.[1], 'OK', 'no warning for gold it didn\'t try');
  assert.equal(status(sheets, 'Gold & AED rates'), undefined, 'the 11am run keeps its own status');
});

test('Rates: UAE 24K gold is the latest of the day\'s prices, or yesterday\'s before the morning one is out', () => {
  // As Gulf News lays it out, made-up prices
  const page = (morning: string, afternoon: string) => `<div>UAE Gold Rates (AED/g)</div><div>2nd Dec 2026</div><div>LIVE</div>
    <table><tr><th>Currencies</th><th>Morning</th><th>Evening</th><th>Yesterday</th></tr><tr><td>INDIAN RUPEE ( INR )</td><td>25.31</td><td>25.31</td><td>25.19</td></tr></table>
    <table><tr><th>Type</th><th>Morning</th><th>Afternoon</th><th>Evening</th><th>Yesterday</th></tr>
    <tr><td>24 Carat</td><td>${morning}</td><td>${afternoon}</td><td></td><td>435.25</td></tr>
    <tr><td>22 Carat</td><td>401.75</td><td>404.75</td><td></td><td>403.00</td></tr></table>`;
  const s = scripts({}, () => ({}));
  assert.deepEqual(JSON.parse(JSON.stringify(s.parseGoldUae_(page('434.00', '437.00')))), { value: 437, ymd: [2026, 12, 2], source: 'Gulf News UAE (afternoon)' });
  assert.deepEqual(JSON.parse(JSON.stringify(s.parseGoldUae_(page('', '')))), { value: 435.25, ymd: [2026, 12, 1], source: 'Gulf News UAE (yesterday)' });
  assert.throws(() => s.parseGoldUae_('<table><tr><th>Type</th></tr></table>'), /24 Carat price not found/);
  // With the live price on the page, that one: it moves with the market through the day
  const live = `${page('434.00', '437.00')}<div>Gold rates today by OGold LIVE</div>
    <table><tr><th>24 Carat 24K</th><th>22 Carat 22K</th></tr><tr><td>437.35</td><td>400.90</td></tr></table>`;
  assert.deepEqual(JSON.parse(JSON.stringify(s.parseGoldUae_(live))), { value: 437.35, ymd: [2026, 12, 2], source: 'Gulf News UAE (live)' });
  // 22K the same way, as published
  assert.equal((s.parseGoldUae_(live, 22) as { value: number }).value, 400.9);
  assert.deepEqual(JSON.parse(JSON.stringify(s.parseGoldUae_(page('', ''), 22))), { value: 404.75, ymd: [2026, 12, 2], source: 'Gulf News UAE (afternoon)' });

  // In the feed: its own row, added the first time
  const sheets = { 'Rates Feed': new Sheet([['Rate', 'Value', 'Source', 'Rate date', 'Refreshed'], ['Gold 22C (₹/g)', 10000, 's', 'x', 'x'], ['Gold 999 (₹/g)', 12000, 's', 'x', 'x'], ['AED → INR', 26.1, 's', 'x', 'x']]) };
  // 22K: the Dubai rate from the historical page, newest first, its month going into Rates History
  const hist = `<table><tr><th>Date</th><th>24K</th><th>22K</th><th>21K</th></tr>
    <tr><td>4 Dec 2026</td><td>443.50</td><td>410.75</td><td>393.75</td></tr>
    <tr><td>3 Dec 2026</td><td>451.75</td><td>418.25</td><td>401.00</td></tr>
    <tr><td>2 Dec 2026</td><td>441.25</td><td>408.75</td><td>391.75</td></tr></table>`;
  const h = JSON.parse(JSON.stringify(s.parseGoldUaeHistory_(hist, '22K')));
  assert.deepEqual([h.value, h.ymd, h.source, h.history.length], [410.75, [2026, 12, 4], 'Gulf News UAE (Dubai rate)', 3]);
  assert.throws(() => s.parseGoldUaeHistory_('<table><tr><th>Type</th></tr></table>', '22K'), /22K price not found/);

  const t = scripts(sheets, (url) => (url === 'https://gulfnews.com/gold-forex' ? { text: page('434.00', '') }
    : url === 'https://gulfnews.com/gold-forex/historical-gold-rates' ? { text: hist } : { code: 500 }));
  t.fetchAedInr_ = () => ({ value: 26.2, ymd: null, source: 'Google Finance' });
  t.fetchAedHistory_ = () => [];
  runInNewContext('refreshRates()', t);
  const row = (label: string) => sheets['Rates Feed'].rows.find((r) => r[0] === label)?.slice(1, 4);
  assert.deepEqual(row('Gold 24K UAE (AED/g)'), [434, 'Gulf News UAE (morning)', '=DATE(2026,12,2)']);
  assert.deepEqual(row('Gold 22K UAE (AED/g)'), [410.75, 'Gulf News UAE (Dubai rate)', '=DATE(2026,12,4)']);
  const days = (sheets as Record<string, Sheet>)['Rates History'].rows.filter((r) => /^2026-12-0[234]$/.test(String(r[0])));
  assert.deepEqual(days.map((r) => r[5]), [408.75, 418.25, 410.75], 'the month back fills the 22K column');
});

test('Rates: UAE gold is read from the data Gulf News embeds, before its tables', () => {
  const s = scripts({}, () => ({}));
  // Made-up prices; numbers come as text or numbers, and strings may hold brackets
  const embedded = `<table><tr><th>Date</th><th>22K</th></tr><tr><td>4 Dec 2026</td><td>1.00</td></tr></table>
    <script>window.__STATE__={"qt":{"data":{"note":"a } and ] in text","historicalGoldApiData":[
      {"date":"2026-06-07","carat22":"483.00","carat24":"521.75"},
      {"date":"2026-12-04","carat22":410.75,"carat24":443.5},
      {"date":"2026-12-03","carat22":"418.25","carat24":451.75}],
      "ogoldApiData":{"data":{"carat22":401.18,"carat24":437.65},"lastUpdated":"2026-12-02T21:50:03+04:00"}}}};</script>`;
  const h = JSON.parse(JSON.stringify(s.parseGoldUaeHistory_(embedded, '22K')));
  assert.deepEqual([h.value, h.ymd, h.history.length, h.history.at(-1).value], [410.75, [2026, 12, 4], 3, 483], 'the embedded months, not the table');
  assert.deepEqual(JSON.parse(JSON.stringify(s.parseGoldUae_(embedded, 24))), { value: 437.65, ymd: [2026, 12, 2], source: 'Gulf News UAE (live)' });
  assert.equal(s.embeddedJson_('"x":{"a":"}"', 'x'), null, 'cut short: nothing');
  assert.equal(s.embeddedJson_('<p>nothing here</p>', 'x'), null);
});

test('Rates: when Gulf News can\'t be read, UAE gold is estimated from spot and said so; with no spot either, the old value stays', () => {
  const feed = () => ({ 'Rates Feed': new Sheet([['Rate', 'Value', 'Source', 'Rate date', 'Refreshed'], ['AED → INR', 26.1, 's', 'x', 'x'], ['Gold 24K UAE (AED/g)', 440, 's', 'x', 'x'], ['Gold 22K UAE (AED/g)', 408, 's', 'x', 'x']]) });
  const run = (sheets: ReturnType<typeof feed>, spot: boolean) => {
    const t = scripts(sheets, (url) => (spot && url === 'https://api.gold-api.com/price/XAU'
      ? { text: '{"currency":"USD","price":3700,"updatedAt":"2026-12-04T10:00:00Z"}' } : { code: 503 }));
    t.fetchAedInr_ = () => ({ value: 26.2, ymd: null, source: 'Google Finance' });
    t.fetchAedHistory_ = () => [];
    runInNewContext('refreshRates()', t);
    return (label: string) => sheets['Rates Feed'].rows.find((r) => r[0] === label)?.slice(1, 3);
  };
  const sheets = feed();
  const row = run(sheets, true);
  const est24 = Math.round(3700 * 3.6725 / 31.1035 * 1.0136 * 100) / 100;
  assert.deepEqual(row('Gold 24K UAE (AED/g)'), [est24, 'Estimated from spot (gold-api.com)']);
  assert.deepEqual(row('Gold 22K UAE (AED/g)'), [Math.round(3700 * 3.6725 / 31.1035 * 1.0136 * 0.926 * 100) / 100, 'Estimated from spot (gold-api.com)']);
  const st = status(sheets as Record<string, Sheet>, 'Gold & AED rates')!;
  assert.equal(st[1], 'Warning');
  assert.match(String(st[2]), /HTTP 503; estimated from the world spot price/);

  const none = feed();
  const row2 = run(none, false);
  assert.deepEqual(row2('Gold 24K UAE (AED/g)'), [440, 's'], 'kept');
  assert.match(String(status(none as Record<string, Sheet>, 'Gold & AED rates')![2]), /no spot price to estimate from/);
});

test('Rates: India 22C comes from the page\'s embedded data, then its tables, as the header now reads', () => {
  const s = scripts({}, () => ({}));
  // Made-up rupee prices, laid out as Gulf News has them
  const today = `<table><tr><th>Type</th><th>Morning</th><th>Afternoon</th><th>Evening</th><th>Yesterday</th></tr>
    <tr><td>22 Carat</td><td>11,800₹118,000 / 10g</td><td>11,655₹116,550 / 10g</td><td></td><td>11,910₹119,100 / 10g</td></tr></table>`;
  const table = `${today}<table><tr><th>Date</th><th>24K</th><th>22K</th></tr><tr><td>4 Dec 2026</td><td>12,715</td><td>11,655</td></tr><tr><td>3 Dec 2026</td><td>12,993</td><td>11,910</td></tr></table>`;
  const embedded = `${table}<script>x={"historicalGoldApiData":[{"date":"2026-12-04","carat22":11655,"carat21":0},{"date":"2026-06-07","carat22":14000,"carat21":0}]}</script>`;
  const plain = (r: unknown) => JSON.parse(JSON.stringify(r)) as { value: number; ymd: number[] | null; source: string; history?: unknown[] };
  const e = plain(s.parseGold22_(embedded));
  assert.deepEqual([e.value, e.ymd, e.source, e.history?.length], [11655, [2026, 12, 4], 'Gulf News', 2]);
  const t = plain(s.parseGold22_(table));
  assert.deepEqual([t.value, t.ymd, t.history?.length], [11655, [2026, 12, 4], 2], 'a "22K" header, as the table now has');
  const d = plain(s.parseGold22_(today));
  assert.deepEqual([d.value, d.ymd, d.source], [11655, null, 'Gulf News (today)']);
});

test('Rates: when Gulf News can\'t be read, India 22C is estimated from spot in rupees, at today\'s AED rate', () => {
  const sheets = { 'Rates Feed': new Sheet([['Rate', 'Value', 'Source', 'Rate date', 'Refreshed'], ['Gold 22C (₹/g)', 11000, 's', 'x', 'x'], ['AED → INR', 25, 's', 'x', 'x']]) };
  const t = scripts(sheets, (url) => (url === 'https://api.gold-api.com/price/XAU'
    ? { text: '{"currency":"USD","price":3700,"updatedAt":"2026-12-04T10:00:00Z"}' } : { code: 503 }));
  t.fetchAedInr_ = () => ({ value: 25.3, ymd: null, source: 'Google Finance' });
  t.fetchAedHistory_ = () => [];
  t.fetchGold999_ = () => { throw new Error('IBJA down'); };
  runInNewContext('refreshRates()', t);
  const row = sheets['Rates Feed'].rows.find((r) => r[0] === 'Gold 22C (₹/g)')!;
  assert.deepEqual(row.slice(1, 3), [Math.round(3700 * 25.3 * 3.6725 / 31.1035 * 1.06 * 100) / 100, 'Estimated from spot (gold-api.com)'], 'today\'s AED rate, fetched first');
});

test('Rates: silver is gold-api.com\'s dollar spot price, in AED at the peg, dated by its own day', () => {
  const s = scripts({}, () => ({}));
  const r = JSON.parse(JSON.stringify(s.parseSilver_('{"currency":"USD","name":"Silver","price":44.418499,"symbol":"XAG","updatedAt":"2026-12-02T17:51:15Z"}')));
  assert.deepEqual(r, { value: 163.13, ymd: [2026, 12, 2], source: 'gold-api.com (spot)' });
  assert.throws(() => s.parseSilver_('<html>busy</html>'), /other than JSON/);
  assert.throws(() => s.parseSilver_('{"currency":"EUR","price":40}'), /no silver price/);

  // In the feed: its own row, added the first time; a failed fetch leaves the other rates alone
  const sheets = { 'Rates Feed': new Sheet([['Rate', 'Value', 'Source', 'Rate date', 'Refreshed'], ['AED → INR', 26.1, 's', 'x', 'x']]) };
  const t = scripts(sheets, (url) => (url === 'https://api.gold-api.com/price/XAG' ? { text: '{"currency":"USD","price":44.418499,"updatedAt":"2026-12-02T17:51:15Z"}' } : { code: 500 }));
  t.fetchAedInr_ = () => ({ value: 26.2, ymd: null, source: 'Google Finance' });
  t.fetchAedHistory_ = () => [];
  runInNewContext('refreshRates()', t);
  assert.deepEqual(sheets['Rates Feed'].rows.find((x) => x[0] === 'Silver UAE (AED/oz)')?.slice(1, 4), [163.13, 'gold-api.com (spot)', '=DATE(2026,12,2)']);
});

test('Rates History: the first run fills in the month, later runs add days without dropping any', () => {
  const sheets: Record<string, Sheet> = { 'Rates Feed': new Sheet([['Rate', 'Value', 'Source', 'Rate date', 'Refreshed'], ['Gold 22C (₹/g)', 13600, 's', 'x', 'x'], ['Gold 999 (₹/g)', 14800, 's', 'x', 'x'], ['AED → INR', 26.1, 's', 'x', 'x']]) };
  const s = scripts(sheets, () => ({ code: 500 }));
  s.fetchGold22_ = () => ({ value: 13535, ymd: [2026, 10, 18], source: 'Gulf News', history: [{ ymd: [2026, 10, 18], value: 13535 }, { ymd: [2026, 10, 17], value: 13560 }, { ymd: [2026, 9, 19], value: 14285 }] });
  s.fetchGold999_ = () => ({ value: 14765, ymd: [2026, 10, 17], source: 'IBJA' });
  s.fetchAedInr_ = () => ({ value: 26.12, ymd: null, source: 'Google Finance' });
  s.fetchAedHistory_ = () => [{ key: '2026-10-16', value: 26.05 }, { key: '2026-10-17', value: 26.08 }];
  runInNewContext('refreshRates()', s);

  const tab = () => sheets['Rates History'].rows.filter((r) => r.some((v) => v !== ''));
  const head = tab()[0];
  assert.deepEqual(head, ['Date', 'AED → INR', 'Gold 22C (₹/g)', 'Gold 999 (₹/g)', 'Gold 24K UAE (AED/g)', 'Gold 22K UAE (AED/g)', 'Silver UAE (AED/oz)']);
  const byDay = () => Object.fromEntries(tab().slice(1).map((r) => [r[0], r.slice(1)]));
  const days = byDay();
  assert.deepEqual(Object.keys(days), [...Object.keys(days)].sort(), 'in date order');
  assert.deepEqual(days['2026-09-19'], ['', 14285, '', '', '', ''], 'a month back, from the page');
  assert.deepEqual(days['2026-10-17'], [26.08, 13560, 14765, '', '', '']);
  assert.equal(days['2026-10-16'][0], 26.05);

  // A later run whose AED history fails: what's there stays, the day's values are added
  s.fetchAedHistory_ = () => { throw new Error('Google Finance returned no history'); };
  s.fetchGold22_ = () => ({ value: 13500, ymd: [2026, 10, 19], source: 'Gulf News', history: [{ ymd: [2026, 10, 19], value: 13500 }] });
  runInNewContext('refreshRates()', s);
  const later = byDay();
  assert.deepEqual(later['2026-09-19'], ['', 14285, '', '', '', '']);
  assert.equal(later['2026-10-16'][0], 26.05);
  assert.equal(later['2026-10-19'][1], 13500);
  assert.equal(status(sheets, 'Gold & AED rates')?.[1], 'Warning', 'the missing history is reported');
});

test('Daily log: each broker feed\'s total invested is logged beside the Net Worth lines', () => {
  const sheets: Record<string, Sheet> = {
    'Net Worth': new Sheet([['Asset', 'Holder', 'Invested (INR)', 'Current Value (INR)'], ['Mutual Funds', 'X', 100, 120], ['GRAND TOTAL', '', 100, 120]]),
    'eToro Feed': new Sheet([['Symbol', 'Name', 'Type', 'Units', 'Invested ($)', 'Value ($)', 'P&L ($)', 'Refreshed'], ['AAA', '', '', 1, 900, 1000, 100, 'x'], ['Total', '', '', '', 2550, 4450, 1900, 'x']]),
  };
  scripts(sheets, () => ({})).logDaily();
  const rows = sheets['Daily Log'].rows.slice(1).map((r) => [r[1], r[2]]);
  assert.deepEqual(rows, [['Mutual Funds', 100], ['Invested: eToro (USD)', 2550]], 'no IBKR tab, no IBKR line');
});

const serial = (iso: string) => Date.parse(iso) / 864e5 + 25569;
const worthTab = () => new Sheet([['Asset', 'Holder', 'Invested (INR)', 'Current Value (INR)'], ['Cash', 'X', 5000, 5200], ['GRAND TOTAL', '', 5000, 5200]]);
const lastNight = new Date('2026-12-31T19:20:00Z'); // 11:20pm in the UAE

test('Month-end snapshot: added on the last night in the sheet\'s own layout, once, and never over a formula', () => {
  // Kept in dirhams: Net Worth typed, the rupees worked out; a helper column to the right
  const sheets: Record<string, Sheet> = {
    'Net Worth': worthTab(),
    'Bank Balances': new Sheet([['AED → INR', 25]]),
    'Monthly Trend': new Sheet([['Trend'], ['Month', 'Net Worth', 'Savings MoM', 'Note', 'AED/INR', 'Net Worth\n(INR)', '', 'Month'],
      [serial('2026-10-27'), 150, '', '', '=24', '=B3*E3', '', '=A3'],
      [new Date('2026-11-26T20:00:00Z'), 180, '=B4-B3', 'a note', '=25', '=B4*E4', '', '=A4'],
      ['', '', '', 'kept below']]),
  };
  const s = scripts(sheets, () => ({}));
  const rows = () => sheets['Monthly Trend'].rows;
  const before = JSON.stringify(rows());
  s.recordMonthEnd_(new Date('2026-12-30T19:20:00Z'));
  s.recordMonthEnd_(new Date('2026-12-31T08:00:00Z'));
  assert.equal(JSON.stringify(rows()), before, 'not the last day, or not yet night');

  s.recordMonthEnd_(lastNight);
  assert.deepEqual(rows()[4], [serial('2026-12-31'), 200, '=B5-B4', 'auto', '=25', '=B5*E5', '', '=A5']);
  assert.equal(rows()[5][3], 'kept below');
  const after = JSON.stringify(rows());
  s.recordMonthEnd_(lastNight);
  assert.equal(JSON.stringify(rows()), after, 'a month with a record is left alone');
});

test('Month-end snapshot: a typed Savings MoM is worked out, without the exchange rate\'s part', () => {
  const make = (logDay: string) => ({
    'Net Worth': new Sheet([['Asset', 'Location', 'Invested (INR)', 'Current Value (INR)'], ['Cash', 'UAE', 40000, 1], ['Funds', 'India', 15000, 1], ['GRAND TOTAL', '', 55000, 2]]),
    'Bank Balances': new Sheet([['AED → INR', 25]]),
    'Daily Log': new Sheet([['Date', 'Line', 'Invested (INR)', 'Current (INR)'],
      [logDay, 'Cash', 27500, 1], [logDay, 'Funds', 10000, 1], [logDay, 'Rate: AED → INR', '', 20], [logDay, 'Invested: eToro (USD)', 999, '']]),
    'Monthly Trend': new Sheet([['Month', 'Net Worth', 'Savings MoM', 'Note', 'AED/INR', 'Net Worth (INR)', 'Savings MoM (INR)'],
      [serial('2026-11-27'), 1875, 300, '', '=20', '=B2*E2', '=C2*E2']]),
  } as Record<string, Sheet>);
  // 1875 → 2200, and India's 10,000 went from 500 to 400 dirhams on the rate alone: 425 saved
  const near = make('2026-11-26');
  scripts(near, () => ({})).recordMonthEnd_(lastNight);
  assert.deepEqual(near['Monthly Trend'].rows[2], [serial('2026-12-31'), 2200, 425, 'auto', '=20', '=B3*E3', '=C3*E3']);
  // The rate typed on the row above, not a formula: the rate in use goes in
  const typedRate = make('2026-11-26');
  typedRate['Monthly Trend'].rows[1][4] = 20;
  scripts(typedRate, () => ({})).recordMonthEnd_(lastNight);
  assert.deepEqual(typedRate['Monthly Trend'].rows[2], [serial('2026-12-31'), 2200, 425, 'auto', 25, '=B3*E3', '=C3*E3']);
  const far = make('2026-12-10');
  scripts(far, () => ({})).recordMonthEnd_(lastNight);
  assert.equal(far['Monthly Trend'].rows[2][2], 325, 'no log near the record: the whole change');
});

test('Month-end snapshot: one that fails leaves the night\'s log in place, with a warning', () => {
  const sheets: Record<string, Sheet> = { 'Net Worth': worthTab() };
  const s = scripts(sheets, () => ({}));
  s.recordMonthEnd_ = () => { throw new Error('no rate'); };
  s.logDaily();
  assert.equal(sheets['Daily Log'].rows[1][1], 'Cash');
  assert.deepEqual(status(sheets, 'Daily log')?.slice(1, 3), ['Warning', 'The month’s snapshot wasn’t added: no rate']);
});

test('Month-end snapshot: rupees when that is what the sheet types; nothing added when a figure is missing', () => {
  const trend = () => new Sheet([['Month', 'Net Worth', 'Savings (MoM)', 'Note'], [serial('2026-10-27'), 4000, '', ''], [serial('2026-11-27'), 4500, '=B3-B2', '']]);
  const sheets: Record<string, Sheet> = { 'Net Worth': worthTab(), 'Monthly Trend': trend() };
  scripts(sheets, () => ({})).recordMonthEnd_(lastNight);
  assert.deepEqual(sheets['Monthly Trend'].rows[3], [serial('2026-12-31'), 5000, '=B4-B3', 'auto']);

  const broken: Record<string, Sheet> = { 'Net Worth': new Sheet([['Asset', 'Invested (INR)', 'Current Value (INR)'], ['GRAND TOTAL', '#N/A', 1]]), 'Monthly Trend': trend() };
  assert.throws(() => scripts(broken, () => ({})).recordMonthEnd_(lastNight), /no total invested/);
  assert.equal(broken['Monthly Trend'].rows.length, 3);
});

/* ---------- brokers ---------- */

const brokerTab = () => new Sheet([
  ['Symbol', 'Name', 'Type', 'Units', 'Invested ($)', 'Value ($)', 'P&L ($)', 'Refreshed'],
  ['AAA', 'A', 'Stocks', 10, 1500, 2300, 800, 'x'], ['BBB', 'B', 'Stocks', 5, 1000, 2100, 1100, 'x'],
  ['Cash', '', 'Cash', '', 50, 50, 0, 'x'], ['Total', '', '', '', 2550, 4450, 1900, 'x'],
]);

test('eToro: a holding without a live price keeps its last value; an empty statement is refused', () => {
  const sheets = { 'eToro Feed': brokerTab() };
  const s = scripts(sheets, () => ({}));
  s.etoroGet_ = (path: unknown) => {
    const p = String(path);
    if (p.startsWith('/trading')) return { clientPortfolio: { positions: [{ instrumentID: 1, units: 10, amount: 1500, isBuy: true, leverage: 1 }, { instrumentID: 2, units: 5, amount: 1000, isBuy: true, leverage: 1 }], credit: 50 } };
    if (p.includes('/rates')) return { rates: [{ instrumentID: 1, bid: 240, conversionRateBid: 1 }] };
    if (p.includes('instrument-types')) return { instrumentTypes: [] };
    return { instrumentDisplayDatas: [{ instrumentID: 1, symbolFull: 'AAA' }, { instrumentID: 2, symbolFull: 'BBB' }] };
  };
  runInNewContext('refreshEtoro()', s);
  const rows = sheets['eToro Feed'].rows;
  assert.equal(rows.find((r) => r[0] === 'BBB')?.[5], 2100, 'its last value, not its cost of 1000');
  assert.equal(rows.find((r) => r[0] === 'Total')?.[5], 2400 + 2100 + 50);
  assert.equal(status(sheets, 'eToro')?.[1], 'Warning');

  s.etoroGet_ = (path: unknown) => (String(path).startsWith('/trading') ? { clientPortfolio: { positions: [], credit: 0 } } : { rates: [] });
  const before = JSON.stringify(sheets['eToro Feed'].rows);
  assert.throws(() => runInNewContext('refreshEtoro()', s), /no holdings/);
  assert.equal(JSON.stringify(sheets['eToro Feed'].rows), before);
});

test('IBKR: deposits and withdrawals are kept in their own tab, added to what is there', () => {
  const sheets: Record<string, Sheet> = { 'IBKR Feed': brokerTab() };
  const s = scripts(sheets, () => ({}));
  // As the Flex XML's attributes: dates in yyyymmdd, amounts in the transaction's currency
  const statement = (tx: Record<string, string>[]) => ({
    base: 'USD', cash: 50, hasCash: true, cashTransactions: tx,
    positions: [{ symbol: 'AAA', description: 'A', assetCategory: 'STK', position: '10', positionValue: '2300', costBasisMoney: '1500', fxRateToBase: '1', levelOfDetail: 'SUMMARY' }],
  });
  s.fetchFlexStatement_ = () => ({});
  s.flexToPlain_ = () => statement([
    { type: 'Deposits/Withdrawals', settleDate: '20261003', amount: '2000', currency: 'USD', fxRateToBase: '1', description: 'CASH RECEIPTS', transactionID: '11', levelOfDetail: 'DETAIL' },
    { type: 'Deposits/Withdrawals', settleDate: '20261020', amount: '-500', currency: 'USD', fxRateToBase: '1', description: 'DISBURSEMENT', transactionID: '12', levelOfDetail: 'DETAIL' },
    { type: 'Deposits/Withdrawals', reportDate: '20261020', amount: '1500', currency: 'USD', levelOfDetail: 'SUMMARY' },
    { type: 'Dividends', settleDate: '20261010', amount: '12', currency: 'USD', transactionID: '13' },
    { type: 'Deposits/Withdrawals', settleDate: '20261101', amount: '1000', currency: 'AED', fxRateToBase: '0.2723', description: 'CASH RECEIPTS', transactionID: '14' },
  ]);
  runInNewContext('refreshIbkr()', s);
  const tab = () => sheets['IBKR Deposits'].rows.slice(1).filter((r) => r[0] !== '').map((r) => [r[0], Math.round(Number(r[1]) * 100) / 100, r[4]]);
  assert.deepEqual(tab(), [['2026-10-03', 2000, '11'], ['2026-10-20', -500, '12'], ['2026-11-01', 272.3, '14']], 'deposits only, in the base currency');

  // A later statement no longer reaching back to October: those rows stay, the new one is added, none twice
  s.flexToPlain_ = () => statement([
    { type: 'Deposits/Withdrawals', settleDate: '20261101', amount: '1000', currency: 'AED', fxRateToBase: '0.2723', transactionID: '14' },
    { type: 'Deposits/Withdrawals', settleDate: '20261105', amount: '300', currency: 'USD', fxRateToBase: '1', transactionID: '15' },
  ]);
  runInNewContext('refreshIbkr()', s);
  assert.deepEqual(tab().map((r) => r[2]), ['11', '12', '14', '15']);
  assert.equal(status(sheets, 'IBKR')?.[1], 'OK');
});

test('IBKR: what the account is charged is kept in its own tab, in the base currency, none twice', () => {
  const sheets: Record<string, Sheet> = { 'IBKR Feed': brokerTab() };
  const s = scripts(sheets, () => ({}));
  const statement = (tx: Record<string, string>[], trades: Record<string, string>[] | null) => ({
    base: 'USD', cash: 50, hasCash: true, cashTransactions: tx, trades,
    positions: [{ symbol: 'AAA', description: 'A', assetCategory: 'STK', position: '10', positionValue: '2300', costBasisMoney: '1500', fxRateToBase: '1', levelOfDetail: 'SUMMARY' }],
  });
  s.fetchFlexStatement_ = () => ({});
  s.flexToPlain_ = () => statement([
    { type: 'Withholding Tax', settleDate: '20261010', amount: '-3.6', currency: 'USD', fxRateToBase: '1', description: 'AAA US TAX', transactionID: '21' },
    { type: 'Dividends', settleDate: '20261010', amount: '12', currency: 'USD', transactionID: '22' },
    { type: 'Other Fees', settleDate: '20261003', amount: '-4.5', currency: 'USD', fxRateToBase: '1', description: 'MARKET DATA', transactionID: '23' },
    { type: 'Broker Interest Paid', settleDate: '20261005', amount: '-1.2', currency: 'USD', fxRateToBase: '1', transactionID: '24' },
    { type: 'Broker Interest Received', settleDate: '20261005', amount: '2', currency: 'USD', transactionID: '25' },
    { type: 'Bond Interest Paid', settleDate: '20261005', amount: '-40', currency: 'USD', transactionID: '26' },
    { type: 'Commission Adjustments', settleDate: '20261012', amount: '0.5', currency: 'USD', fxRateToBase: '1', transactionID: '27' },
    { type: 'Withholding Tax', reportDate: '20261010', amount: '-3.6', currency: 'USD', levelOfDetail: 'SUMMARY' },
  ], [
    { assetCategory: 'STK', symbol: 'AAA', buySell: 'BUY', quantity: '10', tradeDate: '20261002', currency: 'GBP', fxRateToBase: '1.3', ibCommission: '-3', ibCommissionCurrency: 'GBP', taxes: '-7.5', tradeID: '31', levelOfDetail: 'EXECUTION' },
    { assetCategory: 'STK', symbol: 'AAA', buySell: 'BUY', quantity: '10', tradeDate: '20261002', currency: 'GBP', fxRateToBase: '1.3', ibCommission: '-3', ibCommissionCurrency: 'GBP', levelOfDetail: 'ORDER' },
    { assetCategory: 'CASH', symbol: 'USD.AED', buySell: 'SELL', quantity: '-1000', tradeDate: '20261001', currency: 'AED', fxRateToBase: '0.2723', ibCommission: '-2', ibCommissionCurrency: 'USD', tradeID: '32', levelOfDetail: 'EXECUTION' },
  ]);
  runInNewContext('refreshIbkr()', s);
  const tab = () => sheets['IBKR Costs'].rows.slice(1).filter((r) => r[0] !== '').map((r) => [r[0], r[1], Math.round(Number(r[2]) * 100) / 100, r[5]]);
  assert.deepEqual(tab(), [
    ['2026-10-01', 'Currency conversion', 2, '32'],
    ['2026-10-02', 'Commissions', 3.9, '31'],
    ['2026-10-02', 'Transaction tax', 9.75, '31'],
    ['2026-10-03', 'Fees', 4.5, '23'],
    ['2026-10-05', 'Interest paid', 1.2, '24'],
    ['2026-10-10', 'Withholding tax', 3.6, '21'],
    ['2026-10-12', 'Commissions', -0.5, '27'],
  ], 'charges positive, a refund negative; dividends, interest received and summary lines left out');

  // The next morning's statement repeats some and adds one; a query without Trades still adds cash costs
  s.flexToPlain_ = () => statement([
    { type: 'Withholding Tax', settleDate: '20261010', amount: '-3.6', currency: 'USD', fxRateToBase: '1', transactionID: '21' },
    { type: 'Other Fees', settleDate: '20261103', amount: '-4.5', currency: 'USD', fxRateToBase: '1', transactionID: '41' },
  ], null);
  runInNewContext('refreshIbkr()', s);
  assert.deepEqual(tab().map((r) => r[3]), ['32', '31', '31', '23', '24', '21', '27', '41']);
  assert.equal(status(sheets, 'IBKR')?.[1], 'OK');
});

test('IBKR: a slow statement is waited for; one still not ready is collected by the next refresh', () => {
  const props: Record<string, string> = {};
  const asked: string[] = [];
  let busy = 0;
  const web: Fetch = (url) => {
    const step = /FlexWebService\/(\w+)/.exec(url)?.[1] ?? '';
    asked.push(step);
    if (step === 'SendRequest') return { text: '<FlexStatementResponse><Status>Success</Status><ReferenceCode>R1</ReferenceCode></FlexStatementResponse>' };
    return { text: busy-- > 0 ? '<FlexStatementResponse><Status>Warn</Status><ErrorCode>1019</ErrorCode></FlexStatementResponse>' : '<FlexQueryResponse/>' };
  };
  const s = scripts({}, web, props);

  // Two minutes of "still generating" is waited out
  busy = 8;
  assert.equal((s.fetchFlexStatement_() as { getName: () => string }).getName(), 'FlexQueryResponse');
  assert.equal(props.IBKR_FLEX_PENDING, undefined);

  // Longer than the wait: the request is kept, and the next refresh asks for it without starting another
  busy = 100;
  asked.length = 0;
  assert.throws(() => s.fetchFlexStatement_(), /still generating/);
  assert.match(props.IBKR_FLEX_PENDING, /^R1\|/);
  busy = 0;
  asked.length = 0;
  assert.equal((s.fetchFlexStatement_() as { getName: () => string }).getName(), 'FlexQueryResponse');
  assert.deepEqual(asked, ['GetStatement'], 'collected straight away');
  assert.equal(props.IBKR_FLEX_PENDING, undefined);

  // One kept from hours ago isn't used
  props.IBKR_FLEX_PENDING = 'OLD|' + (Date.now() - 2 * 3600e3);
  asked.length = 0;
  s.fetchFlexStatement_();
  assert.equal(asked[0], 'SendRequest');
});

test('IBKR: an empty statement is refused and the tab kept', () => {
  const sheets = { 'IBKR Feed': brokerTab() };
  const s = scripts(sheets, () => ({}));
  s.fetchFlexStatement_ = () => ({});
  s.flexToPlain_ = () => ({ base: 'USD', positions: [], cash: 0, hasCash: true });
  const before = JSON.stringify(sheets['IBKR Feed'].rows);
  assert.throws(() => runInNewContext('refreshIbkr()', s), /no holdings/);
  assert.equal(JSON.stringify(sheets['IBKR Feed'].rows), before);
  assert.equal(status(sheets, 'IBKR')?.[1], 'Error');
});

test('IBKR: the hourly check takes the statement once it carries the latest US session, then rests till the next', () => {
  const props: Record<string, string> = {};
  const sheets: Record<string, Sheet> = { 'IBKR Feed': brokerTab() };
  const s = scripts(sheets, () => ({}), props);
  let asOf = '2026-12-16';
  let fetched = 0;
  s.fetchFlexStatement_ = () => { fetched++; return {}; };
  s.flexToPlain_ = () => ({ asOf, base: 'USD', cash: 0, hasCash: true,
    positions: [{ symbol: 'AAA', description: 'A', assetCategory: 'STK', position: '10', positionValue: '2300', costBasisMoney: '1500', fxRateToBase: '1', levelOfDetail: 'SUMMARY' }] });
  const at = (iso: string) => s.refreshIbkrWhenOut(new Date(iso));

  // Fri 18 Dec: Thursday's session closes at 2:30am IST
  at('2026-12-18T01:30:00+05:30');
  assert.equal(fetched, 0, 'nothing before 2am IST');
  at('2026-12-18T02:10:00+05:30');
  assert.equal(fetched, 1);
  assert.equal(props.IBKR_FRESH_FOR, '2026-12-16', 'before the US close (2:30am IST), Wednesday\'s is the latest');
  at('2026-12-18T02:40:00+05:30');
  assert.equal(fetched, 2);
  assert.equal(props.IBKR_FRESH_FOR, '2026-12-16', 'still Wednesday\'s statement after the close: try again next hour');
  asOf = '2026-12-17';
  at('2026-12-18T03:40:00+05:30');
  assert.equal(fetched, 3);
  assert.equal(props.IBKR_FRESH_FOR, '2026-12-17');
  at('2026-12-18T04:40:00+05:30');
  at('2026-12-18T11:40:00+05:30');
  assert.equal(fetched, 3, 'rests once it has it');

  // Saturday morning IST has Friday's session; Sunday and Monday morning nothing new
  asOf = '2026-12-18';
  at('2026-12-19T03:10:00+05:30');
  assert.equal(props.IBKR_FRESH_FOR, '2026-12-18');
  const n = fetched;
  at('2026-12-20T03:10:00+05:30');
  at('2026-12-21T03:10:00+05:30');
  assert.equal(fetched, n);

  // A failed try is quiet till the window's last hour
  s.fetchFlexStatement_ = () => { throw new Error('IBKR is still generating the statement.'); };
  at('2026-12-23T03:10:00+05:30');
  assert.notEqual(status(sheets, 'IBKR')?.[1], 'Error');
  assert.throws(() => at('2026-12-23T11:10:00+05:30'), /still generating/);
  assert.equal(status(sheets, 'IBKR')?.[1], 'Error');
});

test('Key expiry: a typed date is checked and kept in the Keys tab, one row per key', () => {
  const sheets: Record<string, Sheet> = {};
  const s = scripts(sheets, () => ({}));
  assert.equal(s.parseExpiry_('2027-3-8'), '2027-03-08');
  assert.equal(s.parseExpiry_('  '), '');
  assert.throws(() => s.parseExpiry_('2027-02-30'), /isn’t a date/);
  assert.throws(() => s.parseExpiry_('next March'), /isn’t a date/);
  s.recordKeyExpiry_('eToro keys', '2027-03-18');
  s.recordKeyExpiry_('IBKR token', '');
  s.recordKeyExpiry_('eToro keys', '2027-06-18');
  assert.deepEqual(sheets.Keys.rows.filter((r) => r[0] !== ''), [['Key', 'Expires'], ['eToro keys', '2027-06-18'], ['IBKR token', '']]);
});
