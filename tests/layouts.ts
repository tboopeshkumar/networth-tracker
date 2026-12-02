// The fixture is a snapshot of whichever sheet was last exported, so it may or
// may not already have NPS scheme holdings, fund units or a bank Closed column.
// Tests that compare one layout with another build each one explicitly here,
// rather than assuming which the snapshot happens to have.

import type { Fixture } from '../src/lib/demoSheets';
import type { Cell } from '../src/lib/format';

const letter = (c: number): string => (c < 26 ? '' : letter(Math.floor(c / 26) - 1)) + String.fromCharCode(65 + (c % 26));
const isFormula = (v: Cell) => typeof v === 'string' && v.startsWith('=');
const set = (g: Cell[][], r: number, c: number, v: Cell) => { g[r] ??= []; while (g[r].length <= c) g[r].push(''); g[r][c] = v; };
const trimRow = (row: Cell[]) => { while (row.length && row.at(-1) === '') row.pop(); };

/** Where a fixture's formula cell is frozen to the value it showed, as a sheet that typed it would have it. */
const freeze = (f: Fixture, tab: string, r: number, c: number) => { f.formulas[tab][r][c] = f.values[tab][r][c]; };

/* ---------- NPS ---------- */

const npsSchemeHeader = (f: Fixture) => f.values.NPS.findIndex((r) => r[0] === 'Scheme ID');

/** The NPS tab with no scheme table: contributions, gain and "As of" all typed in. */
export function withoutNpsSchemes(f: Fixture): Fixture {
  const at = npsSchemeHeader(f);
  if (at < 0) return f;
  for (const g of [f.values.NPS, f.formulas.NPS]) g.length = at;
  // Formulas reading the scheme rows become the numbers they showed
  f.formulas.NPS.forEach((row, r) => row.forEach((v, c) => {
    if (isFormula(v) && [...String(v).matchAll(/\$?[A-Z]+\$?(\d+)/g)].some((m) => Number(m[1]) > at)) freeze(f, 'NPS', r, c);
  }));
  return f;
}

/** The NPS tab with exactly this scheme table (header first), replacing any it had. */
export function withNpsSchemes(f: Fixture, table: Cell[][]): Fixture {
  const existing = npsSchemeHeader(f);
  const start = existing >= 0 ? existing : f.values.NPS.length + 2;
  for (const g of [f.values.NPS, f.formulas.NPS]) {
    g.length = Math.min(g.length, start);
    while (g.length < start) g.push([]);
    table.forEach((r) => g.push([...r]));
  }
  return f;
}

/* ---------- Mutual funds ---------- */

const MF = 'Mutual Funds';
const mfHeader = (f: Fixture) => f.values[MF].findIndex((r) => r.includes('Fund') && r.includes('Invested'));
const fundRows = (f: Fixture, h: number) => {
  const out: number[] = [];
  for (let r = h + 1; r < f.values[MF].length && !/^total/i.test(String(f.values[MF][r][0])); r++) if (f.values[MF][r][0] !== '') out.push(r);
  return out;
};

/** Mutual Funds before "Move units to Mutual Funds": no code or units columns, Current typed in. */
export function withoutFundUnits(f: Fixture): Fixture {
  const h = mfHeader(f);
  const cols = ['AMFI code', 'Units'].map((name) => f.values[MF][h].indexOf(name)).filter((c) => c >= 0);
  if (!cols.length) return f;
  f.formulas[MF].forEach((row, r) => row.forEach((v, c) => { if (isFormula(v) && /NAV Feed/.test(String(v))) freeze(f, MF, r, c); }));
  for (const g of [f.values[MF], f.formulas[MF]]) for (const row of g) { for (const c of cols) if (c < row.length) row[c] = ''; trimRow(row); }
  return f;
}

/** Mutual Funds after "Move units to Mutual Funds": every fund holds 10 units of a made-up code, Current priced from them. */
export function withUnitsOnFunds(f: Fixture): Fixture {
  const h = mfHeader(f);
  const head = f.values[MF][h];
  const width = Math.max(...head.map((v, i) => (v === '' ? 0 : i + 1)));
  const code = head.includes('AMFI code') ? head.indexOf('AMFI code') : width;
  const units = head.includes('Units') ? head.indexOf('Units') : Math.max(width, code + 1);
  const cur = head.indexOf('Current');
  for (const g of [f.values[MF], f.formulas[MF]]) { set(g, h, code, 'AMFI code'); set(g, h, units, 'Units'); }
  for (const r of fundRows(f, h)) {
    for (const g of [f.values[MF], f.formulas[MF]]) { set(g, r, code, 100000 + r); set(g, r, units, 10); }
    set(f.formulas[MF], r, cur, `=IFERROR(${letter(units)}${r + 1}*VLOOKUP(${letter(code)}${r + 1},'NAV Feed'!$A:$C,2,FALSE),"")`);
  }
  return f;
}

/* ---------- Bank balances ---------- */

/** The bank tab with no Closed column beside either table. */
export function withoutBankClosed(f: Fixture, tab = 'Bank Balances'): Fixture {
  const h = f.values[tab].findIndex((r) => r.some((v) => /^closed\b/i.test(String(v))));
  if (h < 0) return f;
  const cols = f.values[tab][h].flatMap((v, c) => (/^closed\b/i.test(String(v)) ? [c] : []));
  for (const g of [f.values[tab], f.formulas[tab]]) for (let r = h; r < g.length; r++) { for (const c of cols) if (c < g[r].length) g[r][c] = ''; trimRow(g[r]); }
  return f;
}
