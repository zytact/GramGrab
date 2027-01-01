import type { ReactNode, Ref } from 'react';
import type { AttemptEntry, DownloadAttempt } from '../download/attempt';
import { FAILURE_PRESENTATION } from '../errors/presentation';
import { itemNumber } from './media-item';

type Counts = {
  readonly started: number;
  readonly failed: number;
  readonly skipped: number;
  readonly notAttempted: number;
  readonly warnings: number;
};

function Problem({ entry: { operation, outcome } }: { entry: AttemptEntry }) {
  const number = itemNumber({ index: operation.displayIndex });
  if (outcome.status === 'skipped')
    return (
      <li>
        Item {number}. Skipped: re-encoding was declined. <code>{outcome.code}</code>
      </li>
    );
  if (outcome.status !== 'failed') return null;
  const { title, explanation } = FAILURE_PRESENTATION[outcome.failure.code];
  return (
    <li id={`download-result-${operation.displayIndex}`}>
      Item {number}. {title}: {explanation} <code>{outcome.failure.code}</code>
    </li>
  );
}

export function AttemptSummary({
  ref,
  attempt,
  counts,
  busy,
  children,
}: {
  ref: Ref<HTMLElement>;
  attempt: DownloadAttempt;
  counts: Counts;
  busy: boolean;
  children: ReactNode;
}) {
  const batch = attempt.batchFailure;
  const troubled = counts.failed + counts.skipped > 0 || batch !== undefined;
  return (
    <section
      className={`download-attempt-summary${troubled ? ' troubled' : ''}`}
      ref={ref}
      tabIndex={-1}
      aria-live="polite"
      aria-busy={busy}
    >
      <strong>
        {counts.started} started, {counts.failed} failed, {counts.skipped} skipped,{' '}
        {counts.notAttempted} not attempted
      </strong>
      {batch && (
        <p>
          {FAILURE_PRESENTATION[batch.code].title}: {FAILURE_PRESENTATION[batch.code].explanation}{' '}
          <code>{batch.code}</code>
        </p>
      )}
      {counts.failed + counts.skipped > 0 && (
        <ul>
          {attempt.entries.map(entry => (
            <Problem key={entry.operation.operationId} entry={entry} />
          ))}
        </ul>
      )}
      {counts.warnings > 0 && <p>{counts.warnings} started with a history warning.</p>}
      <div className="button-row">{children}</div>
    </section>
  );
}
