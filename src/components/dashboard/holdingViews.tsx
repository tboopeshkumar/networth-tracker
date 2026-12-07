// What each holdings section shows. One record list feeds both
// presentations: `columns` for the wide table, `card` for phones.

import type { ReactNode } from 'react';
import type { EditRequest, EditableRow, ReorderableId } from '../../lib/editors';
import {
  fmtDate, fmtDay, inr, isNum, join, n0, num, pct, ret, signedAmt, signedCr, signedInr, signedPct, todaySerial, tone, usd, price2, type Cell,
} from '../../lib/format';
import type { ViewId } from '../../lib/links';
import type { BrokerFeed } from '../../lib/brokerFeed';
import { ibkrCosts } from '../../lib/ibkrCosts';
import { feedRateFor } from '../../lib/ratesFeed';
import type { Ledger, Model, Row, RowOf } from '../../lib/model';
import { AmcBadge, Amount, PANEL, Pill, cx } from '../ui';

export interface Column<R> {
  head: string;
  num?: boolean;
  /** the row's name column: wraps, and is styled as the primary text */
  name?: boolean;
  render: (r: R) => ReactNode;
  className?: (r: R) => string;
  /** present when the rows can be sorted on this column, on screen only: the sheet's order is untouched */
  sort?: Sort<R>;
}

export type SortKey = number | string | null;
/** How a column sorts: the value it compares, and what kind it is (for its direction and wording) */
export interface Sort<R> { kind: 'number' | 'date' | 'text'; key: (r: R) => SortKey }
export type SortDir = 1 | -1;

const numKey = (v: unknown): SortKey => (isNum(v) ? v : null);
const textKey = (v: unknown): SortKey => (v === '' || v === null || v === undefined ? null : String(v));
const byNum = <R,>(f: (r: R) => unknown): Sort<R> => ({ kind: 'number', key: (r) => numKey(f(r)) });
const byDate = <R,>(f: (r: R) => unknown): Sort<R> => ({ kind: 'date', key: (r) => numKey(f(r)) });
const byText = <R,>(f: (r: R) => unknown): Sort<R> => ({ kind: 'text', key: (r) => textKey(f(r)) });

/** The first direction a column sorts in: biggest amounts, oldest dates (stale prices on top), A to Z. */
export const firstDir = (s: Sort<never>): SortDir => (s.kind === 'number' ? -1 : 1);

/** How each direction reads, for the phone's sort menu. */
export const dirLabel = (s: Sort<never>, dir: SortDir): string =>
  ({ number: { [-1]: 'high to low', 1: 'low to high' }, date: { 1: 'oldest first', [-1]: 'newest first' }, text: { 1: 'A to Z', [-1]: 'Z to A' } })[s.kind][dir];

/** A header tapped: its first direction, then the other, then back to the sheet's order. */
export function nextSort(cur: { head: string; dir: SortDir } | null, col: { head: string; sort: Sort<never> }) {
  const first = firstDir(col.sort);
  if (cur?.head !== col.head) return { head: col.head, dir: first };
  return cur.dir === first ? { head: col.head, dir: -first as SortDir } : null;
}

/** The rows in a column's order. Blanks go last either way; ties keep the sheet's order. */
export function sortRows<R>(rows: R[], s: Sort<R>, dir: SortDir): R[] {
  return rows.map((r, i) => ({ r, i, k: s.key(r) })).sort((a, b) => {
    if (a.k === null || b.k === null) return a.k === b.k ? a.i - b.i : a.k === null ? 1 : -1;
    const c = typeof a.k === 'number' && typeof b.k === 'number'
      ? a.k - b.k
      : String(a.k).localeCompare(String(b.k), undefined, { numeric: true, sensitivity: 'base' });
    return c * dir || a.i - b.i;
  }).map((x) => x.r);
}

/** Whether a row's text (names, holder, type, shop, place ...) contains the search, ignoring case. */
export function matches(r: Row, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return Object.entries(r).some(([k, v]) => !k.startsWith('_') && typeof v === 'string' && v.toLowerCase().includes(q));
}

export interface CardContent {
  /** shown in its own column beside the card's lines, e.g. the fund house logo */
  icon?: ReactNode;
  title: ReactNode;
  value: ReactNode;
  sub?: ReactNode;
  right?: { text: string; tone?: string };
  foot?: ReactNode;
}

export interface View<R extends Row = Row> {
  id: ViewId;
  group: string;
  name: string;
  total: ReactNode;
  /** the section's worth in rupees, when it has one: group bands add these up */
  inr?: number;
  /** shown in the section header, e.g. the date the prices are from */
  note?: string;
  recs: R[];
  columns: Column<R>[];
  card: (r: R) => CardContent;
  /** present when rows can be edited */
  edit?: (r: R) => EditRequest;
  /** present when rows can be deleted */
  remove?: (r: R) => EditRequest;
  /** present when rows can be added: the header's + button */
  add?: EditRequest;
  ledger?: Ledger;
  /** rows shown greyed out, e.g. a closed card */
  muted?: (r: R) => boolean;
  /** a line above the rows, for figures that belong to the section rather than a row */
  lead?: ReactNode;
  /** an Edit on that line, for a figure kept outside the rows (NPS contributions) */
  leadEdit?: EditRequest;
  /** a short line under it, with its own Edit: what the holding is valued at (Gold (UAE)'s price) */
  valuation?: { line: ReactNode; edit?: EditRequest };
  /** rows can be narrowed to one holder: whose a row is, and what a narrowed list adds up to */
  holders?: { of: (r: R) => string; total: (rows: R[]) => ReactNode };
  /** false: no row count in the header */
  count?: false;
  /** rows can be put in a chosen order, kept in the sheet */
  reorder?: ReorderableId;
}

