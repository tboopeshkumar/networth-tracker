// What IBKR charged, from the IBKR Costs tab (see apps-script/IbkrFeed.gs),
// added up by year and by kind, in the account's base currency.

import { serialToIso, todaySerial } from './format';
import type { Model } from './model';

/** The order kinds are shown in; any other kind follows them. */
const ORDER = ['Commissions', 'Currency conversion', 'Transaction tax', 'Fees', 'Interest paid', 'Withholding tax'];

export interface CostYear {
  year: string;
  current: boolean;
  /** kind → that year's cost */
  byKind: Record<string, number>;
  total: number;
}

export interface IbkrCosts {
  currency: string;
  /** the first day the tab has a cost for */
  since: number;
  /** the kinds there are, in display order */
  kinds: string[];
  /** newest first */
  years: CostYear[];
  /** the last 365 days */
  lastYear: number;
}

/** Null when the sheet keeps no costs. */
export function ibkrCosts(model: Model, today = todaySerial()): IbkrCosts | null {
  const costs = model.ibkrCosts;
  if (!costs.length) return null;
  const rank = (k: string) => (ORDER.includes(k) ? ORDER.indexOf(k) : ORDER.length);
  const kinds = [...new Set(costs.map((c) => c.kind))].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
  const thisYear = serialToIso(today).slice(0, 4);

  const years = new Map<string, CostYear>();
  for (const c of costs) {
    const year = serialToIso(c.day).slice(0, 4);
    let y = years.get(year);
    if (!y) years.set(year, y = { year, current: year === thisYear, byKind: {}, total: 0 });
    y.byKind[c.kind] = (y.byKind[c.kind] ?? 0) + c.amount;
    y.total += c.amount;
  }
  return {
    currency: model.ibkr?.currency ?? 'USD',
    since: costs[0].day,
    kinds,
    years: [...years.values()].sort((a, b) => b.year.localeCompare(a.year)),
    lastYear: costs.filter((c) => c.day > today - 365 && c.day <= today).reduce((a, c) => a + c.amount, 0),
  };
}
