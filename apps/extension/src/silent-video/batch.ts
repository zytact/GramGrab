import { browser } from '../lib/browser.ts';
import { sendMessage } from '../messaging/send.ts';
import {
  DownloadAcceptedResult,
  DownloadFailedResult,
  DownloadSkippedResult,
  DownloadNotAttemptedResult,
  OperationBatchOutcome,
  type DownloadOperationResult,
} from '../download/contracts.ts';
import {
  isOperationFailure,
  OperationFailure,
  OperationWarning,
  diagnosticCause,
  type InstagramFailureCode,
} from '../errors/contracts.ts';
import type { AttemptOperation } from '../download/attempt.ts';
import { revokeWhenSettled } from '../rotation/executor.ts';
import { SilentVideoClient } from './client.ts';
import {
  claimTemporaryFiles,
  readInput,
  readOutput,
  transferInputToDownload,
  transferOutputToDownload,
} from './opfs.ts';
import type { SilentPreflight, SilentProcessed } from './contracts.ts';

const INSPECTION_CONCURRENCY = 2;

/** How many inspected inputs may sit in OPFS ahead of the processing that consumes them. */
const INPUT_BUFFER_LIMIT = 3;

export interface ReencodeCandidate {
  readonly operation: AttemptOperation;
  readonly preflight: SilentPreflight;
}

/** A candidate held back until the person decides whether its re-encode may run. */
interface UndecidedCandidate {
  readonly candidate: ReencodeCandidate;
  readonly index: number;
}

/** Which temporary file the browser download reads, and therefore which one it now owns. */
type DownloadArtifact = 'input' | 'output' | 'remote';

interface DownloadSource {
  readonly url: string;
  readonly artifact: DownloadArtifact;
}

function silentFailure(
  cause: unknown,
  code: InstagramFailureCode,
  phase: OperationFailure['phase']
) {
  return isOperationFailure(cause)
    ? cause
    : OperationFailure.make({ code, phase, scope: 'item', cause: diagnosticCause(cause) });
}

/**
 * Bounds how far inspection runs ahead of processing. A slot is held from the moment an input
 * starts downloading until the work that consumes it settles, so a long batch never accumulates
 * every input in OPFS at once.
 */
function inputBudget(limit: number) {
  let held = 0;
  const waiting: (() => void)[] = [];
  return {
    async acquire(): Promise<void> {
      while (held >= limit) await new Promise<void>(resolve => waiting.push(resolve));
      held++;
    },
    release(): void {
      held--;
      waiting.shift()?.();
    },
  };
}

/** Processing runs one candidate at a time so a batch never holds more than one output in flight. */
function serialQueue() {
  let tail = Promise.resolve();
  return {
    add(task: () => Promise<void>): void {
      tail = tail.then(task, task);
    },
    drain: () => tail,
  };
}

/**
 * Whether a video still needs the person's re-encode consent. A crop always re-encodes. An
 * already-silent video is still processed, and so may be re-encoded, when it is rotated.
 */
function needsReencodeDecision(
  candidate: ReencodeCandidate,
  approvedOperationIds: ReadonlySet<string>
): boolean {
  const { operation, preflight } = candidate;
  if (approvedOperationIds.has(operation.operationId)) return false;
  return (
    operation.crop !== undefined ||
    ((preflight.audioTrackCount > 0 || operation.rotation !== undefined) &&
      !preflight.copyCompatible)
  );
}

/**
 * Inspects inputs with bounded concurrency and hands every candidate that needs no decision to
 * `onReady` the moment its input lands, so processing overlaps the downloads still running.
 * Candidates that need a re-encode decision are returned instead, because that decision is one
 * prompt covering the whole batch, and they free their slot rather than stalling inspection behind
 * a person. A candidate passed to `onReady` holds its slot until the caller releases it.
 */
