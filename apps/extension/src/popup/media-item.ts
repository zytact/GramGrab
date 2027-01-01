import type { MediaItem as ResolvedMediaItem } from '@gramgrab/protocol';
import type { OperationFailure } from '../errors/contracts';
import type { Crop } from '../crop/contracts';
import type { Rotation } from '../rotation/contracts';
import { formatFrameTimestamp } from '../frame-export/timestamp';

/**
 * A resolved media item plus the display index, selection and Export modifiers the popup owns.
 * `itemIndex` is absent for a WhatsApp capture, which comes from no indexed source, and for
 * workspace snapshots written before item indexes existed.
 */
export type MediaItem = Omit<ResolvedMediaItem, 'itemIndex'> & {
  index: number;
  itemIndex?: number;
  selected: boolean;
  rotation?: Rotation;
  crop?: Crop;
};

export const itemNumber = ({ index }: Pick<MediaItem, 'index'>) =>
  String(index + 1).padStart(2, '0');

export type FrameRuntime = {
  status: 'idle' | 'loading' | 'ready' | 'failed' | 'exporting';
  durationSeconds?: number;
  error?: string;
  warning?: string;
};

/** Preview state of one item: `failed` means no preview URL can be shown for it. */
type PreviewRuntime = 'idle' | 'loading' | 'failed';

/** Everything transient about one media item, so frame, preview and size cannot drift apart. */
export type ItemRuntime = {
  frame: FrameRuntime;
  preview: PreviewRuntime;
  previewFailure?: OperationFailure;
  intrinsic?: { width: number; height: number };
};

export type ItemRuntimes = Record<number, ItemRuntime>;

export type VideoElements = Record<number, HTMLVideoElement | null>;

const IDLE_ITEM_RUNTIME: ItemRuntime = { frame: { status: 'idle' }, preview: 'idle' };

export function itemRuntimeAt(runtimes: ItemRuntimes, index: number): ItemRuntime {
  return runtimes[index] ?? IDLE_ITEM_RUNTIME;
}

/** The single write path for item runtime: one update keeps every facet of an item coherent. */
export function updateItemRuntime(
  runtimes: ItemRuntimes,
  index: number,
  update: (current: ItemRuntime) => ItemRuntime
): ItemRuntimes {
  const current = itemRuntimeAt(runtimes, index);
  const next = update(current);
  return next === current ? runtimes : { ...runtimes, [index]: next };
}

export type ItemEdits = {
  rotation?: Rotation;
  cropped: boolean;
  frameSecond?: number;
  silent: boolean;
};

export function describeEdits({ rotation, cropped, frameSecond, silent }: ItemEdits): string[] {
  return [
    ...(frameSecond === undefined ? [] : [`Frame at ${formatFrameTimestamp(frameSecond)}`]),
    ...(silent ? ['No audio'] : []),
    ...(cropped ? ['Cropped'] : []),
    ...(rotation ? [`Rotated ${rotation}°`] : []),
  ];
}

function settledFrame({ status, durationSeconds, error }: FrameRuntime): FrameRuntime {
  if (durationSeconds) return { status: 'ready', durationSeconds };
  if (status === 'idle') return { status };
  return { status: 'failed', error: error ?? 'Loading the video stopped.' };
}

export const settledRuntimes = (runtimes: ItemRuntimes): ItemRuntimes =>
  Object.fromEntries(
    Object.entries(runtimes).map(([index, { frame, intrinsic }]) => [
      index,
      { frame: settledFrame(frame), preview: 'idle', ...(intrinsic ? { intrinsic } : {}) },
    ])
  );

export function withFrame(runtime: ItemRuntime, frame: FrameRuntime): ItemRuntime {
  return { ...runtime, frame };
}
