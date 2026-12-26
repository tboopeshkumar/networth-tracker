import { useMemo } from 'react';
import { COMING_DAYS, comingUp, inDays } from '../../lib/comingUp';
import { fmtDay, join } from '../../lib/format';
import type { ViewId } from '../../lib/links';
import type { Model } from '../../lib/model';
import { Amount, Card, cx } from '../ui';

/**
 * Deposits and gold bonds maturing, and dues to pay, in the next 30 days.
 * Tapping one opens the holdings section it's in. Not shown when nothing is due.
 */
export function ComingUp({ model, onDrill }: { model: Model; onDrill: (id: ViewId) => void }) {
  const items = useMemo(() => comingUp(model), [model]);
  if (!items.length) return null;
  return (
    <Card title="Coming up" sub={`Maturing or due in the next ${COMING_DAYS} days`}>
      <ul className="-mx-4 -mb-4 overflow-hidden rounded-b-xl border-t border-line sm:-mx-5 sm:-mb-5">
        {items.map((u, i) => (
          <li key={i} className="border-b border-line last:border-0">
            {/* The amount flips on its own tap, so it stays outside the button */}
            <div className="flex items-center gap-3 px-4 sm:px-5">
              <button type="button" className="min-w-0 flex-1 cursor-pointer py-3 disabled:cursor-default text-left" disabled={!u.view} onClick={() => u.view && onDrill(u.view)}>
                <span className="block truncate font-medium">{u.name}</span>
                <span className="block truncate text-xs text-ink-3">{join(`${u.what} ${fmtDay(u.date)}`, u.holder)}</span>
              </button>
              <div className="flex-none py-3 text-right">
                {u.amount !== null && <div className="tabular-nums"><Amount value={u.amount} aed={u.aed} /></div>}
                <div className={cx('text-xs', u.days <= 7 ? 'font-medium text-ink' : 'text-ink-3')}>
                  {inDays(u.days)}
                </div>
              </div>
            </div>
          </li>
        ))}
      </ul>
    </Card>
  );
}
