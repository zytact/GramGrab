import { Either } from 'effect';
import { sendMessage } from '../messaging/send.ts';
import type { AttemptOperation } from '../download/attempt.ts';
import {
  DownloadAcceptedResult,
  DownloadFailedResult,
  type DownloadOperationResult,
} from '../download/contracts.ts';
import { fetchMedia } from '../download/fetch-media.ts';
import {
  isOperationFailure,
  OperationWarning,
  type OperationFailure,
} from '../errors/contracts.ts';
import { normalizeFrameFailure, normalizeMediaTransferFailure } from '../errors/normalize.ts';
import { captureFrameFromSource } from './capture-source.ts';

export type FrameExportPhase = 'frame-metadata' | 'frame-export';

export interface FrameExecutorOptions {
  readonly onPhase?: (phase: FrameExportPhase) => void;
  readonly originKind?: 'source' | 'instants';
}

function blobAsDataUrl(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.addEventListener('load', () =>
      typeof reader.result === 'string'
        ? resolve(reader.result)
        : reject(new Error('Invalid frame'))
    );
    reader.addEventListener('error', () => reject(reader.error ?? new Error('Frame read failed')));
    reader.readAsDataURL(blob);
  });
}

/** Reads the source video, returning a media-transfer failure (404, expired link, dropped connection) instead of throwing. */
async function fetchSourceVideo(url: string): Promise<Blob | OperationFailure> {
  try {
    return await fetchMedia(url);
  } catch (cause) {
    return isOperationFailure(cause) ? cause : normalizeMediaTransferFailure(cause);
  }
}

export async function executeFrameExport(
  operation: AttemptOperation,
  sourceUrl: string,
  options: FrameExecutorOptions = {}
): Promise<DownloadOperationResult> {
  try {
    options.onPhase?.('frame-metadata');
    const video = await fetchSourceVideo(operation.url);
    if (isOperationFailure(video))
      return DownloadFailedResult.make({
        operationId: operation.operationId,
        requestId: operation.requestId,
        status: 'failed',
        failure: video,
      });
    const captured = await captureFrameFromSource(
      video,
      operation.frameTimestampSeconds ?? 0,
      operation
    );
    if (Either.isLeft(captured))
      return DownloadFailedResult.make({
        operationId: operation.operationId,
        requestId: operation.requestId,
        status: 'failed',
        failure: normalizeFrameFailure(captured.left.reason, captured.left),
      });

    options.onPhase?.('frame-export');
    const downloaded = await sendMessage({
      type: 'DOWNLOAD_FRAME_EXPORT',
      dataUrl: await blobAsDataUrl(captured.right),
      sourceUrl,
      originKind: options.originKind ?? 'source',
      item: {
        itemIndex: operation.itemIndex,
        ...(operation.mediaId ? { mediaId: operation.mediaId } : {}),
        url: operation.url,
        filename: operation.filename,
        mediaType: 'video',
        frameTimestampSeconds: operation.frameTimestampSeconds ?? 0,
        ...(operation.rotation ? { rotation: operation.rotation } : {}),
        ...(operation.crop ? { crop: operation.crop } : {}),
        ...(operation.requestedExport ? { requestedExport: operation.requestedExport } : {}),
        ...(operation.recovery ? { recovery: operation.recovery } : {}),
      },
    });
    if (downloaded.failure)
      return DownloadFailedResult.make({
        operationId: operation.operationId,
        requestId: operation.requestId,
        status: 'failed',
        failure: downloaded.failure,
      });
    return DownloadAcceptedResult.make({
      operationId: operation.operationId,
      requestId: operation.requestId,
      status: 'started',
      ...(downloaded.warning
        ? { warning: OperationWarning.make({ code: downloaded.warning }) }
        : {}),
    });
  } catch (cause) {
    return DownloadFailedResult.make({
      operationId: operation.operationId,
      requestId: operation.requestId,
      status: 'failed',
      failure: normalizeFrameFailure('unexpected', cause),
    });
  }
}
