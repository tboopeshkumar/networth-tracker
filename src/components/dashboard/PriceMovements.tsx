import type { ReactNode } from 'react';
import { fmtDay, isNum, num, price2, signedPct, todaySerial } from '../../lib/format';
import type { Model } from '../../lib/model';
import { lastDays, type RatePoint } from '../../lib/rateHistory';
import { PriceChart } from '../charts/PriceChart';
import { CATEGORY_SLOT, Card, Label, Pill, cx } from '../ui';

const DAYS = 30;
const GOLD_22K_UAE = 'Gold 22K UAE (AED/g)';

/** The newest value, its move over the window, and the window's range: the chart's headline. */
function Headline({ label, pts, show }: { label: string; pts: RatePoint[]; show: (v: number) => ReactNode }) {
  const first = pts[0].value;
  const last = pts.at(-1)!.value;
  const change = last / first - 1;
  return (
    <div className="mb-1">
      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-1">
        <Label>{label}</Label>
        <span className="text-lg font-semibold tabular-nums">{show(last)}</span>
        <Pill tone={change > 0 ? 'up' : change < 0 ? 'down' : undefined}>{signedPct(change)} since {fmtDay(pts[0].day)}</Pill>
      </div>
      <div className="mt-0.5 text-xs text-ink-3 tabular-nums">
        Low {show(Math.min(...pts.map((p) => p.value)))} · High {show(Math.max(...pts.map((p) => p.value)))}
      </div>
    </div>
  );
}

/**
 * How the AED → INR rate and the UAE 22K gold price moved over the last
 * month, from the Rates History tab. Two charts, each on its own scale: they
 * measure different things. Shown once there are at least two days to draw.
 */
export function PriceMovements({ model }: { model: Model }) {
  const today = todaySerial();
  const aed = lastDays(model.rateHistory['AED → INR'], DAYS, today);
  const gold = lastDays(model.rateHistory[GOLD_22K_UAE], DAYS, today);
  if (aed.length < 2 && gold.length < 2) return null;

  const goldOn = new Map(gold.map((p) => [p.day, p.value]));
  const aedOn = new Map(aed.map((p) => [p.day, p.value]));
  // Market prices, not holdings: they stay visible when balances are hidden
  return (
    <div data-public className="contents">
    <Card title="Price movements">
      <div className="grid gap-6 md:grid-cols-2">
        {aed.length > 1 && (
          <div className="min-w-0">
            <Headline label="AED → INR" pts={aed} show={(n) => num(n, 4)} />
            <PriceChart points={aed} slot={CATEGORY_SLOT.Liquid} label="AED to INR rate" value={(n) => num(n, 4)} />
          </div>
        )}
        {gold.length > 1 && (
          <div className="min-w-0">
            <Headline label="Gold 22K (UAE)" pts={gold} show={(n) => `AED ${price2(n)}`} />
            <PriceChart points={gold} slot={CATEGORY_SLOT.Gold} label="Gold 22K (UAE), AED per gram" value={(n) => `AED ${price2(n)}`} />
          </div>
        )}
      </div>

      {/* The same numbers as a table, for reading without the charts */}
      <details className="group mt-3 text-[13px]">
        <summary className="cursor-pointer select-none text-xs text-ink-3 hover:text-ink-2">Daily values</summary>
        <div className="mt-2 max-h-64 overflow-y-auto">
          <table className="tbl">
            <thead><tr><th>Date</th><th className="num">AED → INR</th><th className="num">Gold 22K (AED/g)</th></tr></thead>
            <tbody>
              {[...new Set([...aed, ...gold].map((p) => p.day))].sort((a, b) => b - a).map((day) => {
                const a = aedOn.get(day);
                const g = goldOn.get(day);
                return (
                  <tr key={day}>
                    <td>{fmtDay(day)}</td>
                    <td className={cx('num', !isNum(a) && 'text-ink-3')}>{isNum(a) ? num(a, 4) : '—'}</td>
                    <td className={cx('num', !isNum(g) && 'text-ink-3')}>{isNum(g) ? price2(g) : '—'}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </Card>
    </div>
  );
}