async function inspectOperations(
  client: SilentVideoClient,
  operations: readonly AttemptOperation[],
  onProgress: (requestId: string, phase: string, progress: number) => void,
  approvedOperationIds: ReadonlySet<string>,
  budget: ReturnType<typeof inputBudget>,
  onReady: (candidate: ReencodeCandidate, index: number) => void,
  onFailed: (result: DownloadOperationResult, index: number) => void
): Promise<UndecidedCandidate[]> {
  const undecided: UndecidedCandidate[] = [];
  let nextIndex = 0;
  const inspectNext = async (): Promise<void> => {
    const index = nextIndex++;
    const operation = operations[index];
    if (!operation) return;
    await budget.acquire();
    try {
      const preflight = await client.inspect(
        operation.operationId,
        operation.requestId,
        operation.url,
        approvedOperationIds.has(operation.operationId),
        (phase, progress) => onProgress(operation.requestId, phase, progress)
      );
      const candidate: ReencodeCandidate = { operation, preflight };
      if (needsReencodeDecision(candidate, approvedOperationIds)) {
        undecided.push({ candidate, index });
        budget.release();
      } else onReady(candidate, index);
    } catch (reason) {
      onFailed(
        DownloadFailedResult.make({
          operationId: operation.operationId,
          requestId: operation.requestId,
          status: 'failed',
          failure: silentFailure(reason, 'SILENT_INPUT_INSPECTION_FAILED', 'silent-inspection'),
        }),
        index
      );
      budget.release();
    }
    await inspectNext();
  };
  await Promise.all(
    Array.from({ length: Math.min(INSPECTION_CONCURRENCY, operations.length) }, inspectNext)
  );
  return undecided.sort((first, second) => first.index - second.index);
}

async function declinedReencodes(
  undecided: readonly UndecidedCandidate[],
  approvedRequestIds: Set<string>,
  approveReencode: (candidates: readonly ReencodeCandidate[]) => Promise<ReadonlySet<string>>
): Promise<Set<string>> {
  if (undecided.length === 0) return new Set();
  const approved = await approveReencode(undecided.map(pending => pending.candidate));
  const declined = new Set<string>();
  for (const { candidate } of undecided) {
    const operationId = candidate.operation.operationId;
    if (approved.has(operationId)) approvedRequestIds.add(operationId);
    else declined.add(operationId);
  }
  return declined;
}

async function recordProcessedHistory(
  sourceUrl: string,
  operation: AttemptOperation,
  originKind: 'source' | 'instants'
) {
  try {
    return await sendMessage({
      type: operation.mode === 'silent' ? 'RECORD_SILENT_EXPORT' : 'RECORD_DIRECT_EXPORT',
      sourceUrl,
      originKind,
      item: operation,
    });
  } catch {
    return { warning: 'HISTORY_SAVE_FAILED' as const };
  }
}

/** An already-silent video is served from the input inspection downloaded, not fetched again. */
async function resolveDownloadSource(
  processed: SilentProcessed,
  operation: AttemptOperation,
  client: SilentVideoClient
): Promise<DownloadSource> {
  if (processed.opfsName)
    return {
      url: URL.createObjectURL(await readOutput(processed.opfsName)),
      artifact: 'output',
    };
  try {
    return {
      url: URL.createObjectURL(await readInput(operation.operationId)),
      artifact: 'input',
    };
  } catch {
    // The remote URL still holds the same bytes when the cached input has gone.
    await client.release(operation.operationId, operation.requestId).catch(() => undefined);
    return { url: operation.url, artifact: 'remote' };
  }
}

/** A download that never starts must not leave its object URL behind. */
async function startDownload(source: DownloadSource, filename: string): Promise<number> {
  try {
    return await browser.downloads.download({ url: source.url, filename, saveAs: false });
  } catch (cause) {
    if (source.artifact !== 'remote') URL.revokeObjectURL(source.url);
    throw cause;
  }
}

async function processCandidate(
  candidate: ReencodeCandidate,
  client: SilentVideoClient,
  sourceUrl: string,
  onProgress: (requestId: string, phase: string, progress: number) => void,
  approvedOperationIds: ReadonlySet<string>,
  originKind: 'source' | 'instants'
): Promise<DownloadOperationResult> {
  const { operation, preflight } = candidate;
  try {
    onProgress(operation.requestId, 'queued', 0);
    const processed = await client.process(
      operation.operationId,
      operation.requestId,
      !preflight.copyCompatible || approvedOperationIds.has(operation.operationId),
      {
        rotation: operation.rotation,
        crop: operation.crop,
        keepAudio: operation.mode !== 'silent',
      },
      (phase, progress) => onProgress(operation.requestId, phase, progress)
    );
    const source = await resolveDownloadSource(processed, operation, client);
    const downloadId = await startDownload(source, operation.filename);
    onProgress(operation.requestId, 'downloading', 1);
    let ownershipRecorded = true;
    if (source.artifact !== 'remote') {
      revokeWhenSettled(downloadId, source.url);
      ownershipRecorded = await transferOwnership(operation, downloadId, source.artifact);
    }
    const historyWarning = (await recordProcessedHistory(sourceUrl, operation, originKind)).warning;
    return DownloadAcceptedResult.make({
      operationId: operation.operationId,
      requestId: operation.requestId,
      status: 'started',
      ...(!ownershipRecorded || historyWarning
        ? {
            warning: OperationWarning.make({
              code: ownershipRecorded
                ? 'HISTORY_SAVE_FAILED'
                : 'SILENT_TEMPORARY_FILE_CLEANUP_UNCONFIRMED',
            }),
          }
        : {}),
    });
  } catch (cause) {
    return DownloadFailedResult.make({
      operationId: operation.operationId,
      requestId: operation.requestId,
      status: 'failed',
      failure: silentFailure(cause, 'SILENT_UNEXPECTED_FAILURE', 'silent-worker'),
    });
  }
}

