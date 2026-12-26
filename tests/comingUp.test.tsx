// Coming up: what matures or falls due in the next 30 days. Made-up rows.

import assert from 'node:assert/strict';
import { renderToStaticMarkup } from 'react-dom/server';
import { test } from 'vitest';

import { ComingUp } from '../src/components/dashboard/ComingUp';
import { comingUp, inDays } from '../src/lib/comingUp';
import { todaySerial } from '../src/lib/format';
import type { Model } from '../src/lib/model';

const model = (today: number) => ({ rows: {
  fd: [
    { institution: 'Bank A', holder: 'P', amount: 100, maturityAmount: 120, maturityDate: today + 12 },
    { institution: 'Bank B', holder: 'P', amount: 100, maturityAmount: '', maturityDate: today + 30.5 },
    { institution: 'Past', holder: 'P', amount: 100, maturityAmount: 120, maturityDate: today - 1 },
    { institution: 'Later', holder: 'P', amount: 100, maturityAmount: 120, maturityDate: today + 31 },
    { institution: 'Undated', holder: 'P', amount: 100, maturityAmount: 120, maturityDate: '' },
  ],
  sgb: [{ holding: 'Bond', holder: 'Q', market: 500, maturity: today + 5 }],
  duesInr: [{ item: 'Fee', dueDate: today, amount: 40 }, { item: 'Nothing owed', dueDate: today + 2, amount: 0 }],
  duesAed: [{ item: 'Rent', dueDate: today + 1, amount: 70 }],
} }) as unknown as Model;

test('coming up: soonest first, within 30 days, without what is past, undated or zero', () => {
  const items = comingUp(model(46000), 46000);
  assert.deepEqual(items.map((u) => [u.name, u.days, u.amount, u.aed, u.view]), [
    ['Fee', 0, 40, false, 'duesInr'],
    ['Rent', 1, 70, true, 'duesAed'],
    ['Bond', 5, 500, false, 'sgb'],
    ['Bank A', 12, 120, false, 'fd'],
    ['Bank B', 30, 100, false, 'fd'],
  ]);
  assert.deepEqual([0, 1, 12].map(inDays), ['today', 'tomorrow', 'in 12 days']);
});

test('coming up: the card lists them, and is left out when nothing is due', () => {
  const html = renderToStaticMarkup(<ComingUp model={model(todaySerial())} onDrill={() => {}} />);
  assert.match(html, /Coming up/);
  assert.match(html, /Fixed deposit matures .*in 12 days/);
  assert.ok(!html.includes('Later') && !html.includes('Past'));
  assert.equal(renderToStaticMarkup(<ComingUp model={model(todaySerial() + 100)} onDrill={() => {}} />), '');
});
