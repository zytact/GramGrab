import { useState } from 'react';
import type { AttemptEntry } from '../download/attempt';
import { formatFrameTimestamp } from '../frame-export/timestamp';
import { Icon, type IconName } from '../ui/icon';
import {
  describeEdits,
  itemNumber,
  type ItemEdits,
  type ItemRuntime,
  type MediaItem,
} from './media-item';
import { SharedBy } from './media-stage';
import { StoryExpiry } from './story-expiry';

type GridItemProps = {
  item: MediaItem;
  runtime: ItemRuntime;
  edits: ItemEdits;
  order: number | undefined;
  current: boolean;
  disabled: boolean;
  attemptEntry: AttemptEntry | undefined;
  onOpen: (source: HTMLElement) => void;
  onToggle: () => void;
  onPreviewError: () => void;
};

const OUTCOME: Record<AttemptEntry['outcome']['status'], { label: string; icon?: IconName }> = {
  pending: { label: 'downloading' },
  started: { label: 'download started', icon: 'check' },
  failed: { label: 'failed', icon: 'alert' },
  skipped: { label: 'skipped', icon: 'close' },
  'not-attempted': { label: 'not attempted', icon: 'close' },
};

function OutcomeBadge({ entry, number }: { entry: AttemptEntry; number: string }) {
  const { status } = entry.outcome;
  const { label, icon } = OUTCOME[status];
  const progress = entry.outcome.status === 'pending' ? entry.outcome.progress : undefined;
  return (
    <span
      className={`outcome-badge ${status}`}
      role="img"
      aria-label={`Item ${number} ${label}`}
      data-measured={progress !== undefined}
      style={{ '--progress': `${(progress ?? 0) * 100}%` }}
    >
      {icon && <Icon name={icon} />}
    </span>
  );
}

function EditMarks({ edits }: { edits: ItemEdits }) {
  const marks: IconName[] = [
    ...(edits.frameSecond === undefined ? [] : ['frame' as const]),
    ...(edits.silent ? ['mute' as const] : []),
    ...(edits.cropped ? ['crop' as const] : []),
    ...(edits.rotation ? ['rotate' as const] : []),
  ];
  if (marks.length === 0) return null;
  return (
    <span className="media-edits" title={describeEdits(edits).join(', ')}>
      {marks.map(mark => (
        <Icon key={mark} name={mark} />
      ))}
    </span>
  );
}

function VideoThumbnail({ item }: { item: MediaItem }) {
  const [failed, setFailed] = useState<'poster' | 'video'>();
  if (failed === 'video') return <Icon name="image" />;
  return item.previewUrl && !failed ? (
    <img src={item.previewUrl} alt="" loading="lazy" onError={() => setFailed('poster')} />
  ) : (
    <video
      src={item.url}
      crossOrigin="anonymous"
      muted
      playsInline
      preload="metadata"
      onError={() => setFailed('video')}
    />
  );
}

function Thumbnail({
  item,
  runtime,
  onPreviewError,
}: Pick<GridItemProps, 'item' | 'runtime' | 'onPreviewError'>) {
  if (runtime.preview === 'failed') return <Icon name="image" />;
  if (item.type === 'video') return <VideoThumbnail key={item.url} item={item} />;
  return (
    <img
      src={item.previewUrl ?? item.url}
      alt=""
      loading="lazy"
      decoding="async"
      onError={onPreviewError}
    />
  );
}

export function GridItem({
  item,
  runtime,
  edits,
  order,
  current,
  disabled,
  attemptEntry,
  onOpen,
  onToggle,
  onPreviewError,
}: GridItemProps) {
  const number = itemNumber(item);
  const duration = runtime.frame.durationSeconds;
  return (
    <div className={`media-item${current ? ' current' : ''}`}>
      <button
        type="button"
        className="media-open"
        aria-label={[`Open item ${number}`, ...describeEdits(edits)].join(', ')}
        aria-current={current ? 'true' : undefined}
        data-instant={item.sharedAt !== undefined}
        style={{ '--turn': `${item.rotation ?? 0}deg` }}
        onClick={event => onOpen(event.currentTarget)}
      >
        <Thumbnail item={item} runtime={runtime} onPreviewError={onPreviewError} />
        {item.type === 'video' && (
          <span className="media-duration">
            {duration === undefined ? <Icon name="play" /> : formatFrameTimestamp(duration)}
          </span>
        )}
        <EditMarks edits={edits} />
      </button>
      {(item.sharedAt ?? item.expiresAt) && (
        <span className="media-note">
          <SharedBy {...item} />
          <StoryExpiry expiresAt={item.expiresAt} />
        </span>
      )}
      {attemptEntry && <OutcomeBadge entry={attemptEntry} number={number} />}
      <input
        className="item-checkbox"
        type="checkbox"
        aria-label={`Select item ${number}`}
        data-order={order}
        checked={item.selected}
        onChange={onToggle}
        disabled={disabled}
        aria-describedby={
          attemptEntry?.outcome.status === 'failed' ? `download-result-${item.index}` : undefined
        }
      />
    </div>
  );
}
