// What each edit/add dialog asks for, and how its answers become a write plan.
// Pure: the dialog component renders these and never builds plans itself.

import { a1, fmtDate, inr, isNum, isoToSerial, num, todaySerial, type Cell } from './format';
import {
  AS_OF_LABEL, isFormula, isLedgerId, rowsOf, tableOf,
  type LedgerId, type Model, type Row, type SpecId, type SummaryId, type TableId,
} from './model';
import { feedRateFor } from './ratesFeed';
import type { SheetData } from './sheets';
import {
  V, planCellEdit, planInsert, planMetalPurchase, planRemove, planReorder, planRowEdit,
  type CellRefLike, type CellValue, type Change, type Edit, type ExecContext, type Plan, type SetOp,
} from './writer';

export type FieldType = 'money' | 'number' | 'date' | 'text' | 'select';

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

export type EditableRow = 'mf' | 'equity' | 'sgb' | 'fd' | 'bankInr' | 'bankAed' | 'nps' | 'duesInr' | 'duesAed' | 'realEstate' | 'cards';
export type AddableId = 'mf' | 'fd' | 'goldUae' | 'silverUae' | 'trend' | 'bankInr' | 'bankAed' | 'duesInr' | 'duesAed' | 'realEstate' | 'cards';
export type CellPath =
  | 'cells.fxAedInr' | 'cells.fxUsdAed' | 'cells.npsInvested' | 'cells.npsGain'
  | 'summaries.goldUae.currentAed' | 'summaries.goldUae.sellPrice' | 'summaries.silverUae.sellPrice';

export type EditRequest =
  | { kind: 'row'; id: EditableRow; key: string }
  | { kind: 'cell'; path: CellPath }
  | { kind: 'add'; id: AddableId | LedgerId }
  | { kind: 'link'; sheet: string }
  | { kind: 'remove'; id: RemovableRow | LedgerId; key: string }
  | { kind: 'reorder'; id: ReorderableId; keys: string[] };

/** Tables whose rows can be put in a chosen order, which is kept in the sheet itself. */
export type ReorderableId = 'bankInr' | 'bankAed' | 'mf' | 'equity';

/** Rows the app offers to delete: plain lists with nothing hanging off them. */
export type RemovableRow = 'bankInr' | 'bankAed' | 'duesInr' | 'duesAed' | 'realEstate' | 'cards';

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

