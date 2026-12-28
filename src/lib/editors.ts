// What each edit/add dialog asks for, and how its answers become a write plan.
// Pure: the dialog component renders these and never builds plans itself.

import { a1, fmtDate, inr, isNum, isoToSerial, n0, num, todaySerial, type Cell } from './format';
import {
  AS_OF_LABEL, isFormula, isJewelId, isLedgerId, rowsOf, tableOf,
  type JewelId, type LedgerId, type Model, type Row, type SpecId, type SummaryId, type TableId,
} from './model';
import { recordOfMonth, savedSinceRecord } from './savingRate';
import type { SheetData } from './sheets';
import {
  V, planCellEdit, planInsert, planMetalPurchase, planRemove, planReorder, planRowEdit, planTrendRates,
  type CellRefLike, type CellValue, type Change, type Edit, type ExecContext, type Plan, type SetOp,
} from './writer';

export type FieldType = 'money' | 'number' | 'date' | 'text' | 'select' | 'check';

export interface Field {
  name: string;
  label: string;
  type: FieldType;
  value?: Cell | null;
  required?: boolean;
  hint?: string;
  /** suggestions for a text field */
  list?: string[];
  /** [value, label] pairs for a select */
  options?: [string, string][];
  /** only show while the "mode" select has this value */
  showIf?: string;
  /** only show while this tickbox is ticked; unticked, the field counts as empty */
  shownBy?: string;
  /** typing in this field moves that date field to today */
  bumps?: string;
  aed?: boolean;
  /** an identifier such as a scheme code: shown without grouping or decimals */
  plain?: boolean;
  /** emptying the field clears the cell (other fields left empty are simply unchanged) */
  clearable?: boolean;
  /** written with a date format, for a column the sheet has no format on yet (Closed) */
  formatDate?: boolean;
}

export type EditableRow = 'mf' | 'equity' | 'sgb' | 'fd' | 'bankInr' | 'bankAed' | 'nps' | 'duesInr' | 'duesAed' | 'realEstate' | 'cards' | 'givenOut';
export type AddableId = 'mf' | 'fd' | 'goldUae' | 'silverUae' | 'trend' | 'bankInr' | 'bankAed' | 'duesInr' | 'duesAed' | 'realEstate' | 'cards' | 'givenOut';
export type CellPath =
  | 'cells.fxAedInr' | 'cells.fxUsdAed' | 'cells.npsInvested' | 'cells.npsGain'
  | 'summaries.goldUae.currentAed' | 'summaries.goldUae.sellPrice' | 'summaries.silverUae.sellPrice';

export type EditRequest =
  | { kind: 'row'; id: EditableRow | JewelId; key: string }
  | { kind: 'cell'; path: CellPath }
  /** a Rates Feed rate's last fetched value, by its label */
  | { kind: 'feed'; label: string }
  | { kind: 'add'; id: AddableId | LedgerId | JewelId }
  | { kind: 'link'; sheet: string }
  | { kind: 'remove'; id: RemovableRow | LedgerId; key: string }
  | { kind: 'reorder'; id: ReorderableId; keys: string[] }
  /** add the AED → INR rate column to Monthly Trend */
  | { kind: 'trendRates' };

/** Tables whose rows can be put in a chosen order, which is kept in the sheet itself. */
export type ReorderableId = 'bankInr' | 'bankAed' | 'mf' | 'equity';

/** Rows the app offers to delete: plain lists with nothing hanging off them. */
export type RemovableRow = 'bankInr' | 'bankAed' | 'duesInr' | 'duesAed' | 'realEstate' | 'cards' | 'givenOut';

export type Values = Record<string, string>;

export interface EditorDef {
  title: string;
  hint?: string;
  fields: Field[];
  /** a destructive change: the final button says so, in red */
  danger?: boolean;
  /** Throws an Error with a user-facing message when the input isn't valid. */
  build(vals: Values): { plan: Plan; warn: string[] };
}

export const LIVE_AED_INR = '=GOOGLEFINANCE("CURRENCY:USDINR")/3.6725';

/* ---------- field helpers ---------- */

const money = (name: string, label: string, value: Cell | undefined, extra: Partial<Field> = {}): Field => ({ name, label, type: 'money', value, ...extra });
const number = (name: string, label: string, value: Cell | undefined, extra: Partial<Field> = {}): Field => ({ name, label, type: 'number', value, ...extra });
const date = (name: string, label: string, value: Cell | undefined, extra: Partial<Field> = {}): Field => ({ name, label, type: 'date', value, ...extra });
const text = (name: string, label: string, value: Cell | undefined, extra: Partial<Field> = {}): Field => ({ name, label, type: 'text', value, ...extra });

const uniq = (xs: unknown[]) => [...new Set(xs.filter((x) => x !== '' && x !== null && x !== undefined).map(String))].sort();

/** Form input → cell value; null when left blank. */
export function cellValue(field: Pick<Field, 'type' | 'label'>, raw: string | undefined): CellValue | null {
  if (field.type === 'date') return raw ? V.date(isoToSerial(raw)) : null;
  if (field.type === 'money' || field.type === 'number') {
    if (raw === undefined || raw.trim() === '') return null;
    const n = Number(raw.replace(/[₹,\s]|AED/gi, ''));
    if (!Number.isFinite(n)) throw new Error(`${field.label} must be a number.`);
    return V.number(n);
  }
  return raw === undefined || raw.trim() === '' ? null : V.string(raw.trim());
}

export function display(field: Pick<Field, 'type' | 'aed' | 'plain'>, v: CellValue | null): string {
  if (!v || 'clear' in v) return '—';
  if ('formula' in v) return v.formula;
  if ('string' in v) return v.string;
  if (field.type === 'date') return fmtDate(v.number);
  if (field.type === 'money') return field.aed ? `AED ${num(v.number)}` : inr(v.number);
  if (field.plain) return String(v.number);
  return num(v.number, 4);
}

/** The current value of a field, formatted like its new value would be. */
function before(field: Field, v: Cell | null | undefined): string {
  if (v === null || v === undefined || v === '') return '—';
  if (isFormula(v)) return v;
  return display(field, isNum(v) ? V.number(v) : V.string(String(v)));
}

/* ---------- editing an existing row ---------- */

const schemeCode = (value: Cell | undefined, extra: Partial<Field> = {}): Field =>
  number('code', 'AMFI scheme code', value, { plain: true, hint: 'The fund’s code in AMFI’s NAV list; the NAV Feed looks its price up by this', ...extra });

