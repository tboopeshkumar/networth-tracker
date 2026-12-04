/**
 * @OnlyCurrentDoc
 *
 * Daily gold and AED → INR rates into a "Rates Feed" tab.
 *
 * Paste into the same Apps Script project as NavFeed.gs (Extensions → Apps
 * Script → + → Script). NavFeed.gs's Net Worth menu has the items for it.
 * It runs on Google's servers under your account, so the rates stay fresh
 * even when nobody opens the sheet; nothing passes through the web app.
 *
 * The tab has one row per rate, found by its label in column A:
 *   A Rate   B Value   C Source   D Rate date   E Refreshed
 * Point the cells that use a rate at it, for example
 *   =VLOOKUP("Gold 22C (₹/g)", 'Rates Feed'!A:B, 2, FALSE)
 * The UAE 24K and 22K rates (AED per gram) are there too: 24K is Gulf News's
 * live price, 22K the Dubai rate its historical page publishes for the day.
 * The Gulf News rates (India 22C, UAE 24K and 22K) are read from the data the
 * pages embed (their tables only when that's missing), so a redesign doesn't
 * break them. If Gulf News fails altogether, they're estimated from the world
 * spot price instead, marked "Estimated from spot" in column C and as a
 * warning in Feed Status. The 24K rate can price gold
 * held in the UAE; a dealer buys back a little under it, e.g. 2.5% less:
 *   =ROUND(VLOOKUP("Gold 24K UAE (AED/g)", 'Rates Feed'!A:B, 2, FALSE) * (1 - 2.5%), 2)
 * Silver's world spot price, in AED per troy ounce, is there too
 * (gold-api.com's XAG price in dollars, at the dirham's 3.6725 peg). Price
 * silver held in the UAE at it less a dealer's spread, as gold, e.g. 2.7%:
 *   =ROUND(VLOOKUP("Silver UAE (AED/oz)", 'Rates Feed'!A:B, 2, FALSE) * (1 - 2.7%), 2)
 * Each day's rates are also kept in a "Rates History" tab, one row per day:
 *   A Date (text, yyyy-mm-dd)   B AED → INR   C Gold 22C (₹/g)   D Gold 999 (₹/g)
 *   E Gold 24K UAE (AED/g)   F Gold 22K UAE (AED/g)   G Silver UAE (AED/oz)
 * The first run fills in what the sources hold at once: about six months of
 * Gulf News's India 22C and Dubai 22K rates, and Google Finance's past
 * USD → INR closes. The web app charts it. Rows older than 400 days are removed.
 *
 * A rate that fails to fetch, or comes back far from its previous value,
 * keeps its previous value, so nothing that depends on it breaks; column E
 * then shows the last good refresh, and the Feed Status tab says why.
 */

const RATES_TAB = 'Rates Feed';
const RATES_HEADERS = ['Rate', 'Value', 'Source', 'Rate date', 'Refreshed'];
const GOLD_LABEL = 'Gold 22C (₹/g)';
const GOLD999_LABEL = 'Gold 999 (₹/g)';
const AED_LABEL = 'AED → INR';
const GOLD_UAE_LABEL = 'Gold 24K UAE (AED/g)';
const GOLD22_UAE_LABEL = 'Gold 22K UAE (AED/g)';
const SILVER_UAE_LABEL = 'Silver UAE (AED/oz)';
const GOLD_URL = 'https://gulfnews.com/gold-forex/india-gold-prices';
const GOLD_UAE_URL = 'https://gulfnews.com/gold-forex';
const GOLD_UAE_HISTORY_URL = 'https://gulfnews.com/gold-forex/historical-gold-rates';
const IBJA_URL = 'https://ibjarates.com/';
const SILVER_URL = 'https://api.gold-api.com/price/XAG';
const GOLD_SPOT_URL = 'https://api.gold-api.com/price/XAU';
const TROY_OZ_G = 31.1035;
// Measured over 91 days to Dec 2026: Dubai 24K ran 1.36% over the previous day's spot,
// and 22K is always 92.6% of 24K. Only for estimates when Gulf News can't be read.
const UAE_24K_OVER_SPOT = 1.0136;
const UAE_22K_OF_24K = 0.926;
// India 22C ran about 6% over spot in rupees (import duty and GST), drifting 3-7%, Jun-Dec 2026
const INDIA_22C_OVER_SPOT = 1.06;
const AED_USD_PEG = 3.6725;
const HISTORY_TAB = 'Rates History';
const RATE_LABELS = [GOLD_LABEL, GOLD999_LABEL, AED_LABEL, GOLD_UAE_LABEL, GOLD22_UAE_LABEL, SILVER_UAE_LABEL];
const HISTORY_LABELS = [AED_LABEL, GOLD_LABEL, GOLD999_LABEL, GOLD_UAE_LABEL, GOLD22_UAE_LABEL, SILVER_UAE_LABEL];
const HISTORY_KEEP_DAYS = 400;
// The rates are Indian ones, refreshed on an IST schedule: their days are IST days
const RATES_ZONE = 'Asia/Kolkata';

