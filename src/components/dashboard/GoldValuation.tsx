import { IconCoin } from '@tabler/icons-react';
import { fmtDate, inr, isNum, num, pct } from '../../lib/format';
import { JEWELLERY_TAB, type GoldValuation as Valuation } from '../../lib/jewellery';
import { feedRateFor, type FeedRate } from '../../lib/ratesFeed';
import { Amount, Label } from '../ui';

/** Grams per sovereign (pavan), the unit gold jewellery is usually counted in. */
const SOVEREIGN_G = 8;

/**
 * The sheet's own gold valuation: the held 22C lists combined, priced at its
 * gold rate. Reference only — nothing here feeds a total.
 */
export function GoldValuation({ v, feed = [], worth, goldInWorth = 0 }: {
  v: Valuation; feed?: FeedRate[];
  /** the dashboard's net worth, which this gold isn't part of */
  worth?: number;
  /** the gold already inside that net worth (SGB, UAE gold) */
  goldInWorth?: number;
}) {
  if (!isNum(v.grams)) return null;
  const daily = feedRateFor(feed, v.rateFormula);

  return (
    // Flush with the card's edges like the sections below it; the green stripe and shade mark it as the summary
    <div className="relative -mx-4 border-t border-line bg-sunk/60 px-4 py-3.5 before:absolute before:inset-y-3 before:left-0 before:w-[3px] before:rounded-r-full before:bg-good sm:-mx-5 sm:px-5">
      <div className="flex items-baseline justify-between gap-3">
        <Label icon={<IconCoin size={15} stroke={1.75} aria-hidden="true" />}>{v.title ?? 'Gold valuation'}</Label>
        {daily
          ? <span className="whitespace-nowrap text-xs text-ink-3" title={`Refreshed daily from ${daily.source || 'the Rates Feed tab'}`}>rate of {fmtDate(daily.rateDate)}</span>
          : v.rateLive
            ? <span className="whitespace-nowrap text-xs text-good">● live rate</span>
            : v.rateAsOf && <span className="whitespace-nowrap text-xs text-ink-3">rate as of {v.rateAsOf}</span>}
      </div>

      {/* What you hold leads; its value moves with the gold rate, so it follows */}
      <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-0.5">
        <span className="text-[28px] font-semibold tracking-tight tabular-nums">{num(v.grams)} g</span>
        <span className="text-lg font-semibold text-ink-2 tabular-nums">{num(v.grams / SOVEREIGN_G, 1)} sovereigns</span>
      </div>
      {isNum(v.value) && (
        <div className="mt-0.5 text-[13px] text-ink-2">
          worth ≈ <b className="font-semibold text-ink tabular-nums"><Amount value={v.value} /></b>{isNum(v.rate) && <> at {inr(v.rate)}/g</>}
        </div>
      )}
      {/* Not counted in net worth: what the two come to together, and gold's real share of that */}
      {isNum(v.value) && isNum(worth) && worth > 0 && (
        <div className="mt-2.5 flex flex-wrap gap-x-5 gap-y-1 border-t border-line pt-2.5 text-[12.5px] text-ink-2">
          <span>With net worth <b className="font-semibold text-ink tabular-nums"><Amount value={worth + v.value} /></b></span>
          <span>
            All gold <b className="font-semibold text-ink tabular-nums">{pct((goldInWorth + v.value) / (worth + v.value))}</b> of it
            <span className="text-ink-3"> · {pct(goldInWorth / worth)} without this</span>
          </span>
        </div>
      )}
      {v.fromLists && (
        <div className="mt-2 text-[11.5px] leading-snug text-warn">
          Total Grams in the {JEWELLERY_TAB} tab couldn't be read, so this adds up the lists above it. Check that cell in the sheet.
        </div>
      )}
    </div>
  );
}
