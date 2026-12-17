// Write plans: describe a change, show it to the user, then apply it safely.
//
// A plan is position-independent. At execution time the sheet is re-read,
// every target is re-located by its content key, and each "before" value is
// compared with what the user saw. If anything moved or changed, nothing is
// written and a ConflictError explains why. Otherwise all changes go out in
// ONE spreadsheets.batchUpdate, which Google applies atomically.

import { a1, colLetter, isNum, n0, type Cell } from './format';
import { OPTIONAL_TABS, TABS, VALUES_ONLY_TABS, buildModel, detailSheets, rowsOf, tableOf, type Model, type Row, type TableId } from './model';
import { rememberTabs, rememberedTabs } from './tabCache';
import { MissingTabError, type BatchRequest, type SheetData, type SheetMeta, type SheetsBackend, type UserEnteredValue } from './sheets';

export class ConflictError extends Error {
  constructor(message: string, readonly details: string[] = []) { super(message); }
}

/* ---------- values ---------- */

export type CellValue = { number: number } | { string: string } | { formula: string } | { clear: true };

export const V = {
  number: (n: number): CellValue => ({ number: n }),
  string: (s: string): CellValue => ({ string: s }),
  date: (serial: number): CellValue => ({ number: serial }),
  formula: (f: string): CellValue => ({ formula: f }),
  clear: (): CellValue => ({ clear: true }),
};

function toEntered(v: CellValue): UserEnteredValue | undefined {
  if ('formula' in v) return { formulaValue: v.formula };
  if ('number' in v) return { numberValue: v.number };
  if ('string' in v && v.string !== '') return { stringValue: v.string };
  return undefined;
}

const same = (a: unknown, b: unknown) => {
  const blank = (x: unknown) => x === '' || x === null || x === undefined;
  if (blank(a) && blank(b)) return true;
  if (isNum(a) && isNum(b)) return Math.abs(a - b) < 0.005;
  return String(a ?? '').trim() === String(b ?? '').trim();
};

const fmtRaw = (v: unknown) =>
  (v === '' || v === null || v === undefined ? '(blank)' : isNum(v) ? v.toLocaleString('en-IN') : `"${String(v)}"`);

/* ---------- plans ---------- */

export type Target =
  | { kind: 'row'; id: TableId; key: string; field: string }
  | { kind: 'cell'; path: string[] }
  /** a table's total row, in the given field's column */
  | { kind: 'total'; id: TableId; field: string }
  /** a cell by its place in a tab (0-based), for filling a column the app adds */
  | { kind: 'grid'; tab: string; row: number; col: number };

export interface ExecContext { insertAt: number | null; model: Model }

export interface SetOp {
  type: 'set';
  where: string;
  target: Target;
  expect: Cell | undefined;
  value: CellValue | ((ctx: ExecContext) => CellValue);
  /** also format the cell as a date: for a date cell the app creates, which has no format of its own yet */
  date?: boolean;
}

export interface InsertOp {
  type: 'insertRow';
  id: TableId;
  cells: Record<string, CellValue>;
  expectLastKey?: string;
  /** insert just below this row instead of at the table's end (e.g. after the last open card, before closed ones) */
  afterKey?: string;
}

/**
 * Remove one row of a table. A table with the tab's rows to itself loses the
 * whole sheet row, the reverse of how a row is added to it. One that shares
 * its rows with a table beside it has its cells shift up within its own
 * columns only, then a blank row of cells inserted above its end so everything
 * below returns to where it was. Sheets re-points references either way.
 */
export interface RemoveOp {
  type: 'removeRow';
  id: TableId;
  key: string;
  /** keys from the removed row to the table's end, as the user saw them */
  expectKeys: string[];
}

/**
 * Put a table's rows in a new order. Each row is cut and pasted, never
 * rewritten: its cells, formatting and anything referring to them go with it.
 * Rows aren't inserted or deleted, so ranges such as a total's SUM keep their
 * bounds, and a table beside it is untouched.
 */
export interface ReorderOp {
  type: 'reorderRows';
  id: TableId;
  /** row keys in the new order */
  keys: string[];
  /** row keys as the user saw them */
  expectKeys: string[];
}

export interface Change {
  where: string;
  a1: string;
  before: string;
  after: string;
}

export interface Plan {
  title: string;
  changes: Change[];
  ops: (SetOp | InsertOp | RemoveOp | ReorderOp)[];
}