function setupRatesFeed() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(RATES_TAB);
  if (!sh) sh = ss.insertSheet(RATES_TAB);
  sh.getRange(1, 1, 1, RATES_HEADERS.length).setValues([RATES_HEADERS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  for (const label of RATE_LABELS) rateRow_(sh, label);
  sh.getRange('D:D').setNumberFormat('d mmm yyyy');
  sh.getRange('E:E').setNumberFormat('d mmm yyyy h:mm');
  return sh;
}

/** Row number of a rate's label, adding it at the end if missing. */
function rateRow_(sh, label) {
  const labels = sh.getRange(1, 1, Math.max(sh.getLastRow(), 1), 1).getValues();
  const i = labels.findIndex(([v]) => String(v).trim() === label);
  if (i >= 0) return i + 1;
  const row = sh.getLastRow() + 1;
  sh.getRange(row, 1).setValue(label);
  return row;
}

// A rate that moved more than this since the last refresh is more likely a misread page than the market
const RATE_MAX_JUMP = 0.15;

function refreshRates() {
  runFeed_('Gold & AED rates', refreshRates_);
}

/**
 * The AED → INR rate alone, early each morning, so a currency move shows in
 * the web app from the start of the day rather than from the 11am run. Gold
 * waits for that run: the day's Indian prices aren't set this early.
 */
function refreshAedRate() {
  runFeed_('AED rate (morning)', (warn) => refreshRates_(warn, [AED_LABEL]));
}

/**
 * Each rate on its own: one that fails to fetch, or comes back far from its
 * previous value, keeps the previous value and is reported as a warning. Only
 * when every rate fails does the run count as an error.
 */
function refreshRates_(warn, labels) {
  const only = labels || RATE_LABELS;
  const sh = SpreadsheetApp.getActive().getSheetByName(RATES_TAB) || setupRatesFeed();
  const today = Utilities.formatDate(new Date(), RATES_ZONE, 'yyyy-MM-dd');
  // label → { 'yyyy-mm-dd': value }, for the Rates History tab
  const history = {};
  const keep = (label, key, value) => { (history[label] = history[label] || {})[key] = value; };
  let fresh = 0;
  const put = (label, fetch) => {
    try {
      const r = fetch();
      // A source's own dated history goes in even when today's value is held back below
      for (const h of r.history || []) keep(label, dayKey_(h.ymd), h.value);
      const row = rateRow_(sh, label);
      const was = sh.getRange(row, 2).getValue();
      if (!(r.value > 0)) throw new Error('got ' + r.value);
      if (typeof was === 'number' && was > 0 && Math.abs(r.value / was - 1) > RATE_MAX_JUMP) {
        throw new Error(r.value + ' is far from the previous ' + was + '; kept the previous value. Check ' + r.source + ', then refresh again');
      }
      const date = r.ymd ? rateDay_(r.ymd) : new Date();
      sh.getRange(row, 2, 1, 4).setValues([[r.value, r.source, date, new Date()]]);
      keep(label, r.ymd ? dayKey_(r.ymd) : today, r.value);
      fresh++;
    } catch (e) {
      warn(label + ' not refreshed: ' + e.message + '.');
    }
  };
  if (only.includes(AED_LABEL)) put(AED_LABEL, () => fetchAedInr_(sh));
  // Gulf News, or failing that an estimate from the world spot price (US dollars a troy
  // ounce, turned into the rate by `price`), said so in Feed Status
  let spot = null;
  const orSpot = (label, read, price) => () => {
    try {
      return read();
    } catch (e) {
      let value;
      try {
        spot = spot || parseSpot_(fetchPage_(GOLD_SPOT_URL, 'gold-api.com'), 'gold');
        value = Math.round(price(spot.usd) * 100) / 100;
      } catch (e2) {
        throw new Error(e.message + ', and no spot price to estimate from (' + e2.message + ')');
      }
      warn(label + ': ' + e.message + '; estimated from the world spot price instead.');
      return { value, ymd: spot.ymd, source: 'Estimated from spot (gold-api.com)' };
    }
  };
  const aedPerGram = (usd) => usd * AED_USD_PEG / TROY_OZ_G * UAE_24K_OVER_SPOT;
  const inrPerGram = (usd) => {
    const aed = sh.getRange(rateRow_(sh, AED_LABEL), 2).getValue();
    if (!(typeof aed === 'number' && aed > 0)) throw new Error('no AED → INR rate to convert it');
    return usd * aed * AED_USD_PEG / TROY_OZ_G * INDIA_22C_OVER_SPOT;
  };
  if (only.includes(GOLD_LABEL)) put(GOLD_LABEL, orSpot(GOLD_LABEL, fetchGold22_, inrPerGram));
  if (only.includes(GOLD999_LABEL)) put(GOLD999_LABEL, fetchGold999_);
  if (only.includes(GOLD_UAE_LABEL)) put(GOLD_UAE_LABEL, orSpot(GOLD_UAE_LABEL, () => parseGoldUae_(fetchGoldUaePage_(), 24), aedPerGram));
  if (only.includes(GOLD22_UAE_LABEL)) put(GOLD22_UAE_LABEL, orSpot(GOLD22_UAE_LABEL, () => parseGoldUaeHistory_(fetchPage_(GOLD_UAE_HISTORY_URL, 'Gulf News'), '22K'), (usd) => aedPerGram(usd) * UAE_22K_OF_24K));
  if (only.includes(SILVER_UAE_LABEL)) put(SILVER_UAE_LABEL, fetchSilverUae_);
  if (!fresh) throw new Error('No rate could be refreshed, so the previous ones were kept.');

  if (only.includes(AED_LABEL)) try {
    for (const h of fetchAedHistory_(sh)) if (!(history[AED_LABEL] && history[AED_LABEL][h.key])) keep(AED_LABEL, h.key, h.value);
  } catch (e) {
    warn('Past AED → INR rates not fetched: ' + e.message + '.');
  }
  try {
    updateRateHistory_(history);
  } catch (e) {
    warn('Rates History not updated: ' + e.message + '.');
  }
}

/** "yyyy-mm-dd" for a [y, m, d] day. */
const dayKey_ = ([y, m, d]) => y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');

/**
 * Merges new values into the Rates History tab, one row per day. Values
 * already there stay unless the same day has a new one; nothing is removed
 * but rows older than HISTORY_KEEP_DAYS.
 *   history: label → { 'yyyy-mm-dd': value }
 */
function updateRateHistory_(history) {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(HISTORY_TAB) || ss.insertSheet(HISTORY_TAB);
  const headers = ['Date', ...HISTORY_LABELS];
  const rows = {};
  const last = sh.getLastRow();
  const width = Math.max(sh.getLastColumn(), headers.length);
  if (last > 1) {
    const vals = sh.getRange(1, 1, last, width).getValues();
    const head = vals[0].map((h) => String(h).trim());
    for (const r of vals.slice(1)) {
      const key = String(r[0]).trim();
      if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) continue;
      rows[key] = rows[key] || {};
      head.forEach((h, i) => { if (i && h && typeof r[i] === 'number') rows[key][h] = r[i]; });
    }
  }
  for (const label of Object.keys(history)) {
    for (const key of Object.keys(history[label])) (rows[key] = rows[key] || {})[label] = history[label][key];
  }
  const cutoff = Utilities.formatDate(new Date(Date.now() - HISTORY_KEEP_DAYS * 86400000), RATES_ZONE, 'yyyy-MM-dd');
  const keys = Object.keys(rows).filter((k) => k >= cutoff).sort();
  const out = [headers, ...keys.map((k) => [k, ...HISTORY_LABELS.map((l) => (l in rows[k] ? rows[k][l] : ''))])];

  // Text, so a date is the same day whatever zone reads it
  sh.getRange('A:A').setNumberFormat('@');
  if (last) sh.getRange(1, 1, last, width).clearContent();
  sh.getRange(1, 1, out.length, headers.length).setValues(out);
  sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  sh.setFrozenRows(1);
}

