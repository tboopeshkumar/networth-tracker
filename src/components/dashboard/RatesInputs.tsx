import type { CellPath, EditRequest } from '../../lib/editors';
import { fmtDate, fmtDay, inr, isNum, num } from '../../lib/format';
import type { Model } from '../../lib/model';
import { feedRateFor } from '../../lib/ratesFeed';
import { Card, EditButton, Label, PANEL, cx, type OnEdit } from '../ui';

interface Tile {
  label: string; value: string; note: string; live?: boolean; path: CellPath; readOnly?: boolean;
  /** the Rates Feed rate the cell reads: Edit corrects that rate's last fetched value, not the cell */
  feed?: string;
}

/** Single cells the totals depend on, as tiles. */
export function RatesInputs({ model, canEdit, onEdit }: { model: Model; canEdit: boolean; onEdit: OnEdit }) {
  const C = model.cells;
  const S = model.summaries;
  const tiles: Tile[] = [];
  const fx = (formula: string | null | undefined, live: string) => {
    const daily = feedRateFor(model.ratesFeed, formula);
    return daily ? { note: `Daily · ${fmtDate(daily.rateDate)}`, live: true, feed: daily.label } : formula ? { note: live, live: true } : { note: 'Typed in' };
  };
  if (C.fxAedInr) tiles.push({ label: 'AED → INR', value: num(C.fxAedInr.value, 4), ...fx(C.fxAedInr.formula, 'Live rate'), path: 'cells.fxAedInr' });
  // The dirham is pegged to the dollar, so a live quote sits at 3.6725: say both, or it looks typed
  if (C.fxUsdAed) {
    const f = C.fxUsdAed.formula;
    const src = /GOOGLEFINANCE/i.test(f ?? '') ? { note: 'Live · pegged at 3.6725', live: true } : f ? { note: 'Formula' } : { note: 'Typed in' };
    tiles.push({ label: 'USD → AED', value: num(C.fxUsdAed.value, 4), ...src, path: 'cells.fxUsdAed' });
  }
  // With scheme holdings, NPS has its own section: its contributions are edited there, and its gain shown there
  const npsSection = model.rows.nps.length > 0;
  if (C.npsInvested && !npsSection) tiles.push({ label: 'NPS contributions', value: inr(C.npsInvested.value), note: `As of ${fmtDate(C.npsAsOf?.value)}`, path: 'cells.npsInvested' });
  // Priced from scheme NAVs, the gain is a formula: show where it comes from, and don't offer to overwrite it
  if (C.npsGain && !npsSection) {
    tiles.push(C.npsGain.formula
      ? { label: 'NPS gain', value: inr(C.npsGain.value), note: `From NAVs · ${fmtDay(C.npsAsOf?.value)}`, live: true, path: 'cells.npsGain', readOnly: true }
      : { label: 'NPS gain', value: inr(C.npsGain.value), note: 'Unrealised', path: 'cells.npsGain' });
  }
  // Typed valuations: say when each was last set, once the sheet has that date
  const dated = (v: unknown, rest: string, undated: string) => (isNum(v) ? `As of ${fmtDay(v)} · ${rest}` : undated);
  if (S.goldUae) {
    const g = `${num(S.goldUae.qty.value)} g`;
    // With a price per gram row, the current value is worked out from it: the price is what's typed,
    // or, pointed at the Rates Feed, worked out from the rate fetched each day (Edit corrects that rate)
    const price = S.goldUae.sellPrice;
    const daily = feedRateFor(model.ratesFeed, price?.formula);
    tiles.push(price
      ? daily
        ? { label: 'Gold (UAE) sell price', value: `AED ${num(price.value)}`, note: `Daily · ${fmtDay(daily.rateDate)} · from ${num(daily.value)}/g`, live: true, path: 'summaries.goldUae.sellPrice', feed: daily.label }
        : { label: 'Gold (UAE) sell price', value: `AED ${num(price.value)}`, note: dated(S.goldUae.asOf?.value, 'per g', `per g · ${g} held`), path: 'summaries.goldUae.sellPrice' }
      : { label: 'Gold (UAE) value', value: `AED ${num(S.goldUae.currentAed.value)}`, note: dated(S.goldUae.asOf?.value, g, `${g} held`), path: 'summaries.goldUae.currentAed' });
  }
  if (S.silverUae?.sellPrice) {
    tiles.push({ label: 'Silver sell price', value: `AED ${num(S.silverUae.sellPrice.value)}`, note: dated(S.silverUae.asOf?.value, 'per oz', `per oz · ${num(S.silverUae.qty.value)} oz held`), path: 'summaries.silverUae.sellPrice' });
  }

  if (!tiles.length) return null;
  return (
    <Card title="Rates & other inputs" sub="Single cells the totals depend on">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-2.5">
        {tiles.map((t) => (
          <div className={cx(PANEL, 'flex min-w-0 flex-col px-3 py-2.5')} key={t.path}>
            <Label>{t.label}</Label>
            <div className="mt-0.5 text-base font-semibold tabular-nums sm:text-lg">{t.value}</div>
            <div className="mt-auto flex flex-wrap items-center justify-between gap-1.5 pt-1 text-xs text-ink-3">
              <span className={t.live ? 'text-good' : undefined}>{t.live && '● '}{t.note}</span>
              {canEdit && !t.readOnly && <span className="ml-auto -mr-1.5"><EditButton request={(t.feed ? { kind: 'feed', label: t.feed } : { kind: 'cell', path: t.path }) satisfies EditRequest} onEdit={onEdit} /></span>}
            </div>
          </div>
        ))}
      </div>
    </Card>
  );
}
