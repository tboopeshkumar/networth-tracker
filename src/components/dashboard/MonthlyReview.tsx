import { useState } from 'react';
import { IconSparkles } from '@tabler/icons-react';
import { fmtDate, todaySerial } from '../../lib/format';
import type { Model } from '../../lib/model';
import { REVIEW_FEED, lastFinishedMonth, monthName, type Review } from '../../lib/review';
import { BTN, BTN_GHOST, Card, cx, type OnEdit } from '../ui';

/** The note as Claude wrote it: an opening line, then "- " points. */
function Note({ text }: { text: string }) {
  const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
  const points = lines.filter((l) => /^[-•*]\s/.test(l)).map((l) => l.replace(/^[-•*]\s+/, ''));
  const prose = lines.filter((l) => !/^[-•*]\s/.test(l));
  return (
    <div className="text-sm leading-relaxed">
      {prose.map((p, i) => <p key={i} className={cx(i === 0 && 'font-medium', 'mb-1.5')}>{p}</p>)}
      {points.length > 0 && (
        <ul className="ml-4 list-disc space-y-1 text-ink-2 marker:text-ink-3">
          {points.map((p, i) => <li key={i}>{p}</li>)}
        </ul>
      )}
    </div>
  );
}

const written = (r: Review) => [r.written !== null ? `Written ${fmtDate(r.written)}` : null, 'by Claude'].filter(Boolean).join(' ');

/**
 * A short note on the last finished month, written by Claude through the
 * sheet's script (apps-script/MonthlyReview.gs). Shown once the sheet has an
 * AI Review tab; before that, a line on how to set it up.
 */
export function MonthlyReview({ model, canEdit, onEdit }: { model: Model; canEdit: boolean; onEdit: OnEdit }) {
  const [earlier, setEarlier] = useState(false);
  const reviews = model.reviews;
  if (reviews === null) {
    if (!canEdit) return null;
    return (
      <Card title="Monthly review" sub="A short note on each month, written by Claude">
        <p className="text-xs text-ink-2">To turn it on, in the sheet: <b className="font-medium">Net Worth → Set Claude key</b>, then <b className="font-medium">Write monthly reviews automatically</b>. The README has the details.</p>
      </Card>
    );
  }

  const month = lastFinishedMonth(todaySerial());
  const mine = reviews.find((r) => r.month === month);
  const done = reviews.filter((r) => r.review);
  const shown = mine?.review ? mine : done[0];
  const rest = done.filter((r) => r !== shown);
  const failed = model.feeds.find((f) => f.feed === REVIEW_FEED && f.status === 'Error');
  const ask = (label: string) => canEdit && (
    <button type="button" className={BTN} onClick={() => onEdit({ kind: 'review', month })}>
      <IconSparkles size={14} stroke={1.75} aria-hidden="true" />{label}
    </button>
  );

  return (
    <Card
      title={shown ? `${monthName(shown.month)} in review` : 'Monthly review'}
      sub={shown ? written(shown) : 'A short note on each month, written by Claude'}
      action={mine?.review ? canEdit && <button type="button" className={BTN_GHOST} onClick={() => onEdit({ kind: 'review', month })}>Write again</button>
        : !mine && ask(`Write ${monthName(month).split(' ')[0]}’s review`)}
    >
      {mine && !mine.review && (
        <p className="mb-3 rounded-lg bg-sunk px-3 py-2 text-xs text-ink-2">
          {failed ? <>The sheet couldn’t write {monthName(month)}’s review: {failed.message} It tries again every 5 minutes.</>
            : <>{monthName(month)}’s review is being written in the sheet, within about 5 minutes. Tap Refresh to see it.</>}
        </p>
      )}
      {shown ? <Note text={shown.review} />
        : !mine && <p className="text-xs text-ink-2">Once a month has ended, ask for its review: the app puts the month’s figures in the sheet, and the sheet’s script has Claude write a short note on them.</p>}
      {shown && shown.month !== month && !mine && (
        <p className="mt-2 text-xs text-ink-3">{monthName(month)} has no review yet.</p>
      )}
      {rest.length > 0 && (
        <>
          <button type="button" className={cx(BTN_GHOST, 'mt-2')} onClick={() => setEarlier(!earlier)}>{earlier ? 'Hide earlier reviews' : `Earlier reviews (${rest.length})`}</button>
          {earlier && rest.map((r) => (
            <div key={r.month} className="mt-3 border-t border-line pt-3">
              <div className="mb-1 text-xs font-medium text-ink-3">{monthName(r.month)}</div>
              <Note text={r.review} />
            </div>
          ))}
        </>
      )}
    </Card>
  );
}