/* ---------- 22C gold, India (Gulf News) ---------- */

function fetchGold22_() {
  return parseGold22_(fetchPage_(GOLD_URL, 'Gulf News'));
}

// The page's own data behind its history table first: about six months of dated
// rates, today's included. Without it, its two tables: a dated history whose first
// row is the latest day (preferred, as it carries the date), and today's prices by
// time of day.
function parseGold22_(html) {
  const data = embeddedHistory_(html, 22);
  if (data) return Object.assign(data, { source: 'Gulf News' });
  const tables = (html.match(/<table[\s\S]*?<\/table>/gi) || []).map(tableRows_);
  const number = (s) => {
    const m = /^\d[\d,]*(\.\d+)?/.exec(s || '');
    return m ? Number(m[0].replace(/,/g, '')) : NaN;
  };

  for (const rows of tables) {
    const head = rows[0] || [];
    const col = head.findIndex((c) => /^22\s*(carat|k)\b/i.test(c));
    if (col < 0 || !/^date$/i.test(head[0] || '')) continue;
    // Newest first; every dated row also goes into the Rates History tab
    const history = rows.slice(1)
      .map((r) => ({ ymd: parseDayMonth_(r[0]), value: number(r[col]) }))
      .filter((h) => h.ymd && h.value > 0);
    if (history.length) return { value: history[0].value, ymd: history[0].ymd, source: 'Gulf News', history };
  }

  // Fallback: today's table, latest of morning/afternoon/evening
  for (const rows of tables) {
    const r = rows.find((x) => /^22\s*carat/i.test(x[0] || ''));
    if (!r) continue;
    const today = r.slice(1, 4).map(number).filter((v) => v > 0);
    if (today.length) return { value: today[today.length - 1], ymd: null, source: 'Gulf News (today)' };
  }
  throw new Error('22 Carat price not found on the Gulf News page');
}

