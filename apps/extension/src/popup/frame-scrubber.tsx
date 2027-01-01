import {
  formatFrameTimestamp,
  frameTimestampAriaValue,
  maximumFrameSecond,
} from '../frame-export/timestamp';
import type { FrameRuntime } from './media-item';

const FILM_FRAMES = 6;

function FilmStrip({ url, durationSeconds }: { url: string; durationSeconds: number }) {
  return (
    <div className="film-strip" aria-hidden="true">
      {Array.from({ length: FILM_FRAMES }, (_, index) => (
        <video
          key={index}
          src={`${url}#t=${((durationSeconds * (index + 0.5)) / FILM_FRAMES).toFixed(2)}`}
          crossOrigin="anonymous"
          muted
          playsInline
          preload="metadata"
        />
      ))}
    </div>
  );
}

export function FrameScrubber({
  url,
  number,
  frame,
  timestampSeconds,
  disabled,
  onChange,
  onRetry,
}: {
  url: string;
  number: string;
  frame: FrameRuntime;
  timestampSeconds: number;
  disabled: boolean;
  onChange: (timestampSeconds: number) => void;
  onRetry: () => void;
}) {
  const { durationSeconds } = frame;
  const maximum = durationSeconds === undefined ? undefined : maximumFrameSecond(durationSeconds);
  return (
    <div className="frame-scrubber">
      <div className="frame-track">
        {durationSeconds !== undefined && <FilmStrip url={url} durationSeconds={durationSeconds} />}
        <input
          type="range"
          min="0"
          max={maximum ?? 0}
          step="1"
          value={timestampSeconds}
          disabled={disabled || frame.status !== 'ready' || maximum === undefined}
          aria-label={`Frame timestamp for item ${number}`}
          aria-valuetext={frameTimestampAriaValue(timestampSeconds)}
          onChange={event => onChange(Number(event.currentTarget.value))}
        />
      </div>
      <output>{formatFrameTimestamp(timestampSeconds)}</output>
      {frame.status === 'loading' && <span>Loading…</span>}
      {frame.error && <span className="frame-error">{frame.error}</span>}
      {frame.status === 'failed' && (
        <button type="button" className="link-button" onClick={onRetry} disabled={disabled}>
          Retry
        </button>
      )}
      {frame.warning && <span>{frame.warning}</span>}
    </div>
  );
}
