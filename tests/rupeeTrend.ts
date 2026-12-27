// The demo's Monthly Trend in the older layout, kept in rupees with the change
// a formula, whichever layout the local fixture's sheet has.
import type { Fixture } from '../src/lib/demoSheets';
import { isNum } from '../src/lib/format';
import { buildModel } from '../src/lib/model';

export function rupeeTrend(f: Fixture): Fixture {
  const rows = buildModel(f.values, f.formulas).rows.trend.filter((r) => isNum(r.month) && isNum(r.networth));
  const V: unknown[][] = [['Monthly Net Worth Trend'], [], [], ['Month', 'Net Worth', 'Savings (MoM)', 'Note', 'Crore']];
  const F: unknown[][] = V.map((r) => [...r]);
  rows.forEach((r, i) => {
    const n = V.length + 1; // the sheet's row number
    const worth = Math.round(r.networth as number);
    V.push([r.month, worth, i ? worth - (V[V.length - 1][1] as number) : '', r.note ?? '', worth / 1e7]);
    F.push([r.month, worth, i ? `=B${n}-B${n - 1}` : '', r.note ?? '', `=B${n}/10000000`]);
  });
  return { ...f, values: { ...f.values, 'Monthly Trend': V as never }, formulas: { ...f.formulas, 'Monthly Trend': F as never } };
}