function tableRows_(table) {
  return (table.match(/<tr[\s\S]*?<\/tr>/gi) || []).map((tr) =>
    (tr.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) || []).map((cell) =>
      cell.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim()));
}

/** "19th Sept 2026" → [2026, 9, 19] */
function parseDayMonth_(s) {
  const m = /^(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]{3})[A-Za-z]*\.?\s+(\d{4})$/.exec((s || '').trim());
  if (!m) return null;
  const mon = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(m[2].toLowerCase());
  return mon < 0 ? null : [Number(m[3]), mon + 1, Number(m[1])];
}

/** The day itself as a DATE formula; a JS Date would shift with the script's time zone. */
function rateDay_([y, m, d]) {
  return '=DATE(' + y + ',' + m + ',' + d + ')';
}

/* ---------- 24K and 22K gold, UAE (Gulf News) ---------- */

function fetchGoldUaePage_() {
  return fetchPage_(GOLD_UAE_URL, 'Gulf News');
}

function fetchPage_(url, name) {
  const res = UrlFetchApp.fetch(url, { muteHttpExceptions: true, followRedirects: true });
  if (res.getResponseCode() !== 200) throw new Error(name + ' returned HTTP ' + res.getResponseCode());
  return res.getContentText();
}

/**
 * The Dubai rate for a carat ('24K', '22K'…) from Gulf News's historical
 * page, today's updated through the day. The newest is the value; the rest go
 * into Rates History. Read from the data the page embeds, or failing that its
 * table: Date | 24K | 22K | 21K | 18K | 14K, newest first, about 30 days.
 */
