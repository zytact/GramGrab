import './media-editor.css';
import { useMemo, useState, type ReactNode } from 'react';
import type { AttemptEntry, DownloadAttempt } from '../download/attempt';
import type { FrameExportSetting } from '../frame-export/timestamp';
import type { Crop } from '../crop/contracts';
import { Icon } from '../ui/icon';
import { morphIntoStage } from '../ui/morph';
import { GridItem } from './media-grid';
import { itemRuntimeAt, type ItemEdits, type ItemRuntimes, type MediaItem } from './media-item';
import { MediaStage } from './media-stage';

export type MediaListModel = {
  mediaItems: MediaItem[];
  itemRuntimes: ItemRuntimes;
  allSelected: boolean;
  frameExportSettings: Record<number, FrameExportSetting>;
  removeAudioIndexes: ReadonlySet<number>;
  attempt: DownloadAttempt | undefined;
  emptyMessage?: string;
  cropIndex?: number;
};

export type MediaListActions = {
  onPreviewError: (item: MediaItem) => void;
  onToggle: (index: number) => void;
  onRotate: (index: number) => void;
  onCrop: (index: number) => void;
  onChangeCrop: (index: number, crop: Crop | undefined) => void;
  onToggleAll: () => void;
  onToggleExportFrame: (index: number) => void;
  onToggleRemoveAudio: (index: number) => void;
  onChangeFrameTimestamp: (index: number, timestampSeconds: number) => void;
  onRetryFrame: (index: number) => void;
  onVideoRef: (index: number, el: HTMLVideoElement | null) => void;
  onVideoMetadata: (index: number, durationSeconds: number) => void;
  onIntrinsicDimensions: (item: MediaItem, width: number, height: number) => void;
};

type MediaListLayout = 'compact' | 'wide' | 'solo';

function entriesByItem(attempt: DownloadAttempt | undefined) {
  const entries = new Map<number, AttemptEntry>();
  for (const entry of attempt?.entries ?? [])
    if (!entries.has(entry.operation.displayIndex))
      entries.set(entry.operation.displayIndex, entry);
  return entries;
}

function editsOf(model: MediaListModel, { index, rotation, crop }: MediaItem): ItemEdits {
  const frame = model.frameExportSettings[index];
  return {
    rotation,
    cropped: crop !== undefined,
    frameSecond: frame?.enabled ? frame.timestampSeconds : undefined,
    silent: model.removeAudioIndexes.has(index),
  };
}

function useOpenItem(
  { mediaItems, cropIndex }: Pick<MediaListModel, 'mediaItems' | 'cropIndex'>,
  layout: MediaListLayout
) {
  const [opened, setOpened] = useState<number>();
  const at = (index: number | undefined) => mediaItems.find(item => item.index === index);
  const alwaysOpen = layout !== 'compact' || mediaItems.length === 1;
  const item = at(cropIndex) ?? at(opened) ?? (alwaysOpen ? mediaItems[0] : undefined);
  return { item, alwaysOpen, setOpened };
}

export function MediaListSection({
  model,
  actions,
  layout,
  disabled,
  allowSilent = true,
  onLeave,
  headerAction,
}: {
  model: MediaListModel;
  actions: MediaListActions;
  layout: MediaListLayout;
  disabled: boolean;
  allowSilent?: boolean;
  onLeave?: () => void;
  headerAction?: ReactNode;
}) {
  const { mediaItems, itemRuntimes, allSelected, attempt, emptyMessage, cropIndex } = model;
  const { item: openItem, alwaysOpen, setOpened } = useOpenItem(model, layout);
  const attemptEntries = useMemo(() => entriesByItem(attempt), [attempt]);
  const selected = mediaItems.filter(item => item.selected).map(item => item.index);

  if (mediaItems.length === 0)
    return (
      <p className="media-empty" aria-live="polite">
        {emptyMessage}
      </p>
    );

  const crop = (index: number) => {
    setOpened(index);
    actions.onCrop(index);
  };
  const open = (item: MediaItem, source: HTMLElement) =>
    morphIntoStage(openItem ? undefined : source, () => {
      if (cropIndex !== undefined) actions.onCrop(cropIndex);
      setOpened(item.index);
    });

  const showGrid = () =>
    morphIntoStage(undefined, () => {
      if (cropIndex !== undefined) actions.onCrop(cropIndex);
      setOpened(undefined);
    });
  const back =
    openItem && !alwaysOpen
      ? { label: 'Show all items', run: showGrid }
      : onLeave && { label: 'Back to home', run: onLeave };

  return (
    <div
      className={`media-section ${layout}${openItem ? ' staged' : ''}${mediaItems.length === 1 ? ' single' : ''}`}
    >
      {layout !== 'solo' && (
        <div className="media-header">
          {back && (
            <button
              type="button"
              className="icon-button"
              aria-label={back.label}
              title={back.label}
              onClick={back.run}
              disabled={disabled}
            >
              <Icon name="back" />
            </button>
          )}
          <span className="media-count-label" role="status" aria-live="polite">
            {mediaItems.length} item{mediaItems.length === 1 ? '' : 's'} found
          </span>
          <label className="select-all-label">
            <input
              className="round-checkbox"
              type="checkbox"
              checked={allSelected}
              onChange={actions.onToggleAll}
              disabled={disabled}
            />
            Select all
          </label>
          {headerAction}
        </div>
      )}
      {mediaItems.length > 1 && (
        <div className="media-grid">
          {mediaItems.map(item => (
            <GridItem
              key={item.index}
              item={item}
              runtime={itemRuntimeAt(itemRuntimes, item.index)}
              edits={editsOf(model, item)}
              order={item.selected ? selected.indexOf(item.index) + 1 : undefined}
              current={item === openItem}
              disabled={disabled}
              attemptEntry={attemptEntries.get(item.index)}
              onOpen={source => open(item, source)}
              onToggle={() => actions.onToggle(item.index)}
              onPreviewError={() => actions.onPreviewError(item)}
            />
          ))}
        </div>
      )}
      {openItem && (
        <MediaStage
          key={openItem.index}
          item={openItem}
          runtime={itemRuntimeAt(itemRuntimes, openItem.index)}
          frameSetting={model.frameExportSettings[openItem.index]}
          removeAudio={allowSilent && model.removeAudioIndexes.has(openItem.index)}
          allowSilent={allowSilent}
          cropping={cropIndex === openItem.index}
          disabled={disabled}
          attemptEntry={attemptEntries.get(openItem.index)}
          actions={{ ...actions, onCrop: crop }}
        />
      )}
    </div>
  );
}