const text = (v: unknown) => (v === '' || v === null || v === undefined ? '—' : String(v));
const sum = (recs: Row[], f: string) => recs.reduce((a, r) => a + n0(r[f]), 0);
const gain = (pnl: unknown, inv: unknown) => ({ text: pnl ? `${signedCr(pnl)} · ${signedPct(ret(pnl, inv))}` : '—', tone: tone(pnl) });
const fdStatus = (r: RowOf<'fd'>): [string, string] =>
  (!isNum(r.maturityDate) ? ['no date', 'down'] : r.maturityDate < todaySerial() ? ['matured', 'down'] : ['active', '']);

const editRow = (id: EditableRow) => (r: Row): EditRequest => ({ kind: 'row', id, key: r._key });
/** Whose a row is. A holder is sometimes written with a note ("Name (1-Sep-26)"): the name alone. */
const holderOf = (r: Row) => String(r.holder ?? '').replace(/\s*\(.*$/, '').trim();
const byHolder = (field: string, money: (n: number) => ReactNode = (n) => <Amount value={n} />) =>
  ({ of: holderOf, total: (rows: Row[]) => money(sum(rows, field)) });

/** The holders a section can be narrowed to, most rows first. Empty when it records none. */
export function holdersIn(v: View): string[] {
  if (!v.holders) return [];
  const n = new Map<string, number>();
  for (const r of v.recs) { const h = v.holders.of(r); if (h) n.set(h, (n.get(h) ?? 0) + 1); }
  return [...n].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([h]) => h);
}
/** A section's rows for one holder; all of them for null, or for a name it no longer has. */
export function rowsFor(v: View, who: string | null): Row[] {
  return who !== null && v.holders && holdersIn(v).includes(who) ? v.recs.filter((r) => v.holders!.of(r) === who) : v.recs;
}

/**
 * Rows grouped for a table of their own (jewellery by where it's kept): what groups
 * a row, the figures for each group and for all, and how a row reads inside its group.
 */
export interface Breakdown {
  label: string;
  of: (r: Row) => string;
  /** `short`: the heading on phones */
  figures: { head: string; short?: string; value: (rows: Row[]) => ReactNode }[];
  /** the larger first */
  size: (rows: Row[]) => number;
  item: (r: Row) => { name: ReactNode; value: ReactNode };
}

/**
 * Every jewellery list's pieces by where they're kept, all lists together: pieces,
 * grams and sovereigns (8 g) for each place. Null when no list records a location.
 */
export function jewelleryByLocation(views: View[]): { recs: Row[]; breakdown: Breakdown } | null {
  const recs = views.filter((v) => v.group === JEWELLERY_GROUP).flatMap((v) =>
    v.recs.map((r) => ({ ...r, _key: `${v.id}␟${r._key}`, _list: v.name }) as Row));
  if (!recs.some((r) => String(r.location ?? '').trim())) return null;
  const grams = (rows: Row[]) => rows.reduce((a, r) => a + n0(r.grams), 0);
  return {
    recs,
    breakdown: {
      label: 'Kept at',
      of: (r) => String(r.location ?? '').trim(),
      figures: [
        { head: 'Pieces', short: 'Pcs', value: (rows) => rows.length },
        { head: 'Grams', value: (rows) => `${num(grams(rows))} g` },
        { head: 'Sovereigns', short: 'Sov.', value: (rows) => num(grams(rows) / 8, 2) },
      ],
      size: grams,
      item: (r) => ({
        name: <>{text(r.item).replace(/\.(jpe?g|png|heic|webp)$/i, '')}<span className="text-ink-3"> · {String(r._list)}</span></>,
        value: `${num(r.grams, 3)} g`,
      }),
    },
  };
}

// Erases the per-view record type so views can share one array.
const view = <R extends Row>(v: View<R>) => v as unknown as View;

/** What was put in and what it's worth now, in the holding's own currency: the line above a section's rows. */
function InvestedWorth({ invested, worth, money }: { invested: number; worth: number; money: (n: number) => string }) {
  const gain = worth - invested;
  return (
    <div className={cx(PANEL, 'mb-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 px-3 py-2 text-[13px]')}>
      <span>Invested <b className="font-semibold tabular-nums">{money(invested)}</b></span>
      <span className="text-ink-3">worth <b className="font-semibold tabular-nums text-ink">{money(worth)}</b></span>
      <Pill tone={tone(gain)}>{gain > 0 ? '+' : gain < 0 ? '−' : ''}{money(Math.abs(gain))} · {signedPct(ret(gain, invested))}</Pill>
    </div>
  );
}

/** The oldest date a section is priced from: what its total is only as fresh as. */
function oldest(dates: unknown[]): string | undefined {
  const known = dates.filter(isNum);
  return known.length ? fmtDay(Math.min(...known)) : undefined;
}

/** What went in, what it's worth now, and the gain between: the line above a section's rows. */
function investedBar(invested: number, worth: number, money: (n: number) => ReactNode, signed: (n: number) => ReactNode) {
  const gain = worth - invested;
  return (
    <div className={cx(PANEL, 'mb-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 px-3 py-2 text-[13px]')}>
      <span>Invested <b className="font-semibold tabular-nums">{money(invested)}</b></span>
      <span className="text-ink-3">worth <b className="font-semibold tabular-nums text-ink">{money(worth)}</b></span>
      <Pill tone={tone(gain)}>{signed(gain)} · {signedPct(ret(gain, invested))}</Pill>
    </div>
  );
}
const inrBar = (invested: number, worth: number) =>
  investedBar(invested, worth, (n) => <Amount value={n} />, (n) => <Amount value={n} signed />);