const shown = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : isNum(v) ? v.toLocaleString('en-IN') : String(v));

/* ---------- loading ---------- */

export interface Loaded { meta: SheetMeta[]; data: SheetData; model: Model }

/**
 * Reads every tab the app uses. Besides the fixed ones, that's the ledger tabs
 * Receivables points at and the optional tabs this sheet has, which are only
 * known once the tab list and Receivables have arrived. So the extra tabs from
 * the last load are asked for up front, in the same round; a second round
 * fetches only what's new since. A remembered tab that was renamed or deleted
 * fails the read, and it's done again the long way.
 */
export async function loadAll(backend: SheetsBackend): Promise<Loaded> {
  const fixed = TABS as readonly string[];
  const known = rememberedTabs(backend.id).filter((t) => !fixed.includes(t));
  let meta: SheetMeta[];
  let data: SheetData;
  try {
    [meta, data] = await Promise.all([backend.meta(), backend.read([...fixed, ...known], VALUES_ONLY_TABS)]);
  } catch (e) {
    if (!(e instanceof MissingTabError) || !known.length) throw e;
    rememberTabs(backend.id, null);
    return loadAll(backend);
  }

  // Ledger tabs referenced from Receivables, and optional tabs such as the
  // jewellery register: only those that exist in this sheet
  const extra = [...new Set([...detailSheets(data.values), ...OPTIONAL_TABS])]
    .filter((t) => !fixed.includes(t) && meta.some((m) => m.title === t));
  const missing = extra.filter((t) => !known.includes(t));
  if (missing.length) {
    const more = await backend.read(missing, VALUES_ONLY_TABS);
    Object.assign(data.values, more.values);
    Object.assign(data.formulas, more.formulas);
  }
  // Read up front but no longer used (a ledger no longer linked): left out, as on a first load
  for (const t of known.filter((k) => !extra.includes(k))) {
    delete data.values[t];
    delete data.formulas[t];
  }
  rememberTabs(backend.id, extra);
  return { meta, data, model: buildModel(data.values, data.formulas) };
}

/* ---------- execution ---------- */

interface Resolved { tab: string; row: number; col: number; value: Cell | undefined }

function resolve(model: Model, data: SheetData, target: Target): Resolved | null {
  if (target.kind === 'grid') {
    if (!data.values[target.tab]) return null;
    return { tab: target.tab, row: target.row, col: target.col, value: data.values[target.tab][target.row]?.[target.col] ?? '' };
  }
  if (target.kind === 'total') {
    const tbl = tableOf(model, target.id);
    if (!tbl || tbl.totalRow === null) return null;
    // Only ever rewritten alongside an insert, which already checks the table is as the user saw it
    return { tab: tbl.spec.tab, row: tbl.totalRow, col: tbl.cols[target.field], value: undefined };
  }
  if (target.kind === 'row') {
    const rec = rowsOf(model, target.id).find((r) => r._key === target.key);
    const tbl = tableOf(model, target.id);
    if (!rec || !tbl) return null;
    return { tab: tbl.spec.tab, row: rec._row, col: tbl.cols[target.field], value: rec[target.field] };
  }
  const ref = target.path.reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], model) as
    { tab: string; row: number | null; col: number; value?: Cell } | undefined;
  if (!ref || ref.row === null || ref.row === undefined) return null;
  return { tab: ref.tab, row: ref.row, col: ref.col, value: ref.value };
}

const cellReq = (sheetId: number, rowIndex: number, columnIndex: number, v: CellValue, date = false): BatchRequest => ({
  updateCells: {
    start: { sheetId, rowIndex, columnIndex },
    rows: [{ values: [{ userEnteredValue: toEntered(v), ...(date ? { userEnteredFormat: { numberFormat: { type: 'DATE' as const, pattern: 'd-mmm-yyyy' } } } : {}) }] }],
    fields: date ? 'userEnteredValue,userEnteredFormat.numberFormat' : 'userEnteredValue',
  },
});

/**
 * Row numbers quoted inside INDIRECT, as in =SUM(INDIRECT("B19:B"&ROW()-1)), are
 * text: Sheets moves plain references when rows go in or out above them, but not
 * these. This rewrites them the way Sheets would move a plain reference.
 * `moves(row, col)` says whether the cell at that (0-based) spot shifts by `by`
 * rows; each rewritten formula is returned at the spot it ends up in.
 */
