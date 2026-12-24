/**
 * @OnlyCurrentDoc
 *
 * Daily IBKR positions into an "IBKR Feed" tab, one row per holding.
 *
 * Paste into the same Apps Script project as NavFeed.gs (Extensions → Apps
 * Script → + → Script); NavFeed.gs's Net Worth menu has the items for it.
 *
 * Uses IBKR's Flex Web Service: an Activity Flex Query (Open Positions and
 * Cash Report sections) run on demand with a Flex token. The token can only
 * download reports: it can't trade or move money. Net Worth → Set IBKR token
 * stores the token and query ID in this script's user properties, private to
 * your Google account, never in the sheet or the repo.
 *
 * Flex reports are statements: values are as of the last close. The scheduled
 * refresh (refreshIbkrWhenOut, hourly) takes each one as soon as IBKR has it.
 *
 * The tab, rewritten on every refresh, amounts in the account's base currency:
 *   A Symbol  B Name  C Type  D Units  E Invested (USD)  F Value (USD)  G P&L (USD)  H Refreshed
 * One row per position, then cash and a Total row. Point the IBKR line's
 * current value at it, e.g.
 *   =VLOOKUP("Total", 'IBKR Feed'!A:F, 6, FALSE)
 *
 * If the Flex Query also has a Cash Transactions section with Deposits &
 * Withdrawals, each one is kept in an "IBKR Deposits" tab, newest last:
 *   A Date (text, yyyy-mm-dd)   B Amount (base currency; withdrawals negative)
 *   C Currency   D Description   E Transaction ID
 * New ones are added to what's there, so history older than the query's
 * period is never lost. The web app adds them up by month.
 *
 * What the account is charged goes into an "IBKR Costs" tab the same way,
 * from the Cash Transactions section (Other Fees, Withholding Tax, Broker
 * Interest Paid, Commission Adjustments) and, if the query has it, the Trades
 * section (each execution's commission and transaction tax):
 *   A Date (text, yyyy-mm-dd)   B Kind   C Cost (base currency; a refund negative)
 *   D Currency   E Description   F Transaction ID
 * Costs only: dividends and interest received aren't in it.
 */

const IBKR_TAB = 'IBKR Feed';
const IBKR_DEPOSITS_TAB = 'IBKR Deposits';
const IBKR_COSTS_TAB = 'IBKR Costs';
// How long a refresh waits for IBKR to generate the statement, and how long a
// statement it gave up on is collected by the next refresh
const IBKR_WAIT = 3 * 60 * 1000;
const IBKR_PENDING = 'IBKR_FLEX_PENDING';
const IBKR_PENDING_FOR = 30 * 60 * 1000;
// The scheduled refresh checks every hour in this window (IST) until it has the
// statement for the latest US session, then stops till the next one
const IBKR_WINDOW = [2, 12];
const IBKR_FRESH = 'IBKR_FRESH_FOR';
const IBKR_FLEX = 'https://ndcdyn.interactivebrokers.com/AccountManagement/FlexWebService';

/* ---------- token ---------- */

function setIbkrToken() {
  const ui = SpreadsheetApp.getUi();
  const ask = (title, prompt) => {
    const r = ui.prompt(title, prompt, ui.ButtonSet.OK_CANCEL);
    if (r.getSelectedButton() !== ui.Button.OK || !r.getResponseText().trim()) throw new Error('Cancelled; nothing changed.');
    return r.getResponseText().trim();
  };
  const token = ask('IBKR Flex token (1 of 2)', 'The Flex Web Service token (Performance & Reports → Flex Queries → Flex Web Service Configuration):');
  const query = ask('IBKR Flex Query ID (2 of 2)', 'The Query ID of your Activity Flex Query (Open Positions + Cash Report):');
  // Asked before anything is saved, so a mistyped date changes nothing
  const expires = askKeyExpiry_(ui, 'IBKR token');
  PropertiesService.getUserProperties().setProperties({ IBKR_FLEX_TOKEN: token, IBKR_FLEX_QUERY: query });
  recordKeyExpiry_('IBKR token', expires);
  ui.alert('IBKR token saved privately.' + (expires ? ' The app will start reminding you a month before it expires on ' + expires + '.' : '') + ' Now use Net Worth → Refresh IBKR now.');
}

/* ---------- Flex Web Service ---------- */