export function buildViews(model: Model): View[] {
  const R = model.rows;
  // Funds held by more than one person
  const shared = new Set(R.mf.map((r) => String(r.fund)).filter((f, i, all) => all.indexOf(f) !== i));
  const views: View[] = [
    view<RowOf<'mf'>>({
      id: 'mf', group: 'Investments', count: false, name: 'Mutual funds', recs: R.mf, inr: sum(R.mf, 'current'), total: <Amount value={sum(R.mf, 'current')} />,
      // The oldest NAV in the list: the date the whole total is only as fresh as
      note: oldest(R.mf.map((r) => r.navDate)),
      lead: R.mf.length > 0 && inrBar(sum(R.mf, 'invested'), sum(R.mf, 'current')),
      edit: editRow('mf'),
      reorder: 'mf',
      add: { kind: 'add', id: 'mf' },
      holders: byHolder('current'),
      columns: [
        { head: 'Fund', name: true, render: (r) => <span className="flex items-center gap-2.5"><AmcBadge fund={r.fund} size={28} /><span>{text(r.fund)}<span className="sub2 block">{text(r.platform)}</span></span></span>, sort: byText((r) => r.fund) },
        { head: 'Holder', render: (r) => text(r.holder), sort: byText((r) => r.holder) },
        { head: 'Type', render: (r) => text(r.category), sort: byText((r) => r.category) },
        { head: 'Invested', num: true, render: (r) => inr(r.invested), sort: byNum((r) => r.invested) },
        { head: 'Current', num: true, render: (r) => inr(r.current), className: () => 'strong', sort: byNum((r) => r.current) },
        { head: 'P&L', num: true, render: (r) => signedInr(r.pnl), className: (r) => tone(r.pnl), sort: byNum((r) => r.pnl) },
        { head: 'Return', num: true, render: (r) => <Pill tone={tone(r.pnl)}>{signedPct(ret(r.pnl, r.invested))}</Pill>, sort: byNum((r) => ret(r.pnl, r.invested)) },
        { head: 'NAV date', render: (r) => fmtDate(r.navDate), sort: byDate((r) => r.navDate) },
      ],
      card: (r) => ({
        // The fund's name already says its AMC and type; the holder only where two people hold the same fund.
        // What went in sits beside what it has made.
        icon: <AmcBadge fund={r.fund} size={36} />, title: text(r.fund), value: inr(r.current),
        sub: <>{shared.has(String(r.fund)) && `${text(r.holder)} · `}Invested <Amount value={r.invested} /></>,
        right: gain(r.pnl, r.invested), foot: `NAV ${fmtDay(r.navDate)}`,
      }),
    }),
    view<RowOf<'equity'>>({
      id: 'equity', group: 'Investments', count: false, name: 'Equity', recs: R.equity, inr: sum(R.equity, 'currentInr'), total: <Amount value={sum(R.equity, 'currentInr')} />,
      note: oldest(R.equity.map((r) => r.navDate)),
      lead: R.equity.length > 0 && inrBar(sum(R.equity, 'investedInr'), sum(R.equity, 'currentInr')),
      edit: editRow('equity'),
      reorder: 'equity',
      columns: [
        { head: 'Account', name: true, render: (r) => <>{text(r.account)}<div className="sub2">{text(r.details)}</div></>, sort: byText((r) => r.account) },
        { head: 'Cur.', render: (r) => text(r.currency || 'INR'), sort: byText((r) => r.currency || 'INR') },
        { head: 'Current (local)', num: true, render: (r) => (isNum(r.currentLocal) ? num(r.currentLocal, 0) : '—') },
        { head: 'Invested (INR)', num: true, render: (r) => inr(r.investedInr), sort: byNum((r) => r.investedInr) },
        { head: 'Current (INR)', num: true, render: (r) => inr(r.currentInr), className: () => 'strong', sort: byNum((r) => r.currentInr) },
        { head: 'P&L', num: true, render: (r) => signedInr(r.pnl), className: (r) => tone(r.pnl), sort: byNum((r) => r.pnl) },
        { head: 'Return', num: true, render: (r) => <Pill tone={tone(r.pnl)}>{signedPct(ret(r.pnl, r.investedInr))}</Pill>, sort: byNum((r) => ret(r.pnl, r.investedInr)) },
        { head: 'Priced', render: (r) => fmtDate(r.navDate), sort: byDate((r) => r.navDate) },
      ],
      card: (r) => ({
        title: text(r.account), value: inr(r.currentInr), sub: text(r.details || r.currency || 'INR'),
        right: gain(r.pnl, r.investedInr),
        foot: join(isNum(r.currentLocal) ? `${String(r.currency || '')} ${num(r.currentLocal, 0)}`.trim() : '', `Priced ${fmtDay(r.navDate)}`),
      }),
    }),
    ...npsView(model),
    ...brokerView(model, model.etoro, 'etoro', 'eToro'),
    ...brokerView(model, model.ibkr, 'ibkr', 'IBKR'),
    view<RowOf<'sgb'>>({
      id: 'sgb', group: 'Investments', count: false, name: 'Gold (SGB)', recs: R.sgb, inr: sum(R.sgb, 'market'), total: <Amount value={sum(R.sgb, 'market')} />,
      note: oldest(R.sgb.map((r) => r.valueDate)),
      edit: editRow('sgb'),
      holders: byHolder('market'),
      columns: [
        { head: 'Holding', name: true, render: (r) => text(r.holding) },
        { head: 'Holder', render: (r) => text(r.holder) },
        { head: 'Qty (g)', num: true, render: (r) => num(r.qty) },
        { head: 'Cost', num: true, render: (r) => inr(r.cost) },
        { head: 'Market', num: true, render: (r) => inr(r.market), className: () => 'strong' },
        { head: 'Gain', num: true, render: (r) => signedInr(n0(r.market) - n0(r.cost)), className: (r) => tone(n0(r.market) - n0(r.cost)) },
        { head: 'Matures', render: (r) => fmtDate(r.maturity) },
        { head: 'Valued', render: (r) => fmtDate(r.valueDate) },
      ],
      card: (r) => ({
        title: text(r.holding), value: inr(r.market), sub: join(r.holder, `${num(r.qty)} g`),
        right: gain(n0(r.market) - n0(r.cost), r.cost), foot: <>Cost <Amount value={r.cost} /> · matures {fmtDay(r.maturity)}</>,
      }),
    }),
    view<RowOf<'fd'>>({
      id: 'fd', group: 'Investments', count: false, name: 'Fixed deposits', recs: R.fd, inr: sum(R.fd, 'amount'), total: <Amount value={sum(R.fd, 'amount')} />,
      edit: editRow('fd'),
      add: { kind: 'add', id: 'fd' },
      holders: byHolder('amount'),
      columns: [
        { head: 'Institution', name: true, render: (r) => <>{text(r.institution)}<div className="sub2">{r.ref ? String(r.ref) : ''}</div></> },
        { head: 'Holder', render: (r) => text(r.holder) },
        { head: 'Amount', num: true, render: (r) => inr(r.amount), className: () => 'strong' },
        { head: 'At maturity', num: true, render: (r) => inr(r.maturityAmount) },
        { head: 'Rate', num: true, render: (r) => (isNum(r.rate) ? `${r.rate}%` : '—') },
        { head: 'Matures', render: (r) => fmtDate(r.maturityDate) },
        { head: 'Status', render: (r) => fdStatus(r)[0], className: (r) => fdStatus(r)[1] },
      ],
      card: (r) => {
        const [status, statusTone] = fdStatus(r);
        return {
          title: text(r.institution), value: inr(r.amount), sub: join(r.holder, isNum(r.rate) ? `${r.rate}%` : ''),
          right: { text: status, tone: statusTone },
          foot: <>Matures {fmtDay(r.maturityDate)}{isNum(r.maturityAmount) && <> · <Amount value={r.maturityAmount} /> at maturity</>}</>,
        };
      },
    }),
    ...realEstateView(model),
    ...cardsView(model),
    ((b) => view<RowOf<'bankInr'>>({
      id: 'bankInr', group: 'Cash', name: 'Bank · INR', recs: b.ordered, total: <Amount value={sum(R.bankInr, 'balance')} />,
      // Closed accounts greyed out, after the open ones; their balance still counts, as in the sheet
      muted: b.closed,
      edit: editRow('bankInr'),
      add: { kind: 'add', id: 'bankInr' },
      holders: byHolder('balance'),
      reorder: 'bankInr',
      remove: (r) => ({ kind: 'remove', id: 'bankInr', key: r._key }),
      columns: [
        { head: 'Account', name: true, render: (r) => text(r.account) },
        { head: 'Holder', render: (r) => text(r.holder) },
        { head: 'Balance (INR)', num: true, render: (r) => inr(r.balance), className: () => 'strong' },
        ...(model.tables.bankInr.cols.closed !== undefined ? [{ head: 'Closed', render: (r: RowOf<'bankInr'>) => (b.closed(r) ? b.when(r) : '—') }] : []),
      ],
      card: (r) => ({ title: text(r.account), value: inr(r.balance), sub: b.closed(r) ? `${text(r.holder)} · Closed ${b.when(r)}` : text(r.holder) }),
    }))(withClosed(R.bankInr as (RowOf<'bankInr'> & { closed?: Cell })[])),
    ((b) => view<RowOf<'bankAed'>>({
      id: 'bankAed', group: 'Cash', name: 'Bank · AED', recs: b.ordered, total: `AED ${num(sum(R.bankAed, 'balance'), 0)}`,
      // Closed accounts greyed out, after the open ones; their balance still counts, as in the sheet
      muted: b.closed,
      edit: editRow('bankAed'),
      add: { kind: 'add', id: 'bankAed' },
      holders: byHolder('balance', (n) => `AED ${num(n, 0)}`),
      reorder: 'bankAed',
      remove: (r) => ({ kind: 'remove', id: 'bankAed', key: r._key }),
      columns: [
        { head: 'Account', name: true, render: (r) => text(r.account) },
        { head: 'Holder', render: (r) => text(r.holder) },
        { head: 'Balance (AED)', num: true, render: (r) => `AED ${num(r.balance, 0)}`, className: () => 'strong' },
        ...(model.tables.bankAed.cols.closed !== undefined ? [{ head: 'Closed', render: (r: RowOf<'bankAed'>) => (b.closed(r) ? b.when(r) : '—') }] : []),
      ],
      card: (r) => ({ title: text(r.account), value: `AED ${num(r.balance, 0)}`, sub: b.closed(r) ? `${text(r.holder)} · Closed ${b.when(r)}` : text(r.holder) }),
    }))(withClosed(R.bankAed as (RowOf<'bankAed'> & { closed?: Cell })[])),
    ...duesView(model, 'duesInr'),
    ...duesView(model, 'duesAed'),
    ...(['goldUae', 'silverUae'] as const).map((id) => {
      const unit = id === 'goldUae' ? 'g' : 'oz';
      // The tab's summary block: what the purchases cost and what the holding is worth now, in AED
      const S = model.summaries[id];
      const invested = S?.investedAed.value;
      const worth = S?.currentAed.value;
      const toInr = n0(model.cells.fxAedInr?.value);
      return view<RowOf<typeof id>>({
        id, group: 'Metals · UAE', name: id === 'goldUae' ? 'Gold (UAE)' : 'Silver (UAE)', count: false, add: { kind: 'add', id },
        recs: R[id], total: `${num(sum(R[id], 'qty'))} ${unit}`,
        inr: isNum(worth) && toInr > 0 ? worth * toInr : undefined,
        lead: isNum(invested) && invested > 0 && isNum(worth)
          ? <InvestedWorth invested={invested} worth={worth} money={(n) => `AED ${num(n, 0)}`} />
          : undefined,
        valuation: S ? { line: metalPriceLine(model, id), edit: metalPriceEdit(model, id) } : undefined,
        // The day the price is from, in the header, as the investment sections show theirs
        note: metalPriceDay(model, id),
        columns: [
          { head: 'Bought', render: (r) => fmtDate(r.date) },
          { head: 'Source', render: (r) => text(r.source) },
          { head: `AED / ${unit}`, num: true, render: (r) => num(r.perUnit) },
          { head: `Qty (${unit})`, num: true, render: (r) => num(r.qty) },
          { head: 'Cost (AED)', num: true, render: (r) => num(r.cost), className: () => 'strong' },
        ],
        card: (r) => ({
          title: `${num(r.qty)} ${unit}`, value: `AED ${num(r.cost)}`, sub: join(fmtDate(r.date), r.source),
          foot: `AED ${num(r.perUnit)} per ${unit === 'g' ? 'gram' : 'ounce'}`,
        }),
      });
    }),
  ];

  if (R.givenOut.length) {
    views.push(view<RowOf<'givenOut'>>({
      id: 'givenOut', group: 'Money lent', name: 'Receivables', count: false, add: { kind: 'add', id: 'givenOut' }, recs: R.givenOut, inr: sum(R.givenOut, 'amount'), total: <Amount value={sum(R.givenOut, 'amount')} />,
      columns: [
        { head: 'Person', name: true, render: (r) => text(r.person) },
        { head: 'Given on', render: (r) => fmtDate(r.date) },
        { head: 'Amount', num: true, render: (r) => inr(r.amount), className: () => 'strong' },
        { head: 'Status', render: (r) => text(r.status) },
      ],
      edit: editRow('givenOut'), remove: (r) => ({ kind: 'remove', id: 'givenOut', key: r._key }),
      card: (r) => ({ title: text(r.person), value: inr(r.amount), sub: `Given ${fmtDate(r.date)}`, right: { text: String(r.status ?? '') } }),
    }));
  }

  // One section per family-loan ledger. Negative amounts are money received back.
  for (const L of Object.values(model.ledgers)) {
    const notes = (r: Row) => join(r.note, r.detail, r.interest);
    views.push(view({
      id: `ledger:${L.sheet}`, group: 'Money lent', name: L.title, count: false, recs: L.rows, inr: n0(L.balance), total: <Amount value={L.balance} />, ledger: L,
      add: { kind: 'add', id: `ledger:${L.sheet}` },
      remove: (r) => ({ kind: 'remove', id: `ledger:${L.sheet}`, key: r._key }),
      columns: [
        { head: 'Date', render: (r) => fmtDate(r.date) },
        { head: 'Description', name: true, render: (r) => text(r.description) },
        { head: 'Amount', num: true, render: (r) => signedAmt(r.amount), className: (r) => (n0(r.amount) < 0 ? 'up' : 'strong') },
        { head: 'Note', render: (r) => notes(r) || '—' },
      ],
      card: (r) => ({ title: text(r.description), value: signedAmt(r.amount), sub: fmtDate(r.date), foot: notes(r) }),
    }));
  }

  // The jewellery register: one section per list in the sheet, for reference.
  // Nothing here feeds a total anywhere in the app. Record-only lists
  // (exchanged or sold pieces) stay in the sheet and aren't shown.
  model.jewellery?.sections.forEach((s, i) => {
    if (!s.rows.length || !s.held) return;
    const paid = (r: Row) => {
      if (!isNum(r.total)) return '—';
      return !r.currency || /inr/i.test(String(r.currency)) ? inr(r.total) : `${String(r.currency)} ${num(r.total, 0)}`;
    };
    const when = (r: Row) => (isNum(r.date) ? fmtDate(r.date) : text(r.date));
    // A sovereign is 8 g
    const sov = (r: Row) => (isNum(r.grams) ? num(r.grams / 8, 2) : '—');
    // Some items are named after their photo file; show the name without the extension
    const item = (r: Row) => text(r.item).replace(/\.(jpe?g|png|heic|webp)$/i, '');
    views.push(view<Row>({
      id: `jewels:${i}`, group: JEWELLERY_GROUP, name: s.title, add: { kind: 'add', id: `jewels:${i}` },
      edit: (r) => ({ kind: 'row', id: `jewels:${i}`, key: r._key }),
      recs: s.rows as unknown as Row[], total: `${num(s.grams)} g`, count: false,
      columns: [
        { head: 'Bought', render: when, sort: byDate((r) => r.date) },
        { head: 'Item', name: true, render: item, sort: byText(item) },
        { head: 'Grams', num: true, render: (r) => num(r.grams, 3), className: () => 'strong', sort: byNum((r) => r.grams) },
        { head: 'Sovereigns', num: true, render: sov, sort: byNum((r) => r.grams) },
        // Paid is in more than one currency, so it doesn't sort
        { head: 'Paid', num: true, render: paid },
        { head: 'Shop', render: (r) => text(r.shop), sort: byText((r) => r.shop) },
        { head: 'Kept at', render: (r) => text(r.location), sort: byText((r) => r.location) },
      ],
      card: (r) => ({
        // Its sovereigns and where it's kept follow the name, in the small type of the line below;
        // the grams alone stay on the right, so they line up down the list
        title: <>{item(r)}<span className="text-xs font-normal text-ink-2">{[isNum(r.grams) && `${sov(r)} s`, r.location && String(r.location)].filter(Boolean).map((x) => ` · ${x}`).join('')}</span></>,
        value: `${num(r.grams, 3)} g`,
        sub: join(when(r), r.shop),
      }),
    }));
  });

  return views;
}

