import { useEffect, useRef, useState } from 'react';
import {
  DirectExport,
  FrameExport,
  SilentExport,
  type DiscoverySummary,
  type ExportSettings,
  type InstagramLogin,
} from '@gramgrab/protocol';
import { sendMessage } from '../messaging/send.ts';
import type { MessageResponse } from '../messaging/contracts.ts';
import { FAILURE_PRESENTATION } from '../errors/presentation.ts';
import { MediaListSection } from '../popup/media-list.tsx';
import {
  itemRuntimeAt,
  settledRuntimes,
  updateItemRuntime,
  type MediaItem,
  type ItemRuntimes,
  type VideoElements,
} from '../popup/media-item.ts';
import { loadLocalVideo } from '../popup/video-metadata.ts';
import { useFrameSeekEffect } from '../popup/use-frame-seek.ts';
import {
  DEFAULT_FRAME_SECOND,
  withClampedFrameSecond,
  type FrameExportSetting,
} from '../frame-export/timestamp.ts';
import { useMediaEdits } from '../popup/use-media-edits.ts';
import { concurrencyLimit, halts, type Preview } from './preview-requests.ts';

const PARALLEL_PREVIEWS = 3;

type InboxItem = MediaItem & { entryId: string; watchId: string; child: number };

function refusesOwner(failure: MessageResponse<'WATCH_INBOX_PREVIEW'>['failure']) {
  return (
    failure?._tag === 'CommandFailure' &&
    (failure.failure.code === 'IG_NOT_AUTHENTICATED' || failure.failure.code === 'WATCH_NOT_FOUND')
  );
}

function previewResult(
  entry: DiscoverySummary,
  response: MessageResponse<'WATCH_INBOX_PREVIEW'>,
  offset: number
) {
  const failure = response.failure;
  const notices = failure
    ? [
        failure._tag === 'CommandFailure'
          ? FAILURE_PRESENTATION[failure.failure.code].title
          : failure.message,
      ]
    : [];
  notices.push(
    ...(response.unavailable ?? []).map(
      gone => `Item ${gone.child + 1}: ${FAILURE_PRESENTATION[gone.code].title}`
    )
  );
  const items = (response.media ?? []).map((item, index) => ({
    ...item,
    index: offset + index,
    selected: true,
    entryId: entry.entryId,
    watchId: entry.watchId,
    child: item.itemIndex,
  }));
  return { items, notices };
}

/**
 * One preview generation's requests: the shared limit, the refusal that stops further sends, and
 * a token per requested entry, so a reply for an entry deselected since is dropped.
 */
type PreviewLoader = {
  readonly limit: ReturnType<typeof concurrencyLimit>;
  refusal?: Preview;
  readonly requested: Map<string, object>;
  nextIndex: number;
};

/**
 * Sends each entry's preview request through the loader's limit while its token is current, so a
 * deselected entry or a closed editor sends nothing more. Once one is refused for a rate limit or
 * sign-out, unsent ones take that refusal instead. `undefined` marks a request that threw or was
 * skipped.
 */
function requestPreviews(
  entries: readonly DiscoverySummary[],
  tokens: readonly object[],
  loginOf: (watchId: string) => InstagramLogin,
  loader: PreviewLoader,
  onSettled: () => void
) {
  return Promise.all(
    entries.map((entry, index) => {
      const current = () => loader.requested.get(entry.entryId) === tokens[index];
      return loader
        .limit(async () => {
          if (loader.refusal) return loader.refusal;
          if (!current()) return undefined;
          const response = await sendMessage({
            type: 'WATCH_INBOX_PREVIEW',
            entryId: entry.entryId,
            login: loginOf(entry.watchId),
          });
          if (halts(response) && current()) loader.refusal = response;
          return response;
        })
        .catch(() => undefined)
        .finally(onSettled);
    })
  );
}

/** Previews loaded so far while loads run, across overlapping batches. */
type Progress = { readonly done: number; readonly total: number };
const expectMore = (progress: Progress | undefined, more: number): Progress => ({
  done: progress?.done ?? 0,
  total: (progress?.total ?? 0) + more,
});
const advance = (progress: Progress | undefined) =>
  progress && { ...progress, done: progress.done + 1 };
const settle = (progress: Progress | undefined) =>
  progress && progress.done < progress.total ? progress : undefined;

