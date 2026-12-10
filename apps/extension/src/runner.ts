import { Effect, Layer } from 'effect';
import {
  ExportResult,
  ItemFailed,
  ItemSkipped,
  ItemSucceeded,
  InternalItemIndex,
  MediaIdentity,
  OperationFailure as ProtocolOperationFailure,
  type ExportOperation,
  type ItemOutcome,
  type MediaItem,
} from '@gramgrab/protocol';
import { browser } from './lib/browser.ts';
import { decodeMessage, type MessageOf } from './messaging/contracts.ts';
import { notify, sendMessage } from './messaging/send.ts';
import {
  createRequestId,
  type DownloadOperation,
  type DownloadOperationResult,
} from './download/contracts.ts';
import {
  executeExportPlan,
  ExportEvents,
  ExportExecution,
  ExportPlan,
} from './download/coordinator.ts';
import type { AttemptOperation } from './download/attempt.ts';
import { executeFrameExport } from './frame-export/executor.ts';
import { executeModifiedExport } from './rotation/executor.ts';
import { runSilentVideoBatch } from './silent-video/batch.ts';
import { approvedReencodeOperationIds } from './silent-video/policy.ts';
import { frameFilename } from './frame-export/timestamp.ts';

type RunnerRequest = MessageOf<'RUN_EXPORT'>;

export function requestedRunnerMedia(
  media: readonly MediaItem[]
): (requested: ExportOperation) => MediaItem | undefined {
  const byMediaId = new Map<string, MediaItem | undefined>();
  for (const item of media)
    if (item.mediaId) byMediaId.set(item.mediaId, byMediaId.has(item.mediaId) ? undefined : item);
  return requested => {
    const mediaId = requested.mediaIdentity?.mediaId;
    if (mediaId) return byMediaId.get(mediaId);
    const item = media[requested.itemNumber - 1];
    if (requested.mediaIdentity && requested.mediaIdentity.itemIndex !== item?.itemIndex)
      return undefined;
    return item;
  };
}

// fallow-ignore-next-line complexity
function toOutcome(operation: ExportOperation, result: DownloadOperationResult): ItemOutcome {
  const mediaIdentity = MediaIdentity.make({
    itemIndex:
      operation.mediaIdentity?.itemIndex ?? InternalItemIndex.make(operation.itemNumber - 1),
    ...(operation.mediaIdentity?.mediaId ? { mediaId: operation.mediaIdentity.mediaId } : {}),
  });
  if (result.status === 'started')
    return ItemSucceeded.make({
      operationId: operation.operationId,
      itemNumber: operation.itemNumber,
      mediaIdentity,
      ...(result.warning?.code === 'HISTORY_SAVE_FAILED' ? { warning: result.warning.code } : {}),
    });
  if (result.status === 'skipped')
    return ItemSkipped.make({
      operationId: operation.operationId,
      itemNumber: operation.itemNumber,
      code: 'SILENT_REENCODE_DECLINED',
    });
  const failure =
    result.status === 'failed'
      ? ProtocolOperationFailure.make({
          code: result.failure.code,
          scope: result.failure.scope,
        })
      : ProtocolOperationFailure.make({
          code: 'DOWNLOAD_UNEXPECTED_FAILURE',
          scope: 'item',
        });
  return ItemFailed.make({
    operationId: operation.operationId,
    itemNumber: operation.itemNumber,
    mediaIdentity,
    failure,
  });
}