/**
 * Rows that may carry a Closed date (credit cards, bank accounts): open ones
 * first, closed ones after, each in the sheet's order; and the date, with its year.
 */
function withClosed<R extends Row>(rows: R[]) {
  const closed = (r: R) => r.closed !== undefined && r.closed !== '' && r.closed !== null;
  const when = (r: R) => (isNum(r.closed) ? fmtDate(r.closed) : text(r.closed));
  return { closed, ordered: [...rows.filter((r) => !closed(r)), ...rows.filter(closed)], when };
}

/** Credit cards and their limits: reference only, so the section adds to no total. */
function cardsView(model: Model): View[] {
  if (!model.tables.cards) return [];
  type CardRow = RowOf<'cards'> & { closed?: Cell };
  const { closed, ordered: recs, when } = withClosed(model.rows.cards as CardRow[]);
  const aed = (n: unknown) => (isNum(n) ? `AED ${num(n, 0)}` : '—');
  const hasClosed = model.tables.cards.cols.closed !== undefined;
  return [view<CardRow>({
    id: 'cards', group: 'Credit cards', name: 'Cards', recs,
    // The limit you can use: open cards only
    total: aed(sum(recs.filter((r) => !closed(r)), 'limit')),
    muted: closed,
    edit: editRow('cards'), add: { kind: 'add', id: 'cards' },
    remove: (r) => ({ kind: 'remove', id: 'cards', key: r._key }),
    columns: [
      { head: 'Card', name: true, render: (r) => text(r.card) },
      { head: 'Type', render: (r) => text(r.type) },
      { head: 'Limit (AED)', num: true, render: (r) => aed(r.limit), className: () => 'strong' },
      ...(hasClosed ? [{ head: 'Closed', render: (r: CardRow) => (closed(r) ? when(r) : '—') }] : []),
    ],
    card: (r) => ({ title: text(r.card), value: aed(r.limit), sub: closed(r) ? `${text(r.type)} · Closed ${when(r)}` : text(r.type) }),
  })];
}

