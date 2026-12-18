import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { makeLinker, type ViewId } from '../../lib/links';
import { runChecks } from '../../lib/checks';
import type { Loaded } from '../../lib/writer';
import { ChangeChart } from '../charts/ChangeChart';
import { TrendChart } from '../charts/TrendChart';
import { isNum, n0, serialToIso, todaySerial } from '../../lib/format';
import type { TrendRow } from '../../lib/model';
import { putAwayByMonth } from '../../lib/savingRate';
import { RangePicker, initialRange, rangesFor, rememberRange, type Range } from '../charts/range';
import { UNITS, rememberCurrency, storedCurrency, type ChartCurrency } from '../charts/unit';
import { IconPlus } from '@tabler/icons-react';
import { BTN, Card, type OnEdit } from '../ui';
import { Allocation } from './Allocation';
import { Checks } from './Checks';
import { Holdings } from './Holdings';
import { MonthlyInvested } from './MonthlyInvested';
import { MonthlyReview } from './MonthlyReview';
import { SavingVsIncome } from './SavingVsIncome';
import { Movers, MoversOverTime } from './Movers';
import { Positions } from './Positions';
import { PriceMovements } from './PriceMovements';
import { RatesInputs } from './RatesInputs';
import { Summary } from './Summary';

interface Props {
  loaded: Loaded;
  canEdit: boolean;
  onEdit: OnEdit;
}

