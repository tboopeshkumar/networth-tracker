import { useMemo, useState } from 'react';
import { isNum } from '../../lib/format';
import type { Model } from '../../lib/model';
import { savingByMonth, type SavingMonth } from '../../lib/savingRate';
import { Amount, BTN_GHOST, FoldCard, Label, PANEL, cx } from '../ui';

const MON = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const monthName = (m: SavingMonth) => `${MON[Number(m.month.slice(5)) - 1]} ${m.month.slice(0, 4)}`;
const SHOWN = 12;

/** A share of income: green when saving, red when the month went backwards. */
function Rate({ saved, income }: { saved: number | null; income: number | null }) {
  if (!isNum(saved) || !isNum(income) || income <= 0) return null;
  const r = saved / income;
  return <span className={cx('tabular-nums', r >= 0 ? 'text-good' : 'text-bad')}>{`${Math.round(r * 100)}%`}</span>;
}

const both = (m: SavingMonth) => isNum(m.savedAed) && isNum(m.incomeAed) && m.incomeAed > 0;

/**
 * Saving against income, in AED, month by month: the month's rise in invested
 * capital, which leaves out market and AED-rate moves. This month
 * joins them once its snapshot is recorded.
 * Shown when the sheet has an Income tab.
 */
export function SavingVsIncome({ model }: { model: Model }) {
  const months = useMemo(() => savingByMonth(model), [model]);
  const [all, setAll] = useState(false);
  if (!months?.length) return null;

  // The last 12 months with both figures
  const year = months.slice(0, 12).filter(both);
  const saved = year.reduce((a, m) => a + (m.savedAed as number), 0);
  const income = year.reduce((a, m) => a + (m.incomeAed as number), 0);
  const shown = all ? months : months.slice(0, SHOWN);
  const latest = months.find(both);
  const fromLog = months.some((m) => m.from === 'log');

  const summary = latest
    ? <>{monthName(latest)}: <b className="font-semibold text-ink"><Amount value={latest.savedAed} signed aed /></b> saved · <Rate saved={latest.savedAed} income={latest.incomeAed} /> of income</>
    : 'How much of each month’s income was saved';

  return (
    <FoldCard title="Saving vs income" summary={summary}>
      {year.length > 0 && (
        <div className="grid gap-2 sm:grid-cols-2">
          <div className={cx(PANEL, 'px-3 py-2')}>
            <Label>Saved · last {year.length} month{year.length > 1 ? 's' : ''}</Label>
            <div className="mt-0.5 text-base font-semibold"><Amount value={saved} signed aed /></div>
            <div className="text-xs text-ink-2"><Rate saved={saved} income={income} /> of <Amount value={income} aed /> income</div>
          </div>
          <div className={cx(PANEL, 'px-3 py-2')}>
            <Label>A month on average</Label>
            <div className="mt-0.5 text-base font-semibold"><Amount value={saved / year.length} signed aed /></div>
            <div className="text-xs text-ink-2">of <Amount value={income / year.length} aed /> income</div>
          </div>
        </div>
      )}

      {/* Phones: the month, its income, and what was saved with its share under it */}
      <div className="-mx-4 mt-3.5 border-t border-line sm:hidden">
        <div className="grid grid-cols-[minmax(0,1fr)_6rem_6rem] items-baseline gap-x-3 border-b border-line px-4 py-2 text-[11px] font-medium uppercase tracking-wide text-ink-3">
          <span>Month</span><span className="text-right">Income</span><span className="text-right">Saved</span>
        </div>
        {shown.map((m) => (
          <div key={m.month} className="grid grid-cols-[minmax(0,1fr)_6rem_6rem] items-baseline gap-x-3 px-4 py-2.5 odd:bg-zebra">
            <span className="font-medium">{monthName(m)}</span>
            <span className="text-right tabular-nums text-ink-2">{isNum(m.incomeAed) ? <Amount value={m.incomeAed} aed /> : '—'}</span>
            {isNum(m.savedAed) ? (
              <span className="text-right tabular-nums">
                <span className="block font-semibold"><Amount value={m.savedAed} signed aed /></span>
                <span className="block text-xs"><Rate saved={m.savedAed} income={m.incomeAed} /></span>
              </span>
            ) : <span className="text-right text-ink-3">—</span>}
          </div>
        ))}
      </div>

      {/* Wider screens: a table */}
      <div className="mt-3.5 hidden overflow-x-auto sm:block">
        <table className="tbl striped">
          <thead>
            <tr><th>Month</th><th className="num">Income</th><th className="num">Saved</th><th className="num">% of income</th></tr>
          </thead>
          <tbody>
            {shown.map((m) => (
              <tr key={m.month}>
                <td className="name">{monthName(m)}</td>
                <td className="num">{isNum(m.incomeAed) ? <Amount value={m.incomeAed} aed /> : '—'}</td>
                <td className="num strong">{isNum(m.savedAed) ? <Amount value={m.savedAed} signed aed /> : '—'}</td>
                <td className="num"><Rate saved={m.savedAed} income={m.incomeAed} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {months.length > SHOWN && (
        <button type="button" className={cx(BTN_GHOST, 'mt-1')} onClick={() => setAll(!all)}>{all ? 'Show the last 12 months' : `Show all ${months.length} months`}</button>
      )}
      <p className="mt-2 text-xs text-ink-3">
        Saved is the month’s rise in invested capital (cash, deposits and what was paid for investments), so market and AED → INR moves are left out.
        {fromLog ? ' From your monthly records, or the daily log where they don’t give it.' : ' From your monthly records.'}
        {' '}This month shows once you’ve added its snapshot.
      </p>
    </FoldCard>
  );
}