/** Fractional property shares, valued in AED: the section's total is shown in rupees like the rest of Investments. */
function realEstateView(model: Model): View[] {
  if (!model.tables.realEstate) return [];
  // Invested is there once the tab has that column: what was paid, in AED
  type Property = RowOf<'realEstate'> & { invested?: Cell };
  const recs = model.rows.realEstate as Property[];
  const hasInvested = model.tables.realEstate.cols.invested !== undefined;
  const aed = (n: unknown) => (isNum(n) ? `AED ${num(n, 0)}` : '—');
  const signed = (n: number) => `${n > 0 ? '+' : n < 0 ? '−' : ''}AED ${num(Math.abs(n), 0)}`;
  const pnl = (r: Property) => (isNum(r.invested) && r.invested > 0 && isNum(r.valueAed) ? r.valueAed - r.invested : null);
  const totalAed = sum(recs, 'valueAed');
  const investedAed = sum(recs, 'invested');
  const toInr = n0(model.cells.fxAedInr?.value);
  return [view<Property>({
    id: 'realEstate', group: 'Investments', count: false, name: 'Real estate', recs,
    inr: toInr > 0 ? totalAed * toInr : undefined,
    total: toInr > 0 ? <Amount value={totalAed * toInr} /> : aed(totalAed),
    // What was put in comes first, in the currency it was paid in; the header total is in rupees
    lead: hasInvested && investedAed > 0 ? <InvestedWorth invested={investedAed} worth={totalAed} money={aed} /> : undefined,
    edit: editRow('realEstate'), add: { kind: 'add', id: 'realEstate' },
    remove: (r) => ({ kind: 'remove', id: 'realEstate', key: r._key }),
    columns: [
      { head: 'Property', name: true, render: (r) => text(r.property) },
      { head: 'Provider', render: (r) => text(r.provider) },
      ...(hasInvested ? [{ head: 'Invested (AED)', num: true, render: (r: Property) => aed(r.invested) }] : []),
      { head: 'Value (AED)', num: true, render: (r) => aed(r.valueAed), className: () => 'strong' },
      ...(hasInvested ? [
        { head: 'P&L (AED)', num: true, render: (r: Property) => (pnl(r) === null ? '—' : signed(pnl(r)!)), className: (r: Property) => tone(pnl(r)) },
        { head: 'Return', num: true, render: (r: Property) => (pnl(r) === null ? '—' : <Pill tone={tone(pnl(r))}>{signedPct(ret(pnl(r), r.invested))}</Pill>) },
      ] : []),
      ...(toInr > 0 ? [{ head: 'Value (INR)', num: true, render: (r: Property) => (isNum(r.valueAed) ? inr(r.valueAed * toInr) : '—') }] : []),
    ],
    card: (r) => ({
      title: text(r.property), value: aed(r.valueAed), sub: text(r.provider),
      right: pnl(r) === null ? undefined : { text: `${signed(pnl(r)!)} · ${signedPct(ret(pnl(r), r.invested))}`, tone: tone(pnl(r)) },
      foot: (isNum(r.invested) || toInr > 0) ? (
        <>
          {isNum(r.invested) && <>Invested {aed(r.invested)}</>}
          {isNum(r.invested) && toInr > 0 && isNum(r.valueAed) && ' · '}
          {toInr > 0 && isNum(r.valueAed) && <>≈ <Amount value={r.valueAed * toInr} /></>}
        </>
      ) : undefined,
    }),
  })];
}