export function Dashboard({ loaded: { model, data }, canEdit, onEdit }: Props) {
  const linkOf = useMemo(() => makeLinker(model), [model]);
  // Run here, not in the card: Summary points at them when there are any
  const checks = useMemo(() => runChecks(model, data.values, canEdit), [model, data.values, canEdit]);
  const checksAt = useRef<HTMLDivElement>(null);
  const toChecks = useCallback(() => {
    const card = checksAt.current?.firstElementChild as HTMLElement | null | undefined;
    if (!card) return;
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    card.scrollIntoView({ behavior: still ? 'auto' : 'smooth', block: 'start' });
    // Ring it once it's in view, the way drilling into a holdings section does
    card.classList.remove('flash');
    void card.offsetWidth;
    card.classList.add('flash');
  }, []);
  const trend = model.rows.trend;
  // Money put away in each month the daily log covers in full (not this one, still going): the projection's pace
  const putAway = useMemo(() => {
    const m = putAwayByMonth(model);
    m.delete(serialToIso(todaySerial()).slice(0, 7));
    return m;
  }, [model]);

  // ₹ or AED for both monthly charts. In AED each record is taken at its own month's rate,
  // from the AED → INR column the app adds to Monthly Trend
  const rateNow = n0(model.cells.fxAedInr?.value);
  const hasRates = model.tables.trend?.cols.aedInr !== undefined || model.tables.trend?.cols.networthAed !== undefined;
  // A record in dirhams: as the sheet keeps it (Net Worth (AED)), or its rupees at its own month's rate
  const aedOf = (r: TrendRow): number | null =>
    isNum(r.networthAed) ? r.networthAed : isNum(r.networth) && isNum(r.aedInr) && r.aedInr > 0 ? r.networth / r.aedInr : null;
  const rated = useMemo(() => (trend as TrendRow[]).filter((r) => isNum(r.month) && aedOf(r) !== null), [trend]); // eslint-disable-line react-hooks/exhaustive-deps
  const [chosenCurrency, setChosenCurrency] = useState<ChartCurrency>(storedCurrency);
  const pickCurrency = useCallback((c: ChartCurrency) => { setChosenCurrency(c); rememberCurrency(c); }, []);
  const canAed = hasRates && rateNow > 0 && rated.length > 1;
  const currency: ChartCurrency = canAed ? chosenCurrency : '₹';
  const charts = useMemo(() => {
    const aed = (r: TrendRow) => aedOf(r) as number;
    if (currency === 'AED') {
      // the month's change as the sheet gives it (Savings MoM (AED)), or worked out
      const series = rated.map((r, i) => ({ ...r, networth: aed(r), savings: isNum(r.savingsAed) ? r.savingsAed : i ? aed(r) - aed(rated[i - 1]) : '' }));
      return {
        series, pace: undefined, unit: UNITS.AED,
        now: { month: todaySerial(), value: model.totals.invested / rateNow },
        putAway: new Map([...putAway].map(([m, v]) => [m, v / rateNow])),
      };
    }
    return {
      series: trend, unit: UNITS['₹'], putAway,
      // the pace from records taken at one rate, today's, so a rate swing isn't taken for saving
      pace: canAed ? rated.map((r) => ({ ...r, networth: aed(r) * rateNow })) : undefined,
      now: { month: todaySerial(), value: model.totals.invested },
    };
  }, [currency, rated, trend, putAway, rateNow, canAed, model.totals.invested]);
  const currencySwitch = canAed
    ? <RangePicker<ChartCurrency> ranges={['₹', 'AED']} value={currency} onChange={pickCurrency} label="Currency" />
    : canEdit && !hasRates && <button type="button" className={BTN} onClick={() => onEdit({ kind: 'trendRates' })}>Show in AED</button>;

  // One range for both monthly charts, so their months line up; remembered on the device
  const ranges = useMemo(() => rangesFor(trend), [trend]);
  const [chosenRange, setChosenRange] = useState<Range>(() => initialRange(trend));
  const range = ranges.includes(chosenRange) ? chosenRange : 'All';
  const onRange = useCallback((r: Range) => { setChosenRange(r); rememberRange(r); }, []);

  // Holdings sections start closed; which are open survives edits and refreshes
  const [open, setOpen] = useState<ReadonlySet<ViewId>>(() => new Set());
  const [flash, setFlash] = useState<ViewId | null>(null);
  const [scrollTo, setScrollTo] = useState<ViewId | null>(null);
  const sections = useRef(new Map<ViewId, HTMLDetailsElement>());

  const toggle = useCallback((id: ViewId, isOpen: boolean) => {
    setOpen((prev) => {
      if (prev.has(id) === isOpen) return prev;
      const next = new Set(prev);
      if (isOpen) next.add(id); else next.delete(id);
      return next;
    });
  }, []);

  // Drilling down from a Net Worth line: open that section, then bring it into view
  const drill = useCallback((id: ViewId) => {
    toggle(id, true);
    setScrollTo(id);
  }, [toggle]);

  useEffect(() => {
    if (!scrollTo) return;
    sections.current.get(scrollTo)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    setFlash(scrollTo);
    setScrollTo(null);
    const t = setTimeout(() => setFlash(null), 1200);
    return () => clearTimeout(t);
  }, [scrollTo]);

  const sectionRef = useCallback((id: ViewId, el: HTMLDetailsElement | null) => {
    if (el) sections.current.set(id, el);
    else sections.current.delete(id);
  }, []);

  return (
    <>
      <Summary model={model} flagged={checks.length} onFlagged={toChecks} />
      {/* Last month in a few lines, written by Claude through the sheet's script */}
      <MonthlyReview model={model} canEdit={canEdit} onEdit={onEdit} />
      {/* What moved since the last daily record, for sheets that keep one */}
      <Movers model={model} linkOf={linkOf} onDrill={drill} />
      {/* Cash first: the balances checked most often, straight after the summary */}
      <Holdings model={model} canEdit={canEdit} onEdit={onEdit} only="Cash"
        open={open} onToggle={toggle} flash={flash} sectionRef={sectionRef} />
      <Positions model={model} linkOf={linkOf} onDrill={drill} />
      <Holdings model={model} canEdit={canEdit} onEdit={onEdit} except={['Cash']}
        open={open} onToggle={toggle} flash={flash} sectionRef={sectionRef} />
      <RatesInputs model={model} canEdit={canEdit} onEdit={onEdit} />
      {/* The rates and gold valuation over the last month, for sheets that keep a Rates History */}
      <PriceMovements model={model} />
      <div ref={checksAt} className="[&>*]:scroll-mt-20"><Checks checks={checks} /></div>

      <Card
        title="Net worth over time"
        sub={`${trend.length} recorded months${currency === 'AED' ? ', in AED at each month’s rate' : ''} · tap a month to see it, ringed ones carry a note`}
        action={(currencySwitch || canEdit) && (
          <div className="flex items-center gap-2">
            {currencySwitch}
            {canEdit && <button type="button" className={BTN} onClick={() => onEdit({ kind: 'add', id: 'trend' })}><IconPlus size={14} stroke={2} aria-hidden="true" />Snapshot</button>}
          </div>
        )}
      >
        {/* The monthly records follow invested capital, so the projection starts from today's */}
        <TrendChart series={charts.series} range={range} ranges={ranges} onRange={onRange} now={charts.now} putAway={charts.putAway} pace={charts.pace} unit={charts.unit} />
      </Card>
      <Card
        title="Month-on-month change"
        sub={currency === 'AED' ? 'Recorded saving or drawdown between entries, in AED at each month’s rate' : 'Recorded saving or drawdown between entries'}
        action={canAed && currencySwitch}
      >
        <ChangeChart series={charts.series} range={range} ranges={ranges} onRange={onRange} unit={charts.unit} />
      </Card>
      {/* How much of each month's income was saved */}
      <SavingVsIncome model={model} />
      {/* What went into funds and brokers each month, from the daily log */}
      <MonthlyInvested model={model} />
      <Allocation model={model} />
      {/* The longer view of the same log, last: looked at now and then, not daily */}
      <MoversOverTime model={model} linkOf={linkOf} onDrill={drill} />
    </>
  );
}