function flexGet_(step, params) {
  const qs = Object.keys(params).map((k) => k + '=' + encodeURIComponent(params[k])).join('&');
  const res = UrlFetchApp.fetch(IBKR_FLEX + '/' + step + '?' + qs + '&v=3', {
    muteHttpExceptions: true,
    headers: { 'User-Agent': 'NetWorthSheet/1.0' },
  });
  if (res.getResponseCode() !== 200) throw new Error('IBKR ' + step + ' returned HTTP ' + res.getResponseCode());
  return XmlService.parse(res.getContentText()).getRootElement();
}

const flexText_ = (el, name) => (el.getChild(name) ? el.getChild(name).getText().trim() : '');

/** Runs the query and returns the statement's root element, waiting while IBKR generates it. */
function fetchFlexStatement_() {
  const p = PropertiesService.getUserProperties();
  const token = p.getProperty('IBKR_FLEX_TOKEN');
  const query = p.getProperty('IBKR_FLEX_QUERY');
  if (!token || !query) throw new Error('No IBKR token yet. Use Net Worth → Set IBKR token.');

  // A statement a refresh gave up waiting for is collected by the next one,
  // rather than asking IBKR to start another
  const [pendingRef, pendingAt] = String(p.getProperty(IBKR_PENDING) || '').split('|');
  const reuse = pendingRef && Date.now() - Number(pendingAt) < IBKR_PENDING_FOR;
  let ref = reuse ? pendingRef : '';
  if (!ref) {
    const sent = flexGet_('SendRequest', { t: token, q: query });
    if (flexText_(sent, 'Status') !== 'Success') {
      const code = flexText_(sent, 'ErrorCode');
      if (code === '1012') throw new Error('The IBKR token has expired. Generate a new one in Flex Web Service Configuration, then use Net Worth → Set IBKR token.');
      throw new Error('IBKR refused the request (' + code + '): ' + flexText_(sent, 'ErrorMessage').replace(/\.+$/, '')
        + '. An expired token needs a new one from Flex Web Service Configuration, then Set IBKR token.');
    }
    ref = flexText_(sent, 'ReferenceCode');
    p.setProperty(IBKR_PENDING, ref + '|' + Date.now());
  }

  // The statement takes seconds, or minutes with a year of trades in it
  for (let attempt = 0, waited = 0; waited < IBKR_WAIT; attempt++) {
    // Straight away for the one left from last time; then 5s, 10s, 15s, 20s, 20s…
    const wait = attempt || !reuse ? Math.min(5000 * (attempt + (reuse ? 0 : 1)), 20000) : 0;
    Utilities.sleep(wait);
    waited += wait || 1000;
    const got = flexGet_('GetStatement', { t: token, q: ref });
    if (got.getName() === 'FlexQueryResponse') {
      p.deleteProperty(IBKR_PENDING);
      return got;
    }
    const code = flexText_(got, 'ErrorCode');
    // 1019: generation in progress; 1018: too many requests, try shortly
    if (code === '1019' || code === '1018') continue;
    p.deleteProperty(IBKR_PENDING);
    // The one left from last time has expired: start a new one
    if (reuse) return fetchFlexStatement_();
    throw new Error('IBKR statement failed (' + code + '): ' + flexText_(got, 'ErrorMessage'));
  }
  throw new Error('IBKR is still generating the statement. It will be collected by the next refresh: try Refresh IBKR now again in a few minutes.');
}

/* ---------- building the rows ---------- */

const flexNum_ = (v) => { const n = Number(v); return isFinite(n) ? n : 0; };

/**
 * Turns the statement into sheet rows, in the account's base currency. Pure
 * over plain objects (see flexToPlain_), so it can be tested outside Google.
 *   stmt: { base, positions: [{ symbol, description, assetCategory, subCategory, position,
 *           positionValue, costBasisMoney, fxRateToBase, levelOfDetail }], cash }
 */
function ibkrRows_(stmt, now) {
  const byKey = {};
  for (const p of stmt.positions) {
    // Lot-level rows repeat their summary; count each holding once
    if (p.levelOfDetail && !/summary/i.test(p.levelOfDetail)) continue;
    const fx = flexNum_(p.fxRateToBase) || 1;
    const key = p.symbol + '|' + p.assetCategory;
    const g = byKey[key] || (byKey[key] = {
      symbol: p.symbol, name: p.description,
      type: p.subCategory || p.assetCategory, units: 0, invested: 0, value: 0,
    });
    g.units += flexNum_(p.position);
    g.invested += flexNum_(p.costBasisMoney) * fx;
    g.value += flexNum_(p.positionValue) * fx;
  }
  const rows = Object.keys(byKey).map((k) => {
    const g = byKey[k];
    return [g.symbol, g.name, g.type, g.units, g.invested, g.value, g.value - g.invested, now];
  });
  rows.sort((a, b) => b[5] - a[5]);

  rows.push(['Cash', 'Cash balance', 'Cash', '', stmt.cash, stmt.cash, 0, now]);
  const invested = rows.reduce((a, r) => a + r[4], 0);
  const value = rows.reduce((a, r) => a + r[5], 0);
  rows.push(['Total', '', '', '', invested, value, value - invested, now]);
  return rows;
}

