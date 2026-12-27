/**
 * @OnlyCurrentDoc
 *
 * A nightly record of every Net Worth line, into a "Daily Log" tab, so the
 * web app can show what changed since yesterday.
 *
 * Paste into the same Apps Script project as NavFeed.gs (Extensions → Apps
 * Script → + → Script). NavFeed.gs's Net Worth menu has the items for it.
 * It only reads and writes this spreadsheet: nothing is fetched or sent.
 *
 * One row per line per day:
 *   A Date (text, yyyy-mm-dd)   B Line   C Invested (INR)   D Current (INR)
 * The AED → INR rate is logged too, as a line named "Rate: AED → INR" with
 * the rate under Current, and each broker feed's total invested, as lines
 * such as "Invested: eToro (USD)" with the amount under Invested; the web app
 * turns the day-to-day changes into what went in each month. Running it twice in a day replaces that day's rows,
 * and rows older than 400 days are removed.
 *
 * On the last night of a month it also adds the month's row to Monthly Trend,
 * if there isn't one yet: today's total invested, with the note "auto". The
 * row is laid out as the app's Snapshot does it, formulas copied from the row
 * above, and where they're typed instead, the AED/INR rate and Savings MoM
 * (AED), the latter without the exchange rate's part. A month that already has a record is left alone.
 */

const DAILY_TAB = 'Daily Log';
const DAILY_HEADERS = ['Date', 'Line', 'Invested (INR)', 'Current (INR)'];
const DAILY_RATE = 'Rate: AED → INR';
const DAILY_KEEP_DAYS = 400;
// The day a run belongs to. Named outright: the spreadsheet's own zone can come back invalid.
const DAILY_ZONE = 'Asia/Dubai';

function setupDailyLog() {
  const ss = SpreadsheetApp.getActive();
  let sh = ss.getSheetByName(DAILY_TAB);
  if (!sh) sh = ss.insertSheet(DAILY_TAB);
  sh.getRange(1, 1, 1, DAILY_HEADERS.length).setValues([DAILY_HEADERS]).setFontWeight('bold');
  sh.setFrozenRows(1);
  // Text, so a date is the same day whatever zone reads it
  sh.getRange('A:A').setNumberFormat('@');
  sh.getRange('C:D').setNumberFormat('#,##0.00');
  return sh;
}

function logDaily() {
  runFeed_('Daily log', (warn) => {
    logDaily_();
    try {
      recordMonthEnd_(new Date());
    } catch (e) {
      // The night's log is in; only the snapshot is missing, and the app asks for it
      warn('The month’s snapshot wasn’t added: ' + e.message);
    }
  });
}

function logDaily_() {
  const sh = SpreadsheetApp.getActive().getSheetByName(DAILY_TAB) || setupDailyLog();
  SpreadsheetApp.flush();
  const now = new Date();
  const day = Utilities.formatDate(now, DAILY_ZONE, 'yyyy-MM-dd');
  const cutoff = Utilities.formatDate(new Date(now.getTime() - DAILY_KEEP_DAYS * 86400000), DAILY_ZONE, 'yyyy-MM-dd');

  const rows = dailyLines_().map(([line, invested, current]) => [day, line, invested, current]);
  if (!rows.length) throw new Error('Daily log: the Net Worth tab has no lines');
  const rate = dailyAedInr_();
  if (rate) rows.push([day, DAILY_RATE, '', rate]);
  for (const [broker, tab] of [['eToro', 'eToro Feed'], ['IBKR', 'IBKR Feed']]) {
    const inv = dailyBrokerInvested_(tab);
    if (inv) rows.push([day, 'Invested: ' + broker + ' (' + inv.currency + ')', inv.amount, '']);
  }

  // Rows are in date order: today's (a rerun) are at the end, the oldest at the top
  const dates = sh.getLastRow() > 1
    ? sh.getRange(2, 1, sh.getLastRow() - 1, 1).getValues().map(([v]) => String(v))
    : [];
  const today = dates.indexOf(day);
  if (today >= 0) sh.deleteRows(today + 2, dates.length - today);
  sh.getRange(sh.getLastRow() + 1, 1, rows.length, DAILY_HEADERS.length).setValues(rows);
  // Pruned after writing, so the tab is never emptied (Sheets refuses to delete every row)
  const old = dates.filter((d) => d && d < cutoff).length;
  if (old > 0) sh.deleteRows(2, old);
}

/* ---------- the month's snapshot ---------- */

/**
 * Adds this month's Monthly Trend row, late on the month's last day (UAE
 * time), unless the month already has one. Earlier in the day it does nothing,
 * so running the log by hand doesn't get in before you've updated balances.
 */
