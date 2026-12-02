import { useMemo } from 'react';
import { ibkrCosts } from '../../lib/ibkrCosts';
import { fmtDay, isNum, n0, usd } from '../../lib/format';
import type { Model } from '../../lib/model';
import { Amount, FoldCard, cx } from '../ui';

/** A cost in the account's currency; a dash for none. */
function money(v: number | undefined, currency: string): string {
  if (!isNum(v) || Math.abs(v) < 0.005) return '—';
  const dp = Math.abs(v) < 1000 ? 2 : 0;
  if (currency === 'USD') return usd(v, dp);
  const n = `${currency} ${Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: dp, maximumFractionDigits: dp })}`;
  return v < 0 ? `−${n}` : n;
}

/**
 * What IBKR charged each year: commissions, currency conversions, fees,
 * interest and the tax withheld from dividends. Only for sheets that keep an
 * IBKR Costs tab.
 */
export function IbkrCosts({ model }: { model: Model }) {
  const data = useMemo(() => ibkrCosts(model), [model]);
  if (!data) return null;
  const { currency, kinds, years } = data;

  // A rough rupee figure, at today's rates
  const toInr = currency === 'USD' ? n0(model.cells.fxUsdAed?.value) * n0(model.cells.fxAedInr?.value)
    : currency === 'AED' ? n0(model.cells.fxAedInr?.value) : currency === 'INR' ? 1 : 0;
  const lead = years[0];
  const summary = <>
    {lead.current ? `${lead.year} so far` : lead.year}: <b className="font-semibold text-ink">{money(lead.total, currency)}</b>
    {toInr > 0 && <> (≈ <Amount value={lead.total * toInr} />)</>}
  </>;
  const label = (y: typeof lead) => (y.current ? `${y.year} so far` : y.year);

  return (
    <FoldCard title="IBKR costs" summary={summary}>
      <p className="mb-3 text-xs text-ink-3">
        Recorded since {fmtDay(data.since)} · last 12 months {money(data.lastYear, currency)} · in {currency}
      </p>

      {/* Phones: a year, its total, and what it was made of */}
      <div className="-mx-4 border-t border-line sm:hidden">
        <div className="flex justify-between border-b border-line px-4 py-2 text-[11px] font-medium uppercase tracking-wide text-ink-3">
          <span>Year</span><span>Cost</span>
        </div>
        {years.map((y) => (
          <div key={y.year} className="flex items-baseline gap-3 px-4 py-2.5 odd:bg-zebra">
            <div className="min-w-0 flex-1">
              <div className="font-medium">{label(y)}</div>
              <div className="text-xs text-ink-3">
                {kinds.filter((k) => isNum(y.byKind[k])).map((k) => `${k} ${money(y.byKind[k], currency)}`).join(' · ')}
              </div>
            </div>
            <span className="whitespace-nowrap font-semibold tabular-nums">{money(y.total, currency)}</span>
          </div>
        ))}
      </div>

      {/* Wider screens: a table */}
      <div className="hidden overflow-x-auto sm:block">
        <table className="tbl striped">
          <thead>
            <tr>
              <th>Year</th>
              {kinds.map((k) => <th key={k} className="num">{k}</th>)}
              <th className="num">Total</th>
            </tr>
          </thead>
          <tbody>
            {years.map((y) => (
              <tr key={y.year}>
                <td className="name">{label(y)}</td>
                {kinds.map((k) => <td key={k} className={cx('num', !isNum(y.byKind[k]) && 'text-ink-3')}>{money(y.byKind[k], currency)}</td>)}
                <td className="num strong">{money(y.total, currency)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <p className="mt-3 text-xs text-ink-3">
        Not counted: fund expense ratios and bid/ask spreads, which come out of prices rather than the account. Withholding tax is the tax taken from dividends, not an IBKR charge.
      </p>
    </FoldCard>
  );
}