/** Dues / pending expenses: what the sheet subtracts from each currency's cash. */
function duesView(model: Model, id: 'duesInr' | 'duesAed'): View[] {
  if (!model.tables[id]) return [];
  const recs = model.rows[id] as RowOf<'duesInr'>[];
  const aed = id === 'duesAed';
  const money = (n: unknown) => (aed ? (isNum(n) ? `AED ${num(n, 0)}` : '—') : inr(n));
  const total = sum(recs, 'amount');
  const today = todaySerial();
  const overdue = (r: Row) => isNum(r.dueDate) && r.dueDate < today && n0(r.amount) > 0;
  return [view<RowOf<'duesInr'>>({
    id, group: 'Cash', name: aed ? 'Dues · AED' : 'Dues · INR', recs,
    total: total ? `−${money(total)}` : money(0),
    edit: editRow(id), remove: (r) => ({ kind: 'remove', id, key: r._key }), add: { kind: 'add', id },
    columns: [
      { head: 'Item', name: true, render: (r) => text(r.item) },
      { head: 'Due', render: (r) => (isNum(r.dueDate) ? fmtDate(r.dueDate) : '—'), className: (r) => (overdue(r) ? 'down' : '') },
      { head: aed ? 'Amount (AED)' : 'Amount (INR)', num: true, render: (r) => money(r.amount), className: () => 'strong' },
    ],
    card: (r) => ({
      title: text(r.item), value: money(r.amount),
      sub: isNum(r.dueDate) ? `Due ${fmtDay(r.dueDate)}` : 'No due date',
      right: overdue(r) ? { text: 'overdue', tone: 'down' } : undefined,
    }),
  })];
}

