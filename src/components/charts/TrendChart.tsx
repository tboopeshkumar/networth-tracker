import type { PointerEvent } from 'react';
import { useElementWidth } from '../../hooks/useElementWidth';
import { cr, fmtMonth, isNum, moneyTick } from '../../lib/format';
import type { RowOf } from '../../lib/model';
import { cx } from '../ui';
import { axisTicks } from './PriceChart';
import { RangePicker, Readout, inRange, svgX, useScrub, type Range } from './range';

const H = 280;
const P = { t: 12, r: 12, b: 26, l: 50 };

type Point = RowOf<'trend'> & { month: number; networth: number };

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

  const iw = Math.max(60, W - P.l - P.r);
  const ih = H - P.t - P.b;
  const max = Math.max(1, ...pts.map((d) => d.networth)) * 1.06;
  const X = (i: number) => P.l + (i / Math.max(1, pts.length - 1)) * iw;
  const Y = (v: number) => P.t + ih - (v / max) * ih;
  // Round steps at any size of portfolio: 50 L apart for one, 2 Cr for another
  const { ticks } = axisTicks(0, max, max / 4);
  const every = Math.ceil(pts.length / Math.max(2, Math.floor(iw / 80)));
  const line = pts.map((d, i) => `${i ? 'L' : 'M'}${X(i)},${Y(d.networth)}`).join('');

  const scrub = useScrub((e: PointerEvent<SVGRectElement>) =>
    pts.length ? pts[Math.max(0, Math.min(pts.length - 1, Math.round(((svgX(e, W) - P.l) / iw) * (pts.length - 1))))].month : null);
  const at = pts.findIndex((d) => d.month === scrub.selected);
  const shown = at >= 0 ? at : pts.length - 1;
  const h = pts[shown];

  // Every note in the history, newest first; picking one shows it on the chart
  const notes = all.filter((d) => d.note).reverse();
  const pick = (d: Point) => {
    if (!pts.includes(d)) onRange('All');
    scrub.select(d.month);
  };

  return (
    <div>
      {h && (
        <Readout
          label={at >= 0 ? fmtMonth(h.month) : `${fmtMonth(h.month)} · latest`}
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
            {pts.map((d, i) => ((i % every === 0 && pts.length - 1 - i >= every / 2) || i === pts.length - 1) && (
              <text key={d._key} className="tick" x={X(i)} y={H - 7} textAnchor="middle">{fmtMonth(d.month)}</text>
            ))}
            <path className="area" d={`${line}L${X(pts.length - 1)},${Y(0)}L${X(0)},${Y(0)}Z`} />
            <path className="line" d={line} />
            {pts.map((d, i) => d.note ? <circle key={d._key} className="ring" cx={X(i)} cy={Y(d.networth)} r={4} /> : null)}
            {at >= 0 && <line className="cross" x1={X(at)} x2={X(at)} y1={P.t} y2={P.t + ih} />}
            {h && <circle className="dot" cx={X(shown)} cy={Y(h.networth)} r={5} />}
            <rect x={P.l} y={P.t} width={iw} height={ih} fill="transparent" {...scrub.handlers} />
          </svg>
        )}
      </div>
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