export function followQuotedRows(
  formulas: Cell[][], moves: (row: number, col: number) => boolean, by: 1 | -1, skipRow?: number,
): { row: number; col: number; formula: string }[] {
  const colIndex = (letters: string) => [...letters.toUpperCase()].reduce((a, ch) => a * 26 + ch.charCodeAt(0) - 64, 0) - 1;
  const out: { row: number; col: number; formula: string }[] = [];
  formulas.forEach((cells, r) => {
    if (r === skipRow) return;
    cells?.forEach((f, c) => {
      if (typeof f !== 'string' || !/INDIRECT\s*\(\s*"/i.test(f)) return;
      const next = f.replace(/(INDIRECT\s*\(\s*")([^"]*)"/gi, (whole, head: string, lit: string) => {
        if (lit.includes('!')) return whole; // another tab's rows: they haven't moved
        return `${head}${lit.replace(/(\$?)([A-Z]{1,3})(\$?)(\d+)/gi, (ref, d1: string, col: string, d2: string, n: string) =>
          (moves(Number(n) - 1, colIndex(col)) ? `${d1}${col}${d2}${Number(n) + by}` : ref))}"`;
      });
      if (next !== f) out.push({ row: moves(r, c) ? r + by : r, col: c, formula: next });
    });
  });
  return out;
}

export async function execute(backend: SheetsBackend, plan: Plan): Promise<{ requests: BatchRequest[] }> {
  const { meta, data, model } = await loadAll(backend);
  const sheetId = (tab: string) => {
    const s = meta.find((m) => m.title === tab);
    if (!s) throw new ConflictError(`Tab "${tab}" no longer exists`);
    return s.sheetId;
  };

  const problems: string[] = [];
  const sets: (SetOp & { at: Resolved })[] = [];
  for (const op of plan.ops) {
    if (op.type !== 'set') continue;
    const at = resolve(model, data, op.target);
    if (!at) { problems.push(`${op.where}: row or cell not found any more`); continue; }
    if (!same(at.value, op.expect)) {
      problems.push(`${op.where}: you saw ${fmtRaw(op.expect)}, the sheet now has ${fmtRaw(at.value)}`);
      continue;
    }
    sets.push({ ...op, at });
  }

  const insert = plan.ops.find((o): o is InsertOp => o.type === 'insertRow');
  const insertTable = insert ? tableOf(model, insert.id) : null;
  if (insert) {
    if (!insertTable) {
      problems.push('That section is no longer in the sheet');
    } else if (insert.expectLastKey) {
      const last = rowsOf(model, insert.id).at(-1);
      if (last?._key !== insert.expectLastKey) problems.push(`${insertTable.spec.tab}: rows were added or removed since you loaded it`);
    }
    if (insert.afterKey && !rowsOf(model, insert.id).some((r) => r._key === insert.afterKey)) {
      problems.push(`${insertTable?.spec.tab ?? 'That table'}: the row it goes after is no longer there`);
    }
  }
  const remove = plan.ops.find((o): o is RemoveOp => o.type === 'removeRow');
  if (remove && plan.ops.length > 1) throw new Error('A removal must be the only change in its plan');
  const removeAt = remove ? locateRemoval(model, remove, problems) : null;

  const reorder = plan.ops.find((o): o is ReorderOp => o.type === 'reorderRows');
  if (reorder && plan.ops.length > 1) throw new Error('A reorder must be the only change in its plan');
  const reorderAt = reorder ? locateReorder(model, reorder, problems) : null;

  if (problems.length) throw new ConflictError('The sheet changed since you loaded it. Nothing was written.', problems);

  const requests: BatchRequest[] = [];
  if (reorder && reorderAt) {
    const sid = sheetId(reorderAt.tab);
    const width = reorderAt.maxCol - reorderAt.minCol + 1;
    // A spare block, in columns added past the tab's last and removed again at the end
    const spareCol = meta.find((m) => m.title === reorderAt.tab)?.columnCount;
    if (spareCol === undefined) throw new Error('Couldn’t read the tab’s size; nothing was written.');
    const rowRange = (row: number) => ({ sheetId: sid, startRowIndex: row, endRowIndex: row + 1, startColumnIndex: reorderAt.minCol, endColumnIndex: reorderAt.maxCol + 1 });
    const spare = { sheetId: sid, startRowIndex: reorderAt.slots[0], endRowIndex: reorderAt.slots[0] + 1, startColumnIndex: spareCol, endColumnIndex: spareCol + width };
    const cut = (source: typeof spare, row: number, col = reorderAt.minCol): BatchRequest =>
      ({ cutPaste: { source, destination: { sheetId: sid, rowIndex: row, columnIndex: col }, pasteType: 'PASTE_NORMAL' } });

    requests.push({ appendDimension: { sheetId: sid, dimension: 'COLUMNS', length: width } });
    // Each cycle of the move: park one row in the spare block, pull each row into the gap the last one left, then the parked row
    const from = reorderAt.from;
    const placed = new Set<number>();
    for (const start of reorderAt.slots) {
      if (placed.has(start) || from.get(start) === start) { placed.add(start); continue; }
      requests.push(cut(rowRange(start), spare.startRowIndex, spareCol));
      placed.add(start);
      for (let gap = start; ;) {
        const src = from.get(gap)!;
        if (src === start) { requests.push(cut(spare, gap)); break; }
        requests.push(cut(rowRange(src), gap));
        placed.add(src);
        gap = src;
      }
    }
    requests.push({ deleteDimension: { range: { sheetId: sid, dimension: 'COLUMNS', startIndex: spareCol, endIndex: spareCol + width } } });
    await backend.batchUpdate(requests);
    return { requests };
  }
  if (remove && removeAt) {
    const sid = sheetId(removeAt.tab);
    if (removeAt.sideBySide) {
      const cols = { startColumnIndex: removeAt.minCol, endColumnIndex: removeAt.maxCol + 1 };
      requests.push({ deleteRange: { range: { sheetId: sid, startRowIndex: removeAt.row, endRowIndex: removeAt.row + 1, ...cols }, shiftDimension: 'ROWS' } });
      requests.push({ insertRange: { range: { sheetId: sid, startRowIndex: removeAt.lastRow, endRowIndex: removeAt.lastRow + 1, ...cols }, shiftDimension: 'ROWS' } });
    } else {
      requests.push({ deleteDimension: { range: { sheetId: sid, dimension: 'ROWS', startIndex: removeAt.row, endIndex: removeAt.row + 1 } } });
    }
    const { row, lastRow, minCol, maxCol, sideBySide } = removeAt;
    const moves = (r: number, c: number) => r > row && (!sideBySide || (r <= lastRow && c >= minCol && c <= maxCol));
    for (const f of followQuotedRows(data.formulas[removeAt.tab] ?? [], moves, -1, row)) requests.push(cellReq(sid, f.row, f.col, V.formula(f.formula)));
    await backend.batchUpdate(requests);
    return { requests };
  }
  const after = insert?.afterKey ? rowsOf(model, insert.id).find((r) => r._key === insert.afterKey) : null;
  const insertAt = !insertTable ? null : after ? after._row + 1 : insertTable.lastRow + 1;
  // Which cells move down when the row goes in: whole row, only this table's columns, or none
  let shifted: { from: number; to: number } | null = null;

  if (insert && insertTable && insertAt !== null) {
    const tab = insertTable.spec.tab;
    const sid = sheetId(tab);
    const above = insertAt - 1;
    const prevF = data.formulas[tab][above] ?? [];
    const scoped = !!insertTable.spec.sideBySide;
    const from = scoped ? insertTable.minCol : 0;
    const width = scoped ? insertTable.maxCol + 1 : Math.max(prevF.length, insertTable.maxCol + 1);
    const span = { sheetId: sid, startColumnIndex: from, endColumnIndex: width };
    const nextF = data.formulas[tab][insertAt] ?? [];
    // A blank row just below the table (left by a delete) is reused rather than pushing everything down
    const reuse = scoped && insertAt !== insertTable.totalRow
      && Array.from({ length: width - from }, (_, i) => nextF[from + i]).every((v) => v === '' || v === undefined || v === null);

    if (scoped && !reuse) {
      requests.push({ insertRange: { range: { ...span, startRowIndex: insertAt, endRowIndex: insertAt + 1 }, shiftDimension: 'ROWS' } });
    } else if (!scoped) {
      requests.push({ insertDimension: { range: { sheetId: sid, dimension: 'ROWS', startIndex: insertAt, endIndex: insertAt + 1 }, inheritFromBefore: true } });
    }
    if (!reuse) shifted = { from, to: width };
    requests.push({
      copyPaste: {
        source: { ...span, startRowIndex: above, endRowIndex: above + 1 },
        destination: { ...span, startRowIndex: insertAt, endRowIndex: insertAt + 1 },
        pasteType: 'PASTE_NORMAL',
      },
    });

    const fieldAt = Object.fromEntries(Object.entries(insertTable.cols).map(([f, c]) => [c, f]));
    for (let c = from; c < width; c++) {
      const field = fieldAt[c];
      const prev = prevF[c];
      let v: CellValue | null = null;
      if (field && field in insert.cells) v = insert.cells[field];
      else if (typeof prev === 'string' && prev.startsWith('=')) continue; // keep the copied formula
      else if (prev !== '' && prev !== undefined) v = V.clear(); // don't inherit the old row's inputs
      if (v) requests.push(cellReq(sid, insertAt, c, v));
    }
    if (shifted) {
      const { from: lo, to: hi } = shifted;
      const moves = (r: number, c: number) => r >= insertAt && (!scoped || (c >= lo && c < hi));
      for (const f of followQuotedRows(data.formulas[tab] ?? [], moves, 1)) requests.push(cellReq(sid, f.row, f.col, V.formula(f.formula)));
    }
  }

  for (const s of sets) {
    const moved = !!shifted && insertAt !== null && s.at.tab === insertTable?.spec.tab && s.at.row >= insertAt
      && s.at.col >= shifted.from && s.at.col < shifted.to;
    const value = typeof s.value === 'function' ? s.value({ insertAt, model }) : s.value;
    requests.push(cellReq(sheetId(s.at.tab), moved ? s.at.row + 1 : s.at.row, s.at.col, value, s.date));
  }

  await backend.batchUpdate(requests);
  return { requests };
}

/** Where each row of a reorder comes from, or why it can't happen: the rows must be as the user saw them. */
function locateReorder(model: Model, op: ReorderOp, problems: string[]) {
  const tbl = tableOf(model, op.id);
  const rows = rowsOf(model, op.id);
  if (!tbl || rows.map((r) => r._key).join('\n') !== op.expectKeys.join('\n')) {
    problems.push(`${tbl?.spec.tab ?? 'That table'}: rows were added, removed or changed since you loaded it`);
    return null;
  }
  const at = new Map(rows.map((r) => [r._key, r._row]));
  // The rows keep the sheet rows they occupy now (blank rows between them stay put); only their contents swap
  const slots = rows.map((r) => r._row);
  const from = new Map(slots.map((slot, i) => [slot, at.get(op.keys[i])!]));
  return { tab: tbl.spec.tab, minCol: tbl.minCol, maxCol: tbl.maxCol, slots, from };
}

/** Where a removal lands now, or why it can't: the rows from it to the table's end must be as the user saw them. */
function locateRemoval(model: Model, op: RemoveOp, problems: string[]) {
  const tbl = tableOf(model, op.id);
  const rows = rowsOf(model, op.id);
  const i = rows.findIndex((r) => r._key === op.key);
  if (!tbl || i < 0) { problems.push('That row is no longer in the sheet'); return null; }
  const now = rows.slice(i).map((r) => r._key);
  if (now.join('\n') !== op.expectKeys.join('\n')) {
    problems.push(`${tbl.spec.tab}: rows were added, removed or changed below it since you loaded it`);
    return null;
  }
  return { tab: tbl.spec.tab, row: rows[i]._row, lastRow: tbl.lastRow, minCol: tbl.minCol, maxCol: tbl.maxCol, sideBySide: !!tbl.spec.sideBySide };
}

/* ---------- plan builders ---------- */

/** Reorder a table's rows; the review lists each position whose row changes. */
export function planReorder(model: Model, id: TableId, keys: string[], title: string, name: (r: Row) => string): Plan {
  const tbl = tableOf(model, id)!;
  const rows = rowsOf(model, id);
  const byKey = new Map(rows.map((r) => [r._key, r]));
  if (keys.length !== rows.length || new Set(keys).size !== keys.length || keys.some((k) => !byKey.has(k))) {
    throw new Error('That table changed since you loaded it. Refresh and try again.');
  }
  const changes = rows.flatMap((r, i) => (r._key === keys[i] ? [] : [{
    where: `Position ${i + 1}`, a1: a1(tbl.spec.tab, r._row, tbl.minCol), before: name(r), after: name(byKey.get(keys[i])!),
  }]));
  if (!changes.length) throw new Error('Nothing changed.');
  return { title, changes, ops: [{ type: 'reorderRows', id, keys: [...keys], expectKeys: rows.map((r) => r._key) }] };
}

/** Remove a table row; the review lists each of its cells as removed. */
export function planRemove(model: Model, id: TableId, rec: Row, title: string): Plan {
  const tbl = tableOf(model, id)!;
  const headers = { ...tbl.spec.optionalHeaders, ...tbl.spec.headers } as Record<string, string>;
  const rows = rowsOf(model, id);
  const at = rows.findIndex((r) => r._key === rec._key);
  return {
    title,
    changes: Object.entries(tbl.cols)
      .filter(([f]) => headers[f])
      .sort((a, b) => a[1] - b[1])
      .map(([f, c]) => ({ where: headers[f], a1: a1(tbl.spec.tab, rec._row, c), before: shown(rec[f]), after: '(removed)' })),
    ops: [{ type: 'removeRow', id, key: rec._key, expectKeys: rows.slice(at).map((r) => r._key) }],
  };
}

export interface Edit {
  value: CellValue; display: string; before?: string; label?: string;
  /** also give the cell a date format: a column the app added dates to, which has none of its own */
  date?: boolean;
}

/** Update fields of an existing table row. */
export function planRowEdit(model: Model, id: TableId, rec: Row, edits: Record<string, Edit>, title: string): Plan {
  const tbl = tableOf(model, id)!;
  const headers = { ...tbl.spec.optionalHeaders, ...tbl.spec.headers } as Record<string, string>;
  return {
    title,
    changes: Object.entries(edits).map(([field, e]) => ({
      where: e.label ?? headers[field],
      a1: a1(tbl.spec.tab, rec._row, tbl.cols[field]),
      before: e.before ?? shown(rec[field]),
      after: e.display,
    })),
    ops: Object.entries(edits).map(([field, e]) => ({
      type: 'set' as const,
      where: `${tbl.spec.tab} › ${headers[field]}`,
      target: { kind: 'row' as const, id, key: rec._key, field },
      expect: rec[field],
      value: e.value,
      ...(e.date ? { date: true } : {}),
    })),
  };
}

export interface CellRefLike { tab: string; row: number | null; col: number; label: string; value?: Cell; formula?: string | null }

/** Update a standalone labelled cell (FX rate, NPS, summaries). */
export function planCellEdit(path: string[], ref: CellRefLike, value: CellValue, display: string, title: string, before?: string): Plan {
  return {
    title,
    changes: [{ where: ref.label, a1: a1(ref.tab, ref.row ?? 0, ref.col), before: before ?? shown(ref.formula ?? ref.value), after: display }],
    ops: [{ type: 'set', where: `${ref.tab} › ${ref.label}`, target: { kind: 'cell', path }, expect: ref.value, value }],
  };
}

/** Append a row to a table, directly under its last row. */
export function planInsert(
  model: Model, id: TableId, cells: Record<string, CellValue>, display: Record<string, string>, title: string,
  extra: { ops?: SetOp[]; changes?: Change[] } = {},
  afterKey?: string,
): Plan {
  const tbl = tableOf(model, id)!;
  const headers = { ...tbl.spec.optionalHeaders, ...tbl.spec.headers } as Record<string, string>;
  const last = rowsOf(model, id).at(-1);
  const after = afterKey ? rowsOf(model, id).find((r) => r._key === afterKey) : undefined;
  const newRow = after ? after._row + 1 : tbl.lastRow + 1;
  return {
    title,
    changes: [
      ...Object.entries(display).map(([field, after]) => ({
        where: headers[field], a1: a1(tbl.spec.tab, newRow, tbl.cols[field]), before: '—', after,
      })),
      { where: 'Formula columns', a1: `${tbl.spec.tab} row ${newRow + 1}`, before: '—', after: 'copied from the row above' },
      ...(extra.changes ?? []),
    ],
    ops: [{ type: 'insertRow', id, cells, expectLastKey: last?._key, ...(after ? { afterKey: after._key } : {}) }, ...(extra.ops ?? [])],
  };
}

/**
 * Gold/Silver (UAE) purchase: insert the row, and turn the summary's typed
 * invested/qty cells into SUM formulas that include it. The range runs through
 * the spacer row, so later purchases extend it automatically.
 */
export function planMetalPurchase(
  model: Model, id: 'goldUae' | 'silverUae', cells: Record<string, CellValue>, display: Record<string, string>, title: string,
): Plan {
  const tbl = model.tables[id];
  const sum = model.summaries[id];
  if (!sum) throw new Error(`No summary block found on ${tbl.spec.tab}`);
  const first = tbl.firstRow + 1; // 1-based
  const f = (col: string) => ({ insertAt }: ExecContext) => V.formula(`=SUM(${col}${first}:${col}${n0(insertAt) + 2})`);
  const added = (field: string) => ('number' in cells[field] ? (cells[field] as { number: number }).number : 0);
  const after = (v: unknown, add: number, dp: number) => `${isNum(v) ? (v + add).toFixed(dp) : '—'} (now a SUM formula)`;

  return planInsert(model, id, cells, display, title, {
    ops: [
      { type: 'set', where: `${sum.tab} › Invested (AED)`, target: { kind: 'cell', path: ['summaries', id, 'investedAed'] }, expect: sum.investedAed.value, value: f(colLetter(tbl.cols.cost)) },
      { type: 'set', where: `${sum.tab} › Quantity`, target: { kind: 'cell', path: ['summaries', id, 'qty'] }, expect: sum.qty.value, value: f(colLetter(tbl.cols.qty)) },
    ],
    changes: [
      { where: 'Summary · Invested (AED)', a1: a1(sum.tab, sum.investedAed.row ?? 0, sum.investedAed.col), before: shown(sum.investedAed.value), after: after(sum.investedAed.value, added('cost'), 2) },
      { where: 'Summary · Quantity', a1: a1(sum.tab, sum.qty.row ?? 0, sum.qty.col), before: shown(sum.qty.value), after: after(sum.qty.value, added('qty'), 2) },
    ],
  });
}

/** AED → INR on a date, from Google Finance: the last close in the week up to it (AED is pegged to the dollar) */
export const aedInrOn = (dateCell: string) =>
  `=LET(t,GOOGLEFINANCE("CURRENCY:USDINR","price",${dateCell}-7,${dateCell}),INDEX(t,ROWS(t),2)/3.6725)`;

/**
 * Add an AED → INR column to Monthly Trend, in the first empty column past the
 * table: its header, and on every row a formula looking up the rate on that
 * row's date. A new snapshot copies the formula from the row above.
 */
export function planTrendRates(model: Model, data: SheetData): Plan {
  const tbl = tableOf(model, 'trend');
  if (!tbl) throw new Error('The Monthly Trend table is no longer in the sheet. Refresh and try again.');
  if (tbl.cols.aedInr !== undefined) throw new Error('Monthly Trend already has an AED → INR column.');
  const tab = tbl.spec.tab;
  const grid = data.values[tab] ?? [];
  const rows = rowsOf(model, 'trend');
  const blank = (v: unknown) => v === '' || v === null || v === undefined;
  // the first column past the table that's empty from the header down through the last row
  let col = tbl.maxCol + 1;
  while (!(blank(grid[tbl.headerRow]?.[col]) && rows.every((r) => blank(grid[r._row]?.[col])))) col++;
  const header = (tbl.spec.optionalHeaders as Record<string, string>).aedInr;
  const month = tbl.cols.month;
  const cellOf = (r: number, c: number) => `${colLetter(c)}${r + 1}`;
  const title = 'Add the AED → INR rate to Monthly Trend';
  return {
    title,
    changes: [
      { where: 'New column header', a1: a1(tab, tbl.headerRow, col), before: '—', after: header },
      ...(rows.length ? [{
        where: `Rate on each row's date (${rows.length} rows)`,
        a1: `${a1(tab, rows[0]._row, col)}:${cellOf(rows.at(-1)!._row, col)}`,
        before: '—',
        after: aedInrOn(cellOf(rows[0]._row, month)),
      }] : []),
    ],
    ops: [
      { type: 'set', where: `${tab} › ${header}`, target: { kind: 'grid', tab, row: tbl.headerRow, col }, expect: '', value: V.string(header) },
      ...rows.map((r): SetOp => ({
        type: 'set', where: `${tab} › ${header} (${String(r._row + 1)})`, target: { kind: 'grid', tab, row: r._row, col }, expect: '',
        value: V.formula(aedInrOn(cellOf(r._row, month))),
      })),
    ],
  };
}