/** A fund whose current value is a formula over its units, i.e. priced by the NAV Feed. */
function navFed(model: Model, data: SheetData, rec: Row): boolean {
  const t = model.tables.mf;
  return t.cols.units !== undefined && isFormula(data.formulas[t.spec.tab]?.[rec._row]?.[t.cols.current]);
}

/** A tickbox: '1' ticked, '' not. Not a column of its own; it shows or hides other fields. */
const check = (name: string, label: string, ticked: boolean, extra: Partial<Field> = {}): Field => ({ name, label, type: 'check', value: ticked ? '1' : '', ...extra });

const isSet = (v: unknown) => v !== '' && v !== null && v !== undefined;

/** What a field's input amounts to: nothing while the tickbox that shows it is unticked. */
export const fieldRaw = (f: Field, vals: Values) => (f.shownBy && vals[f.shownBy] !== '1' ? '' : vals[f.name]);

/**
 * "Closed on", where the table has a Closed column, behind a "closed" tickbox so it
 * isn't filled in by accident. Ticking it offers today; unticking reopens.
 */
function closedField(tbl: { cols: Record<string, number> }, rec: Row, what: 'card' | 'account'): Field[] {
  if (tbl.cols.closed === undefined) return [];
  const closed = isSet(rec.closed);
  return [
    check('isClosed', what === 'card' ? 'Card closed' : 'Account closed', closed),
    date('closed', 'Closed on', closed ? rec.closed : todaySerial(), {
      clearable: true, formatDate: true, shownBy: 'isClosed', hint: `Untick to reopen the ${what}.`,
    }),
  ];
}

function rowEditor(model: Model, data: SheetData, id: EditableRow, rec: Row | undefined): EditorDef {
  const tbl = model.tables[id];
  if (!rec || !tbl) throw new Error('That row is no longer in the sheet. Refresh and try again.');
  const bump = (f: string) => ({ bumps: f });
  let name: string;
  let fields: Field[];
  let hint: string | undefined;
  switch (id) {
    case 'mf':
      name = `${rec.fund} · ${rec.holder}`;
      // Priced by the NAV Feed: what you own is the input, its value follows
      if (navFed(model, data, rec)) {
        fields = [number('units', 'Units', rec.units), money('invested', 'Invested (₹)', rec.invested), schemeCode(rec.code)];
        hint = 'Current value is units × the latest NAV from the NAV Feed tab, so it updates as soon as you save.';
      } else {
        fields = [money('current', 'Current value (₹)', rec.current, bump('navDate')), money('invested', 'Invested (₹)', rec.invested), date('navDate', 'Valued on', rec.navDate)];
      }
      break;
    case 'equity': {
      name = `${rec.account} · ${rec.details || ''}`;
      const cur = rec.currency && rec.currency !== 'INR' ? String(rec.currency) : null;
      fields = cur
        ? [number('currentLocal', `Current (${cur})`, rec.currentLocal, bump('navDate')), number('investedLocal', `Invested (${cur})`, rec.investedLocal), date('navDate', 'Priced on', rec.navDate)]
        : [money('currentInr', 'Current (₹)', rec.currentInr, bump('navDate')), money('investedInr', 'Invested (₹)', rec.investedInr), date('navDate', 'Priced on', rec.navDate)];
      break;
    }
    case 'sgb':
      name = `${rec.holding} · ${rec.holder}`;
      fields = [money('market', 'Market value (₹)', rec.market, bump('valueDate')), date('valueDate', 'Valued on', rec.valueDate)];
      break;
    case 'fd':
      name = `${rec.institution} · ${rec.holder}`;
      fields = [money('amount', 'Amount (₹)', rec.amount), money('maturityAmount', 'Maturity amount (₹)', rec.maturityAmount), date('maturityDate', 'Maturity date', rec.maturityDate), number('rate', 'Rate %', rec.rate)];
      break;
    case 'duesInr':
    case 'duesAed': {
      const aed = id === 'duesAed';
      name = String(rec.item);
      fields = [text('item', 'Item', rec.item, { required: true }), date('dueDate', 'Due date', rec.dueDate), money('amount', aed ? 'Amount (AED)' : 'Amount (₹)', rec.amount, { aed })];
      break;
    }
    case 'nps':
      name = String(rec.scheme || rec.schemeId);
      fields = [number('units', 'Units', rec.units)];
      hint = 'Value is units × the latest NAV from the NPS Feed tab. After a contribution, also update NPS contributions under Rates & other inputs.';
      break;
    case 'bankInr':
      name = `${rec.account} · ${rec.holder}`;
      fields = [text('account', 'Account', rec.account, { required: true }), text('holder', 'Holder', rec.holder), money('balance', 'Balance (₹)', rec.balance), ...closedField(tbl, rec, 'account')];
      break;
    case 'bankAed':
      name = `${rec.account} · ${rec.holder}`;
      fields = [text('account', 'Account', rec.account, { required: true }), text('holder', 'Holder / notes', rec.holder), money('balance', 'Balance (AED)', rec.balance, { aed: true }), ...closedField(tbl, rec, 'account')];
      break;
    case 'cards':
      name = String(rec.card);
      fields = [
        text('card', 'Card', rec.card, { required: true }),
        text('type', 'Type', rec.type, { list: uniq(model.rows.cards.map((r) => r.type)) }),
        money('limit', 'Limit (AED)', rec.limit, { aed: true }),
        ...closedField(tbl, rec, 'card'),
      ];
      break;
    case 'givenOut': {
      const rows = model.rows.givenOut;
      name = String(rec.person);
      fields = [
        text('person', 'Person', rec.person, { required: true, list: uniq(rows.map((r) => r.person)) }),
        date('date', 'Given on', rec.date),
        money('amount', 'Amount (₹)', rec.amount),
        text('status', 'Status', rec.status, { list: uniq(rows.map((r) => r.status)) }),
      ].filter((f) => tbl.cols[f.name] !== undefined);
      break;
    }
    case 'realEstate':
      name = String(rec.property);
      fields = [
        text('property', 'Property', rec.property, { required: true }), text('provider', 'Provider', rec.provider),
        ...(tbl.cols.invested !== undefined ? [money('invested', 'Invested (AED)', rec.invested, { aed: true })] : []),
        money('valueAed', 'Value (AED)', rec.valueAed, { aed: true }),
      ];
      break;
  }
  const title = `Edit ${name}`;
  return {
    title,
    hint,
    fields,
    build(vals) {
      const edits: Record<string, Edit> = {};
      const warn: string[] = [];
      for (const f of fields) {
        if (f.type === 'check') continue;
        const v = cellValue(f, fieldRaw(f, vals));
        const was = rec[f.name];
        if (!v) {
          // An emptied clearable field (a card reopened) clears its cell
          if (f.clearable && was !== '' && was !== null && was !== undefined) {
            edits[f.name] = { value: V.clear(), display: '—', before: before(f, was), label: f.label };
          }
          continue;
        }
        if ('number' in v && isNum(was) && Math.abs(v.number - was) < 0.005) continue;
        if ('string' in v && v.string === String(was ?? '').trim()) continue;
        edits[f.name] = { value: v, display: display(f, v), before: before(f, was), label: f.label, ...(f.formatDate ? { date: true } : {}) };
        const fx = data.formulas[tbl.spec.tab]?.[rec._row]?.[tbl.cols[f.name]];
        if (isFormula(fx)) warn.push(`${f.label} is currently a formula (${fx}); this replaces it with a fixed value.`);
      }
      if (!Object.keys(edits).length) throw new Error('Nothing changed.');
      // A bank account closed with money still in it: that balance keeps counting in the sheet's totals
      if ((id === 'bankInr' || id === 'bankAed') && edits.closed && !('clear' in edits.closed.value)) {
        const balance = edits.balance && 'number' in edits.balance.value ? edits.balance.value.number : rec.balance;
        if (isNum(balance) && Math.abs(balance) >= 1) {
          warn.push(`This account still shows a balance of ${id === 'bankAed' ? `AED ${num(balance)}` : inr(balance)}, which keeps counting in your totals. Set it to 0 if the money has moved out.`);
        }
      }
      return { plan: planRowEdit(model, id, rec, edits, title), warn };
    },
  };
}

