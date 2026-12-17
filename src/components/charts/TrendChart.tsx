import { useMemo, useState, type FormEvent, type PointerEvent } from 'react';
import { useElementWidth } from '../../hooks/useElementWidth';
import { cr, fmtMonth, isNum, moneyTick } from '../../lib/format';
import type { RowOf } from '../../lib/model';
import { parseMonthly, project, type ProjectedPoint, type Projection } from '../../lib/projection';
import { cx } from '../ui';
import { axisTicks } from './PriceChart';
import { RangePicker, Readout, inRange, svgX, useScrub, type Range } from './range';

const H = 280;
const P = { t: 12, r: 12, b: 26, l: 50 };

type Point = RowOf<'trend'> & { month: number; networth: number };

const AHEAD_KEY = 'networth.projection';
/** How far ahead the projection reaches, picked under the chart */
export type Reach = 'Off' | '6M' | '1Y' | '3Y';
const REACHES: Reach[] = ['Off', '6M', '1Y', '3Y'];
const MONTHS: Record<Reach, number> = { Off: 0, '6M': 6, '1Y': 12, '3Y': 36 };
/** The months picked out as tiles, spread over each reach */
export const MARKS: Record<Reach, number[]> = { Off: [], '6M': [1, 2, 3, 6], '1Y': [3, 6, 9, 12], '3Y': [6, 12, 24, 36] };

const OWN_KEY = 'networth.monthlySaving';

/** Your own monthly figure for the projection, kept on this device only */
function storedOwn(): number | null {
  try {
    const v = Number(localStorage.getItem(OWN_KEY) ?? '');
    return localStorage.getItem(OWN_KEY) !== null && Number.isFinite(v) ? v : null;
  } catch { return null; }
}

function storedReach(): Reach {
  try {
    const v = localStorage.getItem(AHEAD_KEY);
    return v === 'off' ? 'Off' : REACHES.includes(v as Reach) ? (v as Reach) : '1Y';
  } catch { return '1Y'; }
}

interface Props {
  series: RowOf<'trend'>[];
  range: Range;
  ranges: Range[];
  onRange: (r: Range) => void;
}

