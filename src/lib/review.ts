// The monthly review: a short note on each finished month, written by Claude.
//
// The app works out the month's figures, the same ones its cards show, and
// writes them into the "AI Review" tab. apps-script/MonthlyReview.gs, in the
// sheet, sends them to Claude with the key kept in the script's own storage,
// and writes the note back beside them. The app only shows what's there.
//
// The tab, set up by the script (Net Worth → Set Claude key):
//   Month (yyyy-mm) | Facts (JSON) | Review | Written | Model

import { isNum, serialToIso } from './format';
import type { Grid } from './model';

export const REVIEW_TAB = 'AI Review';
export const REVIEW_FEED = 'Claude review';

export interface Review {
  /** yyyy-mm */
  month: string;
  facts: string;
  review: string;
  /** date-time serial */
  written: number | null;
  model: string;
  /** 0-based row in the tab */
  _row: number;
}

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();

/** Where the tab's columns are, or null without the tab or its header. */
export function reviewLayout(grid: Grid | undefined) {
  if (!grid?.length) return null;
  const head = grid.findIndex((r) => r?.some((v) => norm(v) === 'month') && r.some((v) => norm(v) === 'facts'));
  if (head < 0) return null;
  const col = (name: string) => grid[head].findIndex((v) => norm(v) === name);
  const cols = { month: col('month'), facts: col('facts'), review: col('review'), written: col('written'), model: col('model') };
  return cols.review < 0 ? null : { head, cols };
}

/** A month cell as yyyy-mm: text as the app writes it, or a date someone typed. */
const monthOf = (v: unknown): string | null => {
  if (isNum(v)) return serialToIso(Math.floor(v)).slice(0, 7);
  const m = /^(\d{4})-(\d{2})/.exec(String(v ?? '').trim());
  return m ? `${m[1]}-${m[2]}` : null;
};

/** Every month the tab has, newest first; null when the sheet has no such tab. */
export function readReviews(grid: Grid | undefined): Review[] | null {
  const at = reviewLayout(grid);
  if (!at || !grid) return null;
  const { head, cols } = at;
  const out: Review[] = [];
  grid.slice(head + 1).forEach((r, i) => {
    const month = monthOf(r?.[cols.month]);
    if (!month) return;
    const w = cols.written >= 0 ? r[cols.written] : null;
    out.push({
      month,
      facts: String(r[cols.facts] ?? ''),
      review: String(r[cols.review] ?? '').trim(),
      written: isNum(w) ? w : null,
      model: cols.model >= 0 ? String(r[cols.model] ?? '').trim() : '',
      _row: head + 1 + i,
    });
  });
  return out.sort((a, b) => b.month.localeCompare(a.month));
}


/** The latest finished month, yyyy-mm. */
export function lastFinishedMonth(today: number): string {
  const [y, m] = serialToIso(today).slice(0, 7).split('-').map(Number);
  return m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
}

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
export const monthName = (m: string) => `${MONTHS[Number(m.slice(5)) - 1]} ${m.slice(0, 4)}`;