async function transferOwnership(
  operation: AttemptOperation,
  downloadId: number,
  artifact: Exclude<DownloadArtifact, 'remote'>
): Promise<boolean> {
  try {
    await (artifact === 'output'
      ? transferOutputToDownload(operation.operationId, downloadId)
      : transferInputToDownload(operation.operationId, downloadId));
    return true;
  } catch {
    return false;
  }
}

export async function runSilentVideoBatch(
  operations: readonly AttemptOperation[],
  approveReencode: (candidates: readonly ReencodeCandidate[]) => Promise<ReadonlySet<string>>,
  onProgress: (requestId: string, phase: string, progress: number) => void,
  sourceUrl: string,
  onPreflightComplete: () => void,
  approvedRequestIds: Set<string>,
  originKind: 'source' | 'instants' = 'source'
): Promise<OperationBatchOutcome> {
  const client = new SilentVideoClient();
  let files: Awaited<ReturnType<typeof claimTemporaryFiles>> | undefined;
  for (const operation of operations) onProgress(operation.requestId, 'queued', 0);
  try {
    const claimed = await claimTemporaryFiles(operations.map(operation => operation.operationId));
    files = claimed;
    const results = operations.map<DownloadOperationResult | undefined>(() => undefined);
    const queue = serialQueue();
    const budget = inputBudget(INPUT_BUFFER_LIMIT);
    const heldInputs = new Set<number>();
    const enqueueProcessing = (candidate: ReencodeCandidate, index: number) =>
      queue.add(async () => {
        try {
          results[index] = await processCandidate(
            candidate,
            client,
            sourceUrl,
            onProgress,
            approvedRequestIds,
            originKind
          );
        } finally {
          claimed.release(candidate.operation.operationId);
          if (heldInputs.delete(index)) budget.release();
        }
      });
    const undecided = await inspectOperations(
      client,
      operations,
      onProgress,
      approvedRequestIds,
      budget,
      (candidate, index) => {
        heldInputs.add(index);
        enqueueProcessing(candidate, index);
      },
      (result, index) => {
        results[index] = result;
      }
    );
    const declined = await declinedReencodes(undecided, approvedRequestIds, approveReencode);
    onPreflightComplete();
    for (const { candidate, index } of undecided) {
      if (!declined.has(candidate.operation.operationId)) {
        enqueueProcessing(candidate, index);
        continue;
      }
      results[index] = DownloadSkippedResult.make({
        operationId: candidate.operation.operationId,
        requestId: candidate.operation.requestId,
        status: 'skipped',
        code: 'SILENT_REENCODE_DECLINED',
      });
      queue.add(async () => {
        await client
          .release(candidate.operation.operationId, candidate.operation.requestId)
          .catch(() => undefined);
      });
    }
    await queue.drain();
    return OperationBatchOutcome.make({
      outcomes: results.flatMap(result => (result ? [result] : [])),
    });
  } catch (cause) {
    const itemFailure = silentFailure(cause, 'SILENT_STORAGE_UNAVAILABLE', 'silent-storage');
    const failure =
      itemFailure.platform === 'instagram'
        ? OperationFailure.make({
            code: itemFailure.code,
            phase: itemFailure.phase,
            scope: 'batch',
            ...(itemFailure.cause ? { cause: itemFailure.cause } : {}),
          })
        : OperationFailure.make({
            code: 'SILENT_STORAGE_UNAVAILABLE',
            phase: 'silent-storage',
            scope: 'batch',
          });
    return OperationBatchOutcome.make({
      failure,
      outcomes: operations.map(operation =>
        DownloadNotAttemptedResult.make({
          operationId: operation.operationId,
          requestId: operation.requestId,
          status: 'not-attempted',
        })
      ),
    });
  } finally {
    onPreflightComplete();
    client.close();
    files?.releaseAll();
  }
}