function parseGoldUaeHistory_(html, carat) {
  const data = embeddedHistory_(html, carat);
  if (data) return Object.assign(data, { source: 'Gulf News UAE (Dubai rate)' });
  for (const rows of (html.match(/<table[\s\S]*?<\/table>/gi) || []).map(tableRows_)) {
    const head = (rows[0] || []).map((h) => h.toUpperCase());
    const col = head.indexOf(String(carat).toUpperCase());
    if (head[0] !== 'DATE' || col < 0) continue;
    const history = rows.slice(1)
      .map((r) => ({ ymd: parseDayMonth_(r[0]), value: Number(String(r[col] || '').replace(/,/g, '')) }))
      .filter((h) => h.ymd && h.value > 0)
      .sort((a, b) => dayKey_(b.ymd).localeCompare(dayKey_(a.ymd)));
    if (history.length) return { value: history[0].value, ymd: history[0].ymd, source: 'Gulf News UAE (Dubai rate)', history };
  }
  throw new Error(carat + ' price not found in the Gulf News historical gold rates');
}

/**
 * The page's live price for a carat, 24 by default (OGold's, moving with the
 * market through the day), which dealers' buyback prices track most closely.
 * Without it, the "UAE Gold Rates (AED/g)" table of Dubai retail rates: the latest of today's
 * morning, afternoon and evening prices, or yesterday's before the morning
 * one is out. The day comes from the date beside that table's title.
 */
function parseGoldUae_(html, carat) {
  const k = carat || 24;
  const text = html.replace(/<[^>]+>/g, ' ').replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ');
  const title = text.search(/UAE Gold Rates/i);
  const dated = title < 0 ? null : /(\d{1,2}(?:st|nd|rd|th)?\s+[A-Za-z]{3,9}\.?\s+\d{4})/.exec(text.slice(title, title + 300));
  const day = dated ? parseDayMonth_(dated[1]) : null;
  const number = (v) => { const n = Number(String(v || '').replace(/,/g, '')); return n > 0 ? n : 0; };

  // The data behind the live table: { data: { carat24, carat22, … }, lastUpdated }
  const ogold = embeddedJson_(html, 'ogoldApiData');
  const live = ogold && ogold.data ? Number(ogold.data['carat' + k]) : 0;
  if (live > 0) {
    const at = ogold.lastUpdated ? new Date(ogold.lastUpdated) : null;
    const ymd = at && !isNaN(at) ? Utilities.formatDate(at, RATES_ZONE, 'yyyy-MM-dd').split('-').map(Number) : day;
    return { value: live, ymd, source: 'Gulf News UAE (live)' };
  }

  const tables = (html.match(/<table[\s\S]*?<\/table>/gi) || []).map(tableRows_);
  // Live: a header row of "24 Carat 24K", "22 Carat 22K"…, the prices under it
  for (const rows of tables) {
    const col = (rows[0] || []).findIndex((h) => new RegExp('^' + k + '\\s*carat\\s*' + k + 'k$', 'i').test(h));
    const value = col < 0 ? 0 : number((rows[1] || [])[col]);
    if (value > 0) return { value, ymd: day, source: 'Gulf News UAE (live)' };
  }

  for (const rows of tables) {
    const head = (rows[0] || []).map((h) => h.toLowerCase());
    const yesterday = head.indexOf('yesterday');
    if (head[0] !== 'type' || yesterday < 0) continue;
    const r = rows.find((x) => new RegExp('^' + k + '\\s*carat', 'i').test(x[0] || ''));
    if (!r) continue;
    const today = ['morning', 'afternoon', 'evening'].map((h) => [h, number(r[head.indexOf(h)])]).filter(([, v]) => v > 0);
    if (today.length) {
      const [when, value] = today[today.length - 1];
      return { value, ymd: day, source: 'Gulf News UAE (' + when + ')' };
    }
    if (number(r[yesterday]) > 0) {
      const prev = day ? new Date(Date.UTC(day[0], day[1] - 1, day[2] - 1)) : null;
      return { value: number(r[yesterday]), ymd: prev && [prev.getUTCFullYear(), prev.getUTCMonth() + 1, prev.getUTCDate()], source: 'Gulf News UAE (yesterday)' };
    }
  }
  throw new Error(k + ' Carat price not found in the UAE gold rates on the Gulf News page');
}