/* ---------- single cells ---------- */

function cellEditor(model: Model, path: CellPath): EditorDef {
  const parts = path.split('.');
  const ref = parts.reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], model) as CellRefLike | undefined;
  if (!ref) throw new Error('That cell was not found in the sheet.');
  const replaces = ref.formula ? [`This replaces the formula ${ref.formula}.`] : [];

  const single = (field: Field, title: string, hint?: string): EditorDef => ({
    title, hint, fields: [field],
    build(vals) {
      const v = cellValue(field, vals[field.name]);
      if (!v) throw new Error('Enter a value.');
      return { plan: planCellEdit(parts, ref, v, display(field, v), title, before(field, ref.formula ?? ref.value)), warn: replaces };
    },
  });

  const withAsOf = (field: Field, title: string): EditorDef => {
    // When NPS is priced from scheme NAVs, "As of" is a formula over their dates: leave it alone
    const asOf = model.cells.npsAsOf?.formula ? undefined : model.cells.npsAsOf;
    return {
      title,
      fields: asOf || !model.cells.npsAsOf ? [field, date('asOf', 'As of', asOf?.value ?? todaySerial())] : [field],
      build(vals) {
        const v = cellValue(field, vals[field.name]);
        if (!v) throw new Error('Enter a value.');
        const plan = planCellEdit(parts, ref, v, display(field, v), title, before(field, ref.value));
        const d = cellValue({ type: 'date', label: 'As of' }, vals.asOf);
        if (asOf && d && 'number' in d && d.number !== asOf.value) {
          const q = planCellEdit(['cells', 'npsAsOf'], asOf, d, fmtDate(d.number), title, fmtDate(asOf.value));
          plan.changes.push(...q.changes);
          plan.ops.push(...q.ops);
        }
        return { plan, warn: [] };
      },
    };
  };

  /**
   * A typed valuation with the date it was set. The date lives in a "Valued on"
   * row of the metal's summary block; a sheet without one gets the row added.
   */
  const valued = (id: SummaryId, field: Field, title: string, hint?: string): EditorDef => {
    const S = model.summaries[id];
    const asOf = S?.asOf;
    const when = date('asOf', AS_OF_LABEL, isNum(asOf?.value) ? asOf.value : todaySerial());
    return {
      title, hint,
      fields: asOf ? [{ ...field, bumps: 'asOf' }, when] : [field],
      build(vals) {
        const v = cellValue(field, vals[field.name]);
        if (!v) throw new Error('Enter a value.');
        const changed = !!ref.formula || !('number' in v && isNum(ref.value) && Math.abs(v.number - ref.value) < 0.005);
        const d = asOf ? cellValue(when, vals.asOf) : null;
        const dated = d && 'number' in d && d.number !== asOf?.value ? d : null;
        if (!changed && !dated) throw new Error('Nothing changed.');
        const plan: Plan = changed
          ? planCellEdit(parts, ref, v, display(field, v), title, before(field, ref.formula ?? ref.value))
          : { title, changes: [], ops: [] };
        if (S && asOf && dated) {
          if (S.asOfLabel) {
            plan.changes.push({ where: 'New row', a1: a1(asOf.tab, asOf.row ?? 0, S.asOfLabel.col), before: '—', after: AS_OF_LABEL });
            plan.ops.push({ type: 'set', where: `${asOf.tab} › ${AS_OF_LABEL} label`, target: { kind: 'cell', path: ['summaries', id, 'asOfLabel'] }, expect: S.asOfLabel.value, value: V.string(AS_OF_LABEL) });
          }
          plan.changes.push({ where: AS_OF_LABEL, a1: a1(asOf.tab, asOf.row ?? 0, asOf.col), before: isNum(asOf.value) ? fmtDate(asOf.value) : '—', after: fmtDate(dated.number) });
          plan.ops.push({ type: 'set', where: `${asOf.tab} › ${AS_OF_LABEL}`, target: { kind: 'cell', path: ['summaries', id, 'asOf'] }, expect: asOf.value, value: dated, date: true });
        }
        return { plan, warn: changed ? replaces : [] };
      },
    };
  };

  switch (path) {
    case 'cells.fxAedInr': {
      const rate = number('rate', 'AED → INR rate', ref.value, { showIf: 'typed' });
      return {
        title: 'AED → INR rate',
        hint: `The live option writes ${LIVE_AED_INR}. AED is pegged to USD at 3.6725, so this tracks the market with no upkeep. Google Finance quotes can be up to 20 minutes old.`,
        fields: [
          { name: 'mode', label: 'Source', type: 'select', value: ref.formula ? 'live' : 'typed', options: [['typed', 'Type a rate'], ['live', 'Live rate from Google Finance']] },
          rate,
        ],
        build(vals) {
          if (vals.mode === 'live') {
            if (ref.formula === LIVE_AED_INR) throw new Error('Already using the live rate.');
            return { plan: planCellEdit(parts, ref, V.formula(LIVE_AED_INR), LIVE_AED_INR, 'AED → INR rate', before(rate, ref.formula ?? ref.value)), warn: [] };
          }
          const v = cellValue(rate, vals.rate);
          if (!v) throw new Error('Enter a rate.');
          return { plan: planCellEdit(parts, ref, v, display(rate, v), 'AED → INR rate', before(rate, ref.formula ?? ref.value)), warn: replaces };
        },
      };
    }
    case 'cells.fxUsdAed':
      return single(number('rate', 'USD → AED rate', ref.value), 'USD → AED rate', 'AED is officially pegged at 3.6725 per USD.');
    case 'cells.npsInvested':
      return withAsOf(money('v', 'NPS contributions (₹)', ref.value), 'NPS contributions');
    case 'cells.npsGain':
      return withAsOf(money('v', 'NPS gain (₹)', ref.value), 'NPS gain');
    case 'summaries.goldUae.currentAed':
      return valued('goldUae', money('v', 'Current value (AED)', ref.value, { aed: true }), 'Gold (UAE) current value', `You hold ${num(model.summaries.goldUae?.qty.value)} g.`);
    case 'summaries.goldUae.sellPrice':
      return valued('goldUae', number('v', 'Sell price (AED per gram)', ref.value), 'Gold (UAE) sell price', `Current value is calculated from this × ${num(model.summaries.goldUae?.qty.value)} g.`);
    case 'summaries.silverUae.sellPrice':
      return valued('silverUae', number('v', 'Sell price (AED per oz)', ref.value), 'Silver sell price', `Current value is calculated from this × ${num(model.summaries.silverUae?.qty.value)} oz.`);
  }
}