function recordMonthEnd_(now) {
  const dayOf = (d) => Utilities.formatDate(d, DAILY_ZONE, 'yyyy-MM-dd');
  const day = dayOf(now);
  if (dayOf(new Date(now.getTime() + 86400000)).slice(8) !== '01') return;
  if (Number(Utilities.formatDate(now, DAILY_ZONE, 'H')) < 22) return;

  const sh = SpreadsheetApp.getActive().getSheetByName('Monthly Trend');
  if (!sh) return;
  const g = sh.getDataRange().getValues();
  const norm = (v) => String(v).replace(/\s+/g, ' ').trim().toLowerCase();
  const head = g.findIndex((r) => r.some((v) => norm(v) === 'month') && r.some((v) => /^net worth\b/.test(norm(v))));
  if (head < 0) throw new Error('the Monthly Trend table (Month, Net Worth) was not found.');
  const col = (re) => g[head].findIndex((v) => re.test(norm(v)));
  const month = col(/^month$/);
  const inr = col(/^net worth ?\(inr\)$/);
  const plain = col(/^net worth( ?\(aed\))?$/);
  const note = col(/^note$/);
  const rateCol = col(/^aed ?(→|\/|to) ?inr$/);
  const savings = col(/^savings mom( ?\(aed[^)]*\))?$/);

  // Records: a date, and a figure beside it
  const filled = (r, c) => c >= 0 && r[c] !== '' && r[c] !== undefined;
  let last = -1;
  for (let i = head + 1; i < g.length; i++) {
    const m = trendDay_(g[i][month]).slice(0, 7);
    if (!m || !(filled(g[i], plain) || filled(g[i], inr))) continue;
    if (m >= day.slice(0, 7)) return;
    last = i;
  }
  if (last < 0) throw new Error('Monthly Trend has no earlier record to copy the layout from.');

  // Write the column that's typed, never one worked out by a formula. Beside a
  // Net Worth (INR), the plain Net Worth is in AED.
  const width = Math.max(sh.getLastColumn(), g[head].length);
  const formulas = sh.getRange(last + 1, 1, 1, width).getFormulas()[0];
  const typed = (c) => c >= 0 && !formulas[c];
  const plainIsAed = inr >= 0 || (plain >= 0 && /\(aed\)/.test(norm(g[head][plain])));
  const target = typed(plain) ? plain : typed(inr) ? inr : -1;
  if (target < 0 || (plainIsAed && target === plain && inr >= 0 && typed(inr))) throw new Error('couldn’t tell which Net Worth column is typed in Monthly Trend.');
  let worth = totalInvested_();
  let saved = null;
  const rate = dailyAedInr_();
  if (target === plain && plainIsAed) {
    if (!rate) throw new Error('no AED → INR rate on Bank Balances right now.');
    worth /= rate;
    if (savings >= 0 && typed(savings) && typeof g[last][plain] === 'number') {
      saved = worth - g[last][plain] - rateEffect_(trendDay_(g[last][month]), rate);
    }
  }

  // Everything is known: add the row, as a copy of the one above with this month's figures
  const at = last + 2;
  sh.insertRowAfter(last + 1);
  sh.getRange(last + 1, 1, 1, width).copyTo(sh.getRange(at, 1, 1, width));
  const [y, m, d] = day.split('-').map(Number);
  const values = { [month]: Date.UTC(y, m - 1, d) / 86400000 + 25569, [target]: Math.round(worth) };
  if (rate && typed(rateCol)) values[rateCol] = rate;
  if (saved !== null) values[savings] = Math.round(saved);
  if (note >= 0) values[note] = 'auto';
  for (let c = 0; c < width; c++) {
    if (c in values) sh.getRange(at, c + 1).setValue(values[c]);
    else if (!formulas[c]) sh.getRange(at, c + 1).clearContent();
  }
}

/**
 * How far the AED → INR rate alone has moved the total in dirhams since `day`:
 * what the log had in India around then, at that day's rate and at today's. 0
 * when the log has nothing within 3 days of it.
 */
function rateEffect_(day, rateNow) {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(DAILY_TAB);
  if (!sh || !day) return 0;
  const log = sh.getDataRange().getValues().slice(1).map((r) => [trendDay_(r[0]) || String(r[0]).trim(), String(r[1]).trim(), r[2], r[3]]);
  const gap = (d) => Math.abs(Date.parse(d) - Date.parse(day)) / 86400000;
  const near = log.filter((r) => r[1] === DAILY_RATE && r[3] > 0 && gap(r[0]) <= 3).sort((a, b) => gap(a[0]) - gap(b[0]))[0];
  if (!near) return 0;

  const g = ss.getSheetByName('Net Worth').getDataRange().getValues();
  const norm = (v) => String(v).trim().toLowerCase();
  const head = g.findIndex((r) => r.some((v) => norm(v) === 'asset') && r.some((v) => norm(v) === 'location'));
  if (head < 0) return 0;
  const asset = g[head].findIndex((v) => norm(v) === 'asset');
  const location = g[head].findIndex((v) => norm(v) === 'location');
  const uae = new Set(g.slice(head + 1).filter((r) => norm(r[location]) === 'uae').map((r) => String(r[asset]).trim()));
  const india = log.filter((r) => r[0] === near[0] && typeof r[2] === 'number' && !/^(rate|invested):/i.test(r[1]) && !uae.has(r[1]))
    .reduce((t, r) => t + r[2], 0);
  return india / rateNow - india / near[3];
}

