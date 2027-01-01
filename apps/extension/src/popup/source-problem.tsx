import type { ReactNode } from 'react';
import type { OperationFailure } from '../errors/contracts';
import { FAILURE_PRESENTATION } from '../errors/presentation';

export function SourceProblem({
  failure,
  children,
}: {
  failure: OperationFailure;
  children: ReactNode;
}) {
  const { title, explanation } = FAILURE_PRESENTATION[failure.code];
  return (
    <section className="download-attempt-summary troubled" role="status">
      <strong>{title}</strong>
      <p>
        {explanation} <code>{failure.code}</code>
      </p>
      <div className="button-row">{children}</div>
    </section>
  );
}