/* ---------- a rate's last fetched value ---------- */

/**
 * Corrects the value the Rates Feed last fetched, and the same day in Rates
 * History. The cells that use the rate keep their formulas and follow it; the
 * next refresh fetches a new value as usual.
 */
function feedEditor(model: Model, label: string): EditorDef {
  const i = model.ratesFeed.findIndex((f) => f.label === label);
  const f = model.ratesFeed[i];
  if (!f) throw new Error(`${label} is not in the Rates Feed tab.`);
  const field = number('v', label, f.valueRef.value, { hint: `Last fetched${isNum(f.rateDate) ? ` for ${fmtDate(f.rateDate)}` : ''}${f.source ? ` from ${f.source}` : ''}.` });
  return {
    title: label,
    hint: 'The sheet’s formulas keep reading this rate; the next daily refresh replaces it.',
    fields: [field],
    build(vals) {
      const v = cellValue(field, vals.v);
      if (!v || !('number' in v) || !(v.number > 0)) throw new Error('Enter a rate above 0.');
      if (isNum(f.value) && Math.abs(v.number - f.value) < 1e-9) throw new Error('Nothing changed.');
      const plan = planCellEdit(['ratesFeed', String(i), 'valueRef'], f.valueRef, v, display(field, v), label, before(field, f.value));
      if (f.historyRef) {
        const h = planCellEdit(['ratesFeed', String(i), 'historyRef'], f.historyRef, v, display(field, v), label, before(field, f.historyRef.value));
        plan.changes.push(...h.changes);
        plan.ops.push(...h.ops);
      }
      return { plan, warn: [] };
    },
  };
}

/* ---------- adding rows ---------- */

/**
 * A plain =SUM(X5:X9) total doesn't grow when a row is added just below its
 * range, so rewrite it to run from the first row through the new one.
 * Totals written any other way (INDIRECT, custom) are left alone.
 */
function totalCovering(model: Model, data: SheetData, id: TableId, field: string): { ops?: SetOp[]; changes?: Change[] } {
  const tbl = tableOf(model, id);
  if (!tbl || tbl.totalRow === null) return {};
  const col = tbl.cols[field];
  const f = data.formulas[tbl.spec.tab]?.[tbl.totalRow]?.[col];
  const m = /^=\s*SUM\(\s*\$?([A-Z]{1,3})\$?(\d+)\s*:\s*\$?\1\$?(\d+)\s*\)\s*$/i.exec(String(f ?? ''));
  if (!m) return {};
  const letters = m[1].toUpperCase();
  const first = Number(m[2]);
  return {
    changes: [{ where: 'Total', a1: a1(tbl.spec.tab, tbl.totalRow, col), before: String(f), after: `=SUM(${letters}${first}:${letters}<new row>)` }],
    ops: [{
      type: 'set', where: `${tbl.spec.tab} › total`, target: { kind: 'total', id, field }, expect: undefined,
      value: ({ insertAt }: ExecContext) => V.formula(`=SUM(${letters}${first}:${letters}${(insertAt ?? tbl.lastRow + 1) + 1})`),
    }],
  };
}

/* ---------- jewellery ---------- */

/** A Jewels list's form: the fields that list has columns for, filled from `rec` when editing. */
function jewelFields(model: Model, id: JewelId, rec: Partial<Row>) {
  const tbl = tableOf(model, id);
  const S = model.jewellery?.sections[Number(id.slice('jewels:'.length))];
  if (!tbl || !S) throw new Error('That list is no longer in the sheet. Refresh and try again.');
  const all = model.jewellery!.sections.flatMap((x) => x.rows);
  const commonest = (xs: unknown[]) => {
    const n = new Map<string, number>();
    for (const x of xs) if (x !== '' && x !== undefined && x !== null) n.set(String(x), (n.get(String(x)) ?? 0) + 1);
    return [...n].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '';
  };
  const currencies = uniq(all.map((r) => r.currency)).filter((c) => /^[A-Z]{3}$/.test(c));
  const offered: Field[] = [
    text('item', 'Item', rec.item ?? '', { required: true }),
    number('grams', 'Grams', rec.grams ?? '', { required: true }),
    date('date', 'Bought on', rec.date ?? ''),
    // A new piece starts at the list's usual currency; an existing one as it is, blank included
    rec._key
      ? { name: 'currency', label: 'Currency', type: 'select', value: rec.currency ?? '', options: [['', '—'], ...uniq([...currencies, 'INR', 'AED', ...(rec.currency ? [rec.currency] : [])]).map((c): [string, string] => [c, c])] }
      : { name: 'currency', label: 'Currency', type: 'select', value: commonest(S.rows.map((r) => r.currency)) || currencies[0] || 'INR', options: uniq([...currencies, 'INR', 'AED']).map((c) => [c, c]) },
    number('amount', 'Amount', rec.amount ?? ''),
    number('making', 'Making', rec.making ?? ''),
    number('vat', 'VAT', rec.vat ?? ''),
    number('total', 'Total', rec.total ?? '', { hint: rec._key ? 'Follows Amount, Making and VAT when you change them, if it was their sum.' : 'Leave empty to add up Amount, Making and VAT.' }),
    number('perGram', 'Per gram', rec.perGram ?? '', { hint: 'The gold rate on the bill.' }),
    text('shop', 'Shop', rec.shop ?? '', { list: uniq(all.map((r) => r.shop)) }),
    text('location', 'Kept at', rec.location ?? '', { list: uniq(all.map((r) => r.location)) }),
  ];
  return { tbl, S, fields: offered.filter((f) => tbl.cols[f.name] !== undefined) };
}

