import { useEffect, useRef, useState } from 'react';
import type { AttemptEntry } from '../download/attempt';
import { presentationForFailure, WARNING_PRESENTATION } from '../errors/presentation';
import type { FrameExportSetting } from '../frame-export/timestamp';
import { resolveMediaRatio } from '../workspace/media-ratio';
import { swapsAxes } from '../rotation/contracts';
import { FULL_FRAME, type Crop } from '../crop/contracts';
import { relativeTime } from '../lib/relative-time';
import { useNow } from '../lib/use-now';
import { Icon, type IconName } from '../ui/icon';
import { CropOverlay, CropToolbar } from './crop-selector';
import { FrameScrubber } from './frame-scrubber';
import { itemNumber, type ItemRuntime, type MediaItem } from './media-item';
import type { MediaListActions } from './media-list';
import { StoryExpiry } from './story-expiry';

type MediaStageProps = {
  item: MediaItem;
  runtime: ItemRuntime;
  frameSetting: FrameExportSetting | undefined;
  removeAudio: boolean;
  allowSilent: boolean;
  cropping: boolean;
  disabled: boolean;
  attemptEntry: AttemptEntry | undefined;
  actions: MediaListActions;
};

type ToolProps = Pick<MediaStageProps, 'item' | 'disabled' | 'actions'>;

const percent = (fraction: number) => `${fraction * 100}%`;

function decodedRatio({ width, height, rotation }: MediaItem, { intrinsic }: ItemRuntime): number {
  const ratio = resolveMediaRatio(intrinsic?.width, intrinsic?.height, width, height);
  return swapsAxes(rotation) ? 1 / ratio : ratio;
}

const placementOf = (shown: Crop) => ({
  left: percent(-shown.x / shown.width),
  top: percent(-shown.y / shown.height),
  width: percent(1 / shown.width),
  height: percent(1 / shown.height),
});

function useAspectLock(rotation: MediaItem['rotation']) {
  const [lock, setLock] = useState<{ ratio: number; rotation: MediaItem['rotation'] }>();
  const aspect = lock && lock.rotation === rotation ? lock.ratio : undefined;
  const setAspect = (ratio: number | undefined) =>
    setLock(ratio === undefined ? undefined : { ratio, rotation });
  return [aspect, setAspect] as const;
}

function StageVideo({
  item,
  number,
  playable,
  actions,
}: {
  item: MediaItem;
  number: string;
  playable: boolean;
  actions: MediaListActions;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    if (!playable) videoRef.current?.pause();
  }, [playable]);
  return (
    <>
      <video
        className="media-preview"
        src={item.url}
        poster={item.previewUrl}
        crossOrigin="anonymous"
        muted
        loop
        playsInline
        preload="metadata"
        onError={() => actions.onPreviewError(item)}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        ref={element => {
          videoRef.current = element;
          actions.onVideoRef(item.index, element);
        }}
        onLoadedMetadata={event => {
          const { videoWidth, videoHeight, duration } = event.currentTarget;
          actions.onIntrinsicDimensions(item, videoWidth, videoHeight);
          actions.onVideoMetadata(item.index, duration);
        }}
      />
      {playable && (
        <button
          type="button"
          className="play-overlay"
          aria-label={`${playing ? 'Pause' : 'Play'} item ${number}`}
          onClick={() => (playing ? videoRef.current?.pause() : void videoRef.current?.play())}
        >
          {!playing && <Icon name="play" />}
        </button>
      )}
    </>
  );
}

function StageMedia({
  item,
  runtime,
  number,
  playable,
  actions,
}: Pick<MediaStageProps, 'item' | 'runtime' | 'actions'> & { number: string; playable: boolean }) {
  if (runtime.preview === 'failed') {
    const title = runtime.previewFailure
      ? presentationForFailure(runtime.previewFailure).title
      : 'No preview available';
    return (
      <div className="thumb-placeholder">
        <Icon name="image" />
        {title}
      </div>
    );
  }
  if (item.type === 'video')
    return <StageVideo item={item} number={number} playable={playable} actions={actions} />;
  return (
    <img
      className="media-preview"
      src={item.previewUrl ?? item.url}
      alt="Preview"
      decoding="async"
      onLoad={({ currentTarget }) =>
        actions.onIntrinsicDimensions(item, currentTarget.naturalWidth, currentTarget.naturalHeight)
      }
      onError={() => actions.onPreviewError(item)}
    />
  );
}

function ToolToggle({
  icon,
  title,
  checked,
  disabled,
  onChange,
  children,
}: {
  icon: IconName;
  title: string;
  checked: boolean;
  disabled: boolean;
  onChange: () => void;
  children: string;
}) {
  return (
    <label className={`tool${checked ? ' on' : ''}${disabled ? ' off' : ''}`} title={title}>
      <input type="checkbox" checked={checked} onChange={onChange} disabled={disabled} />
      <Icon name={icon} />
      {children}
    </label>
  );
}

function RotateTool({ item, disabled, actions }: ToolProps) {
  const turned = item.rotation ?? 0;
  return (
    <button
      type="button"
      className="tool"
      aria-pressed={turned > 0}
      aria-label={`Rotate item ${itemNumber(item)} clockwise, now ${turned} degrees`}
      title="Rotate 90° clockwise before download"
      onClick={() => actions.onRotate(item.index)}
      disabled={disabled}
    >
      <Icon name="rotate" />
      {turned ? `${turned}°` : 'Rotate'}
    </button>
  );
}

