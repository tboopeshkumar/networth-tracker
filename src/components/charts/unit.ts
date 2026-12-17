// The currency the monthly charts are drawn in: rupees as recorded, or dirhams
// at each record's own AED → INR rate.
import { aedShort, aedTick, cr, moneyTick } from '../../lib/format';

export type ChartCurrency = '₹' | 'AED';

export interface Unit {
  code: 'INR' | 'AED';
  /** an amount, compact: ₹8.10 Cr, AED 3.20M */
  fmt: (n: unknown) => string;
  /** an axis label, without the currency */
  tick: (v: number) => string;
}

export const UNITS: Record<ChartCurrency, Unit> = {
  '₹': { code: 'INR', fmt: cr, tick: moneyTick },
  AED: { code: 'AED', fmt: aedShort, tick: aedTick },
};

const KEY = 'networth.chartCurrency';

export function storedCurrency(): ChartCurrency {
  try { return localStorage.getItem(KEY) === 'AED' ? 'AED' : '₹'; } catch { return '₹'; }
}

export function rememberCurrency(c: ChartCurrency) {
  try { localStorage.setItem(KEY, c); } catch { /* private mode */ }
}