/** A Month cell as yyyy-mm-dd; '' when it isn't a date. */
function trendDay_(v) {
  if (typeof v === 'number' && v > 30000) return new Date((Math.floor(v) - 25569) * 86400000).toISOString().slice(0, 10);
  if (Object.prototype.toString.call(v) !== '[object Date]') return '';
  // Midnight in the spreadsheet's own zone: ten hours on, it's the same day in the UAE too, whichever zone that is
  return Utilities.formatDate(new Date(v.getTime() + 36000000), DAILY_ZONE, 'yyyy-MM-dd');
}

/** Total invested, in rupees: the Net Worth tab's grand total, which the app shows as Invested capital. */
function totalInvested_() {
  const g = SpreadsheetApp.getActive().getSheetByName('Net Worth').getDataRange().getValues();
  const norm = (v) => String(v).trim().toLowerCase();
  const head = g.findIndex((r) => r.some((v) => norm(v) === 'asset') && r.some((v) => norm(v) === 'invested (inr)'));
  const col = head < 0 ? -1 : g[head].findIndex((v) => norm(v) === 'invested (inr)');
  const total = g.slice(head + 1).find((r) => r.some((v) => /grand total/i.test(String(v))));
  if (col < 0 || !total || typeof total[col] !== 'number' || !(total[col] > 0)) throw new Error('the Net Worth tab has no total invested right now.');
  return total[col];
}

/* ---------- reading the sheet ---------- */

/** [line, invested, current] for every line on the Net Worth tab, above its grand total. */
function dailyLines_() {
  const sh = SpreadsheetApp.getActive().getSheetByName('Net Worth');
  if (!sh) throw new Error('Daily log: no "Net Worth" tab');
  const g = sh.getDataRange().getValues();
  const norm = (v) => String(v).trim().toLowerCase();
  const head = g.findIndex((r) => r.some((v) => norm(v) === 'asset') && r.some((v) => norm(v) === 'current value (inr)'));
  if (head < 0) throw new Error('Daily log: the Net Worth table (Asset, Invested (INR), Current Value (INR)) was not found');
  const col = (name) => g[head].findIndex((v) => norm(v) === name);
  const asset = col('asset');
  const invested = col('invested (inr)');
  const current = col('current value (inr)');

  const out = [];
  for (let i = head + 1; i < g.length; i++) {
    if (g[i].some((v) => /grand total/i.test(String(v)))) break;
    const line = String(g[i][asset]).trim();
    if (!line) continue;
    const cur = g[i][current];
    // A formula mid-error (#N/A from a rate lookup) would record a false drop: skip the whole run
    if (typeof cur !== 'number') throw new Error('Daily log: "' + line + '" has no number under Current Value right now (' + cur + '). Nothing was logged.');
    out.push([line, typeof g[i][invested] === 'number' ? g[i][invested] : '', cur]);
  }
  return out;
}

/** The AED → INR rate the sheet is using: the cell beside its label on Bank Balances. */
function dailyAedInr_() {
  const sh = SpreadsheetApp.getActive().getSheetByName('Bank Balances');
  if (!sh) return null;
  const g = sh.getDataRange().getValues();
  for (const r of g) {
    const c = r.findIndex((v) => typeof v === 'string' && /AED\s*→\s*INR/i.test(v));
    if (c >= 0 && typeof r[c + 1] === 'number' && r[c + 1] > 0) return r[c + 1];
  }
  return null;
}

/**
 * A broker feed tab's total invested and its currency: the Total row, under
 * the header that starts "Invested" ("Invested ($)", "Invested (USD)").
 * Null when the tab or its total isn't there.
 */
function dailyBrokerInvested_(tab) {
  const sh = SpreadsheetApp.getActive().getSheetByName(tab);
  if (!sh) return null;
  const g = sh.getDataRange().getValues();
  const head = g.findIndex((r) => r.some((v) => /^symbol$/i.test(String(v).trim())));
  if (head < 0) return null;
  const col = g[head].findIndex((v) => /^invested\b/i.test(String(v).trim()));
  const total = g.slice(head + 1).find((r) => /^total$/i.test(String(r[0]).trim()));
  if (col < 0 || !total || typeof total[col] !== 'number') return null;
  const code = (/\(([^)]+)\)/.exec(String(g[head][col])) || [])[1] || 'USD';
  return { amount: total[col], currency: code === '$' ? 'USD' : code.toUpperCase() };
}

/* ---------- schedule ---------- */

// Late evening, so each day's row is how that day ended. The app compares
// what the sheet says now with the last row from before today.
function installDailyLogTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'logDaily')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('logDaily').timeBased().everyDays(1).atHour(23).inTimezone(DAILY_ZONE).create();
  SpreadsheetApp.getActive().toast('Net Worth lines will be recorded every night around 11pm UAE time, and the month’s snapshot on its last night if you haven’t added one.', 'Net Worth', 6);
}