const PARTS = ['amount', 'making', 'vat'] as const;

function jewelEditor(model: Model, data: SheetData, id: JewelId, rec: Row | undefined): EditorDef {
  if (!rec) throw new Error('That piece is no longer in the sheet. Refresh and try again.');
  const { tbl, fields } = jewelFields(model, id, rec);
  const name = String(rec.item ?? '').replace(/\.(jpe?g|png|heic|webp)$/i, '');
  const title = `Edit ${name}`;
  const formulaAt = (f: string) => data.formulas[tbl.spec.tab]?.[rec._row]?.[tbl.cols[f]];
  return {
    title, fields,
    build(vals) {
      const edits: Record<string, Edit> = {};
      const warn: string[] = [];
      for (const f of fields) {
        if (f.type === 'check') continue;
        const v = cellValue(f, fieldRaw(f, vals));
        const was = rec[f.name];
        if (!v) {
          // An emptied optional field clears its cell
          if (!f.required && was !== '' && was !== null && was !== undefined && !isFormula(formulaAt(f.name))) {
            edits[f.name] = { value: V.clear(), display: '—', before: before(f, was), label: f.label };
          }
          continue;
        }
        if ('number' in v && isNum(was) && Math.abs(v.number - was) < 0.005) continue;
        if ('string' in v && v.string === String(was ?? '').trim()) continue;
        edits[f.name] = { value: v, display: display(f, v), before: before(f, was), label: f.label, ...(f.formatDate ? { date: true } : {}) };
        const fx = formulaAt(f.name);
        if (isFormula(fx)) warn.push(`${f.label} is currently a formula (${fx}); this replaces it with a fixed value.`);
      }
      // Total kept as the sum of its parts: when a part changes and Total was that sum (typed, not a formula), it follows
      const n = (f: string) => {
        const e = edits[f];
        if (e) return 'number' in e.value ? e.value.number : 0;
        return isNum(rec[f]) ? rec[f] : 0;
      };
      const wasSum = PARTS.reduce((a, f) => a + (isNum(rec[f]) ? rec[f] : 0), 0);
      if (!edits.total && tbl.cols.total !== undefined && PARTS.some((f) => edits[f]) && !isFormula(formulaAt('total'))
        && (!isNum(rec.total) || Math.abs(rec.total - wasSum) < 0.5)) {
        const sum = PARTS.reduce((a, f) => a + n(f), 0);
        const field = fields.find((f) => f.name === 'total')!;
        edits.total = { value: V.number(sum), display: display(field, V.number(sum)), before: before(field, rec.total), label: 'Total' };
      }
      if (!Object.keys(edits).length) throw new Error('Nothing changed.');
      return { plan: planRowEdit(model, id, rec, edits, title), warn };
    },
  };
}