// fallow-ignore-next-line complexity
async function run({
  sourceUrl,
  originKind,
  command,
  preparedMedia,
  requestedExport,
  recovery,
  login,
}: RunnerRequest): Promise<ExportResult> {
  const inspected = preparedMedia
    ? { media: preparedMedia }
    : await (originKind === 'instants'
        ? sendMessage({ type: 'FETCH_INSTANTS', login })
        : sendMessage({ type: 'FETCH_MEDIA', url: sourceUrl, login }));
  const operations: AttemptOperation[] = [];
  const operationsByRequestId = new Map<string, AttemptOperation>();
  const invalid: ItemOutcome[] = [];
  const requestedById = new Map<string, ExportOperation>();
  const approved = new Set<string>();
  const required = new Set<string>();
  const resolveMedia = requestedRunnerMedia(inspected.media ?? []);
  for (const requested of command.operations) {
    const item = resolveMedia(requested);
    if (!item) {
      invalid.push(
        ItemFailed.make({
          operationId: requested.operationId,
          itemNumber: requested.itemNumber,
          failure: ProtocolOperationFailure.make({ code: 'MEDIA_NOT_FOUND', scope: 'item' }),
        })
      );
      continue;
    }
    const mode =
      requested.mode._tag === 'DirectExport'
        ? 'direct'
        : requested.mode._tag === 'FrameExport'
          ? 'frame'
          : 'silent';
    if (requested.mode._tag === 'SilentExport' && requested.mode.reencode === 'require')
      required.add(requested.operationId);
    const extension = item.type === 'video' ? 'mp4' : 'jpg';
    const suffix =
      mode === 'silent' ? '_silent.mp4' : mode === 'frame' ? '_frame.jpg' : `.${extension}`;
    const operation: AttemptOperation = {
      operationId: requested.operationId,
      requestId: createRequestId(),
      itemIndex: item.itemIndex,
      ...(item.mediaId ? { mediaId: item.mediaId } : {}),
      url: item.url,
      filename:
        requestedExport && requested.mode._tag === 'FrameExport'
          ? frameFilename(item.filenameHint, requested.mode.timestampSeconds)
          : `${item.filenameHint}_${item.itemIndex + 1}${suffix}`,
      mediaType: item.type,
      originalUrl: item.url,
      originalFilename: `${item.filenameHint}_${item.itemIndex + 1}.${extension}`,
      mode,
      displayIndex: item.itemIndex,
      ...(requested.mode._tag === 'FrameExport'
        ? { frameTimestampSeconds: requested.mode.timestampSeconds }
        : {}),
      ...(requested.rotation ? { rotation: requested.rotation } : {}),
      ...(requested.crop ? { crop: requested.crop } : {}),
      ...(requestedExport ? { requestedExport } : {}),
      ...(recovery ? { recovery } : {}),
    };
    operations.push(operation);
    operationsByRequestId.set(operation.requestId, operation);
    requestedById.set(requested.operationId, requested);
  }
  const results: DownloadOperationResult[] = [];
  const execution = Layer.succeed(ExportExecution, {
    frame: operation =>
      executeFrameExport(operation, sourceUrl, {
        originKind,
        onPhase: phase =>
          notify({
            type: 'RUNNER_PROGRESS',
            operationId: operation.operationId,
            itemNumber: requestedById.get(operation.operationId)?.itemNumber,
            phase,
          }),
      }),
    direct: (direct: readonly DownloadOperation[]) => {
      for (const operation of direct)
        notify({
          type: 'RUNNER_PROGRESS',
          operationId: operation.operationId,
          itemNumber: requestedById.get(operation.operationId)?.itemNumber,
          phase: 'direct-download',
        });
      return sendMessage({
        type: 'DOWNLOAD_MEDIA',
        ...(originKind === 'source' ? { sourceUrl } : {}),
        originKind,
        operations: direct,
      });
    },
    modified: operation => executeModifiedExport(operation, sourceUrl, originKind),
    video: (videos, progress, preflight, approvedIds) =>
      runSilentVideoBatch(
        videos,
        candidates => Promise.resolve(approvedReencodeOperationIds(candidates, requestedById)),
        progress,
        sourceUrl,
        () => {
          for (const operationId of required) approvedIds.add(operationId);
          preflight();
        },
        approvedIds,
        originKind
      ),
  });
  const events = Layer.succeed(ExportEvents, {
    progress: (requestId, phase, progress) => {
      const operation = operationsByRequestId.get(requestId);
      const requested = operation && requestedById.get(operation.operationId);
      notify({
        type: 'RUNNER_PROGRESS',
        ...(requested
          ? { operationId: requested.operationId, itemNumber: requested.itemNumber }
          : {}),
        phase,
        progress,
      });
    },
    settle: settled => results.push(...settled),
  });
  if (operations.length > 0)
    await Effect.runPromise(
      executeExportPlan(ExportPlan.make({ operations }), approved).pipe(
        Effect.provide(Layer.merge(execution, events))
      )
    );
  return ExportResult.make({
    outcomes: [
      ...invalid,
      ...results.flatMap(result => {
        const requested = requestedById.get(result.operationId);
        return requested ? [toOutcome(requested, result)] : [];
      }),
    ],
  });
}

browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  const decoded = decodeMessage(message);
  if (decoded.kind !== 'message' || decoded.message.type !== 'RUN_EXPORT') return false;
  void run(decoded.message).then(sendResponse);
  return true;
});

notify({ type: 'RUNNER_READY' });