/**
 * A Gulf News gold page's own data behind its history table, for a carat
 * ('22K', 22…): [{ date: 'yyyy-mm-dd', carat24, carat22, … }], about six
 * months. The newest as { value, ymd }, all of it as history, newest first;
 * null when the page doesn't have it.
 */
function embeddedHistory_(html, carat) {
  const data = embeddedJson_(html, 'historicalGoldApiData');
  if (!Array.isArray(data)) return null;
  const key = 'carat' + String(carat).replace(/k$/i, '');
  const history = data
    .map((d) => ({ ymd: /^\d{4}-\d{2}-\d{2}$/.test(d && d.date) ? d.date.split('-').map(Number) : null, value: Number(d && d[key]) }))
    .filter((h) => h.ymd && h.value > 0)
    .sort((a, b) => dayKey_(b.ymd).localeCompare(dayKey_(a.ymd)));
  return history.length ? { value: history[0].value, ymd: history[0].ymd, history } : null;
}

/**
 * The JSON value a page embeds under "key": (an object or array), read by
 * matching its brackets; null when it isn't there or doesn't parse.
 */
function embeddedJson_(html, key) {
  const at = html.indexOf('"' + key + '":');
  if (at < 0) return null;
  const start = at + key.length + 3;
  const open = html[start];
  if (open !== '{' && open !== '[') return null;
  let depth = 0, inString = false;
  for (let i = start; i < html.length; i++) {
    const c = html[i];
    if (inString) {
      if (c === '\\') i++;
      else if (c === '"') inString = false;
    } else if (c === '"') inString = true;
    else if (c === '{' || c === '[') depth++;
    else if (c === '}' || c === ']') {
      if (--depth === 0) {
        try { return JSON.parse(html.slice(start, i + 1)); } catch (e) { return null; }
      }
    }
  }
  return null;
}

/* ---------- Silver, world spot in AED (gold-api.com) ---------- */

function fetchSilverUae_() {
  const res = UrlFetchApp.fetch(SILVER_URL, { muteHttpExceptions: true, followRedirects: true });
  if (res.getResponseCode() !== 200) throw new Error('gold-api.com returned HTTP ' + res.getResponseCode());
  return parseSilver_(res.getContentText());
}

/** The XAG spot price, in US dollars per troy ounce, as AED at the peg. */
function parseSilver_(json) {
  const { usd, ymd } = parseSpot_(json, 'silver');
  return { value: Math.round(usd * AED_USD_PEG * 100) / 100, ymd, source: 'gold-api.com (spot)' };
}

/**
 * A gold-api.com price: US dollars per troy ounce, and its day, in
 * RATES_ZONE like the other rates.
 */
function parseSpot_(json, metal) {
  let j;
  try { j = JSON.parse(json); } catch (e) { throw new Error('gold-api.com sent something other than JSON'); }
  const usd = Number(j && j.price);
  if (!(usd > 0) || (j.currency && j.currency !== 'USD')) throw new Error('no ' + metal + ' price in dollars from gold-api.com');
  const at = j.updatedAt ? new Date(j.updatedAt) : null;
  const ymd = at && !isNaN(at) ? Utilities.formatDate(at, RATES_ZONE, 'yyyy-M-d').split('-').map(Number) : null;
  return { usd, ymd };
}

/* ---------- 999 gold, India (IBJA) ---------- */

/**
 * The rate sovereign gold bonds are redeemed at: the simple average of the
 * IBJA 999 closing price over the previous three business days. IBJA
 * publishes per 10 grams; this returns per gram.
 */
