// IBKR costs: the IBKR Costs tab, read and added up by year. Made-up figures.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test } from 'vitest';

import { readCosts } from '../src/lib/brokerFeed';
import { isoToSerial } from '../src/lib/format';
import { ibkrCosts } from '../src/lib/ibkrCosts';
import { buildModel } from '../src/lib/model';
import type { Fixture } from '../src/lib/demoSheets';

const FIX = new URL('../demo/fixture.json', import.meta.url);
const withFixture = test.skipIf(!existsSync(FIX));
const HEAD = ['Date', 'Kind', 'Cost', 'Currency', 'Description', 'Transaction ID'];

test('the costs tab reads by its headers, oldest first, skipping blanks', () => {
  const costs = readCosts([
    HEAD,
    ['2026-10-03', 'Commissions', 1.5, 'USD', 'BUY 10 AAA', '1'],
    ['2025-12-20', 'Withholding tax', 3, 'USD', 'AAA dividend', '2'],
    ['', '', '', '', '', ''],
    ['2026-10-04', 'Fees', 0, 'USD', 'nothing', '3'],
  ]);
  assert.deepEqual(costs.map((c) => [c.kind, c.amount]), [['Withholding tax', 3], ['Commissions', 1.5]]);
});

withFixture('by year, newest first, each kind summed, a refund taken off; the last 12 months alongside', () => {
  const f = JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
  f.values['IBKR Costs'] = [
    HEAD,
    ['2025-03-01', 'Commissions', 2, 'USD', '', '1'],
    ['2025-12-20', 'Withholding tax', 30, 'USD', '', '2'],
    ['2026-01-15', 'Currency conversion', 2, 'USD', '', '3'],
    ['2026-02-01', 'Withholding tax', 12, 'USD', '', '4'],
    ['2026-02-03', 'Withholding tax', -2, 'USD', 'reversal', '5'],
    ['2026-06-01', 'Fees', 4.5, 'USD', '', '6'],
  ];
  const out = ibkrCosts(buildModel(f.values, f.formulas), isoToSerial('2026-11-03'))!;
  assert.deepEqual(out.kinds, ['Commissions', 'Currency conversion', 'Fees', 'Withholding tax']);
  assert.deepEqual(out.years.map((y) => [y.year, y.current, y.total]), [['2026', true, 16.5], ['2025', false, 32]]);
  assert.equal(out.years[0].byKind['Withholding tax'], 10);
  assert.equal(out.lastYear, 30 + 2 + 10 + 4.5, 'March 2025 is more than a year back');
  assert.equal(out.since, isoToSerial('2025-03-01'));
});

withFixture('no costs tab, no card', () => {
  const f = JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
  delete f.values['IBKR Costs'];
  assert.equal(ibkrCosts(buildModel(f.values, f.formulas)), null);
});
