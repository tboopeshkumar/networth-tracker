// Google Sheets API client, and the interface the demo backend also implements.

import type { Grids } from './model';

export interface SheetMeta { title: string; sheetId: number; /** the tab's grid width */ columnCount?: number }
export interface SheetData { values: Grids; formulas: Grids }

interface GridRange { sheetId: number; startRowIndex: number; endRowIndex: number; startColumnIndex: number; endColumnIndex: number }
export interface UserEnteredValue { numberValue?: number; stringValue?: string; boolValue?: boolean; formulaValue?: string }

/** The subset of spreadsheets.batchUpdate requests this app sends. */
export type BatchRequest =
  | { insertDimension: { range: { sheetId: number; dimension: 'ROWS'; startIndex: number; endIndex: number }; inheritFromBefore: boolean } }
  | { deleteDimension: { range: { sheetId: number; dimension: 'ROWS' | 'COLUMNS'; startIndex: number; endIndex: number } } }
  | { appendDimension: { sheetId: number; dimension: 'COLUMNS'; length: number } }
  | { cutPaste: { source: GridRange; destination: { sheetId: number; rowIndex: number; columnIndex: number }; pasteType: 'PASTE_NORMAL' } }
  | { copyPaste: { source: GridRange; destination: GridRange; pasteType: 'PASTE_NORMAL' } }
  | {
    updateCells: {
      start: { sheetId: number; rowIndex: number; columnIndex: number };
      rows: { values: { userEnteredValue?: UserEnteredValue; userEnteredFormat?: { numberFormat: { type: 'DATE'; pattern: string } } }[] }[];
      fields: 'userEnteredValue' | 'userEnteredValue,userEnteredFormat.numberFormat';
    };
  }
  | { deleteRange: { range: GridRange; shiftDimension: 'ROWS' } }
  | { insertRange: { range: GridRange; shiftDimension: 'ROWS' } };

export interface SheetsBackend {
  /** identifies the spreadsheet, e.g. to remember its tab names between loads */
  readonly id: string;
  readonly title: string;
  meta(): Promise<SheetMeta[]>;
  /**
   * Values and formulas of each tab. Tabs in `valuesOnly` skip the formulas
   * download; their formulas grid is their values grid.
   */
  read(tabs: readonly string[], valuesOnly?: readonly string[]): Promise<SheetData>;
  /** Applies all requests atomically. */
  batchUpdate(requests: BatchRequest[]): Promise<unknown>;
}

export class AuthError extends Error {}
/** A requested tab doesn't exist (renamed or deleted); Google rejects the whole read. */
export class MissingTabError extends Error {}
export class AccessError extends Error {}

const API = 'https://sheets.googleapis.com/v4/spreadsheets';

/** The spreadsheet itself, in Google Sheets: for what's still done there (Apps Script menus, ledgers). */
export const sheetUrl = (id: string) => `https://docs.google.com/spreadsheets/d/${encodeURIComponent(id)}/edit`;
const quote = (tab: string) => `'${tab.replace(/'/g, "''")}'`;

export class GoogleSheets implements SheetsBackend {
  title = 'your sheet';

  constructor(readonly id: string, private readonly getToken: () => string | null) {}

  private async call<T>(path: string, init: RequestInit = {}): Promise<T> {
    const token = this.getToken();
    if (!token) throw new AuthError('Not signed in');
    const res = await fetch(`${API}/${encodeURIComponent(this.id)}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
    });
    if (res.status === 401) throw new AuthError('Your Google session expired');
    if (res.status === 403 || res.status === 404) {
      throw new AccessError('This Google account can’t open that sheet — or can only view it. Pick it again, or check how it is shared with you.');
    }
    if (!res.ok) {
      const body = (await res.text()).slice(0, 300);
      if (res.status === 400 && /unable to parse range/i.test(body)) throw new MissingTabError(body);
      throw new Error(`Sheets API ${res.status}: ${body}`);
    }
    return res.json() as Promise<T>;
  }

  async meta(): Promise<SheetMeta[]> {
    type Props = { sheetId: number; title: string; gridProperties?: { columnCount?: number } };
    const r = await this.call<{ properties: { title: string }; sheets: { properties: Props }[] }>(
      '?fields=properties.title,sheets.properties(sheetId,title,gridProperties.columnCount)');
    this.title = r.properties.title;
    return r.sheets.map(({ properties: p }) => ({ sheetId: p.sheetId, title: p.title, columnCount: p.gridProperties?.columnCount }));
  }

  async read(tabs: readonly string[], valuesOnly: readonly string[] = []): Promise<SheetData> {
    type Resp = { valueRanges: { values?: Grids[string] }[] };
    const get = (render: 'UNFORMATTED_VALUE' | 'FORMULA', of: readonly string[]) => {
      const p = new URLSearchParams({ valueRenderOption: render, dateTimeRenderOption: 'SERIAL_NUMBER' });
      of.forEach((t) => p.append('ranges', quote(t)));
      return this.call<Resp>(`/values:batchGet?${p}`);
    };
    const pack = (r: Resp | null, of: readonly string[]): Grids => Object.fromEntries(of.map((t, i) => [t, r?.valueRanges[i]?.values ?? []]));
    // Formulas only matter where the app edits; a tab only the scripts write is plain values
    const withFormulas = tabs.filter((t) => !valuesOnly.includes(t));
    const [vals, forms] = await Promise.all([
      get('UNFORMATTED_VALUE', tabs),
      withFormulas.length ? get('FORMULA', withFormulas) : Promise.resolve(null),
    ]);
    const values = pack(vals, tabs);
    const formulas = pack(forms, withFormulas);
    for (const t of tabs) if (!(t in formulas)) formulas[t] = values[t];
    return { values, formulas };
  }

  batchUpdate(requests: BatchRequest[]) {
    return this.call(':batchUpdate', { method: 'POST', body: JSON.stringify({ requests }) });
  }
}
