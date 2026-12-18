// The "Keys" tab: when each key or token the sheet's scripts use stops
// working, as entered when it was set (Net Worth → Set Claude key). Only the
// dates are in the sheet; the keys stay in the scripts' private storage.
//   Key | Expires (yyyy-mm-dd, blank for never)

import { isNum, isoToSerial } from './format';
import type { Grid } from './model';

export const KEYS_TAB = 'Keys';

export interface KeyExpiry {
  key: string;
  /** date serial; null when it doesn't expire */
  expires: number | null;
}

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();

export function readKeys(grid: Grid | undefined): KeyExpiry[] {
  if (!grid?.length) return [];
  const head = grid.findIndex((r) => r?.some((v) => norm(v) === 'key') && r.some((v) => norm(v) === 'expires'));
  if (head < 0) return [];
  const key = grid[head].findIndex((v) => norm(v) === 'key');
  const exp = grid[head].findIndex((v) => norm(v) === 'expires');
  return grid.slice(head + 1).flatMap((r) => {
    const name = String(r?.[key] ?? '').trim();
    if (!name) return [];
    const v = r[exp];
    const iso = /^\d{4}-\d{2}-\d{2}$/.test(String(v ?? '').trim()) ? String(v).trim() : null;
    return [{ key: name, expires: isNum(v) ? Math.floor(v) : iso ? isoToSerial(iso) : null }];
  });
}