function addEditor(model: Model, data: SheetData, id: AddableId | LedgerId | JewelId): EditorDef {
  const today = todaySerial();
  const holders = uniq([...model.rows.mf, ...model.rows.fd, ...model.rows.sgb, ...model.rows.networth].map((r) => r.holder))
    .filter((h) => h.length < 30);
  // Default to whoever holds the most rows in that table
  const usual = (rows: { holder: Cell }[]) => {
    const n: Record<string, number> = {};
    for (const r of rows) if (r.holder) n[String(r.holder)] = (n[String(r.holder)] ?? 0) + 1;
    return Object.entries(n).sort((a, b) => b[1] - a[1])[0]?.[0] ?? holders[0] ?? '';
  };
  const holder = (rows: { holder: Cell }[]): Field =>
    ({ name: 'holder', label: 'Holder', type: 'select', value: usual(rows), options: holders.map((h) => [h, h]) });

  const collect = (fields: Field[], vals: Values) => {
    const cells: Record<string, CellValue> = {};
    const shown: Record<string, string> = {};
    for (const f of fields) {
      const v = cellValue(f, vals[f.name]);
      if (f.required && !v) throw new Error(`${f.label} is required.`);
      if (v) { cells[f.name] = v; shown[f.name] = display(f, v); }
    }
    return { cells, shown };
  };
  /**
   * In a table that marks rows closed (cards, bank accounts), a new row goes after the last
   * open one, ahead of the closed ones: it's made by copying the row above, which must not be closed.
   */
  const afterOpen = (tableId: SpecId): string | undefined => {
    const rows = model.rows[tableId as 'cards'] as Row[];
    const isClosed = (r: Row) => r.closed !== undefined && r.closed !== '' && r.closed !== null;
    const lastOpen = rows.filter((r) => !isClosed(r)).at(-1);
    return lastOpen && rows.slice(rows.indexOf(lastOpen) + 1).some(isClosed) ? lastOpen._key : undefined;
  };
  const simple = (tableId: SpecId, title: string, fields: Field[], hint?: string): EditorDef => ({
    title, hint, fields,
    build(vals) {
      const { cells, shown } = collect(fields, vals);
      return { plan: planInsert(model, tableId, cells, shown, title, {}, afterOpen(tableId)), warn: [] };
    },
  });

  // A piece of jewellery, in one of the Jewels tab's lists: the fields that list has columns for
  if (isJewelId(id)) {
    const { tbl, S, fields } = jewelFields(model, id, { date: today });
    const title = `Add to ${S.title}`;
    return {
      title, fields,
      hint: tbl.totalRow === null ? 'Added at the end of the list.' : 'Added at the end of the list, above its total.',
      build(vals) {
        const { cells, shown } = collect(fields, vals);
        const parts = ['amount', 'making', 'vat'].filter((f) => cells[f] && 'number' in cells[f]);
        if (!cells.total && parts.length && tbl.cols.total !== undefined) {
          const sumOf = parts.reduce((a, f) => a + (cells[f] as { number: number }).number, 0);
          cells.total = V.number(sumOf);
          shown.total = display({ type: 'number' }, cells.total);
        }
        const plan = planInsert(model, id, cells, shown, title);
        // The new row copies the one above; say so only when that brings formulas with it
        const above = data.formulas[tbl.spec.tab]?.[tbl.lastRow] ?? [];
        if (!above.some(isFormula)) plan.changes = plan.changes.filter((c) => c.where !== 'Formula columns');
        return { plan, warn: [] };
      },
    };
  }

  // A family-loan ledger: one dated entry, plus whichever note columns that ledger keeps,
  // except Interest Note: not asked for when adding (it stays in the sheet, and shown on the entry)
  if (isLedgerId(id)) {
    const tbl = tableOf(model, id);
    const L = model.ledgers[id.slice('ledger:'.length)];
    if (!tbl || !L) throw new Error('That ledger is no longer in the sheet. Refresh and try again.');
    const fields = [
      text('description', 'Description', '', { required: true }),
      date('date', 'Date', today),
      money('amount', 'Amount (₹)', '', { required: true, hint: 'Money you gave is a plain amount. For money returned to you, put a minus in front.' }),
      ...Object.entries(tbl.spec.optionalHeaders ?? {}).filter(([f]) => tbl.cols[f] !== undefined && f !== 'interest').map(([f, label]) => text(f, label, '')),
    ];
    const title = `Add to ${L.title}`;
    return {
      title, fields,
      hint: 'Added at the end of the ledger. Its Net Balance includes it.',
      build(vals) {
        const { cells, shown } = collect(fields, vals);
        return { plan: planInsert(model, id, cells, shown, title, totalCovering(model, data, id, 'amount')), warn: [] };
      },
    };
  }

  switch (id) {
    case 'mf':
      if (model.tables.mf.cols.units !== undefined) {
        return simple('mf', 'Add mutual fund', [
          text('fund', 'Fund name', '', { required: true }), holder(model.rows.mf),
          text('category', 'Category', '', { list: uniq(model.rows.mf.map((r) => r.category)) }),
          text('platform', 'Platform / AMC', '', { list: uniq(model.rows.mf.map((r) => r.platform)) }),
          text('folio', 'Folio', ''),
          schemeCode('', { required: true }),
          number('units', 'Units', '', { required: true }),
          money('invested', 'Invested (₹)', '', { required: true }),
        ], 'Current value and NAV date are copied as formulas from the fund above. They fill in after the next NAV refresh; to see it now, use Net Worth → Refresh NAVs now in the sheet.');
      }
      return simple('mf', 'Add mutual fund', [
        text('fund', 'Fund name', '', { required: true }), holder(model.rows.mf),
        text('category', 'Category', '', { list: uniq(model.rows.mf.map((r) => r.category)) }),
        text('platform', 'Platform / AMC', '', { list: uniq(model.rows.mf.map((r) => r.platform)) }),
        text('folio', 'Folio', ''),
        money('invested', 'Invested (₹)', '', { required: true }),
        money('current', 'Current value (₹)', '', { required: true }),
        date('navDate', 'Valued on', today),
      ]);
    case 'bankInr':
    case 'bankAed': {
      const aed = id === 'bankAed';
      const rows = model.rows[id];
      return simple(id, aed ? 'Add AED bank account' : 'Add INR bank account', [
        text('account', 'Account', '', { required: true }),
        text('holder', aed ? 'Holder / notes' : 'Holder', '', { list: uniq(rows.map((r) => r.holder)) }),
        money('balance', aed ? 'Balance (AED)' : 'Balance (₹)', '', { required: true, aed }),
      ], 'Added after your open accounts, in this table only; the table beside it and everything below stay where they are.');
    }
    case 'duesInr':
    case 'duesAed': {
      const aed = id === 'duesAed';
      const tbl = model.tables[id];
      if (!tbl) throw new Error('That table is no longer in the sheet. Refresh and try again.');
      const fields = [
        text('item', 'Item', '', { required: true }),
        date('dueDate', 'Due date', ''),
        money('amount', aed ? 'Amount (AED)' : 'Amount (₹)', '', { required: true, aed }),
      ];
      const title = aed ? 'Add AED due' : 'Add INR due';
      return {
        title, fields,
        hint: 'Added at the end of the list, in this table only. Its total is widened to include it.',
        build(vals) {
          const { cells, shown } = collect(fields, vals);
          return { plan: planInsert(model, id, cells, shown, title, totalCovering(model, data, id, 'amount')), warn: [] };
        },
      };
    }
    case 'givenOut': {
      const tbl = model.tables.givenOut;
      if (!tbl) throw new Error('That table is no longer in the sheet. Refresh and try again.');
      const rows = model.rows.givenOut;
      const fields = [
        text('person', 'Person', '', { required: true, list: uniq(rows.map((r) => r.person)) }),
        date('date', 'Given on', today),
        money('amount', 'Amount (₹)', '', { required: true }),
        text('status', 'Status', '', { list: uniq(rows.map((r) => r.status)) }),
      ].filter((f) => tbl.cols[f.name] !== undefined);
      const title = 'Add receivable';
      return {
        title, fields,
        hint: tbl.totalRow === null ? 'Added at the end of the list.' : 'Added at the end of the list, above its total.',
        build(vals) {
          const { cells, shown } = collect(fields, vals);
          const plan = planInsert(model, 'givenOut', cells, shown, title, totalCovering(model, data, 'givenOut', 'amount'));
          const above = data.formulas[tbl.spec.tab]?.[tbl.lastRow] ?? [];
          if (!above.some(isFormula)) plan.changes = plan.changes.filter((c) => c.where !== 'Formula columns');
          return { plan, warn: [] };
        },
      };
    }
    case 'cards':
      if (!model.tables.cards) throw new Error('That table is no longer in the sheet. Refresh and try again.');
      return simple('cards', 'Add credit card', [
        text('card', 'Card', '', { required: true }),
        text('type', 'Type', '', { list: uniq(model.rows.cards.map((r) => r.type)) }),
        money('limit', 'Limit (AED)', '', { required: true, aed: true }),
      ], 'Added after your open cards, ahead of any closed ones.');
    case 'realEstate': {
      const rows = model.rows.realEstate;
      const tbl = model.tables.realEstate;
      if (!tbl) throw new Error('That table is no longer in the sheet. Refresh and try again.');
      return simple('realEstate', 'Add property', [
        text('property', 'Property', '', { required: true }),
        text('provider', 'Provider', rows.at(-1)?.provider ?? '', { list: uniq(rows.map((r) => r.provider)) }),
        ...(tbl.cols.invested !== undefined ? [money('invested', 'Invested (AED)', '', { required: true, aed: true })] : []),
        money('valueAed', 'Value (AED)', '', { required: true, aed: true }),
      ], 'Added at the end of the list; the tab’s total includes it.');
    }
    case 'fd':
      return simple('fd', 'Add fixed deposit', [
        date('date', 'Invested on', today, { required: true }),
        text('institution', 'Institution', '', { required: true }), holder(model.rows.fd),
        money('amount', 'Amount (₹)', '', { required: true }),
        money('maturityAmount', 'Maturity amount (₹)', ''),
        date('maturityDate', 'Maturity date', ''),
        text('duration', 'Duration', ''),
        number('rate', 'Rate %', ''),
        text('ref', 'Reference', ''),
      ]);
    case 'trend': {
      // A sheet kept in dirhams types Net Worth (AED) and works out the rupees: ask for what it types
      const tbl = tableOf(model, 'trend');
      const above = tbl ? data.formulas[tbl.spec.tab]?.[tbl.lastRow] ?? [] : [];
      const rate = n0(model.cells.fxAedInr?.value);
      const inAed = !!tbl && tbl.cols.networthAed !== undefined && rate > 0
        && isFormula(above[tbl.cols.networth]) && !isFormula(above[tbl.cols.networthAed]);
      const now = recordOfMonth(model, today);
      const def = simple('trend', now ? 'Update this month’s snapshot' : 'Add monthly snapshot', [
        date('month', now ? 'Date' : 'Month end', today, { required: true }),
        inAed
          ? money('networthAed', 'Net worth (AED)', Math.round(model.totals.invested / rate), { required: true, aed: true, hint: 'Prefilled with today’s invested capital in AED. The sheet works out the rupees at the month’s rate.' })
          : money('networth', 'Net worth (₹)', Math.round(model.totals.invested), { required: true, hint: 'Prefilled with today’s invested capital, which the monthly records follow' }),
        text('note', 'Note', '', now && isSet(now.note) && now.note !== 'auto' ? { hint: `Leave blank to keep “${now.note}”` } : {}),
      ], now
        ? `This month was recorded on ${fmtDate(now.month)}. That row is updated, so the month stays a single entry.`
        : inAed && tbl.cols.savingsAed !== undefined && !isFormula(above[tbl.cols.savingsAed])
          ? 'Savings MoM is filled in for you: the change since last month’s record, without the AED → INR rate’s part.' : undefined);
      if (!tbl) return def;
      return {
        ...def,
        build(vals) {
          const { cells, shown } = collect(def.fields, vals);
          const day = (cells.month as { number: number }).number;
          // One record a month: a month that has one is updated, never added again
          const rec = recordOfMonth(model, day);
          const row = rec ? data.formulas[tbl.spec.tab]?.[rec._row] ?? [] : above;
          const typed = (field: string) => tbl.cols[field] !== undefined && !isFormula(row[tbl.cols[field]]);
          const warn: string[] = [];
          // A rate typed on the row rather than a formula: today's, or the rupee columns would come to 0
          if (rate > 0 && typed('aedInr')) {
            cells.aedInr = V.number(rate);
            shown.aedInr = `${rate.toFixed(4)}, today’s rate`;
          }
          // Savings MoM (AED) typed too, not worked out in the sheet: filled in here, or the row would show none
          const worth = inAed && typed('savingsAed') && cells.networthAed && 'number' in cells.networthAed ? cells.networthAed.number : null;
          const s = worth === null ? null : savedSinceRecord(model, worth, day);
          if (s) {
            const saved = Math.round(s.saved);
            cells.savingsAed = V.number(saved);
            shown.savingsAed = `${saved.toLocaleString('en-US')} since ${fmtDate(s.since)}${s.fx === null ? '' : `, leaving out ${Math.round(s.fx).toLocaleString('en-US')} from the exchange rate`}`;
            if (s.fx === null) warn.push('The daily log has nothing near the earlier record’s date, so Savings MoM is the whole change, exchange rate included.');
          }
          if (!rec) return { plan: planInsert(model, 'trend', cells, shown, 'Add monthly snapshot'), warn };

          // The sheet added this one itself; now you've been over it
          if (!cells.note && rec.note === 'auto') { cells.note = V.clear(); shown.note = '—'; }
          if ((model.rows.trend.at(-1)?.month as number) > (rec.month as number)) warn.push('There are later records than this one; their Savings MoM isn’t worked out again.');
          const edits = Object.fromEntries(Object.entries(cells).map(([f, value]) => [f, { value, display: shown[f], ...(f === 'month' ? { before: fmtDate(rec.month) } : {}) }]));
          return { plan: planRowEdit(model, 'trend', rec as unknown as Row, edits, `Update the ${fmtDate(rec.month)} snapshot`), warn };
        },
      };
    }
    case 'goldUae':
    case 'silverUae': {
      const gold = id === 'goldUae';
      const unit = gold ? 'g' : 'oz';
      const title = gold ? 'Add gold purchase (UAE)' : 'Add silver purchase (UAE)';
      const fields = [
        date('date', 'Bought on', today, { required: true }),
        text('source', 'Source', model.rows[id].at(-1)?.source ?? ''),
        number('perUnit', `Price (AED per ${unit})`, '', { required: true }),
        number('qty', `Quantity (${unit})`, '', { required: true }),
        number('cost', 'Total cost (AED)', '', { hint: 'Leave blank to use price × quantity' }),
      ];
      return {
        title, fields,
        hint: 'The summary’s Invested and Quantity cells are typed numbers today. This also turns them into SUM formulas over the purchase rows, so future purchases count automatically.',
        build(vals) {
          const v = { ...vals };
          if (!v.cost?.trim() && v.perUnit && v.qty) v.cost = String(Math.round(Number(v.perUnit) * Number(v.qty) * 100) / 100);
          const { cells, shown } = collect(fields, v);
          return { plan: planMetalPurchase(model, id, cells, shown, title), warn: [] };
        },
      };
    }
  }
}