/**
 * NPS schemes, priced from the NPS Feed tab. Contributions are recorded for
 * the account as a whole, not per scheme, so gain is shown for the section.
 */
function npsView(model: Model): View[] {
  const recs = model.rows.nps;
  if (!recs.length) return [];
  const value = sum(recs, 'value');
  const invested = model.cells.npsInvested?.value;
  const gain = isNum(invested) ? value - invested : null;
  return [view<RowOf<'nps'>>({
    id: 'nps', group: 'Investments', count: false, name: 'NPS', recs, inr: value, total: <Amount value={value} />,
    note: oldest(recs.map((r) => r.navDate)),
    edit: editRow('nps'),
    // What's been paid in is the one NPS figure typed in by hand: edited here, on its own line
    leadEdit: model.cells.npsInvested ? { kind: 'cell', path: 'cells.npsInvested' } : undefined,
    lead: isNum(invested) && (
      <div className={cx(PANEL, 'mb-2.5 flex flex-wrap items-center gap-x-3.5 gap-y-1.5 px-3 py-2 text-[13px]')}>
        <span>Contributed <b className="font-semibold tabular-nums"><Amount value={invested} /></b></span>
        <span className="text-ink-3">worth <Amount value={value} /></span>
        <Pill tone={tone(gain)}><Amount value={gain} signed /> · {signedPct(ret(gain, invested))}</Pill>
      </div>
    ),
    columns: [
      { head: 'Scheme', name: true, render: (r) => <span className="flex items-center gap-2.5"><AmcBadge fund={r.scheme} size={28} /><span>{text(r.scheme)}<span className="sub2 block">{text(r.schemeId)}</span></span></span> },
      { head: 'Units', num: true, render: (r) => num(r.units, 4) },
      { head: 'NAV', num: true, render: (r) => num(r.nav, 4) },
      { head: 'Value', num: true, render: (r) => inr(r.value), className: () => 'strong' },
      { head: 'Share', num: true, render: (r) => pct(value ? n0(r.value) / value : null) },
      { head: 'NAV date', render: (r) => fmtDate(r.navDate) },
    ],
    card: (r) => ({
      icon: <AmcBadge fund={r.scheme} size={36} />, title: text(r.scheme), value: inr(r.value), sub: join(r.schemeId, `${num(r.units, 4)} units`),
      right: { text: pct(value ? n0(r.value) / value : null) },
      foot: `NAV ${num(r.nav, 4)} · ${fmtDay(r.navDate)}`,
    }),
  })];
}

/**
 * Each holding at a broker, from its feed tab. Rows stay in the broker's
 * currency; the section total is in rupees at the sheet's own rates, as the
 * Equity tab converts it.
 */
function brokerView(model: Model, feed: BrokerFeed | null, id: 'etoro' | 'ibkr', name: string): View[] {
  if (!feed?.rows.length) return [];
  const recs = feed.rows as unknown as Row[];
  const cur = feed.currency;
  const money = (n: unknown) => (cur === 'USD' ? usd(n) : isNum(n) ? `${cur} ${num(n, 0)}` : '—');
  const signed = (n: unknown) => (isNum(n) && n > 0 ? `+${money(n)}` : money(n));
  const units = (r: Row) => (isNum(r.units) ? num(r.units, r.units % 1 ? 4 : 0) : '');
  const totalLocal = feed.total?.value ?? recs.reduce((a, r) => a + n0(r.value), 0);
  const investedLocal = feed.total?.invested ?? recs.reduce((a, r) => a + n0(r.invested), 0);
  const aedInr = n0(model.cells.fxAedInr?.value);
  const toInr = { USD: n0(model.cells.fxUsdAed?.value) * aedInr, AED: aedInr, INR: 1 }[cur] ?? 0;
  const sym = cur === 'USD' ? '$' : cur;
  return [view<Row>({
    id, group: 'Investments', count: false, name, recs,
    note: isNum(feed.refreshed) ? fmtDay(feed.refreshed) : undefined,
    inr: toInr > 0 ? totalLocal * toInr : undefined,
    total: toInr > 0 ? <Amount value={totalLocal * toInr} /> : money(totalLocal),
    // The account in its own currency, as the broker shows it; the header total is in rupees
    lead: <>{investedBar(investedLocal, totalLocal, money, signed)}{id === 'ibkr' && costsLine(model, investedLocal)}</>,
    columns: [
      { head: 'Holding', name: true, render: (r) => <>{text(r.symbol)}<div className="sub2">{String(r.name ?? '')}</div></>, sort: byText((r) => r.symbol) },
      { head: 'Type', render: (r) => text(r.type), sort: byText((r) => r.type) },
      { head: 'Units', num: true, render: (r) => units(r) || '—' },
      { head: `Invested (${sym})`, num: true, render: (r) => money(r.invested), sort: byNum((r) => r.invested) },
      { head: `Value (${sym})`, num: true, render: (r) => money(r.value), className: () => 'strong', sort: byNum((r) => r.value) },
      { head: `P&L (${sym})`, num: true, render: (r) => (r.pnl ? signed(r.pnl) : '—'), className: (r) => tone(r.pnl), sort: byNum((r) => r.pnl || null) },
      { head: 'Return', num: true, render: (r) => (r.pnl ? <Pill tone={tone(r.pnl)}>{signedPct(ret(r.pnl, r.invested))}</Pill> : '—'), sort: byNum((r) => (r.pnl ? ret(r.pnl, r.invested) : null)) },
    ],
    card: (r) => ({
      title: text(r.symbol), value: money(r.value), sub: join(r.name, units(r) && `${units(r)} units`),
      right: r.pnl ? { text: `${signed(r.pnl)} · ${signedPct(ret(r.pnl, r.invested))}`, tone: tone(r.pnl) } : undefined,
      foot: isNum(r.invested) && r.type !== 'Cash' ? `Invested ${money(r.invested)}` : undefined,
    }),
  })];
}