/* The Rates Feed tab's rates (apps-script/RatesFeed.gs), as the formulas that point a cell at them */
const AED_INR_FEED = 'AED → INR';
const GOLD_UAE_FEED = 'Gold 24K UAE (AED/g)';
export const FEED_AED_INR = `=VLOOKUP("${AED_INR_FEED}",'Rates Feed'!A:B,2,FALSE)`;
/** The UAE 24K rate less a dealer's buyback spread, in percent */
export const feedGoldUae = (spread: number) => `=ROUND(VLOOKUP("${GOLD_UAE_FEED}",'Rates Feed'!A:B,2,FALSE)*(1-${spread}%),2)`;
export const FEED_GOLD_UAE_DATE = `=INT(VLOOKUP("${GOLD_UAE_FEED}",'Rates Feed'!A:D,4,FALSE))`;
/** The spread in a feedGoldUae formula; null for any other */
const spreadOf = (formula: string | null | undefined) => {
  const m = /^=ROUND\(VLOOKUP\("Gold 24K UAE \(AED\/g\)".*\*\(1-([\d.]+)%\),2\)$/.exec(formula ?? '');
  return m ? Number(m[1]) : null;
};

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

/** "Closed on", where the table has a Closed column: empty while open, emptied to reopen. */
function closedField(tbl: { cols: Record<string, number> }, rec: Row, what: 'card' | 'account'): Field[] {
  if (tbl.cols.closed === undefined) return [];
  return [date('closed', 'Closed on', rec.closed, { clearable: true, formatDate: true, hint: `Leave empty while the ${what} is open; empty it to reopen one.` })];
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
        const v = cellValue(f, vals[f.name]);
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
        if (dated) setAsOf(plan, id, dated, fmtDate(dated.number));
        return { plan, warn: changed ? replaces : [] };
      },
    };
  };

  /** Writes a metal's "Valued on" cell, adding its row the first time. */
  const setAsOf = (plan: Plan, id: SummaryId, value: CellValue, shown: string) => {
    const S = model.summaries[id];
    const asOf = S?.asOf;
    if (!S || !asOf) return;
    if (S.asOfLabel) {
      plan.changes.push({ where: 'New row', a1: a1(asOf.tab, asOf.row ?? 0, S.asOfLabel.col), before: '—', after: AS_OF_LABEL });
      plan.ops.push({ type: 'set', where: `${asOf.tab} › ${AS_OF_LABEL} label`, target: { kind: 'cell', path: ['summaries', id, 'asOfLabel'] }, expect: S.asOfLabel.value, value: V.string(AS_OF_LABEL) });
    }
    plan.changes.push({ where: AS_OF_LABEL, a1: a1(asOf.tab, asOf.row ?? 0, asOf.col), before: asOf.formula ?? (isNum(asOf.value) ? fmtDate(asOf.value) : '—'), after: shown });
    plan.ops.push({ type: 'set', where: `${asOf.tab} › ${AS_OF_LABEL}`, target: { kind: 'cell', path: ['summaries', id, 'asOf'] }, expect: asOf.value, value, date: true });
  };

  /**
   * Gold (UAE)'s price per gram, when the Rates Feed has the UAE 24K rate:
   * that rate less a spread, refreshed daily, or a typed price that overrides
   * it until switched back. "Valued on" follows: the rate's date, or the day typed.
   */
  const goldPrice = (): EditorDef => {
    const S = model.summaries.goldUae;
    const asOf = S?.asOf;
    const spread = spreadOf(ref.formula);
    const title = 'Gold (UAE) sell price';
    const price = number('v', 'Sell price (AED per gram)', ref.value, { showIf: 'typed', bumps: 'asOf' });
    const when = date('asOf', AS_OF_LABEL, isNum(asOf?.value) && !asOf.formula ? asOf.value : todaySerial(), { showIf: 'typed' });
    return {
      title,
      hint: `Current value is calculated from this × ${num(S?.qty.value)} g. The daily option is the UAE 24K rate from the Rates Feed, less what the dealer takes when buying back; a typed price stays until you switch back.`,
      fields: [
        { name: 'mode', label: 'Source', type: 'select', value: spread !== null ? 'feed' : 'typed', options: [['feed', 'Daily: UAE 24K rate less a spread'], ['typed', 'Type a price']] },
        number('spread', 'Spread below the 24K rate (%)', spread ?? 2.5, { showIf: 'feed' }),
        price,
        ...(asOf ? [when] : []),
      ],
      build(vals) {
        if (vals.mode === 'feed') {
          const n = Number(String(vals.spread ?? '').replace('%', '').trim());
          if (!Number.isFinite(n) || n < 0 || n >= 50) throw new Error('Enter a spread between 0 and 50%.');
          const f = feedGoldUae(n);
          const dateChanges = !!asOf && asOf.formula !== FEED_GOLD_UAE_DATE;
          if (ref.formula === f && !dateChanges) throw new Error('Already using the daily rate with that spread.');
          const plan: Plan = ref.formula === f ? { title, changes: [], ops: [] } : planCellEdit(parts, ref, V.formula(f), f, title, before(price, ref.formula ?? ref.value));
          if (dateChanges) setAsOf(plan, 'goldUae', V.formula(FEED_GOLD_UAE_DATE), 'the rate’s date');
          return { plan, warn: [] };
        }
        const v = cellValue(price, vals.v);
        if (!v) throw new Error('Enter a price.');
        const plan = planCellEdit(parts, ref, v, display(price, v), title, before(price, ref.formula ?? ref.value));
        const d = asOf ? cellValue(when, vals.asOf) : null;
        if (d && 'number' in d && (d.number !== asOf?.value || asOf?.formula)) setAsOf(plan, 'goldUae', d, fmtDate(d.number));
        return { plan, warn: ref.formula ? [`This replaces the formula ${ref.formula} until you switch back to the daily rate.`] : [] };
      },
    };
  };

  switch (path) {
    case 'cells.fxAedInr': {
      const rate = number('rate', 'AED → INR rate', ref.value, { showIf: 'typed' });
      // The Rates Feed's daily rate, when the sheet keeps one; a typed rate overrides it until switched back
      const hasFeed = model.ratesFeed.some((f) => f.label === AED_INR_FEED);
      const fed = !!feedRateFor(model.ratesFeed, ref.formula);
      return {
        title: 'AED → INR rate',
        hint: `${hasFeed ? 'The daily option points at the Rates Feed, refreshed each morning. ' : ''}The live option writes ${LIVE_AED_INR}. AED is pegged to USD at 3.6725, so this tracks the market with no upkeep. Google Finance quotes can be up to 20 minutes old. A typed rate stays until you switch back.`,
        fields: [
          {
            name: 'mode', label: 'Source', type: 'select', value: fed ? 'feed' : ref.formula ? 'live' : 'typed',
            options: [...(hasFeed || fed ? [['feed', 'Daily rate from the Rates Feed'] as [string, string]] : []), ['typed', 'Type a rate'], ['live', 'Live rate from Google Finance']],
          },
          rate,
        ],
        build(vals) {
          if (vals.mode === 'feed') {
            if (fed) throw new Error('Already using the daily rate.');
            return { plan: planCellEdit(parts, ref, V.formula(FEED_AED_INR), FEED_AED_INR, 'AED → INR rate', before(rate, ref.formula ?? ref.value)), warn: [] };
          }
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
      if (model.ratesFeed.some((f) => f.label === GOLD_UAE_FEED) || spreadOf(ref.formula) !== null) return goldPrice();
      return valued('goldUae', number('v', 'Sell price (AED per gram)', ref.value), 'Gold (UAE) sell price', `Current value is calculated from this × ${num(model.summaries.goldUae?.qty.value)} g.`);
    case 'summaries.silverUae.sellPrice':
      return valued('silverUae', number('v', 'Sell price (AED per oz)', ref.value), 'Silver sell price', `Current value is calculated from this × ${num(model.summaries.silverUae?.qty.value)} oz.`);
  }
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

function addEditor(model: Model, data: SheetData, id: AddableId | LedgerId): EditorDef {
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

  // A family-loan ledger: one dated entry, plus whichever note columns that ledger keeps
  if (isLedgerId(id)) {
    const tbl = tableOf(model, id);
    const L = model.ledgers[id.slice('ledger:'.length)];
    if (!tbl || !L) throw new Error('That ledger is no longer in the sheet. Refresh and try again.');
    const fields = [
      text('description', 'Description', '', { required: true }),
      date('date', 'Date', today),
      money('amount', 'Amount (₹)', '', { required: true, hint: 'Money you gave is a plain amount. For money returned to you, put a minus in front.' }),
      ...Object.entries(tbl.spec.optionalHeaders ?? {}).filter(([f]) => tbl.cols[f] !== undefined).map(([f, label]) => text(f, label, '')),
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
    case 'trend':
      return simple('trend', 'Add monthly snapshot', [
        date('month', 'Month end', today, { required: true }),
        money('networth', 'Net worth (₹)', Math.round(model.totals.current), { required: true, hint: 'Prefilled with today’s total from the Net Worth tab' }),
        text('note', 'Note', ''),
      ]);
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
    case 'row': return rowEditor(model, data, req.id, (model.rows[req.id] as Row[]).find((r) => r._key === req.key));
    case 'cell': return cellEditor(model, req.path);
    case 'add': return addEditor(model, data, req.id);
    case 'link': return linkEditor(model, req.sheet);
    case 'reorder': return reorderEditor(model, req.id, req.keys);
    case 'remove': return removeEditor(model, req.id, rowsOf(model, req.id).find((r) => r._key === req.key));
  }
}