/* ---------- removing a row ---------- */

function removeEditor(model: Model, id: RemovableRow | LedgerId, rec: Row | undefined): EditorDef {
  const tbl = tableOf(model, id);
  if (!rec || !tbl) throw new Error('That row is no longer in the sheet. Refresh and try again.');
  if (isLedgerId(id)) {
    const title = `Delete ${String(rec.description)}`;
    const amount = rec.amount;
    return {
      title,
      danger: true,
      hint: `Removes this entry's row from ${tbl.spec.tab}. The Net Balance adjusts by itself.`,
      fields: [],
      build() {
        return {
          plan: planRemove(model, id, rec, title),
          warn: isNum(amount) && amount !== 0
            ? [`The ledger's balance goes ${amount > 0 ? 'down' : 'up'} by ${inr(Math.abs(amount))}, and so does your net worth if Receivables is linked to it.`]
            : [],
        };
      },
    };
  }
  if (id === 'cards') {
    const title = `Delete ${String(rec.card)}`;
    return {
      title,
      danger: true,
      hint: `Removes this card's row from ${tbl.spec.tab}. Card limits aren't part of your net worth, so nothing else changes.`,
      fields: [],
      build: () => ({ plan: planRemove(model, id, rec, title), warn: [] }),
    };
  }
  if (id === 'givenOut') {
    const title = `Delete ${String(rec.person)}`;
    const amount = rec.amount;
    return {
      title,
      danger: true,
      hint: `Removes this entry's row from ${tbl.spec.tab}. The rows below it move up, and its total adjusts by itself.`,
      fields: [],
      build: () => ({
        plan: planRemove(model, id, rec, title),
        warn: isNum(amount) && amount !== 0 ? [`${inr(amount)} drops out of the receivables total, and so out of your net worth.`] : [],
      }),
    };
  }
  const due = id === 'duesInr' || id === 'duesAed';
  const property = id === 'realEstate';
  const aed = id === 'bankAed' || id === 'duesAed' || property;
  const title = due ? `Delete ${String(rec.item)}` : property ? `Delete ${String(rec.property)}` : `Delete ${String(rec.account)} · ${String(rec.holder)}`;
  const amount = due ? rec.amount : property ? rec.valueAed : rec.balance;
  const shown = isNum(amount) && amount !== 0 ? (aed ? `AED ${num(amount)}` : inr(amount)) : null;
  return {
    title,
    danger: true,
    hint: property
      ? `Removes this property's row from ${tbl.spec.tab}. The total adjusts by itself.`
      : `Removes this ${due ? 'item' : "account's row"} from ${tbl.spec.tab}. The rows below it move up; totals and everything else on the tab stay where they are.`,
    fields: [],
    build() {
      return {
        plan: planRemove(model, id, rec, title),
        warn: shown
          ? [due ? `${shown} stops being deducted, so your available cash and net worth go up by it.` : `Its ${property ? 'value' : 'balance'} of ${shown} drops out of your totals and net worth.`]
          : [],
      };
    },
  };
}