function fetchGold999_() {
  const res = UrlFetchApp.fetch(IBJA_URL, { muteHttpExceptions: true, followRedirects: true });
  if (res.getResponseCode() !== 200) throw new Error('IBJA returned HTTP ' + res.getResponseCode());
  return parseIbja999_(res.getContentText());
}

function parseIbja999_(html) {
  const tables = (html.match(/<table[\s\S]*?<\/table>/gi) || []).map(tableRows_);
  let closes = null;
  for (const rows of tables) {
    const dated = rows.map((r) => {
      const m = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec((r[0] || '').trim());
      const per10g = Number((r[1] || '').replace(/,/g, ''));
      return m && per10g > 0 ? { ymd: [Number(m[3]), Number(m[2]), Number(m[1])], per10g } : null;
    }).filter(Boolean);
    // Both an AM and a PM table are published; the closing (PM) one comes last
    if (dated.length >= 3) closes = dated;
  }
  if (!closes) throw new Error('No 999 rate table found on the IBJA page');

  const used = closes.slice(0, 3);
  const avg = used.reduce((a, d) => a + d.per10g, 0) / used.length / 10;
  return { value: Math.round(avg * 100) / 100, ymd: used[0].ymd, source: 'IBJA 999, 3-day average' };
}

/* ---------- AED → INR ---------- */

// Google Finance's USD → INR over the AED peg, the same as the sheet's formula.
// Apps Script can't call GOOGLEFINANCE directly, so it's evaluated in a spare
// cell of this tab, read, and cleared.
function fetchAedInr_(sh) {
  const cell = sh.getRange(1, RATES_HEADERS.length + 2);
  try {
    cell.setFormula('=GOOGLEFINANCE("CURRENCY:USDINR")');
    SpreadsheetApp.flush();
    const usdInr = cell.getValue();
    if (typeof usdInr !== 'number' || !(usdInr > 0)) throw new Error('Google Finance gave ' + usdInr);
    return { value: usdInr / AED_USD_PEG, ymd: null, source: 'Google Finance' };
  } finally {
    cell.clearContent();
  }
}

/**
 * Past USD → INR closes from Google Finance, over the AED peg: about the last
 * five weeks. Evaluated in spare cells of this tab, read as text dates and
 * numbers, and cleared, like fetchAedInr_.
 *   → [{ key: 'yyyy-mm-dd', value }]
 */
function fetchAedHistory_(sh) {
  const cell = sh.getRange(1, RATES_HEADERS.length + 4);
  try {
    cell.setFormula('=LET(g, GOOGLEFINANCE("CURRENCY:USDINR", "price", TODAY()-35, TODAY()), '
      + '{ARRAYFORMULA(IFERROR(TEXT(INDEX(g, 0, 1), "yyyy-mm-dd"), "")), ARRAYFORMULA(IFERROR(INDEX(g, 0, 2) / ' + AED_USD_PEG + ', ""))})');
    SpreadsheetApp.flush();
    const out = sh.getRange(1, RATES_HEADERS.length + 4, 45, 2).getValues()
      .filter(([k, v]) => /^\d{4}-\d{2}-\d{2}$/.test(String(k)) && typeof v === 'number' && v > 0)
      .map(([k, v]) => ({ key: String(k), value: v }));
    if (!out.length) throw new Error('Google Finance returned no history');
    return out;
  } finally {
    cell.clearContent();
  }
}

/* ---------- schedule ---------- */

// Indian gold rates are set each morning; 11am IST picks up the day's rate.
// The AED rate also refreshes on its own at 7am IST (5:30am UAE), with the NAVs.
function installRatesTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => ['refreshRates', 'refreshAedRate'].includes(t.getHandlerFunction()))
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('refreshAedRate').timeBased().everyDays(1).atHour(7).inTimezone('Asia/Kolkata').create();
  ScriptApp.newTrigger('refreshRates').timeBased().everyDays(1).atHour(11).inTimezone('Asia/Kolkata').create();
  SpreadsheetApp.getActive().toast('The AED rate will refresh every day around 7am IST, and gold with it again around 11am IST.', 'Net Worth', 8);
}