/** Preview items from `offset` on, plus each entry's notices, in entry order. */
function collectPreviews(
  loaded: readonly { entry: DiscoverySummary; response: Preview | undefined }[],
  offset: number
) {
  const found: InboxItem[] = [];
  const reasons = new Map<string, readonly string[]>();
  for (const { entry, response } of loaded) {
    if (!response) {
      reasons.set(entry.entryId, [FAILURE_PRESENTATION.SOURCE_UNEXPECTED_FAILURE.title]);
      continue;
    }
    const result = previewResult(entry, response, offset + found.length);
    found.push(...result.items);
    reasons.set(entry.entryId, result.notices);
  }
  return { found, reasons };
}

async function loadVideoWhile(wanted: () => boolean, url: string) {
  const video = await loadLocalVideo(url);
  if (wanted()) return video;
  if ('objectUrl' in video) URL.revokeObjectURL(video.objectUrl);
  return undefined;
}

function useInboxItems() {
  const [items, setItems] = useState<InboxItem[]>([]);
  const displayed = useRef<ReadonlySet<string>>(new Set());
  useEffect(() => {
    const next = new Set(items.map(item => item.url).filter(url => url.startsWith('blob:')));
    for (const url of displayed.current) if (!next.has(url)) URL.revokeObjectURL(url);
    displayed.current = next;
  }, [items]);
  useEffect(
    () => () => {
      for (const url of displayed.current) URL.revokeObjectURL(url);
    },
    []
  );
  return [items, setItems] as const;
}