/** The parts of the Flex XML the rows need, as plain objects. */
function flexToPlain_(root) {
  const st = root.getChild('FlexStatements').getChildren('FlexStatement')[0];
  if (!st) throw new Error('The IBKR statement has no account in it.');
  const attrs = (el) => Object.fromEntries(el.getAttributes().map((a) => [a.getName(), a.getValue()]));
  const section = (name, row) => (st.getChild(name) ? st.getChild(name).getChildren(row).map(attrs) : []);

  const positions = section('OpenPositions', 'OpenPosition');
  if (!st.getChild('OpenPositions')) throw new Error('The Flex Query has no Open Positions section. Add it in IBKR and refresh.');
  const cashRows = section('CashReport', 'CashReportCurrency');
  const summary = cashRows.find((c) => c.currency === 'BASE_SUMMARY');
  const info = section('AccountInformation', 'AccountInformation')[0] || {};
  // The last day the statement covers, yyyy-mm-dd: the session its values are from
  const to = st.getAttribute && st.getAttribute('toDate');
  return {
    asOf: to ? to.getValue().replace(/^(\d{4})-?(\d{2})-?(\d{2}).*/, '$1-$2-$3') : '',
    base: info.currency || (positions[0] && positions[0].currency) || 'USD',
    positions,
    cash: summary ? flexNum_(summary.endingCash) : 0,
    hasCash: !!summary,
    // null when the query has no Cash Transactions section at all
    cashTransactions: st.getChild('CashTransactions') ? section('CashTransactions', 'CashTransaction') : null,
    // null when the query has no Trades section
    trades: st.getChild('Trades') ? section('Trades', 'Trade') : null,
  };
}

/**
 * Deposits and withdrawals among the statement's cash transactions, in the
 * base currency. Pure, so it can be tested outside Google.
 *   → [{ day: 'yyyy-mm-dd', amount, currency, description, id }]
 */
function ibkrDeposits_(cashTransactions) {
  const out = [];
  for (const t of cashTransactions || []) {
    if (!/deposit|withdraw/i.test(t.type || '')) continue;
    // A summary line repeats its detail lines
    if (t.levelOfDetail && !/detail/i.test(t.levelOfDetail)) continue;
    const when = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(t.settleDate || t.reportDate || t.dateTime || t.date || '');
    const amount = flexNum_(t.amount) * (flexNum_(t.fxRateToBase) || 1);
    if (!when || !amount) continue;
    out.push({ day: when[1] + '-' + when[2] + '-' + when[3], amount, currency: t.currency || '', description: t.description || '', id: t.transactionID || '' });
  }
  return out;
}

/** yyyy-mm-dd from a Flex date (yyyymmdd, or yyyy-mm-dd, with or without a time); null if none. */
function flexDay_(...vals) {
  for (const v of vals) {
    const m = /^(\d{4})-?(\d{2})-?(\d{2})/.exec(v || '');
    if (m) return m[1] + '-' + m[2] + '-' + m[3];
  }
  return null;
}

/** Which kind of cost a cash transaction is, by its type; null for one that isn't a cost. */
function ibkrCostKind_(type) {
  if (/withholding/i.test(type)) return 'Withholding tax';
  // Not "Bond Interest Paid": that's accrued interest bought with a bond, paid back by it
  if (/broker interest paid/i.test(type)) return 'Interest paid';
  if (/commission/i.test(type)) return 'Commissions';
  if (/fee/i.test(type)) return 'Fees';
  return null;
}

/**
 * What the account was charged, from the statement's cash transactions and
 * trades, in the base currency, a charge positive. Pure, so it can be tested
 * outside Google.
 *   → [{ day: 'yyyy-mm-dd', kind, cost, currency, description, id }]
 */
