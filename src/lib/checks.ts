// "Worth a look": things in the sheet that are probably wrong or stale.

import { fmtDate, fmtMonth, inr, isNum, n0, todaySerial } from './format';
import { totalDrift, type Grids, type Model, type TrendRow } from './model';
import { snapshotDue } from './snapshot';

export interface Check { id: string; title: string; detail: string }

/** How long before a key expires Worth a look starts saying so */
export const KEY_WARN_DAYS = 10;

/** Where each key the sheet's scripts use is made again */
const KEY_SOURCE: Record<string, string> = {
  'IBKR token': 'Generate a new one in IBKR (Performance & Reports → Flex Queries → Flex Web Service Configuration)',
  'eToro keys': 'Create new ones in eToro (Settings → Trading → API Key Management)',
};

export function runChecks(model: Model, values: Grids, canEdit: boolean): Check[] {
  const out: Check[] = [];
  const R = model.rows;

  // What the sheet scripts reported about their last run. A failed feed keeps
  // its previous values, so nothing on screen would look wrong without this.
  for (const f of model.feeds) {
    const kept = f.lastSuccess ? ` Values from ${fmtDate(f.lastSuccess)} are kept.` : '';
    if (f.status === 'Error') {
      out.push({ id: `feed-${f.feed}`, title: `${f.feed} didn’t refresh${f.lastRun ? ` on ${fmtDate(f.lastRun)}` : ''}.`, detail: `${f.message}${kept}` });
    } else if (f.status === 'Warning') {
      out.push({ id: `feed-${f.feed}`, title: `${f.feed} refreshed, with something to check.`, detail: f.message });
    }
    // A run that stopped happening at all (its schedule was removed, or it keeps timing out)
    if (f.lastRun && todaySerial() - f.lastRun > 3) {
      out.push({ id: `feed-stopped-${f.feed}`, title: `${f.feed} hasn’t run since ${fmtDate(f.lastRun)}.`, detail: 'In the sheet, run it from the Net Worth menu to see why, then reinstall its daily schedule from the same menu.' });
    }
  }
  const reported = (feed: string) => model.feeds.some((f) => f.feed === feed);

  // Keys and tokens about to stop working, as entered when they were set
  const today = todaySerial();
  for (const k of model.keys) {
    if (k.expires === null) continue;
    const left = k.expires - today;
    const renew = `${KEY_SOURCE[k.key] ?? 'Create a new one'}, then in the sheet use Net Worth → Set ${k.key}.`;
    if (left < 0) out.push({ id: `key-${k.key}`, title: `The ${k.key} expired on ${fmtDate(k.expires)}.`, detail: `What uses it has stopped working. ${renew}` });
    else if (left <= KEY_WARN_DAYS) out.push({ id: `key-${k.key}`, title: `The ${k.key} ${/s$/.test(k.key) ? 'expire' : 'expires'} ${left === 0 ? 'today' : left === 1 ? 'tomorrow' : `in ${left} days, on ${fmtDate(k.expires)}`}.`, detail: renew });
  }

  const snap = canEdit ? snapshotDue(R.trend.filter((r) => isNum(r.networth) || isNum((r as TrendRow).networthAed)).map((r) => r.month), todaySerial()) : null;
  if (snap) {
    out.push({
      id: 'snapshot',
      title: snap.missed ? `${snap.month} has no snapshot.` : `${snap.month}’s snapshot isn’t recorded yet.`,
      detail: snap.missed
        ? `Tap Snapshot on Net worth over time and set the date to ${fmtDate(snap.end)}. It fills in today’s figure, so change it if you’ve updated balances since.`
        : `Update your bank balances with this month’s salary, then tap Snapshot on Net worth over time.${model.daily ? ` If you don’t, the sheet’s nightly log adds one on ${fmtDate(snap.end)} with the balances as they are.` : ''}`,
    });
  }

  // One record a month: a second one splits the month's saving over two bars
  const byMonth = new Map<string, number[]>();
  for (const r of R.trend) if (isNum(r.month)) byMonth.set(fmtMonth(r.month), [...(byMonth.get(fmtMonth(r.month)) ?? []), r.month]);
  for (const [month, days] of byMonth) {
    if (days.length > 1) out.push({
      id: `snapshot-twice-${month}`,
      title: `${month} is recorded ${days.length === 2 ? 'twice' : `${days.length} times`} in Monthly Trend (${days.map(fmtDate).join(', ')}).`,
      detail: 'In the sheet, delete the later row, so one is left for the month. If it’s this month, then tap Snapshot, which updates the row that’s left.',
    });
  }

  // Holdings that have units but no price: a missing NAV, whatever the cause
  const unpricedNps = R.nps.filter((r) => n0(r.units) > 0 && !(n0(r.value) > 0));
  if (unpricedNps.length) {
    out.push({
      id: 'nps-unpriced',
      title: `NPS shows no value for ${unpricedNps.length} scheme${unpricedNps.length > 1 ? 's' : ''} that ${unpricedNps.length > 1 ? 'have' : 'has'} units.`,
      detail: `${unpricedNps.map((r) => String(r.scheme || r.schemeId)).join(', ')}: no NAV in the NPS Feed tab. In the sheet, use Net Worth → Refresh NPS now.`,
    });
  }
  const mfUnits = model.tables.mf.cols.units !== undefined;
  const unpricedMf = mfUnits ? (R.mf as (typeof R.mf[number] & { units?: unknown })[]).filter((r) => n0(r.units) > 0 && !(n0(r.current) > 0)) : [];
  if (unpricedMf.length) {
    out.push({
      id: 'mf-unpriced',
      title: `${unpricedMf.length} mutual fund${unpricedMf.length > 1 ? 's show' : ' shows'} no value despite having units.`,
      detail: `${unpricedMf.map((r) => String(r.fund)).join(', ')}: no NAV in the NAV Feed tab. Check the AMFI code, then use Net Worth → Refresh NAVs now.`,
    });
  }
  const zeroed = R.networth.filter((r) => n0(r.invested) > 0 && n0(r.current) === 0);
  if (zeroed.length) {
    out.push({
      id: 'line-zero',
      title: `${zeroed.map((r) => String(r.asset)).join(', ')} ${zeroed.length > 1 ? 'are' : 'is'} worth ₹0 on the Net Worth tab, though money is invested.`,
      detail: 'Usually a price that didn’t load. Open the line under All positions to see which holding is missing its value.',
    });
  }

  for (const [id, field, name] of [['mf', 'current', 'Mutual Funds'], ['equity', 'currentInr', 'Equity'], ['sgb', 'market', 'Gold (SGB)'], ['fd', 'amount', 'Fixed Deposits']] as const) {
    const d = totalDrift(model, values, id, field);
    if (d) {
      out.push({
        id: `drift-${id}`,
        title: `${name} total doesn’t match its rows.`,
        detail: `The sheet says ${inr(d.sheet)}, the rows add up to ${inr(d.sum)}. A row may sit below the total, or its SUM formula was overwritten.`,
      });
    }
  }

  const dates = [...R.mf.map((r) => r.navDate), ...R.equity.map((r) => r.navDate), ...R.sgb.map((r) => r.valueDate)].filter(isNum);
  if (dates.length) {
    const newest = Math.max(...dates);
    // A date can carry a time of day (a feed's timestamp): count whole days
    const age = Math.floor(todaySerial() - newest);
    if (age > 10) {
      out.push({
        id: 'stale',
        title: `Valuations are ${age} days old.`,
        detail: `The newest is from ${fmtDate(newest)}. Update them with Edit on each holding, or set up the NAV feed described in the README.`,
      });
    }
  }

  for (const L of Object.values(model.ledgers)) {
    if (isNum(L.balance) && isNum(L.recorded) && Math.abs(L.balance - L.recorded) > 1) {
      out.push({
        id: `ledger-${L.sheet}`,
        title: `${L.title}: ledger and Receivables disagree by ${inr(Math.abs(L.balance - L.recorded))}.`,
        detail: `The ${L.sheet} ledger nets to ${inr(L.balance)}, but Receivables records ${inr(L.recorded)}${L.recordedFormula ? '' : ' as a typed number'}, and Net Worth uses that figure.`
          + (!L.recordedFormula && canEdit ? ' Open the ledger under Holdings and use “Link to ledger” to keep them in step.' : ''),
      });
    }
  }

  // Dues past their date that still count against cash: paid (delete them) or late
  const late = [...R.duesInr, ...R.duesAed].filter((r) => isNum(r.dueDate) && r.dueDate < todaySerial() && n0(r.amount) > 0);
  if (late.length) {
    out.push({
      id: 'dues-overdue',
      title: `${late.length} due${late.length > 1 ? 's are' : ' is'} past ${late.length > 1 ? 'their dates' : 'its date'} and still deducted from cash.`,
      detail: `${late.map((r) => `${r.item} (${fmtDate(r.dueDate)})`).join(', ')}. If paid, delete ${late.length > 1 ? 'them' : 'it'} under Holdings → Cash.`,
    });
  }

  const matured = R.fd.filter((r) => isNum(r.maturityDate) && r.maturityDate < todaySerial());
  if (matured.length) {
    out.push({
      id: 'matured',
      title: `${matured.length} fixed deposit${matured.length > 1 ? 's' : ''} past maturity but still counted.`,
      detail: matured.map((r) => `${r.institution} (${fmtDate(r.maturityDate)})`).join(', '),
    });
  }
  const bonds = R.sgb.filter((r) => isNum(r.maturity) && r.maturity < todaySerial() && n0(r.market) > 0);
  if (bonds.length) {
    out.push({
      id: 'sgb-matured',
      title: `${bonds.length} gold bond${bonds.length > 1 ? 's' : ''} past maturity but still counted.`,
      detail: `${bonds.map((r) => `${r.holding} (${fmtDate(r.maturity)})`).join(', ')}. The money should be in the bank by now: add it to that balance, and remove the bond in the sheet.`,
    });
  }

  const nw = R.networth;
  if (nw.some((r) => /nps/i.test(String(r.asset)) && r.category === 'MF') && nw.some((r) => /mutual/i.test(String(r.asset)) && r.category === 'Equity')) {
    out.push({
      id: 'categories',
      title: 'NPS is categorised “MF” while Mutual Funds are “Equity”.',
      detail: 'The category chart inherits this. Change it in the Net Worth tab’s Category column if it isn’t intended.',
    });
  }

  for (const [id, name] of [['fxAedInr', 'AED → INR'], ['fxUsdAed', 'USD → AED']] as const) {
    const c = model.cells[id];
    if (c && !c.formula) {
      out.push({
        id: `fx-${id}`,
        title: `The ${name} rate is typed in (${String(c.value)}).`,
        detail: (id === 'fxAedInr' ? 'Most of your value is in AED, so this one cell moves the headline by lakhs. ' : '')
          + 'Edit it under Rates & other inputs, where you can switch to a live rate.',
      });
    }
  }

  // A daily broker feed stopped (key or token expired, API change...)
  for (const [feed, name, fix] of [[model.etoro, 'eToro', 'Set eToro keys'], [model.ibkr, 'IBKR', 'Set IBKR token']] as const) {
    const at = feed?.refreshed;
    if (isNum(at) && todaySerial() - at > 3 && !reported(name)) {
      out.push({
        id: `${name.toLowerCase()}-feed`,
        title: `${name} positions haven’t refreshed since ${fmtDate(at)}.`,
        detail: `In the sheet, use Net Worth → Refresh ${name} now to see the error. An expired key or token needs ${fix} again.`,
      });
    }
  }

  // The daily Rates Feed script stopped (trigger removed, source page changed...)
  const lastFeed = Math.max(...model.ratesFeed.map((f) => f.refreshed).filter(isNum));
  if (Number.isFinite(lastFeed) && todaySerial() - lastFeed > 3 && !reported('Gold & AED rates')) {
    out.push({
      id: 'rates-feed',
      title: `Gold and AED rates haven’t refreshed since ${fmtDate(lastFeed)}.`,
      detail: 'In the sheet, use Net Worth → Refresh gold & AED rates now to see the error, then Refresh rates daily to reinstall the schedule.',
    });
  }

  // The nightly Daily Log script stopped: "what changed" would compare against an old day
  const lastLog = model.daily.at(-1)?.day;
  if (lastLog !== undefined && todaySerial() - lastLog > 2 && !reported('Daily log')) {
    out.push({
      id: 'daily-log',
      title: `The daily log hasn’t recorded since ${fmtDate(lastLog)}.`,
      detail: 'In the sheet, use Net Worth → Record daily log now to see the error, then Record daily log every night to reinstall the schedule.',
    });
  }

  return out;
}