export function TrendChart({ series, range, ranges, onRange }: Props) {
  const [ref, W] = useElementWidth<HTMLDivElement>();
  const all = series.filter((d) => isNum(d.month) && isNum(d.networth)) as Point[];
  const pts = inRange(all, range);

  // Where it's heading at the recent pace, drawn past the last record when shown
  const [own, setOwn] = useState(storedOwn);
  const pickOwn = (v: number | null) => {
    setOwn(v);
    try { if (v === null) localStorage.removeItem(OWN_KEY); else localStorage.setItem(OWN_KEY, String(v)); } catch { /* private mode */ }
  };
  const projection = useMemo(() => project(all, MONTHS['3Y'], own), [series, own]); // eslint-disable-line react-hooks/exhaustive-deps
  const [reach, setReach] = useState(storedReach);
  const pickReach = (r: Reach) => {
    setReach(r);
    try { localStorage.setItem(AHEAD_KEY, r); } catch { /* private mode */ }
  };
  const proj = pts.length > 1 ? projection?.points.slice(0, MONTHS[reach]) ?? [] : [];
  const n = pts.length + proj.length;

  const iw = Math.max(60, W - P.l - P.r);
  const ih = H - P.t - P.b;
  const max = Math.max(1, ...pts.map((d) => d.networth), ...proj.map((p) => p.high)) * 1.06;
  const X = (i: number) => P.l + (i / Math.max(1, n - 1)) * iw;
  const Y = (v: number) => P.t + ih - (Math.max(0, v) / max) * ih;
  // Round steps at any size of portfolio: 50 L apart for one, 2 Cr for another
  const { ticks } = axisTicks(0, max, max / 4);
  const months = [...pts.map((d) => d.month), ...proj.map((p) => p.month)];
  const every = Math.ceil(n / Math.max(2, Math.floor(iw / 80)));
  const line = pts.map((d, i) => `${i ? 'L' : 'M'}${X(i)},${Y(d.networth)}`).join('');
  const lastI = pts.length - 1;
  const last = pts[lastI];
  const ahd = (k: 'mid' | 'low' | 'high') => proj.map((p, j) => `L${X(lastI + 1 + j)},${Y(p[k])}`).join('');
  const band = proj.length && last
    ? `M${X(lastI)},${Y(last.networth)}${ahd('high')}${[...proj].reverse().map((p, j) => `L${X(lastI + proj.length - j)},${Y(p.low)}`).join('')}Z`
    : '';

  const scrub = useScrub((e: PointerEvent<SVGRectElement>) =>
    n ? months[Math.max(0, Math.min(n - 1, Math.round(((svgX(e, W) - P.l) / iw) * (n - 1))))] : null);
  const at = months.indexOf(scrub.selected as number);
  const picked = at >= 0 && scrub.selected !== null;
  const shown = picked ? at : lastI;
  const h = shown <= lastI ? pts[shown] : undefined;
  const p = shown > lastI ? proj[shown - lastI - 1] : undefined;

  // Every note in the history, newest first; picking one shows it on the chart
  const notes = all.filter((d) => d.note).reverse();
  const pick = (d: Point) => {
    if (!pts.includes(d)) onRange('All');
    scrub.select(d.month);
  };

  return (
    <div>
      {p ? (
        <Readout
          label={`${fmtMonth(p.month)} · projected`}
          value={cr(p.mid)}
          extra={<span className="text-ink-3">{`${cr(p.low)} – ${cr(p.high)}`}</span>}
          noteRow={pts.some((d) => d.note)}
          picker={<RangePicker ranges={ranges} value={range} onChange={onRange} />}
        />
      ) : h && (
        <Readout
          label={picked ? fmtMonth(h.month) : `${fmtMonth(h.month)} · latest`}
          value={cr(h.networth)}
          extra={isNum(h.savings) && <span className={h.savings >= 0 ? 'text-good' : 'text-bad'}>{`${h.savings >= 0 ? '+' : ''}${cr(h.savings)} vs previous`}</span>}
          note={h.note}
          noteRow={pts.some((d) => d.note)}
          picker={<RangePicker ranges={ranges} value={range} onChange={onRange} />}
        />
      )}
      <div className="chart" ref={ref}>
        {W > 0 && pts.length > 1 && (
          <svg viewBox={`0 0 ${W} ${H}`} height={H} role="img" aria-label="Net worth over time">
            <defs>
              <linearGradient id="trend-fill" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0%" style={{ stopColor: 'var(--s1)', stopOpacity: 0.22 }} />
                <stop offset="100%" style={{ stopColor: 'var(--s1)', stopOpacity: 0 }} />
              </linearGradient>
            </defs>
            {ticks.map((v) => (
              <g key={v}>
                <line className="grid" x1={P.l} x2={P.l + iw} y1={Y(v)} y2={Y(v)} />
                <text className="tick" x={P.l - 8} y={Y(v) + 4} textAnchor="end">{moneyTick(v)}</text>
              </g>
            ))}
            {months.map((m, i) => ((i % every === 0 && n - 1 - i >= every / 2) || i === n - 1) && (
              <text key={m} className="tick" x={X(i)} y={H - 7} textAnchor="middle">{fmtMonth(m)}</text>
            ))}
            {proj.length > 0 && (
              <g className="ahead">
                <rect className="ahead-zone" x={X(lastI)} y={P.t} width={X(n - 1) - X(lastI)} height={ih} />
                <path className="band" d={band} />
                <path className="proj" d={`M${X(lastI)},${Y(last.networth)}${ahd('mid')}`} />
              </g>
            )}
            <path className="area" d={`${line}L${X(lastI)},${Y(0)}L${X(0)},${Y(0)}Z`} />
            <path className="line" d={line} />
            {pts.map((d, i) => d.note ? <circle key={d._key} className="ring" cx={X(i)} cy={Y(d.networth)} r={4} /> : null)}
            {at >= 0 && <line className="cross" x1={X(at)} x2={X(at)} y1={P.t} y2={P.t + ih} />}
            {h && <circle className="dot" cx={X(shown)} cy={Y(h.networth)} r={5} />}
            {p && <circle className="dot dot-ahead" cx={X(shown)} cy={Y(p.mid)} r={5} />}
            <rect x={P.l} y={P.t} width={iw} height={ih} fill="transparent" {...scrub.handlers} />
          </svg>
        )}
      </div>
      {projection && pts.length > 1 && <Ahead projection={projection} reach={reach} onReach={pickReach} onOwn={pickOwn} onPick={(pt) => scrub.select(pt.month)} picked={scrub.selected} />}
      {notes.length > 0 && (
        <details className="mt-3 text-[13px]">
          <summary className="cursor-pointer select-none text-xs text-ink-3 hover:text-ink-2">Notes ({notes.length})</summary>
          <ul className="mt-2 grid max-h-64 gap-0.5 overflow-y-auto">
            {notes.map((d) => (
              <li key={d._key}>
                <button
                  type="button" onClick={() => pick(d)}
                  className={cx('grid w-full cursor-pointer grid-cols-[4.5rem_1fr_auto] items-baseline gap-3 rounded-md px-2 py-1.5 text-left hover:bg-sunk', d.month === scrub.selected && 'bg-sunk')}
                >
                  <span className="text-xs text-ink-3 tabular-nums">{fmtMonth(d.month)}</span>
                  <span className="min-w-0">{String(d.note)}</span>
                  <span className="text-xs text-ink-2 tabular-nums">{cr(d.networth)}</span>
                </button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/**
 * Where net worth is heading at the recent pace: 3, 6, 9 and 12 months on, each
 * with the range its slower and faster months would give, and the next round
 * figure. Tapping one shows that month on the chart.
 */
function Ahead({ projection, reach, onReach, onOwn, onPick, picked }: {
  projection: Projection; reach: Reach; onReach: (r: Reach) => void; onOwn: (v: number | null) => void;
  onPick: (point: ProjectedPoint) => void; picked: number | null;
}) {
  const { basis, milestone, points } = projection;
  const sign = (v: number) => `${v >= 0 ? '+' : ''}${cr(v)}`;
  const away = (k: number) => (k < 12 ? `${k} mo` : k % 12 ? `${Math.floor(k / 12)} yr ${k % 12} mo` : `${k / 12} yr`);
  return (
    <div className="mt-3 border-t border-line pt-3">
      <div className="flex items-center justify-between gap-3">
        <span className="text-xs font-medium text-ink-2">Where it's heading</span>
        <RangePicker ranges={REACHES} value={reach} onChange={onReach} label="Projection reach" />
      </div>
      {reach !== 'Off' && (
        <>
          <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-4">
            {MARKS[reach].map((k) => points[k - 1]).filter(Boolean).map((pt) => (
              <button
                key={pt.ahead} type="button" onClick={() => onPick(pt)}
                className={cx('cursor-pointer rounded-lg border border-line px-3 py-2 text-left hover:bg-sunk', picked === pt.month && 'bg-sunk')}
              >
                <div className="text-xs text-ink-3">{`+${away(pt.ahead)} · ${fmtMonth(pt.month)}`}</div>
                <div className="text-sm font-semibold tabular-nums">{cr(pt.mid)}</div>
                <div className="text-[11px] text-ink-3 tabular-nums">{`${cr(pt.low)} – ${cr(pt.high)}`}</div>
              </button>
            ))}
          </div>
          <p className="mt-2 text-xs text-ink-3">
            {basis.own
              ? `At your figure of ${sign(basis.typical)} a month${basis.slow === basis.fast ? '' : `, varying as much as your recorded months have (${sign(basis.slow)} to ${sign(basis.fast)})`}.${basis.history === null ? '' : ` Your last ${basis.months} months suggest ${sign(basis.history)}.`}`
              : `At a typical month of ${sign(basis.typical)} (slower ${sign(basis.slow)}, faster ${sign(basis.fast)}), from the last ${basis.months} months, recent ones counting most.`}
            {milestone && ` ${cr(milestone.value)} around ${fmtMonth(milestone.month)}, ${away(milestone.ahead)} away.`}
            {' Not a market forecast.'}
          </p>
          <OwnFigure own={basis.own ? basis.typical : null} onOwn={onOwn} />
        </>
      )}
    </div>
  );
}

const LINK = 'cursor-pointer text-xs font-medium text-accent hover:underline';

/**
 * Set, change or clear your own monthly figure for the projection. It stays on
 * this device and never goes to the sheet.
 */
function OwnFigure({ own, onOwn }: { own: number | null; onOwn: (v: number | null) => void }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [bad, setBad] = useState(false);
  // shown the way it's usually said: 1.5 L, 80K
  const asTyped = (v: number) => (Math.abs(v) >= 1e5 ? `${+(v / 1e5).toFixed(2)} L` : Math.abs(v) >= 1e3 && v % 1e3 === 0 ? `${v / 1e3}K` : String(v));
  const open = () => { setText(own === null ? '' : asTyped(own)); setBad(false); setEditing(true); };
  const save = (e: FormEvent) => {
    e.preventDefault();
    const v = parseMonthly(text);
    if (v === null) { setBad(true); return; }
    onOwn(v);
    setEditing(false);
  };

  if (editing) {
    return (
      <form className="mt-2 grid gap-1" onSubmit={save} onKeyDown={(e) => { if (e.key === 'Escape') setEditing(false); }}>
        <label className="text-xs text-ink-2" htmlFor="own-saving">Your monthly saving, in ₹</label>
        <div className="flex items-center gap-2">
          <input
            id="own-saving" autoFocus inputMode="decimal" enterKeyHint="done" autoComplete="off" placeholder="e.g. 1.5 L or 150000"
            className="field min-w-0 flex-1 rounded-lg border border-line bg-surface px-3 text-base sm:text-sm"
            value={text} onChange={(e) => { setText(e.target.value); setBad(false); }} aria-invalid={bad}
          />
          <button type="submit" className="min-h-10 cursor-pointer rounded-lg bg-accent px-3 text-sm font-medium text-white">Use</button>
          <button type="button" className="min-h-10 cursor-pointer rounded-lg px-2 text-sm text-ink-2 hover:text-ink" onClick={() => setEditing(false)}>Cancel</button>
        </div>
        <span className={cx('text-[11px]', bad ? 'text-bad' : 'text-ink-3')}>
          {bad ? 'Try a figure like 1.5 L, 80K or 150000.' : 'Kept on this device only. A minus for a month that goes backwards.'}
        </span>
      </form>
    );
  }
  return (
    <div className="mt-1.5 flex flex-wrap gap-x-4 gap-y-1">
      {own === null
        ? <button type="button" className={LINK} onClick={open}>Set my monthly saving</button>
        : <>
            <button type="button" className={LINK} onClick={open}>Change my figure</button>
            <button type="button" className={LINK} onClick={() => onOwn(null)}>Use recorded months</button>
          </>}
    </div>
  );
}
