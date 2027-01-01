import { loadVideoDuration } from './popup/video-metadata';
import { useState, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import './styles.css';
import './popup/popup.css';
import { browser } from './lib/browser';
import {
  createOperationId,
  createRequestId,
  DownloadFailedResult,
  type DownloadOperation,
  type DownloadOperationResult,
} from './download/contracts';
import type { OperationFailure, RecoveryAction } from './errors/contracts';
import { normalizeFrameFailure } from './errors/normalize';
import { failureMessage, FAILURE_PRESENTATION } from './errors/presentation';
import { buildDiagnostics, buildWhatsAppDiagnostics } from './errors/diagnostics';
import { processesVideo, type AttemptOperation, type DownloadAttempt } from './download/attempt';
import { useDownloadAttempt } from './download/use-download-attempt';
import { ExportCandidate, planExportOperations } from './download/coordinator';
import {
  clampFrameSecond,
  DEFAULT_FRAME_SECOND,
  frameFilename,
  maximumFrameSecond,
  withClampedFrameSecond,
  type FrameExportSetting,
} from './frame-export/timestamp';
import { executeFrameExport } from './frame-export/executor';
import { executeModifiedExport } from './rotation/executor';
import { useMediaEdits } from './popup/use-media-edits';
import { canonicalizeInstagramUrl, isBusy as isWorkspaceBusy } from './workspace/contracts';
import { useMediaFetch } from './workspace/use-media-fetch';
import { useWorkspaceSurface, WORKSPACE_BUSY_MESSAGE } from './workspace/use-workspace-surface';
import { handOffToWorkspace } from './workspace/coordinator';
import { isPositiveFinitePair } from './workspace/media-ratio';
import { runSilentVideoBatch, type ReencodeCandidate } from './silent-video/batch';
import { silentProgressMessage } from './silent-video/progress';
import { isWhatsAppWebUrl } from './whatsapp/limits';
import type { HistoryEntry } from './history/contracts';
import { LoadingButtonLabel } from './popup/loading-button-label';
import {
  itemRuntimeAt,
  settledRuntimes,
  updateItemRuntime,
  withFrame,
  type ItemRuntime,
  type ItemRuntimes,
  type MediaItem,
  type VideoElements,
} from './popup/media-item';
import { AttemptSummary } from './popup/attempt-summary';
import { MediaListSection } from './popup/media-list';
import { useFrameSeekEffect } from './popup/use-frame-seek';
import { useWhatsAppCapture } from './popup/use-whatsapp-capture';
import { WhatsAppStatusPanel } from './popup/whatsapp-status-panel';
import { useLogins } from './popup/login-picker';
import type { InstagramLogin } from '@gramgrab/protocol';
import { sendMessage } from './messaging/send';
import type {
  MessageResponse,
  RedownloadFrame,
  RedownloadModified,
  RedownloadSilent,
} from './messaging/contracts';
import { Icon } from './ui/icon';
import { DiagnosticsDialog, ReencodeDialog, ReplaceWorkspaceDialog } from './popup/dialogs';
import { HistoryView } from './popup/history-view';
import { HomeScreen, ReturnToResults } from './popup/home-screen';
import { AppNavigation, type PopupScreen } from './popup/app-navigation';
import { SourceProblem } from './popup/source-problem';

type Status = 'idle' | 'fetching' | 'downloading' | 'done' | 'error';

/** Reassurance appended when a redownload fails: the stored history entry is left untouched. */
const HISTORY_KEPT = 'History was kept.';

type HistoryNotice = { tone: 'error' | 'success'; text: string };

const errorNotice = (text: string): HistoryNotice => ({ tone: 'error', text });
const successNotice = (text: string): HistoryNotice => ({ tone: 'success', text });

type RedownloadResponse = MessageResponse<'REDOWNLOAD_HISTORY_ENTRY'>;

async function restartVideoInWorkspace(
  video: RedownloadSilent & { removeAudio: boolean },
  login: InstagramLogin
): Promise<HistoryNotice | undefined> {
  const createdAt = Date.now();
  const item = {
    index: 0,
    itemIndex: video.itemIndex,
    ...(video.mediaId ? { mediaId: video.mediaId } : {}),
    type: 'video' as const,
    url: video.url,
    filenameHint: video.filenameHint,
    selected: true,
    ...(video.rotation ? { rotation: video.rotation } : {}),
    ...(video.crop ? { crop: video.crop } : {}),
  };
  const outcome = await handOffToWorkspace(
    {
      version: 4,
      acquisition: { kind: video.originKind },
      createdAt,
      expiresAt: createdAt + 60_000,
      url: video.sourceUrl,
      login,
      fetchedUrl: video.sourceUrl,
      status: 'done',
      message: 'History item restored.',
      mediaItems: [item],
      frameExportSettings: {},
      removeAudioIndexes: video.removeAudio ? [0] : [],
      autoStartDownload: true,
    },
    'Replace the current workspace session and start this batch?'
  );
  if (outcome === 'busy') return errorNotice(WORKSPACE_BUSY_MESSAGE);
  if (outcome === 'moved') return successNotice('Video download moved to the GramGrab workspace.');
  return undefined;
}

async function redownloadFrame(frame: RedownloadFrame): Promise<HistoryNotice> {
  const result = await executeFrameExport(
    {
      operationId: createOperationId(),
      requestId: createRequestId(),
      itemIndex: frame.itemIndex,
      ...(frame.mediaId ? { mediaId: frame.mediaId } : {}),
      url: frame.url,
      originalUrl: frame.url,
      filename: frameFilename(frame.filenameHint, frame.timestampSeconds),
      originalFilename: `${frame.filenameHint}.mp4`,
      mediaType: 'video',
      mode: 'frame',
      displayIndex: 0,
      frameTimestampSeconds: frame.timestampSeconds,
      ...(frame.rotation ? { rotation: frame.rotation } : {}),
      ...(frame.crop ? { crop: frame.crop } : {}),
    },
    frame.sourceUrl,
    { originKind: frame.originKind }
  );
  if (result.status !== 'started')
    return errorNotice('Frame export failed. Download the original video or try again.');
  return successNotice(
    result.warning ? 'Frame downloaded, but history could not be saved.' : 'Frame download started.'
  );
}

async function redownloadModifiedImage(modified: RedownloadModified): Promise<HistoryNotice> {
  const filename = `${modified.filenameHint}_${modified.itemIndex + 1}.jpg`;
  const result = await executeModifiedExport(
    {
      operationId: createOperationId(),
      requestId: createRequestId(),
      itemIndex: modified.itemIndex,
      ...(modified.mediaId ? { mediaId: modified.mediaId } : {}),
      url: modified.url,
      originalUrl: modified.url,
      filename,
      originalFilename: filename,
      mediaType: 'image',
      mode: 'direct',
      displayIndex: 0,
      ...(modified.rotation ? { rotation: modified.rotation } : {}),
      ...(modified.crop ? { crop: modified.crop } : {}),
    },
    modified.sourceUrl,
    modified.originKind
  );
  return result.status === 'failed'
    ? errorNotice(failureMessage(result.failure))
    : successNotice('Download started.');
}

async function startHistoryRedownload(
  response: RedownloadResponse,
  login: InstagramLogin
): Promise<HistoryNotice | undefined> {
  if (response.failure) return errorNotice(failureMessage(response.failure, HISTORY_KEPT));
  if ('silent' in response)
    return restartVideoInWorkspace({ ...response.silent, removeAudio: true }, login);
  if ('modified' in response)
    return response.modified.mediaType === 'video'
      ? restartVideoInWorkspace({ ...response.modified, removeAudio: false }, login)
      : redownloadModifiedImage(response.modified);
  if ('frame' in response) return redownloadFrame(response.frame);
  const failed = response.results.find(result => result.status === 'failed');
  return failed?.status === 'failed'
    ? errorNotice(failureMessage(failed.failure))
    : successNotice('Download started.');
}

function exportCandidate(
  item: MediaItem,
  frameExportSettings: Record<number, FrameExportSetting>,
  itemRuntimes: ItemRuntimes,
  removeAudioIndexes: ReadonlySet<number>
): ExportCandidate {
  const setting = frameExportSettings[item.index];
  const durationSeconds = itemRuntimes[item.index]?.frame.durationSeconds;
  return ExportCandidate.make({
    index: item.index,
    itemIndex: item.itemIndex,
    mediaId: item.mediaId,
    type: item.type === 'video' ? 'video' : 'image',
    url: item.url,
    filenameHint: item.filenameHint,
    selected: item.selected,
    frameEnabled: setting?.enabled ?? false,
    frameTimestampSeconds: setting?.timestampSeconds ?? 0,
    frameDurationSeconds: durationSeconds,
    removeAudio: removeAudioIndexes.has(item.index),
    rotation: item.rotation,
    crop: item.crop,
  });
}

function diagnosticsForAttempt(
  current: DownloadAttempt | undefined,
  diagnosticFailure: OperationFailure | undefined,
  sourceUrl: string
): string {
  return buildDiagnostics({
    extensionVersion: browser.runtime.getManifest().version ?? 'unknown',
    userAgent: navigator.userAgent,
    sourceUrl,
    attempt: current,
    ...(diagnosticFailure ? { batchFailure: diagnosticFailure } : {}),
  });
}

interface SetAsideResults {
  readonly url: string;
  readonly fetchedUrl: string;
  readonly acquisition: 'source' | 'instants';
  readonly login: InstagramLogin;
  readonly mediaItems: MediaItem[];
  readonly itemRuntimes: ItemRuntimes;
  readonly frameExportSettings: Record<number, FrameExportSetting>;
  readonly removeAudioIndexes: Set<number>;
}

// fallow-ignore-next-line complexity
export default function Popup() {
  const initialWorkspaceMode =
    new URLSearchParams(window.location.search).get('surface') === 'workspace';
  const [url, setUrl] = useState(() =>
    initialWorkspaceMode ? (new URLSearchParams(window.location.search).get('source') ?? '') : ''
  );
  const [fetchedUrl, setFetchedUrl] = useState('');
  const [acquisition, setAcquisition] = useState<'source' | 'instants'>('source');
  const [login, setLogin] = useState<InstagramLogin>('main');
  const logins = useLogins();
  const [status, setStatus] = useState<Status>('idle');
  const [message, setMessage] = useState('Awaiting URL.');
  const [mediaItems, setMediaItems] = useState<MediaItem[]>([]);
  const [frameExportSettings, setFrameExportSettings] = useState<
    Record<number, FrameExportSetting>
  >({});
  const [itemRuntimes, setItemRuntimes] = useState<ItemRuntimes>({});
  const [removeAudioIndexes, setRemoveAudioIndexes] = useState<Set<number>>(new Set());
  const [cropIndex, setCropIndex] = useState<number>();
  const [setAside, setSetAside] = useState<SetAsideResults>();
  const [autoDetected, setAutoDetected] = useState(false);
  const [screen, setScreen] = useState<PopupScreen>('home');
  const [whatsappActive, setWhatsappActive] = useState(false);
  const [historyEntries, setHistoryEntries] = useState<HistoryEntry[]>([]);
  const [historyBusy, setHistoryBusy] = useState<string | null>(null);
  const [historyNotice, setHistoryNotice] = useState<HistoryNotice>();
  const [removedHistory, setRemovedHistory] = useState<HistoryEntry>();
  const [sourceFailure, setSourceFailure] = useState<OperationFailure>();
  const [reencodeChoice, setReencodeChoice] = useState<{
    candidates: readonly ReencodeCandidate[];
    resolve: (approved: boolean) => void;
  }>();
  const [diagnosticsPreview, setDiagnosticsPreview] = useState<{
    json: string;
    trigger: HTMLButtonElement;
  }>();
  const videosRef = useRef<VideoElements>({});
  const mainRef = useRef<HTMLElement>(null);
  const resultsGeneration = useRef(0);
  const [resultsKey, setResultsKey] = useState(0);
  const clearAttemptRef = useRef<() => void>(() => {});

  const requestReencodeApproval = useCallback(
    (candidates: readonly ReencodeCandidate[]) =>
      new Promise<ReadonlySet<string>>(resolve =>
        setReencodeChoice({
          candidates,
          resolve: approved =>
            resolve(
              approved
                ? new Set(candidates.map(candidate => candidate.operation.operationId))
                : new Set()
            ),
        })
      ),
    []
  );

  const whatsapp = useWhatsAppCapture({
    eligible: whatsappActive,
    videosRef,
    approveReencode: requestReencodeApproval,
  });

  useEffect(() => {
    let cancelled = false;
    void browser.tabs
      .query({ active: true, currentWindow: true })
      .then(tabs => {
        if (cancelled) return;
        const tab = tabs.length === 1 ? tabs[0] : undefined;
        const isEligible = tab?.id !== undefined && isWhatsAppWebUrl(tab.url);
        setWhatsappActive(isEligible);
        if (isEligible && !initialWorkspaceMode) setScreen('whatsapp');
      })
      .catch(() => {
        if (!cancelled) setWhatsappActive(false);
      });
    return () => {
      cancelled = true;
    };
  }, [initialWorkspaceMode]);

  const patchRuntime = useCallback(
    (index: number, update: (current: ItemRuntime) => ItemRuntime) =>
      setItemRuntimes(previous => updateItemRuntime(previous, index, update)),
    []
  );

  const trackResults = useCallback(() => {
    const generation = resultsGeneration.current;
    return () => generation === resultsGeneration.current;
  }, []);

  const replaceMediaItems = useCallback<typeof setMediaItems>(action => {
    resultsGeneration.current++;
    setResultsKey(current => current + 1);
    setItemRuntimes({});
    setFrameExportSettings({});
    setRemoveAudioIndexes(new Set());
    setCropIndex(undefined);
    setMediaItems(action);
  }, []);

  const handleFetch = useMediaFetch({
    url,
    acquisition,
    login,
    setFetchedUrl,
    setMediaItems: replaceMediaItems,
    setStatus,
    setMessage,
    onSuccess: () => {
      setSourceFailure(undefined);
      clearAttemptRef.current();
    },
    onFailure: setSourceFailure,
  });
  const handleFetchRef = useRef(handleFetch);

  useEffect(() => {
    handleFetchRef.current = handleFetch;
  }, [handleFetch]);

  const handleIntrinsicDimensions = useCallback(
    (item: MediaItem, width: number, height: number) => {
      if (isPositiveFinitePair(item.width, item.height) || !isPositiveFinitePair(width, height))
        return;
      patchRuntime(item.index, current =>
        current.intrinsic?.width === width && current.intrinsic.height === height
          ? current
          : { ...current, intrinsic: { width, height } }
      );
    },
    [patchRuntime]
  );

  const toggleItem = useCallback((index: number) => {
    setMediaItems(prev =>
      prev.map(item => (item.index === index ? { ...item, selected: !item.selected } : item))
    );
  }, []);

  const { onRotate: rotateItem, onChangeCrop: changeCrop } = useMediaEdits(setMediaItems);

  const toggleCrop = useCallback(
    (index: number) => setCropIndex(current => (current === index ? undefined : index)),
    []
  );

  const setFrameDuration = useCallback(
    (index: number, durationSeconds: number) => {
      const maximum = maximumFrameSecond(durationSeconds);
      if (maximum === undefined) return;
      patchRuntime(index, current =>
        withFrame(current, { ...current.frame, status: 'ready', durationSeconds, error: undefined })
      );
      setFrameExportSettings(previous => withClampedFrameSecond(previous, index, durationSeconds));
    },
    [patchRuntime]
  );

  useFrameSeekEffect(frameExportSettings, itemRuntimes, videosRef);

  const loadFrameMetadata = useCallback(
    async (index: number) => {
      const sameResults = trackResults();
      const itemUrl = mediaItems[index]?.url;
      if (!itemUrl) return;
      const video = videosRef.current[index];
      if (video && maximumFrameSecond(video.duration) !== undefined) {
        setFrameDuration(index, video.duration);
        return;
      }
      patchRuntime(index, current => withFrame(current, { status: 'loading' }));
      const loaded = await loadVideoDuration(itemUrl);
      if (!sameResults() || mediaItems[index]?.url !== itemUrl) return;
      if ('error' in loaded)
        patchRuntime(index, current =>
          withFrame(current, { status: 'failed', error: loaded.error })
        );
      else setFrameDuration(index, loaded.durationSeconds);
    },
    [mediaItems, patchRuntime, setFrameDuration, trackResults]
  );

  const toggleExportFrame = useCallback(
    (index: number) => {
      const enabled = !frameExportSettings[index]?.enabled;
      setFrameExportSettings(previous => ({
        ...previous,
        [index]: {
          enabled,
          timestampSeconds: previous[index]?.timestampSeconds ?? DEFAULT_FRAME_SECOND,
        },
      }));
      if (enabled) {
        setRemoveAudioIndexes(previous => {
          const next = new Set(previous);
          next.delete(index);
          return next;
        });
        void loadFrameMetadata(index);
      }
    },
    [frameExportSettings, loadFrameMetadata]
  );

  const toggleRemoveAudio = useCallback((index: number) => {
    setRemoveAudioIndexes(previous => {
      const next = new Set(previous);
      if (next.has(index)) next.delete(index);
      else next.add(index);
      return next;
    });
    setFrameExportSettings(previous => {
      const setting = previous[index];
      return setting ? { ...previous, [index]: { ...setting, enabled: false } } : previous;
    });
  }, []);

  const changeFrameTimestamp = useCallback(
    (index: number, timestampSeconds: number) => {
      setFrameExportSettings(previous => ({
        ...previous,
        [index]: { enabled: true, timestampSeconds },
      }));
      patchRuntime(index, current =>
        withFrame(current, {
          ...current.frame,
          status: 'ready',
          error: undefined,
          warning: undefined,
        })
      );
    },
    [patchRuntime]
  );

  const requestFallbackPreview = useCallback(
    async (index: number, itemUrl: string) => {
      const sameResults = trackResults();
      patchRuntime(index, current => ({ ...current, preview: 'loading' }));
      try {
        const res = await sendMessage({ type: 'GET_PREVIEW_URL', url: itemUrl });
        if (!sameResults()) return;

        if (res?.previewUrl) {
          setMediaItems(prev =>
            prev.map(item =>
              item.index === index ? { ...item, previewUrl: res.previewUrl } : item
            )
          );
          patchRuntime(index, current => ({ ...current, preview: 'idle' }));
        } else {
          patchRuntime(index, current => ({
            ...current,
            preview: 'failed',
            ...(res?.failure ? { previewFailure: res.failure } : {}),
          }));
        }
      } catch {
        if (sameResults()) patchRuntime(index, current => ({ ...current, preview: 'failed' }));
      }
    },
    [patchRuntime, trackResults]
  );

  const executeFrameAttempt = useCallback(
    async (operation: AttemptOperation): Promise<DownloadOperationResult> => {
      const index = operation.displayIndex;
      if (operation.frameTimestampSeconds === undefined)
        return DownloadFailedResult.make({
          operationId: operation.operationId,
          requestId: operation.requestId,
          status: 'failed',
          failure: normalizeFrameFailure('no-duration'),
        });
      const sameResults = trackResults();
      patchRuntime(index, current =>
        withFrame(current, { ...current.frame, status: 'exporting', error: undefined })
      );
      const result = await executeFrameExport(operation, fetchedUrl || url, {
        originKind: acquisition,
      });
      if (!sameResults()) return result;
      patchRuntime(index, current =>
        withFrame(
          current,
          result.status === 'started'
            ? {
                ...current.frame,
                status: 'ready',
                ...(result.warning
                  ? { warning: 'Frame downloaded, but history could not be saved.' }
                  : {}),
              }
            : { ...current.frame, status: 'failed', error: 'Frame export failed.' }
        )
      );
      return result;
    },
    [acquisition, fetchedUrl, patchRuntime, trackResults, url]
  );

  const executeDirect = useCallback(
    (operations: readonly DownloadOperation[]) =>
      sendMessage({
        type: 'DOWNLOAD_MEDIA',
        ...(acquisition === 'source' ? { sourceUrl: fetchedUrl || url } : {}),
        originKind: acquisition,
        operations,
      }),
    [acquisition, fetchedUrl, url]
  );

  const settleReencodeChoice = useCallback((approved: boolean) => {
    setReencodeChoice(choice => {
      choice?.resolve(approved);
      return undefined;
    });
  }, []);

  const downloadAttempt = useDownloadAttempt({
    dialogOpen: reencodeChoice !== undefined || diagnosticsPreview !== undefined,
    executeFrame: executeFrameAttempt,
    executeDirect,
    executeModified: operation => executeModifiedExport(operation, fetchedUrl || url, acquisition),
    executeVideo: (operations, onProgress, approvedRequestIds) =>
      runSilentVideoBatch(
        operations,
        requestReencodeApproval,
        onProgress,
        fetchedUrl || url,
        () => undefined,
        approvedRequestIds,
        acquisition
      ),
    onAccepted: operations =>
      setMediaItems(previous =>
        previous.map(item =>
          operations.some(operation => operation.displayIndex === item.index)
            ? {
                ...item,
                history: {
                  downloaded: true,
                  count: (item.history?.count ?? 0) + 1,
                  latestDownloadedAt: Date.now(),
                },
              }
            : item
        )
      ),
    onSettled: next => {
      const settling = next.entries.some(entry => entry.outcome.status === 'pending');
      const failed = next.entries.some(entry => entry.outcome.status === 'failed');
      setMessage('');
      setStatus(settling ? 'downloading' : failed || next.batchFailure ? 'error' : 'done');
    },
  });
  useLayoutEffect(() => {
    clearAttemptRef.current = downloadAttempt.clear;
  }, [downloadAttempt.clear]);

  const refetchAndRetry = useCallback(async () => {
    if (acquisition !== 'instants' || !downloadAttempt.attempt) {
      await handleFetch();
      return;
    }
    setStatus('fetching');
    setMessage('Refreshing active Instants…');
    const response = await sendMessage({ type: 'FETCH_INSTANTS', login });
    if (response.failure) {
      setSourceFailure(response.failure);
      setStatus('error');
      setMessage(failureMessage(response.failure));
      return;
    }
    if (!response.media) {
      setStatus('error');
      setMessage('GramGrab could not refresh active Instants.');
      return;
    }
    const selectedMediaIds = new Set(
      mediaItems.flatMap(item => (item.selected && item.mediaId ? [item.mediaId] : []))
    );
    const refreshed = response.media.map((item, index) => ({
      ...item,
      index,
      selected: item.mediaId ? selectedMediaIds.has(item.mediaId) : false,
    }));
    replaceMediaItems(refreshed);
    setSourceFailure(undefined);
    await downloadAttempt.retryWithFreshMedia(
      refreshed.map(item => ({
        displayIndex: item.index,
        itemIndex: item.itemIndex ?? item.index,
        ...(item.mediaId ? { mediaId: item.mediaId } : {}),
        type: item.type,
        url: item.url,
      }))
    );
  }, [acquisition, downloadAttempt, handleFetch, login, mediaItems, replaceMediaItems]);

  const processingVideo = silentProgressMessage(downloadAttempt.attempt?.entries) !== undefined;
  useEffect(() => {
    if (!processingVideo) return;
    const guard = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', guard);
    return () => window.removeEventListener('beforeunload', guard);
  }, [processingVideo]);

  const handleExportFrame = useCallback(
    async (index: number) => {
      const item = mediaItems[index];
      const setting = frameExportSettings[index];
      const durationSeconds = itemRuntimes[index]?.frame.durationSeconds;
      if (!item || !setting?.enabled || !durationSeconds) return;
      const timestampSeconds = clampFrameSecond(setting.timestampSeconds, durationSeconds);
      await executeFrameAttempt({
        operationId: createOperationId(),
        requestId: createRequestId(),
        itemIndex: item.itemIndex ?? item.index,
        ...(item.mediaId ? { mediaId: item.mediaId } : {}),
        url: item.url,
        originalUrl: item.url,
        originalFilename: `${item.filenameHint}_${item.index + 1}.mp4`,
        filename: frameFilename(item.filenameHint, timestampSeconds),
        mediaType: 'video',
        mode: 'frame',
        displayIndex: index,
        frameTimestampSeconds: timestampSeconds,
        ...(item.rotation ? { rotation: item.rotation } : {}),
        ...(item.crop ? { crop: item.crop } : {}),
      });
    },
    [executeFrameAttempt, frameExportSettings, itemRuntimes, mediaItems]
  );

  const handleDownload = useCallback(async () => {
    const selected = mediaItems.filter(item => item.selected);
    if (selected.length === 0) {
      setMessage('No items selected.');
      setStatus('error');
      return;
    }
    const operations = planExportOperations(
      mediaItems.map(item =>
        exportCandidate(item, frameExportSettings, itemRuntimes, removeAudioIndexes)
      )
    );
    if (!initialWorkspaceMode && operations.some(processesVideo)) {
      const createdAt = Date.now();
      const snapshot = {
        version: 4 as const,
        acquisition: { kind: acquisition } as const,
        createdAt,
        expiresAt: createdAt + 60_000,
        url,
        login,
        fetchedUrl,
        status: 'done' as const,
        message,
        mediaItems,
        frameExportSettings,
        removeAudioIndexes: [...removeAudioIndexes],
        autoStartDownload: true,
      };
      const outcome = await handOffToWorkspace(
        snapshot,
        'Replace the current workspace session and start this batch?'
      );
      if (outcome === 'busy') setMessage(WORKSPACE_BUSY_MESSAGE);
      if (outcome === 'moved') setMessage('Video batch moved to the GramGrab workspace.');
      return;
    }
    setStatus('downloading');
    setMessage(`Starting ${operations.length} item${operations.length === 1 ? '' : 's'}…`);
    await downloadAttempt.start(operations);
  }, [
    downloadAttempt,
    acquisition,
    login,
    fetchedUrl,
    frameExportSettings,
    initialWorkspaceMode,
    itemRuntimes,
    mediaItems,
    message,
    removeAudioIndexes,
    url,
  ]);
  const handleDownloadRef = useRef(handleDownload);

  useEffect(() => {
    handleDownloadRef.current = handleDownload;
  }, [handleDownload]);

  const selectedCount = mediaItems.filter(m => m.selected).length;
  const allSelected = mediaItems.length > 0 && selectedCount === mediaItems.length;

  const clearResults = useCallback(() => {
    setFetchedUrl('');
    replaceMediaItems([]);
    setSourceFailure(undefined);
    clearAttemptRef.current();
    setStatus('idle');
    setMessage('Ready to fetch media.');
  }, [replaceMediaItems]);
  const leaveResults = () => {
    setSetAside({
      url,
      fetchedUrl,
      acquisition,
      login,
      mediaItems,
      itemRuntimes: settledRuntimes(itemRuntimes),
      frameExportSettings,
      removeAudioIndexes,
    });
    clearResults();
  };
  const returnToResults = (results: SetAsideResults) => {
    clearResults();
    setUrl(results.url);
    setFetchedUrl(results.fetchedUrl);
    setAcquisition(results.acquisition);
    setLogin(results.login);
    replaceMediaItems(results.mediaItems);
    setItemRuntimes(results.itemRuntimes);
    setFrameExportSettings(results.frameExportSettings);
    setRemoveAudioIndexes(results.removeAudioIndexes);
  };

  const switchAcquisition = useCallback(
    (next: 'source' | 'instants') => {
      if (next === acquisition || isWorkspaceBusy(status)) return;
      setAcquisition(next);
      clearResults();
    },
    [acquisition, clearResults, status]
  );

  const toggleAll = useCallback(() => {
    const newSelected = !allSelected;
    setMediaItems(prev => prev.map(item => ({ ...item, selected: newSelected })));
  }, [allSelected]);

  const isBusy = isWorkspaceBusy(status) || downloadAttempt.busy || whatsapp.busy;
  const activeFailures = useMemo(
    () => [
      ...(sourceFailure ? [sourceFailure] : []),
      ...(downloadAttempt.attempt?.batchFailure ? [downloadAttempt.attempt.batchFailure] : []),
      ...(downloadAttempt.attempt?.entries.flatMap(entry =>
        entry.outcome.status === 'failed' ? [entry.outcome.failure] : []
      ) ?? []),
    ],
    [downloadAttempt.attempt, sourceFailure]
  );
  const hasRecoveryAction = useCallback(
    (action: RecoveryAction) =>
      activeFailures.some(item => FAILURE_PRESENTATION[item.code].actions.includes(action)),
    [activeFailures]
  );
  const canCopyDiagnostics = hasRecoveryAction('copy-diagnostics');
  const canDownloadOriginal = hasRecoveryAction('download-original');
  const canTryReencode = hasRecoveryAction('try-reencode');
  const canRefetchSource = hasRecoveryAction('refetch-source');
  const canOpenInstagram = acquisition === 'source' && hasRecoveryAction('open-in-instagram');
  const canReloadWorkspace = hasRecoveryAction('reload-workspace');
  const previewDiagnostics = useCallback(
    (trigger: HTMLButtonElement) => {
      const current = downloadAttempt.attempt;
      const diagnosticFailure = current?.batchFailure ?? sourceFailure;
      if (!current && !diagnosticFailure) return;
      setDiagnosticsPreview({
        trigger,
        json: diagnosticsForAttempt(current, diagnosticFailure, fetchedUrl || url),
      });
    },
    [downloadAttempt.attempt, fetchedUrl, sourceFailure, url]
  );
  const whatsappFailure = whatsapp.failure;
  const previewWhatsAppDiagnostics = useCallback(
    (trigger: HTMLButtonElement) => {
      if (!whatsappFailure) return;
      setDiagnosticsPreview({
        trigger,
        json: buildWhatsAppDiagnostics({
          extensionVersion: browser.runtime.getManifest().version ?? '0.0.0',
          userAgent: navigator.userAgent,
          failure: whatsappFailure,
        }),
      });
    },
    [whatsappFailure]
  );
  const handleUrlChange = useCallback((nextUrl: string) => {
    setUrl(nextUrl);
    setAutoDetected(false);
    setSourceFailure(undefined);
    setStatus(current => (current === 'error' ? 'idle' : current));
  }, []);
  const handlePreviewError = useCallback(
    (item: MediaItem) => {
      if (itemRuntimeAt(itemRuntimes, item.index).preview !== 'idle') return;
      // The fallback data URL only feeds the image preview; a video preview always plays item.url.
      if (item.type === 'video') {
        patchRuntime(item.index, current => ({ ...current, preview: 'failed' }));
        return;
      }
      if (item.previewUrl?.startsWith('data:') === true) return;
      void requestFallbackPreview(item.index, item.url);
    },
    [itemRuntimes, patchRuntime, requestFallbackPreview]
  );
  const handleVideoRef = useCallback((index: number, el: HTMLVideoElement | null) => {
    videosRef.current[index] = el;
  }, []);

  const loadHistory = useCallback(async () => {
    const response = await sendMessage({ type: 'GET_DOWNLOAD_HISTORY' });
    if (response.failure) {
      setHistoryNotice(errorNotice(failureMessage(response.failure)));
      return;
    }
    setHistoryEntries([...response.entries]);
  }, []);

  const historyRemoval = useRef(0);
  const withdrawHistoryUndo = useCallback(() => {
    historyRemoval.current++;
    setRemovedHistory(undefined);
  }, []);
  const openHistory = useCallback(() => {
    setScreen('history');
    setHistoryNotice(undefined);
    withdrawHistoryUndo();
    void loadHistory();
  }, [loadHistory, withdrawHistoryUndo]);
  const redownloadHistory = useCallback(
    async (entryId: string) => {
      setHistoryBusy(entryId);
      setHistoryNotice(undefined);
      const response = await sendMessage({ type: 'REDOWNLOAD_HISTORY_ENTRY', entryId, login });
      setHistoryNotice(await startHistoryRedownload(response, login));
      setHistoryBusy(null);
      if (!response.failure) void loadHistory();
    },
    [loadHistory, login]
  );
  const removeHistoryEntry = useCallback(
    async (entry: HistoryEntry) => {
      setHistoryNotice(undefined);
      withdrawHistoryUndo();
      const removal = historyRemoval.current;
      const response = await ('source' in entry
        ? sendMessage({ type: 'DELETE_WHATSAPP_HISTORY_RECEIPT', receipt: entry })
        : sendMessage({ type: 'DELETE_HISTORY_ENTRY', entryId: entry.id }));
      if (response.failure) setHistoryNotice(errorNotice(failureMessage(response.failure)));
      else {
        setHistoryEntries([...response.entries]);
        if (removal === historyRemoval.current) setRemovedHistory(entry);
      }
    },
    [withdrawHistoryUndo]
  );
  const restoreHistoryEntry = async (entry: HistoryEntry) => {
    withdrawHistoryUndo();
    mainRef.current?.focus();
    const response = await sendMessage({ type: 'RESTORE_HISTORY_ENTRY', entry });
    if (response.failure) setHistoryNotice(errorNotice(failureMessage(response.failure)));
    else setHistoryEntries([...response.entries]);
  };
  const clearDownloadHistory = useCallback(async () => {
    if (!window.confirm('Clear all download history?')) return;
    withdrawHistoryUndo();
    setHistoryNotice(undefined);
    const response = await sendMessage({ type: 'CLEAR_DOWNLOAD_HISTORY' });
    if (response.failure) setHistoryNotice(errorNotice(failureMessage(response.failure)));
    else setHistoryEntries([]);
  }, [withdrawHistoryUndo]);

  const {
    workspaceMode,
    workspaceExists,
    confirmReplace,
    setConfirmReplace,
    handleOpenWorkspace,
    handleReplaceWorkspace,
    hasTransferableSession,
    fetchIntent,
    requestFetch,
    downloadIntent,
  } = useWorkspaceSurface({
    acquisition,
    setAcquisition,
    login,
    setLogin,
    url,
    setUrl,
    fetchedUrl,
    setFetchedUrl,
    status,
    setStatus,
    message,
    setMessage,
    mediaItems,
    setMediaItems,
    frameExportSettings,
    setFrameExportSettings,
    removeAudioIndexes,
    setRemoveAudioIndexes,
    cropIndex,
    setCropIndex,
    setAutoDetected,
  });

  const triggerFetch = useCallback(
    (target: 'source' | 'instants') => {
      switchAcquisition(target);
      requestFetch(target);
    },
    [requestFetch, switchAcquisition]
  );

  useEffect(() => {
    if (fetchIntent && fetchIntent.target === acquisition) void handleFetchRef.current();
  }, [acquisition, fetchIntent]);

  useEffect(() => {
    if (downloadIntent > 0) void handleDownloadRef.current();
  }, [downloadIntent]);

  const mediaListModel = {
    mediaItems,
    itemRuntimes,
    allSelected,
    frameExportSettings,
    removeAudioIndexes,
    attempt: downloadAttempt.attempt,
    cropIndex,
  };
  const mediaListActions = {
    onPreviewError: handlePreviewError,
    onToggle: toggleItem,
    onRotate: rotateItem,
    onCrop: toggleCrop,
    onChangeCrop: changeCrop,
    onToggleAll: toggleAll,
    onToggleExportFrame: toggleExportFrame,
    onToggleRemoveAudio: toggleRemoveAudio,
    onChangeFrameTimestamp: changeFrameTimestamp,
    onRetryFrame: (index: number) =>
      void (itemRuntimes[index]?.frame.durationSeconds
        ? handleExportFrame(index)
        : loadFrameMetadata(index)),
    onVideoRef: handleVideoRef,
    onVideoMetadata: setFrameDuration,
    onIntrinsicDimensions: handleIntrinsicDimensions,
  };
  const refetchSourceButton = canRefetchSource && (
    <button
      type="button"
      className="soft-button"
      onClick={() => void refetchAndRetry()}
      disabled={isBusy}
    >
      {acquisition === 'instants' ? 'Refresh feed and retry' : 'Fetch source again'}
    </button>
  );
  const openInstagramButton = canOpenInstagram && (
    <button
      type="button"
      className="soft-button"
      onClick={() => void browser.tabs.create({ url: fetchedUrl || url })}
    >
      Open in Instagram
    </button>
  );
  const copyDiagnosticsButton = canCopyDiagnostics && (
    <button
      type="button"
      className="soft-button"
      onClick={event => previewDiagnostics(event.currentTarget)}
    >
      Copy diagnostics
    </button>
  );

  const focusAfterFetch = useRef(false);
  useEffect(() => {
    if (status === 'fetching') {
      focusAfterFetch.current = true;
      return;
    }
    if (!focusAfterFetch.current) return;
    focusAfterFetch.current = false;
    if (document.activeElement !== document.body) return;
    const field = mainRef.current?.querySelector<HTMLElement>('#source-url');
    (field ?? mainRef.current)?.focus();
  }, [status]);

  const isDownloading = status === 'downloading';
  const openInTabButton = !workspaceMode && (
    <button
      type="button"
      className="icon-button"
      aria-label={workspaceExists ? 'Go to tab' : 'Open in tab'}
      title={
        isBusy
          ? 'Finish the current operation before opening the workspace.'
          : workspaceExists
            ? 'Go to tab'
            : 'Open in tab'
      }
      onClick={() =>
        workspaceExists && hasTransferableSession
          ? setConfirmReplace(true)
          : void handleOpenWorkspace()
      }
      disabled={isBusy}
    >
      <Icon name="tab" />
    </button>
  );
  const problem = sourceFailure ? (
    <SourceProblem failure={sourceFailure}>
      {refetchSourceButton}
      {openInstagramButton}
      {copyDiagnosticsButton}
    </SourceProblem>
  ) : (
    status === 'error' &&
    message && (
      <p className="status-message error" role="status" aria-live="polite">
        {message}
      </p>
    )
  );
  const attemptSummary = downloadAttempt.attempt && (
    <AttemptSummary
      ref={downloadAttempt.summaryRef}
      attempt={downloadAttempt.attempt}
      counts={downloadAttempt.summary}
      busy={downloadAttempt.busy}
    >
      {downloadAttempt.retryable.length > 0 && (
        <button
          type="button"
          className="soft-button"
          onClick={() => void downloadAttempt.retry()}
          disabled={isBusy}
        >
          Retry {downloadAttempt.retryable.length} failed
        </button>
      )}
      {refetchSourceButton}
      {openInstagramButton}
      {canReloadWorkspace && (
        <button type="button" className="soft-button" onClick={() => window.location.reload()}>
          Reload workspace
        </button>
      )}
      {copyDiagnosticsButton}
      {canDownloadOriginal && (
        <button
          type="button"
          className="soft-button"
          onClick={() => void downloadAttempt.downloadOriginals()}
          disabled={isBusy}
        >
          Download original
        </button>
      )}
      {canTryReencode && (
        <button
          type="button"
          className="soft-button"
          onClick={() => void downloadAttempt.tryReencode()}
          disabled={isBusy}
        >
          Try re-encoding
        </button>
      )}
    </AttemptSummary>
  );
  const results = (
    <>
      <MediaListSection
        key={resultsKey}
        model={mediaListModel}
        actions={mediaListActions}
        layout={workspaceMode ? 'wide' : 'compact'}
        disabled={isBusy}
        onLeave={leaveResults}
        headerAction={openInTabButton}
      />
      <div className={workspaceMode ? 'workspace-dock' : 'popup-dock'}>
        {problem}
        {attemptSummary}
        <button
          type="button"
          className="btn download-button"
          onClick={() => void handleDownload()}
          disabled={selectedCount === 0 || isBusy}
          aria-busy={isDownloading}
        >
          {isDownloading ? (
            <LoadingButtonLabel>Downloading…</LoadingButtonLabel>
          ) : selectedCount > 0 ? (
            `Download ${selectedCount} Selected`
          ) : (
            'Download Selected'
          )}
        </button>
      </div>
    </>
  );
  const home = (
    <HomeScreen
      url={url}
      detected={autoDetected && status === 'idle'}
      busy={isBusy}
      fetching={status === 'fetching' ? acquisition : undefined}
      logins={logins}
      login={login}
      onLogin={setLogin}
      onUrlChange={handleUrlChange}
      onUrlSettled={() => setUrl(current => canonicalizeInstagramUrl(current)?.url ?? current)}
      onFetch={triggerFetch}
      headerAction={openInTabButton}
    >
      {problem || attemptSummary}
      {setAside && (
        <ReturnToResults
          count={setAside.mediaItems.length}
          busy={isBusy}
          onReturn={() => returnToResults(setAside)}
        />
      )}
      {status === 'done' && (
        <p className="home-note" role="status">
          {message}
        </p>
      )}
    </HomeScreen>
  );
  const whatsApp = (
    <WhatsAppStatusPanel
      eligible={whatsappActive}
      capture={whatsapp}
      onVideoRef={handleVideoRef}
      onCopyDiagnostics={previewWhatsAppDiagnostics}
      disabled={isBusy}
    />
  );
  const history = (
    <HistoryView
      entries={
        workspaceMode ? historyEntries.filter(entry => !('source' in entry)) : historyEntries
      }
      busyId={historyBusy}
      onRedownload={redownloadHistory}
      onRemove={removeHistoryEntry}
      onClear={clearDownloadHistory}
      onUndoRemove={removedHistory && (() => void restoreHistoryEntry(removedHistory))}
    >
      {historyNotice && (
        <p className={`status-message ${historyNotice.tone}`} role="status" aria-live="polite">
          {historyNotice.text}
        </p>
      )}
    </HistoryView>
  );
  const screens = {
    home: mediaItems.length > 0 ? results : home,
    whatsapp: whatsApp,
    history,
  };

  return (
    <div className={`app ${workspaceMode ? 'workspace' : 'popup'}`}>
      <main ref={mainRef} className="screen" key={screen} tabIndex={-1}>
        {screens[screen]}
      </main>
      <AppNavigation
        screen={screen}
        showWhatsApp={!workspaceMode}
        onChange={next => (next === 'history' ? openHistory() : setScreen(next))}
      />
      {confirmReplace && (
        <ReplaceWorkspaceDialog
          onReplace={() => void handleReplaceWorkspace()}
          onGoToTab={() => {
            setConfirmReplace(false);
            void handleOpenWorkspace();
          }}
          onClose={() => setConfirmReplace(false)}
        />
      )}
      {reencodeChoice && (
        <ReencodeDialog candidates={reencodeChoice.candidates} onChoice={settleReencodeChoice} />
      )}
      {diagnosticsPreview && (
        <DiagnosticsDialog
          json={diagnosticsPreview.json}
          onClose={() => {
            const trigger = diagnosticsPreview.trigger;
            setDiagnosticsPreview(undefined);
            queueMicrotask(() => trigger.focus());
          }}
        />
      )}
    </div>
  );
}