function ibkrCosts_(cashTransactions, trades, base) {
  const out = [];
  for (const t of cashTransactions || []) {
    const kind = ibkrCostKind_(t.type || '');
    if (!kind) continue;
    if (t.levelOfDetail && !/detail/i.test(t.levelOfDetail)) continue;
    const day = flexDay_(t.settleDate, t.reportDate, t.dateTime, t.date);
    // IBKR writes a charge as a negative amount
    const cost = -flexNum_(t.amount) * (flexNum_(t.fxRateToBase) || 1);
    if (!day || !cost) continue;
    out.push({ day, kind, cost, currency: t.currency || '', description: t.description || '', id: t.transactionID || '' });
  }
  for (const t of trades || []) {
    // Order and summary lines repeat their executions
    if (t.levelOfDetail && !/execution/i.test(t.levelOfDetail)) continue;
    const day = flexDay_(t.tradeDate, t.dateTime, t.reportDate);
    if (!day) continue;
    const fx = flexNum_(t.fxRateToBase) || 1;
    const what = [t.buySell, t.quantity && String(Math.abs(flexNum_(t.quantity))), t.symbol].filter(Boolean).join(' ');
    const id = t.tradeID || t.transactionID || '';
    // A currency conversion is a trade of the CASH class, e.g. USD.AED
    const conversion = /^cash$/i.test(t.assetCategory || '');
    const commCurrency = t.ibCommissionCurrency || t.currency || '';
    const commission = -flexNum_(t.ibCommission) * (commCurrency === base ? 1 : fx);
    if (commission) out.push({ day, kind: conversion ? 'Currency conversion' : 'Commissions', cost: commission, currency: commCurrency, description: what, id });
    const tax = -flexNum_(t.taxes) * fx;
    if (tax) out.push({ day, kind: 'Transaction tax', cost: tax, currency: t.currency || '', description: what, id });
  }
  return out;
}

/**
 * Adds rows to a log tab, keeping every row already there: the same
 * transaction comes back in every statement whose period covers it, so one
 * already in the tab (by `key`) isn't added again. Oldest first.
 */
function appendIbkrLog_(tab, headers, add, key) {
  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(tab) || ss.insertSheet(tab);
  const last = sh.getLastRow();
  const rows = last > 1 ? sh.getRange(2, 1, last - 1, headers.length).getValues().map((r) => r.map((v) => (typeof v === 'number' ? v : String(v)))) : [];
  const seen = new Set(rows.map(key));
  let added = 0;
  for (const row of add) {
    if (seen.has(key(row))) continue;
    seen.add(key(row));
    rows.push(row);
    added++;
  }
  if (!added && last > 1) return;
  rows.sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
  // Text, so a date is the same day whatever zone reads it
  sh.getRange('A:A').setNumberFormat('@');
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sh.setFrozenRows(1);
  if (rows.length) sh.getRange(2, 1, rows.length, headers.length).setValues(rows);
}

/** Adds the statement's deposits to the IBKR Deposits tab. */
function writeIbkrDeposits_(deposits) {
  appendIbkrLog_(IBKR_DEPOSITS_TAB, ['Date', 'Amount', 'Currency', 'Description', 'Transaction ID'],
    deposits.map((d) => [d.day, d.amount, d.currency, d.description, d.id]),
    (r) => (r[4] ? 'id:' + r[4] : [r[0], Math.round(r[1] * 100), r[3]].join('|')));
  SpreadsheetApp.getActive().getSheetByName(IBKR_DEPOSITS_TAB).getRange('B:B').setNumberFormat('#,##0.00');
}

/** Adds the statement's costs to the IBKR Costs tab. */
function writeIbkrCosts_(costs) {
  appendIbkrLog_(IBKR_COSTS_TAB, ['Date', 'Kind', 'Cost', 'Currency', 'Description', 'Transaction ID'],
    costs.map((c) => [c.day, c.kind, c.cost, c.currency, c.description, c.id]),
    // A trade's commission and its tax share an ID
    (r) => (r[5] ? 'id:' + r[5] + '|' + r[1] : [r[0], r[1], Math.round(r[2] * 100), r[4]].join('|')));
  SpreadsheetApp.getActive().getSheetByName(IBKR_COSTS_TAB).getRange('C:C').setNumberFormat('#,##0.00');
}

/* ---------- refresh ---------- */

function refreshIbkr() {
  runFeed_('IBKR', (warn) => markIbkrFresh_(refreshIbkr_(warn), lastUsSession_(new Date())));
}

/**
 * The US session a statement should carry by now, yyyy-mm-dd in New York:
 * today's once the market has closed at 4pm there, else the weekday before.
 * Holidays aren't known; on one the hourly check runs to the end of its window.
 */
