// When to ask for the month's snapshot. The salary comes in on the 26th, so
// from the 27th a snapshot counts exactly one new salary; the sheet's nightly
// log adds one on the last day if there's none by then (DailyLog.gs).

import { isNum, serialToDate } from './format';

/** The day of the month the reminder starts */
export const SNAPSHOT_FROM = 27;
/** How far into the next month a missed one is still worth adding */
const LATE_UNTIL = 10;

const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const key = (d: Date) => d.getUTCFullYear() * 12 + d.getUTCMonth();

export interface SnapshotDue {
  month: string;
  /** the month's last day, as a date serial */
  end: number;
  /** the month is over: neither you nor the sheet recorded it */
  missed: boolean;
}

/** The month that still needs a snapshot, or null: this one from the 27th, last month's until the 10th. */
export function snapshotDue(recorded: readonly unknown[], today: number): SnapshotDue | null {
  const now = serialToDate(today);
  const dates = recorded.filter(isNum).map((s) => serialToDate(s)).filter((d): d is Date => d !== null);
  // Nothing recorded at all: a sheet that doesn't keep monthly records
  if (!now || !dates.length) return null;
  const day = now.getUTCDate();
  const missed = day <= LATE_UNTIL;
  if (!missed && day < SNAPSHOT_FROM) return null;
  const month = key(now) - (missed ? 1 : 0);
  if (dates.some((d) => key(d) >= month)) return null;
  // Day 0 of the month after is the month's last day
  const last = missed ? 0 : new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 0)).getUTCDate();
  return { month: MONTHS[month % 12], end: Math.floor(today) - day + last, missed };
}