/* ---------- reordering rows ---------- */

const REORDER_NAME: Record<ReorderableId, string> = { bankInr: 'Bank · INR', bankAed: 'Bank · AED', mf: 'Mutual funds', equity: 'Equity' };

function reorderEditor(model: Model, id: ReorderableId, keys: string[]): EditorDef {
  const tbl = tableOf(model, id);
  if (!tbl) throw new Error('That table is no longer in the sheet. Refresh and try again.');
  const title = `Reorder ${REORDER_NAME[id]}`;
  // How a row is named in the review: what it is, and whose or where
  const [what, whose] = id === 'mf' ? ['fund', 'holder'] : id === 'equity' ? ['account', 'details'] : ['account', 'holder'];
  const name = (r: Row) => (r[whose] ? `${String(r[what])} (${String(r[whose])})` : String(r[what]));
  return {
    title,
    hint: `Moves the rows of this table on ${tbl.spec.tab} into the order you chose. Each row keeps its own cells, and anything referring to them follows; ${tbl.spec.sideBySide ? 'the table beside it and the total stay as they are' : 'the total stays as it is'}.`,
    fields: [],
    build() {
      return { plan: planReorder(model, id, keys, title, name), warn: [] };
    },
  };
}

/* ---------- linking a family loan to its ledger ---------- */

function linkEditor(model: Model, sheet: string): EditorDef {
  const L = model.ledgers[sheet];
  const rec = L && model.rows.familyLoans.find((r) => r._key === L.familyKey);
  if (!L || !rec || !L.balanceRef) throw new Error('That ledger is no longer in the sheet. Refresh and try again.');
  const formula = `=${L.balanceRef}`;
  const title = `Link ${L.title} to its ledger`;
  const diff = Number(L.balance) - Number(rec.balance);
  return {
    title,
    hint: `Replaces the typed balance in Receivables with a formula pointing at the ledger’s Net Balance (${L.balanceRef}). Net Worth then follows the ledger automatically.`,
    fields: [],
    build() {
      const plan = planRowEdit(model, 'familyLoans', rec, {
        balance: { value: V.formula(formula), display: `${formula}  →  ${inr(L.balance)}`, before: inr(rec.balance), label: 'Balance' },
      }, title);
      return { plan, warn: [`Your net worth changes by ${diff > 0 ? '+' : '−'}${inr(Math.abs(diff))} once this is saved.`] };
    },
  };
}

export function editorFor(model: Model, data: SheetData, req: EditRequest): EditorDef {
  switch (req.kind) {
    case 'row':
      if (isJewelId(req.id)) return jewelEditor(model, data, req.id, rowsOf(model, req.id).find((r) => r._key === req.key));
      return rowEditor(model, data, req.id, (model.rows[req.id] as Row[]).find((r) => r._key === req.key));
    case 'cell': return cellEditor(model, req.path);
    case 'feed': return feedEditor(model, req.label);
    case 'add': return addEditor(model, data, req.id);
    case 'link': return linkEditor(model, req.sheet);
    case 'reorder': return reorderEditor(model, req.id, req.keys);
    case 'trendRates': return {
      title: 'Show net worth in AED',
      hint: 'Adds an AED → INR column to Monthly Trend, beside your records. Each row gets a formula that looks up the rate on its date from Google Finance, so the app can show your net worth and monthly change in AED. Your figures stay as they are, and a new snapshot copies the formula from the row above.',
      fields: [],
      build: () => ({ plan: planTrendRates(model, data), warn: [] }),
    };
    case 'remove': return removeEditor(model, req.id, rowsOf(model, req.id).find((r) => r._key === req.key));
  }
}