function lastUsSession_(now) {
  const zone = 'America/New_York';
  const day = 864e5;
  let d = Number(Utilities.formatDate(now, zone, 'H')) >= 16 ? now : new Date(now.getTime() - day);
  while (Number(Utilities.formatDate(d, zone, 'u')) > 5) d = new Date(d.getTime() - day);
  return Utilities.formatDate(d, zone, 'yyyy-MM-dd');
}

/**
 * The scheduled refresh, run every hour: once the statement for the latest
 * US session is in, the rest of the day's runs do nothing. IBKR publishes it
 * some hours after the close, at no fixed time, so this takes it as soon as
 * it's out. A failed try is left quietly to the next hour; the window's last
 * one reports it in Feed Status.
 */
function refreshIbkrWhenOut(at) {
  // A trigger passes its event; a test passes the time
  const now = at && typeof at.getTime === 'function' ? at : new Date();
  const hour = Number(Utilities.formatDate(now, 'Asia/Kolkata', 'H'));
  if (hour < IBKR_WINDOW[0] || hour >= IBKR_WINDOW[1]) return;
  const want = lastUsSession_(now);
  if (PropertiesService.getUserProperties().getProperty(IBKR_FRESH) === want) return;
  const warnings = [];
  let asOf;
  try {
    asOf = refreshIbkr_((msg) => { warnings.push(msg); console.warn(msg); });
  } catch (e) {
    if (hour + 1 < IBKR_WINDOW[1]) return;
    feedStatus_('IBKR', 'Error', e.message);
    throw e;
  }
  feedStatus_('IBKR', warnings.length ? 'Warning' : 'OK', warnings.join(' '));
  markIbkrFresh_(asOf, want);
}

/** Note that the statement for this session is in, so the hourly check stops till the next */
function markIbkrFresh_(asOf, want) {
  // A statement that doesn't say its day is taken as it is
  if (!asOf || asOf >= want) PropertiesService.getUserProperties().setProperty(IBKR_FRESH, want);
}

/** Refresh the tab from a new statement; the day the statement is as of, yyyy-mm-dd, or '' */
function refreshIbkr_(warn) {
  const stmt = flexToPlain_(fetchFlexStatement_());
  if (!stmt.hasCash) warn('No Cash Report in the IBKR Flex Query, so cash is counted as 0. Add the Cash Report section to include it.');
  const rows = ibkrRows_(stmt, new Date());
  const headers = ['Symbol', 'Name', 'Type', 'Units', 'Invested (' + stmt.base + ')', 'Value (' + stmt.base + ')', 'P&L (' + stmt.base + ')', 'Refreshed'];

  const ss = SpreadsheetApp.getActive();
  const sh = ss.getSheetByName(IBKR_TAB) || ss.insertSheet(IBKR_TAB);
  guardBrokerRows_(brokerRowsNow_(sh), rows, 'IBKR');
  sh.clearContents();
  sh.getRange(1, 1, 1, headers.length).setValues([headers]).setFontWeight('bold');
  sh.setFrozenRows(1);
  sh.getRange(2, 1, rows.length, headers.length).setValues(rows).setFontWeight('normal');
  sh.getRange(rows.length + 1, 1, 1, headers.length).setFontWeight('bold');
  sh.getRange('D:D').setNumberFormat('#,##0.####');
  sh.getRange('E:G').setNumberFormat('#,##0.00');
  sh.getRange('H:H').setNumberFormat('d mmm yyyy h:mm');

  // Deposits are a bonus: a problem with them doesn't fail the refresh
  if (stmt.cashTransactions) {
    try {
      writeIbkrDeposits_(ibkrDeposits_(stmt.cashTransactions));
    } catch (e) {
      warn('IBKR deposits not recorded: ' + e.message + '.');
    }
  }
  if (stmt.cashTransactions || stmt.trades) {
    try {
      writeIbkrCosts_(ibkrCosts_(stmt.cashTransactions, stmt.trades, stmt.base));
    } catch (e) {
      warn('IBKR costs not recorded: ' + e.message + '.');
    }
  }
  return stmt.asOf || '';
}

function installIbkrTrigger() {
  ScriptApp.getProjectTriggers()
    .filter((t) => t.getHandlerFunction() === 'refreshIbkr' || t.getHandlerFunction() === 'refreshIbkrWhenOut')
    .forEach((t) => ScriptApp.deleteTrigger(t));
  // Statements carry the previous session's close, out some hours after it: checked hourly until it's in
  ScriptApp.newTrigger('refreshIbkrWhenOut').timeBased().everyHours(1).create();
  SpreadsheetApp.getActive().toast('IBKR will refresh as soon as each day\'s statement is out, checking hourly from 2am IST.', 'Net Worth', 8);
}