/** Previews selected inbox entries, each fetched as the login `loginOf` names for its Watch. */
export function useInboxMedia(
  loginOf: (watchId: string) => InstagramLogin,
  onOwnerRefused: () => void = () => {}
) {
  const [items, setItems] = useInboxItems();
  const [runtimes, setRuntimes] = useState<ItemRuntimes>({});
  const [frames, setFrames] = useState<Record<number, FrameExportSetting>>({});
  const [silent, setSilent] = useState<ReadonlySet<number>>(new Set());
  const [cropIndex, setCropIndex] = useState<number>();
  const edits = useMediaEdits(setItems);
  const [progress, setProgress] = useState<Progress>();
  const [notices, setNotices] = useState<ReadonlyMap<string, readonly string[]>>(new Map());
  const generation = useRef(0);
  const editorVisit = useRef(0);
  const trackVisit = () => {
    const started = [generation.current, editorVisit.current];
    return () => started[0] === generation.current && started[1] === editorVisit.current;
  };
  const loaderRef = useRef<PreviewLoader>({
    limit: concurrencyLimit(PARALLEL_PREVIEWS),
    requested: new Map(),
    nextIndex: 0,
  });
  const videos = useRef<VideoElements>({});
  useEffect(
    () => () => {
      generation.current++;
    },
    []
  );
  useFrameSeekEffect(frames, runtimes, videos);

  const clearPreview = () => {
    generation.current++;
    setItems([]);
    setRuntimes({});
    setFrames({});
    setSilent(new Set());
    setCropIndex(undefined);
    videos.current = {};
    const loader = loaderRef.current;
    loader.requested.clear();
    loader.refusal = undefined;
    loader.nextIndex = 0;
    setProgress(undefined);
  };
  const clear = () => {
    clearPreview();
    setNotices(new Map());
  };
  const keepOnly = (kept: ReadonlySet<string>) => {
    const { requested } = loaderRef.current;
    for (const id of requested.keys()) if (!kept.has(id)) requested.delete(id);
    setItems(previous => previous.filter(item => kept.has(item.entryId)));
    setNotices(previous => new Map([...previous].filter(([id]) => kept.has(id))));
  };
  const suspend = () => {
    editorVisit.current++;
    setProgress(undefined);
    keepOnly(new Set(items.map(item => item.entryId)));
    loaderRef.current.refusal = undefined;
    setRuntimes(settledRuntimes);
    setCropIndex(undefined);
  };
  /**
   * Shows previews for exactly `entries`. Loaded ones keep their edits; the rest load a few at a
   * time, and once one is refused for a rate limit or sign-out the others are not sent.
   */
  const sync = async (entries: readonly DiscoverySummary[]) => {
    const current = generation.current;
    const sameVisit = trackVisit();
    const loader = loaderRef.current;
    keepOnly(new Set(entries.map(entry => entry.entryId)));
    const missing = entries.filter(entry => !loader.requested.has(entry.entryId));
    if (missing.length === 0) return;
    const tokens = missing.map(entry => {
      const token = {};
      loader.requested.set(entry.entryId, token);
      return token;
    });
    setProgress(previous => expectMore(previous, missing.length));
    const responses = await requestPreviews(missing, tokens, loginOf, loader, () => {
      if (sameVisit()) setProgress(advance);
    });
    if (current !== generation.current) return;
    if (responses.some(response => refusesOwner(response?.failure))) {
      clear();
      onOwnerRefused();
      return;
    }
    const kept = missing.flatMap((entry, index) =>
      loader.requested.get(entry.entryId) === tokens[index]
        ? [{ entry, response: responses[index] }]
        : []
    );
    const { found, reasons } = collectPreviews(kept, loader.nextIndex);
    loader.nextIndex += found.length;
    setItems(previous => [...previous, ...found]);
    setNotices(previous => new Map([...previous, ...reasons]));
    if (sameVisit()) setProgress(settle);
  };
  const patchRuntime = (index: number, update: Parameters<typeof updateItemRuntime>[2]) =>
    setRuntimes(previous => updateItemRuntime(previous, index, update));
  const duration = (index: number, seconds: number) => {
    if (!Number.isFinite(seconds) || seconds <= 0) return;
    patchRuntime(index, runtime => ({
      ...runtime,
      frame: { status: 'ready', durationSeconds: seconds },
    }));
    setFrames(previous => withClampedFrameSecond(previous, index, seconds));
  };
  const stillRequested = (entryId: string) => {
    const sameVisit = trackVisit();
    const { requested } = loaderRef.current;
    const token = requested.get(entryId);
    return () => sameVisit() && requested.get(entryId) === token;
  };
  const metadata = async (index: number) => {
    const item = items.find(item => item.index === index);
    const { frame } = itemRuntimeAt(runtimes, index);
    if (!item || frame.status === 'loading') return;
    const seconds = videos.current[index]?.duration ?? frame.durationSeconds;
    if (seconds && Number.isFinite(seconds)) {
      duration(index, seconds);
      return;
    }
    patchRuntime(index, runtime => ({ ...runtime, frame: { status: 'loading' } }));
    const result = await loadVideoWhile(stillRequested(item.entryId), item.url);
    if (!result) return;
    if ('error' in result)
      patchRuntime(index, runtime => ({
        ...runtime,
        frame: { status: 'failed', error: result.error },
      }));
    else {
      setItems(previous =>
        previous.map(item => (item.index === index ? { ...item, url: result.objectUrl } : item))
      );
      duration(index, result.durationSeconds);
      patchRuntime(index, runtime => ({ ...runtime, preview: 'idle', previewFailure: undefined }));
    }
  };
  const toggleFrame = (index: number) => {
    const setting = frames[index];
    const enabled = !setting?.enabled;
    setFrames(previous => ({
      ...previous,
      [index]: {
        enabled,
        timestampSeconds: setting?.timestampSeconds ?? DEFAULT_FRAME_SECOND,
      },
    }));
    if (enabled) {
      setSilent(previous => new Set([...previous].filter(item => item !== index)));
      void metadata(index);
    }
  };
  const toggleSilent = (index: number) => {
    setSilent(previous => {
      const next = new Set(previous);
      if (!next.delete(index)) next.add(index);
      return next;
    });
    setFrames(previous =>
      previous[index] ? { ...previous, [index]: { ...previous[index], enabled: false } } : previous
    );
  };
  const previewError = async (item: MediaItem) => {
    if (itemRuntimeAt(runtimes, item.index).preview !== 'idle') return;
    const sameVisit = trackVisit();
    if (item.type === 'video' || item.previewUrl?.startsWith('data:')) {
      patchRuntime(item.index, runtime => ({ ...runtime, preview: 'failed' }));
      return;
    }
    patchRuntime(item.index, runtime => ({ ...runtime, preview: 'loading' }));
    try {
      const response = await sendMessage({ type: 'GET_PREVIEW_URL', url: item.url });
      if (!sameVisit()) return;
      if (response.previewUrl)
        setItems(previous =>
          previous.map(existing =>
            existing.index === item.index
              ? { ...existing, previewUrl: response.previewUrl }
              : existing
          )
        );
      patchRuntime(item.index, runtime => ({
        ...runtime,
        preview: response.previewUrl ? 'idle' : 'failed',
        ...(response.failure ? { previewFailure: response.failure } : {}),
      }));
    } catch {
      if (sameVisit()) patchRuntime(item.index, runtime => ({ ...runtime, preview: 'failed' }));
    }
  };
  const settings = (item: InboxItem): ExportSettings => {
    const frame = item.type === 'video' ? frames[item.index] : undefined;
    return {
      mode: frame?.enabled
        ? FrameExport.make({ timestampSeconds: frame.timestampSeconds })
        : silent.has(item.index)
          ? SilentExport.make({ reencode: item.crop ? 'allow' : 'forbid' })
          : DirectExport.make(),
      ...(item.rotation ? { rotation: item.rotation } : {}),
      ...(item.crop ? { crop: item.crop } : {}),
    };
  };
  const chosen = items.filter(item => item.selected);
  const selections = chosen.map(item => ({
    entryId: item.entryId,
    watchId: item.watchId,
    child: item.child,
    settings: settings(item),
  }));
  return {
    items,
    runtimes,
    frames,
    silent,
    loading: progress !== undefined,
    progress,
    notices: [...notices.values()].flat(),
    selections,
    editedEntries: new Set(
      items
        .filter(
          item =>
            !item.selected ||
            item.rotation ||
            item.crop ||
            frames[item.index]?.enabled ||
            silent.has(item.index)
        )
        .map(item => item.entryId)
    ),
    /** A selected video export is cropped, which re-encodes it, so it needs consent first. */
    cropsVideo: chosen.some(
      item => item.type === 'video' && item.crop && !frames[item.index]?.enabled
    ),
    cropIndex,
    canDownload:
      selections.length > 0 &&
      items.every(
        item =>
          !item.selected ||
          !frames[item.index]?.enabled ||
          itemRuntimeAt(runtimes, item.index).frame.status === 'ready'
      ),
    clear,
    clearPreview,
    keepOnly,
    suspend,
    sync,
    actions: {
      onToggle: (index: number) =>
        setItems(previous =>
          previous.map(item =>
            item.index === index ? { ...item, selected: !item.selected } : item
          )
        ),
      onToggleAll: () =>
        setItems(previous =>
          previous.map(item => ({ ...item, selected: !previous.every(item => item.selected) }))
        ),
      ...edits,
      onCrop: (index: number) => setCropIndex(current => (current === index ? undefined : index)),
      onToggleExportFrame: toggleFrame,
      onToggleRemoveAudio: toggleSilent,
      onChangeFrameTimestamp: (index: number, timestampSeconds: number) =>
        setFrames(previous => ({ ...previous, [index]: { enabled: true, timestampSeconds } })),
      onRetryFrame: (index: number) => {
        void metadata(index);
      },
      onPreviewError: (item: MediaItem) => {
        void previewError(item);
      },
      onVideoRef: (index: number, video: HTMLVideoElement | null) => {
        videos.current[index] = video;
      },
      onVideoMetadata: duration,
      onIntrinsicDimensions: (item: MediaItem, width: number, height: number) =>
        patchRuntime(item.index, runtime => ({ ...runtime, intrinsic: { width, height } })),
    },
  };
}

export function InboxMediaPreview({
  value,
  disabled,
}: {
  value: ReturnType<typeof useInboxMedia>;
  disabled: boolean;
}) {
  return (
    <div className="inbox-media">
      {value.notices.map((notice, index) => (
        <p key={index} className="opt-meta opt-error" role="status">
          {notice}
        </p>
      ))}
      <MediaListSection
        layout="compact"
        disabled={disabled}
        model={{
          mediaItems: value.items,
          itemRuntimes: value.runtimes,
          allSelected: value.items.length > 0 && value.items.every(item => item.selected),
          frameExportSettings: value.frames,
          removeAudioIndexes: value.silent,
          attempt: undefined,
          cropIndex: value.cropIndex,
          emptyMessage: value.progress
            ? `Loading ${value.progress.done} of ${value.progress.total}`
            : 'Nothing to preview.',
        }}
        actions={value.actions}
      />
    </div>
  );
}