/**
 * What IBKR charged, under its invested bar: this year and the last 12 months,
 * each as a share of what's invested in the account, then what this year's is made of.
 */
function costsLine(model: Model, invested: number) {
  const c = ibkrCosts(model);
  if (!c) return null;
  const year = c.years.find((y) => y.current);
  const cents = (n: number) => (c.currency === 'USD' ? usd(n, 2) : `${c.currency} ${num(n, 2)}`);
  // Two places: a year's costs are usually well under 1% of the account
  const pctOf = (n: number) => (invested > 0 ? `${(n / invested * 100).toFixed(2)}%` : null);
  const thisYear = year?.total ?? 0;
  return (
    <div className="-mt-1 mb-2.5 px-1 text-xs text-ink-3">
      <div>
        Costs: <b className="font-semibold text-ink tabular-nums">{cents(thisYear)}</b> in {year?.year ?? new Date().getFullYear()}{pctOf(thisYear) && ` (${pctOf(thisYear)} of invested)`}
        {' · '}<span className="tabular-nums">{cents(c.lastYear)}</span> in the last 12 months{pctOf(c.lastYear) && ` (${pctOf(c.lastYear)})`}
      </div>
      {year && <div>{c.kinds.filter((k) => isNum(year.byKind[k])).map((k) => `${k} ${cents(year.byKind[k])}`).join(' · ')}</div>}
    </div>
  );
}

/** The day a UAE metal's price is from: the daily rate's, or the typed one's "Valued on". */
function metalPriceDay(model: Model, id: 'goldUae' | 'silverUae'): string | undefined {
  const S = model.summaries[id];
  if (!S) return undefined;
  const daily = feedRateFor(model.ratesFeed, S.sellPrice?.formula);
  const day = daily ? daily.rateDate : S.asOf?.value;
  return isNum(day) ? fmtDay(day) : undefined;
}

/**
 * What a UAE metal is valued at: its sell price per gram or ounce, refreshed
 * daily from the Rates Feed or typed, or, without a price row, the typed value.
 */
function metalPriceLine(model: Model, id: 'goldUae' | 'silverUae') {
  const S = model.summaries[id];
  if (!S) return null;
  return (
    <div className="px-1 text-xs text-ink-3">
      {S.sellPrice
        ? <>Sell price <b className="font-semibold text-ink tabular-nums">AED {price2(S.sellPrice.value)}</b>/{id === 'goldUae' ? 'g' : 'oz'}</>
        : <>Valued at <b className="font-semibold text-ink tabular-nums">AED {num(S.currentAed.value)}</b></>}
    </div>
  );
}

/** Edit beside that line: the daily rate's last fetched value, or the typed price or value. */
function metalPriceEdit(model: Model, id: 'goldUae' | 'silverUae'): EditRequest | undefined {
  const S = model.summaries[id];
  if (!S) return undefined;
  const daily = feedRateFor(model.ratesFeed, S.sellPrice?.formula);
  if (daily) return { kind: 'feed', label: daily.label };
  if (S.sellPrice) return { kind: 'cell', path: `summaries.${id}.sellPrice` };
  // Silver's value is worked out from its price: without a price row there is nothing typed to edit
  return id === 'goldUae' ? { kind: 'cell', path: 'summaries.goldUae.currentAed' } : undefined;
}

export const JEWELLERY_GROUP = 'Gold (Physical)';
export const GROUP_ORDER = ['Investments', 'Cash', 'Metals · UAE', 'Money lent', 'Credit cards', JEWELLERY_GROUP];

/** A group's worth in rupees: only when every section in it has one (grams and ounces don't add up). */
export function groupInr(views: View[]): number | undefined {
  return views.every((v) => isNum(v.inr)) ? views.reduce((a, v) => a + (v.inr ?? 0), 0) : undefined;
}

/**
 * A line under a group's heading, where the group needs explaining. On screen,
 * the reference-only groups go without one: their bands say enough. The
 * PDF report, read on its own, still says they aren't counted.
 */
export function groupNote(model: Model, group: string, where: 'screen' | 'report' = 'screen'): string | null {
  if (group === JEWELLERY_GROUP && model.jewellery) return where === 'report' ? 'For reference only — not counted in your net worth.' : null;
  if (group === 'Credit cards') return where === 'report' ? 'Limits, for reference — not counted in your net worth.' : null;
  if (group === 'Cash' && (model.tables.duesInr || model.tables.duesAed)) return 'Dues are deducted from the matching bank total.';
  return null;
}
