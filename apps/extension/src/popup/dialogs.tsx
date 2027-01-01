import { useEffect, useRef } from 'react';
import type { ReencodeCandidate } from '../silent-video/batch';

export function DiagnosticsDialog({ json, onClose }: { json: string; onClose: () => void }) {
  const titleRef = useRef<HTMLHeadingElement>(null);
  useEffect(() => titleRef.current?.focus(), []);
  return (
    <div className="quality-dialog-backdrop" onMouseDown={onClose}>
      <section
        className="quality-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="diagnostics-dialog-title"
        onMouseDown={event => event.stopPropagation()}
      >
        <h2 id="diagnostics-dialog-title" ref={titleRef} tabIndex={-1}>
          Diagnostics preview
        </h2>
        <p>
          This contains only the extension version, capture time, normalized browser and platform
          details, structural media URL metadata, attempt counts, media kinds, outcomes, and
          structured failure or warning codes. It excludes source and media URLs, filenames,
          operation IDs, technical causes, and full user-agent strings. Share it only with someone
          you trust.
        </p>
        <pre className="diagnostics-preview">{json}</pre>
        <div className="quality-dialog-actions">
          <button
            type="button"
            className="btn"
            onClick={() => void navigator.clipboard.writeText(json).then(onClose)}
          >
            Copy diagnostics
          </button>
          <button type="button" className="soft-button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}

export function ReencodeDialog({
  candidates,
  onChoice,
}: {
  candidates: readonly ReencodeCandidate[];
  onChoice: (approved: boolean) => void;
}) {
  return (
    <div className="quality-dialog-backdrop" onMouseDown={() => onChoice(false)}>
      <section
        className="quality-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="quality-dialog-title"
        onMouseDown={event => event.stopPropagation()}
        onKeyDown={event => event.key === 'Escape' && onChoice(false)}
      >
        <h2 id="quality-dialog-title">Some videos require re-encoding</h2>
        <p>
          {candidates.every(candidate => candidate.operation.crop)
            ? 'Cropping a video re-encodes it.'
            : 'Lossless packet copying is unavailable.'}{' '}
          Re-encoding may change video quality.
        </p>
        <ul>
          {candidates.map(candidate => (
            <li key={candidate.operation.requestId}>
              <video
                src={candidate.operation.url}
                crossOrigin="anonymous"
                muted
                preload="metadata"
                aria-hidden="true"
              />
              <span>Item {candidate.operation.displayIndex + 1}</span>
              <strong>{candidate.operation.filename}</strong>
              <small>
                {candidate.operation.crop
                  ? 'Cropping needs a re-encode'
                  : (candidate.preflight.reason ?? candidate.preflight.videoCodec)}
              </small>
            </li>
          ))}
        </ul>
        <div className="quality-dialog-actions">
          <button type="button" className="btn" onClick={() => onChoice(true)} autoFocus>
            Re-encode affected videos
          </button>
          <button type="button" className="soft-button" onClick={() => onChoice(false)}>
            Skip affected videos
          </button>
        </div>
      </section>
    </div>
  );
}

export function ReplaceWorkspaceDialog({
  onReplace,
  onGoToTab,
  onClose,
}: {
  onReplace: () => void;
  onGoToTab: () => void;
  onClose: () => void;
}) {
  return (
    <div className="quality-dialog-backdrop" onMouseDown={onClose}>
      <section
        className="quality-dialog"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="replace-dialog-title"
        onMouseDown={event => event.stopPropagation()}
        onKeyDown={event => event.key === 'Escape' && onClose()}
      >
        <h2 id="replace-dialog-title">Replace the current workspace session?</h2>
        <p>GramGrab is already open in a tab. Moving this session there replaces what it holds.</p>
        <div className="quality-dialog-actions">
          <button type="button" className="btn" onClick={onReplace} autoFocus>
            Replace
          </button>
          <button type="button" className="soft-button" onClick={onGoToTab}>
            Go to tab
          </button>
          <button type="button" className="soft-button" onClick={onClose}>
            Cancel
          </button>
        </div>
      </section>
    </div>
  );
}