function CropTool({ item, disabled, actions }: ToolProps) {
  const cropped = item.crop !== undefined;
  return (
    <button
      type="button"
      className="tool"
      aria-pressed={cropped}
      aria-label={`Crop item ${itemNumber(item)}${cropped ? ', cropped' : ''}`}
      title="Crop before download"
      onClick={() => actions.onCrop(item.index)}
      disabled={disabled}
    >
      <Icon name="crop" />
      Crop
    </button>
  );
}

function VideoTools({
  item,
  frameSetting,
  removeAudio,
  allowSilent,
  disabled,
  actions,
}: ToolProps & Pick<MediaStageProps, 'frameSetting' | 'removeAudio' | 'allowSilent'>) {
  return (
    <>
      <ToolToggle
        icon="frame"
        title="Export a JPEG frame on download"
        checked={frameSetting?.enabled ?? false}
        disabled={disabled}
        onChange={() => actions.onToggleExportFrame(item.index)}
      >
        Frame
      </ToolToggle>
      {allowSilent && (
        <ToolToggle
          icon="mute"
          title="Download a silent MP4"
          checked={removeAudio}
          disabled={disabled}
          onChange={() => actions.onToggleRemoveAudio(item.index)}
        >
          Remove audio
        </ToolToggle>
      )}
    </>
  );
}

function attemptStatus({ outcome, operation }: AttemptEntry): string | undefined {
  if (outcome.status === 'pending') {
    if (outcome.phase) return `${outcome.phase} ${Math.round((outcome.progress ?? 0) * 100)}%`;
    return operation.mode === 'frame' ? 'Exporting…' : 'Starting…';
  }
  if (outcome.status !== 'started') return undefined;
  if (outcome.warning) return WARNING_PRESENTATION[outcome.warning.code];
  return operation.mode === 'frame' ? 'Frame exported' : 'Download started';
}

export function SharedBy({ creatorUsername, sharedAt }: MediaItem) {
  const now = useNow();
  return (
    <>
      {creatorUsername && <span>@{creatorUsername}</span>}
      {sharedAt && <time dateTime={sharedAt}>{relativeTime(Date.parse(sharedAt), now)}</time>}
    </>
  );
}

function DownloadedBefore({ history }: Pick<MediaItem, 'history'>) {
  if (!history?.downloaded) return null;
  const latest = history.latestDownloadedAt;
  return (
    <span title={latest === undefined ? undefined : new Date(latest).toLocaleString()}>
      Downloaded
    </span>
  );
}

function StageCaption({ item, attemptEntry }: Pick<MediaStageProps, 'item' | 'attemptEntry'>) {
  const status = attemptEntry && attemptStatus(attemptEntry);
  return (
    <div className="stage-caption">
      <strong>{item.type === 'video' ? 'Video' : 'Photo'}</strong>
      <SharedBy {...item} />
      <StoryExpiry expiresAt={item.expiresAt} />
      <DownloadedBefore history={item.history} />
      {status && <span className="stage-status">{status}</span>}
      <span className="item-filename">{item.filenameHint}</span>
    </div>
  );
}

export function MediaStage(props: MediaStageProps) {
  const { item, runtime, frameSetting, cropping, disabled, attemptEntry, actions } = props;
  const number = itemNumber(item);
  const [aspect, setAspect] = useAspectLock(item.rotation);
  const editing = cropping && !disabled;
  const frameRatio = decodedRatio(item, runtime);
  const shown = (!editing && item.crop) || FULL_FRAME;
  const changeCrop = (crop: Crop | undefined) => actions.onChangeCrop(item.index, crop);
  const scrubber = frameSetting?.enabled && (
    <FrameScrubber
      url={item.url}
      number={number}
      frame={runtime.frame}
      timestampSeconds={frameSetting.timestampSeconds}
      disabled={disabled}
      onChange={timestampSeconds => actions.onChangeFrameTimestamp(item.index, timestampSeconds)}
      onRetry={() => actions.onRetryFrame(item.index)}
    />
  );
  return (
    <section className="media-stage" aria-label={`Item ${number}`}>
      <div className="stage-view">
        <div
          className="stage-media"
          style={{ '--ratio': (frameRatio * shown.width) / shown.height }}
        >
          <div className="stage-window">
            <div
              className="stage-frame"
              data-sideways={swapsAxes(item.rotation)}
              style={{ ...placementOf(shown), '--turn': `${item.rotation ?? 0}deg` }}
            >
              <StageMedia
                item={item}
                runtime={runtime}
                number={number}
                playable={!editing && !frameSetting?.enabled}
                actions={actions}
              />
            </div>
          </div>
          {editing && (
            <CropOverlay
              crop={item.crop}
              frameRatio={frameRatio}
              aspect={aspect}
              label={`Crop area for item ${number}. Arrow keys move it; Shift with arrow keys resizes it.`}
              onChange={changeCrop}
            />
          )}
        </div>
      </div>
      {editing ? (
        <CropToolbar
          crop={item.crop}
          frameRatio={frameRatio}
          aspect={aspect}
          onAspect={setAspect}
          onChange={changeCrop}
          onDone={() => {
            setAspect(undefined);
            actions.onCrop(item.index);
          }}
        />
      ) : (
        <>
          <StageCaption item={item} attemptEntry={attemptEntry} />
          {scrubber}
          <div className="stage-tools">
            <RotateTool {...props} />
            <CropTool {...props} />
            {item.type === 'video' && <VideoTools {...props} />}
          </div>
        </>
      )}
    </section>
  );
}
