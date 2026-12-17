import type { PointerEvent } from 'react';
import { useElementWidth } from '../../hooks/useElementWidth';
import { fmtMonth, isNum } from '../../lib/format';
import type { RowOf } from '../../lib/model';
import { axisTicks } from './PriceChart';
import { RangePicker, Readout, inRange, svgX, useScrub, type Range } from './range';
import { UNITS, type Unit } from './unit';

const H = 190;
const P = { t: 10, r: 12, b: 24, l: 50 };
/** bars stop widening here, so six months don't turn into slabs */
const MAX_BAR = 36;

type Point = RowOf<'trend'> & { month: number; savings: number };

interface Props {
  series: RowOf<'trend'>[];
  range: Range;
  ranges: Range[];
  onRange: (r: Range) => void;
  /** the currency the series is in */
  unit?: Unit;
}

export function ChangeChart({ series, range, ranges, onRange, unit = UNITS['₹'] }: Props) {
  const [ref, W] = useElementWidth<HTMLDivElement>();
  const pts = inRange(series.filter((d) => isNum(d.month) && isNum(d.savings)) as Point[], range, 'after');

  const iw = Math.max(60, W - P.l - P.r);
  const ih = H - P.t - P.b;
  const max = Math.max(0, ...pts.map((d) => d.savings));
  const min = Math.min(0, ...pts.map((d) => d.savings));
  const Y = (v: number) => P.t + ih - ((v - min) / (max - min || 1)) * ih;
  const slot = iw / Math.max(1, pts.length);
  const bw = Math.min(MAX_BAR, Math.max(2, slot - 3));
  const left = (i: number) => P.l + i * slot + (slot - bw) / 2;
  const every = Math.ceil(pts.length / Math.max(2, Math.floor(iw / 80)));
  // Round gridlines through zero; a label too close to zero's is dropped
  const { ticks } = axisTicks(min, max, (max - min || 1) / 3);
  const axis = ticks.filter((v) => v === 0 || Math.abs(Y(v) - Y(0)) >= 14);

  // The whole height of a month's column picks it, however short its bar
  const scrub = useScrub((e: PointerEvent<SVGRectElement>) =>
    pts.length ? pts[Math.max(0, Math.min(pts.length - 1, Math.floor((svgX(e, W) - P.l) / slot)))].month : null);
  const at = pts.findIndex((d) => d.month === scrub.selected);
  const h = pts[at >= 0 ? at : pts.length - 1];

  return (
    <div>
      {h && (
        <Readout
          label={at >= 0 ? fmtMonth(h.month) : `${fmtMonth(h.month)} · latest`}
          value={<span className={h.savings >= 0 ? 'text-good' : 'text-bad'}>{`${h.savings >= 0 ? '+' : ''}${unit.fmt(h.savings)}`}</span>}
          note={h.note}
          noteRow={pts.some((d) => d.note)}
          picker={<RangePicker ranges={ranges} value={range} onChange={onRange} />}
        />
      )}
      <div className="chart" ref={ref}>
        {W > 0 && pts.length > 0 && (
          <svg viewBox={`0 0 ${W} ${H}`} height={H} role="img" aria-label="Month-on-month change">
            {axis.map((v) => (
              <g key={v}>
                <line className={v === 0 ? 'base' : 'grid'} x1={P.l} x2={P.l + iw} y1={Y(v)} y2={Y(v)} />
                <text className="tick" x={P.l - 8} y={Y(v) + 4} textAnchor="end">{unit.tick(v)}</text>
              </g>
            ))}
            {at >= 0 && <rect className="col" x={P.l + at * slot} y={P.t} width={slot} height={ih} />}
            {pts.map((d, i) => {
              const up = d.savings >= 0;
              return (
                <g key={d._key}>
                  <rect className={up ? 'bar-up' : 'bar-down'} x={left(i)} y={up ? Y(d.savings) : Y(0)} width={bw}
                    height={Math.max(1.5, Math.abs(Y(d.savings) - Y(0)))} rx={Math.min(3, bw / 2)}
                    opacity={at >= 0 && i !== at ? 0.45 : 1} />
                  {((i % every === 0 && pts.length - 1 - i >= every / 2) || i === pts.length - 1) && (
                    <text className="tick" x={left(i) + bw / 2} y={H - 6} textAnchor="middle">{fmtMonth(d.month)}</text>
                  )}
                </g>
              );
            })}
            <rect x={P.l} y={P.t} width={iw} height={ih} fill="transparent" {...scrub.handlers} />
          </svg>
        )}
      </div>
    </div>
  );
}
