// When Worth a look asks for the month's snapshot. Made-up dates.

import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { test, vi } from 'vitest';

import { runChecks } from '../src/lib/checks';
import type { Fixture } from '../src/lib/demoSheets';
import { buildModel } from '../src/lib/model';
import { isoToSerial, serialToIso } from '../src/lib/format';
import { snapshotDue } from '../src/lib/snapshot';

const at = (today: string, ...recorded: string[]) => {
  const s = snapshotDue(recorded.map(isoToSerial), isoToSerial(today));
  return s && [s.month, serialToIso(s.end), s.missed];
};

test('the snapshot is asked for from the 27th until the month has one', () => {
  assert.equal(at('2026-12-26', '2026-11-27'), null, 'the salary may not be in yet');
  assert.deepEqual(at('2026-12-27', '2026-11-27'), ['December', '2026-12-31', false]);
  assert.deepEqual(at('2026-12-31', '2026-11-27'), ['December', '2026-12-31', false]);
  assert.equal(at('2026-12-31', '2026-11-27', '2026-12-28'), null);
  assert.deepEqual(at('2027-02-27', '2027-01-31'), ['February', '2027-02-28', false]);
});

test('a month that ended without one is mentioned until the 10th, over a new year too', () => {
  assert.deepEqual(at('2027-01-01', '2026-11-27'), ['December', '2026-12-31', true]);
  assert.deepEqual(at('2027-01-10', '2026-11-27'), ['December', '2026-12-31', true]);
  assert.equal(at('2027-01-11', '2026-11-27'), null);
  assert.equal(at('2027-01-05', '2026-12-31'), null);
  assert.equal(at('2027-01-05'), null, 'a sheet with no monthly records');
});

const FIX = new URL('../demo/fixture.json', import.meta.url);
test.skipIf(!existsSync(FIX))('Worth a look asks someone who can edit, and stops once the month is recorded', () => {
  const f = JSON.parse(readFileSync(FIX, 'utf8')) as Fixture;
  const model = buildModel(f.values, f.formulas);
  const last = serialToIso(Math.max(...model.rows.trend.map((r) => Number(r.month) || 0)));
  const [y, m] = last.split('-').map(Number);
  const asked = (canEdit: boolean) => runChecks(model, f.values, canEdit).find((c) => c.id === 'snapshot');
  vi.useFakeTimers();
  try {
    vi.setSystemTime(new Date(y, m, 28, 12)); // the 28th of the month after the last record
    assert.match(asked(true)!.title, /snapshot isn’t recorded yet/);
    assert.match(asked(true)!.detail, /bank balances/);
    assert.equal(asked(false), undefined);
    vi.setSystemTime(new Date(y, m - 1, 28, 12));
    assert.equal(asked(true), undefined);
  } finally { vi.useRealTimers(); }
});
