import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  OperationIdSchema,
  RequestIdSchema,
  type OperationId,
  type RequestId,
} from '../download/contracts.ts';
import { OperationFailure } from '../errors/contracts.ts';
import type { AttemptOperation } from '../download/attempt.ts';
import { runSilentVideoBatch } from './batch.ts';
import { removeUnusedFiles } from './opfs.ts';
import {
  SilentInspected,
  SilentPreflight,
  SilentProcessed,
  SilentReleased,
  SilentWorkerError,
} from './contracts.ts';

import { createMemoryDirectory, createMemoryLocks, workerAdapter } from '../test/silent-browser.ts';

const NativeURL = globalThis.URL;

function operation(index: number): AttemptOperation {
  return {
    operationId: OperationIdSchema.make(
      `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`
    ),
    requestId: RequestIdSchema.make(`00000000-0000-4000-8000-${String(index).padStart(12, '0')}`),
    itemIndex: index,
    displayIndex: index,
    url: `https://example.com/${index}.mp4`,
    filename: `${index}.mp4`,
    originalUrl: `https://example.com/${index}.mp4`,
    originalFilename: `${index}.mp4`,
    mediaType: 'video',
    mode: 'silent',
  };
}

function inspected(operationId: OperationId, requestId: RequestId) {
  return SilentInspected.make({
    preflight: SilentPreflight.make({
      requestId,
      operationId,
      audioTrackCount: 1,
      videoCodec: 'avc',
      durationSeconds: 1,
      width: 16,
      height: 16,
      copyCompatible: true,
    }),
  });
}

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(complete => {
    resolve = complete;
  });
  return { promise, resolve };
}

async function drainMicrotasks(): Promise<void> {
  await new Promise(resolve => setTimeout(resolve));
}

describe('silent video batch', () => {
  let directory: ReturnType<typeof createMemoryDirectory>;
  let nextDownloadId: number;

  beforeEach(() => {
    directory = createMemoryDirectory();
    nextDownloadId = 1;
    workerAdapter.instance = undefined;
    vi.stubGlobal('Worker', workerAdapter.Worker);
    vi.stubGlobal('navigator', {
      storage: { getDirectory: () => Promise.resolve(directory) },
      locks: createMemoryLocks(),
    });
    vi.stubGlobal('browser', {
      runtime: {
        getURL: (path: string) => path,
        sendMessage: () => Promise.resolve({}),
        onMessage: { addListener: () => {} },
      },
      downloads: {
        download: () => Promise.resolve(nextDownloadId++),
        search: () => Promise.resolve([]),
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
    });
    vi.stubGlobal(
      'URL',
      class extends NativeURL {
        static override createObjectURL(file: File): string {
          return `blob:${file.name}`;
        }

        static override revokeObjectURL(): void {}
      }
    );
  });

  it('closes the worker when the batch ends and leaves files a download reads', async () => {
    const operations = [operation(1), operation(2)];
    const firstHistory = deferred<unknown>();
    const historyStarted = deferred<void>();
    let historyCalls = 0;
    globalThis.browser = {
      runtime: {
        getURL: (path: string) => path,
        sendMessage: () => {
          historyCalls++;
          historyStarted.resolve();
          return historyCalls === 1 ? firstHistory.promise : Promise.resolve({});
        },
        onMessage: { addListener: () => {} },
      },
      downloads: {
        download: () => Promise.resolve(nextDownloadId++),
        search: () => Promise.resolve([]),
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
    };

    let processCount = 0;
    const batch = runSilentVideoBatch(
      operations,
      candidates =>
        Promise.resolve(new Set(candidates.map(candidate => candidate.operation.operationId))),
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      new Set()
    );
    const worker = workerAdapter.instance;
    expect(worker).toBeDefined();
    if (!worker) throw new Error('Expected the batch worker to be created.');
    worker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      if (request._tag === 'inspect' && request.operationId)
        worker.respond(inspected(request.operationId, request.requestId));
      if (request._tag === 'process') {
        processCount++;
        directory.files.set(`${request.requestId}.mp4`, ['silent video']);
        worker.respond(
          SilentProcessed.make({
            operationId: request.operationId,
            requestId: request.requestId,
            opfsName: `${request.requestId}.mp4`,
          })
        );
      }
      if (request._tag === 'release')
        worker.respond(
          SilentReleased.make({ operationId: request.operationId, requestId: request.requestId })
        );
    };

    await historyStarted.promise;
    expect(historyCalls).toBe(1);
    expect(worker.terminated).toBe(false);

    firstHistory.resolve({});
    await drainMicrotasks();
    expect(processCount).toBe(2);
    const results = await batch;
    expect(results.outcomes.map(result => result.status)).toEqual(['started', 'started']);
    expect(worker.terminated).toBe(true);
    expect(worker.requests.some(request => request._tag === 'release')).toBe(false);
  });

  it('frees finished files but keeps a waiting input while the re-encode question is open', async () => {
    const waiting = operation(20);
    const finished = operation(21);
    const answer = deferred<ReadonlySet<string>>();
    const { downloads } = globalThis.browser as {
      downloads: { download: (options: { url: string }) => Promise<number> };
    };
    const download = vi.spyOn(downloads, 'download');
    const approveReencode = vi.fn(() => answer.promise);
    const batch = runSilentVideoBatch(
      [waiting, finished],
      approveReencode,
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      new Set()
    );
    const worker = workerAdapter.instance;
    if (!worker) throw new Error('Expected the batch worker to be created.');
    worker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      if (request._tag === 'inspect') {
        directory.files.set(`${request.operationId}.source.mp4`, ['input']);
        const response = inspected(request.operationId, request.requestId);
        worker.respond(
          request.operationId === waiting.operationId
            ? { ...response, preflight: { ...response.preflight, copyCompatible: false } }
            : response
        );
      }
      if (request._tag === 'process')
        worker.respond(
          SilentProcessed.make({ operationId: request.operationId, requestId: request.requestId })
        );
    };
    await vi.waitFor(() => expect(approveReencode).toHaveBeenCalledOnce());
    await drainMicrotasks();
    const input = `${waiting.operationId}.source.mp4`;
    const ledger = { operationId: waiting.operationId, owner: 'worker', updatedAt: 0 };
    directory.files.set(`${waiting.operationId}.json`, [JSON.stringify(ledger)]);
    const clean = () =>
      removeUnusedFiles(new Set(), () =>
        Promise.resolve({ ids: new Set(), readsExtensionFile: false })
      );
    await clean();
    expect([...directory.files.keys()].sort()).toEqual([`${waiting.operationId}.json`, input]);

    answer.resolve(new Set([waiting.operationId]));
    await expect(batch).resolves.toMatchObject({
      outcomes: [{ status: 'started' }, { status: 'started' }],
    });
    expect(download).toHaveBeenLastCalledWith(expect.objectContaining({ url: `blob:${input}` }));
    await clean();
    expect([...directory.files.keys()]).toEqual([]);
  });

  it('lets go of its files when the re-encode question fails', async () => {
    const target = { ...operation(22), crop: { x: 0, y: 0, width: 0.5, height: 0.5 } };
    const batch = runSilentVideoBatch(
      [target],
      () => Promise.reject(new Error('The page went away.')),
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      new Set()
    );
    const worker = workerAdapter.instance;
    if (!worker) throw new Error('Expected the batch worker to be created.');
    worker.onRequest = request => {
      if (request._tag === 'inspect' && request.requestId && request.operationId)
        worker.respond(inspected(request.operationId, request.requestId));
    };
    await batch;
    directory.files.set(`${target.operationId}.source.mp4`, ['input']);
    await removeUnusedFiles(new Set([target.operationId]), () =>
      Promise.resolve({ ids: new Set(), readsExtensionFile: false })
    );
    expect([...directory.files.keys()]).toEqual([]);
  });

  it('fails the whole batch when temporary storage is unavailable', async () => {
    vi.stubGlobal('navigator', {});
    await expect(
      runSilentVideoBatch(
        [operation(1)],
        () => Promise.resolve(new Set<string>()),
        () => {},
        'https://www.instagram.com/p/example/',
        () => {},
        new Set()
      )
    ).resolves.toMatchObject({
      failure: { code: 'SILENT_STORAGE_UNAVAILABLE', scope: 'batch' },
      outcomes: [{ status: 'not-attempted' }],
    });
  });

  it('processes an inspected video while the next input is still downloading', async () => {
    const operations = [operation(11), operation(12), operation(13)];
    const secondInspection = deferred<void>();
    const batch = runSilentVideoBatch(
      operations,
      () => Promise.resolve(new Set<string>()),
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      new Set()
    );
    const worker = workerAdapter.instance;
    if (!worker) throw new Error('Expected the batch worker to be created.');
    worker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      if (request._tag === 'inspect') {
        if (request.operationId === operations[1]?.operationId) {
          void secondInspection.promise.then(() => {
            if (request.operationId && request.requestId)
              worker.respond(inspected(request.operationId, request.requestId));
          });
          return;
        }
        worker.respond(inspected(request.operationId, request.requestId));
      }
      if (request._tag === 'process') {
        directory.files.set(`${request.requestId}.mp4`, ['silent video']);
        worker.respond(
          SilentProcessed.make({
            operationId: request.operationId,
            requestId: request.requestId,
            opfsName: `${request.requestId}.mp4`,
          })
        );
      }
    };

    await drainMicrotasks();
    expect(
      worker.requests.some(
        request => request._tag === 'process' && request.operationId === operations[0]?.operationId
      )
    ).toBe(true);
    expect(
      worker.requests.some(
        request => request._tag === 'inspect' && request.operationId === operations[1]?.operationId
      )
    ).toBe(true);

    secondInspection.resolve();
    const results = await batch;
    expect(results.outcomes.map(result => result.status)).toEqual([
      'started',
      'started',
      'started',
    ]);
  });

  it('stops inspecting inputs once the processing buffer is full', async () => {
    const operations = [15, 16, 17, 18, 19].map(operation);
    void runSilentVideoBatch(
      operations,
      () => Promise.resolve(new Set<string>()),
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      new Set()
    );
    const worker = workerAdapter.instance;
    if (!worker) throw new Error('Expected the batch worker to be created.');
    worker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      // Processing never answers, so every inspected input keeps holding its slot.
      if (request._tag === 'inspect')
        worker.respond(inspected(request.operationId, request.requestId));
    };

    await drainMicrotasks();
    expect(worker.requests.filter(request => request._tag === 'inspect')).toHaveLength(3);
  });

  it('downloads an already-silent video from its cached input instead of the network', async () => {
    const target = operation(14);
    directory.files.set(`${target.operationId}.source.mp4`, ['already silent']);
    const downloaded: string[] = [];
    globalThis.browser = {
      runtime: {
        getURL: (path: string) => path,
        sendMessage: () => Promise.resolve({}),
        onMessage: { addListener: () => {} },
      },
      downloads: {
        download: ({ url }: { url: string }) => {
          downloaded.push(url);
          return Promise.resolve(nextDownloadId++);
        },
        search: () => Promise.resolve([]),
        onChanged: { addListener: () => {}, removeListener: () => {} },
      },
    };

    const batch = runSilentVideoBatch(
      [target],
      () => Promise.resolve(new Set<string>()),
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      new Set()
    );
    const worker = workerAdapter.instance;
    if (!worker) throw new Error('Expected the batch worker to be created.');
    worker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      if (request._tag === 'inspect')
        worker.respond(inspected(request.operationId, request.requestId));
      if (request._tag === 'process')
        worker.respond(
          SilentProcessed.make({
            operationId: request.operationId,
            requestId: request.requestId,
          })
        );
      if (request._tag === 'release')
        worker.respond(
          SilentReleased.make({ operationId: request.operationId, requestId: request.requestId })
        );
    };

    await expect(batch).resolves.toMatchObject({ outcomes: [{ status: 'started' }] });
    expect(downloaded).toEqual([`blob:${target.operationId}.source.mp4`]);
  });

  it('asks before re-encoding a rotated video that is already silent', async () => {
    const target = { ...operation(15), rotation: 90 as const };
    const approveReencode = vi.fn(() => Promise.resolve(new Set<string>()));
    const batch = runSilentVideoBatch(
      [target],
      approveReencode,
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      new Set()
    );
    const worker = workerAdapter.instance;
    if (!worker) throw new Error('Expected the batch worker to be created.');
    worker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      if (request._tag === 'inspect')
        worker.respond(
          SilentInspected.make({
            preflight: SilentPreflight.make({
              requestId: request.requestId,
              operationId: request.operationId,
              audioTrackCount: 0,
              videoCodec: 'hevc',
              durationSeconds: 1,
              width: 16,
              height: 16,
              copyCompatible: false,
            }),
          })
        );
      if (request._tag === 'release')
        worker.respond(
          SilentReleased.make({ operationId: request.operationId, requestId: request.requestId })
        );
    };

    await expect(batch).resolves.toMatchObject({ outcomes: [{ status: 'skipped' }] });
    expect(approveReencode).toHaveBeenCalledOnce();
  });

  it('asks before cropping a copyable video, then keeps its audio and records a direct export', async () => {
    const crop = { x: 0, y: 0, width: 0.5, height: 0.5 };
    const target = { ...operation(16), mode: 'direct' as const, crop };
    const sent: unknown[] = [];
    const { runtime } = globalThis.browser as { runtime: { sendMessage: unknown } };
    runtime.sendMessage = (message: unknown) => {
      sent.push(message);
      return Promise.resolve({});
    };
    const approveReencode = vi.fn((candidates: readonly { operation: AttemptOperation }[]) =>
      Promise.resolve(new Set(candidates.map(candidate => candidate.operation.operationId)))
    );
    const processed: unknown[] = [];
    const batch = runSilentVideoBatch(
      [target],
      approveReencode,
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      new Set()
    );
    const worker = workerAdapter.instance;
    if (!worker) throw new Error('Expected the batch worker to be created.');
    worker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      if (request._tag === 'inspect')
        worker.respond(inspected(request.operationId, request.requestId));
      if (request._tag === 'process') {
        processed.push(request);
        directory.files.set(`${request.requestId}.mp4`, ['cropped video']);
        worker.respond(
          SilentProcessed.make({
            operationId: request.operationId,
            requestId: request.requestId,
            opfsName: `${request.requestId}.mp4`,
          })
        );
      }
    };

    await expect(batch).resolves.toMatchObject({ outcomes: [{ status: 'started' }] });
    expect(approveReencode).toHaveBeenCalledOnce();
    expect(processed).toEqual([
      expect.objectContaining({ transcode: true, crop, keepAudio: true }),
    ]);
    expect(sent).toEqual([expect.objectContaining({ type: 'RECORD_DIRECT_EXPORT' })]);
  });

  it('preserves a worker failure kind and reason in the batch result', async () => {
    const operationToFail = operation(3);
    const batch = runSilentVideoBatch(
      [operationToFail],
      candidates =>
        Promise.resolve(new Set(candidates.map(candidate => candidate.operation.operationId))),
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      new Set()
    );
    const worker = workerAdapter.instance;
    if (!worker) throw new Error('Expected the batch worker to be created.');
    worker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      if (request._tag === 'inspect' && request.operationId)
        worker.respond(inspected(request.operationId, request.requestId));
      if (request._tag === 'process')
        worker.respond(
          SilentWorkerError.make({
            operationId: request.operationId,
            requestId: request.requestId,
            failure: OperationFailure.make({
              code: 'SILENT_STORAGE_CAPACITY_EXCEEDED',
              phase: 'silent-storage',
              scope: 'item',
            }),
          })
        );
    };

    await expect(batch).resolves.toMatchObject({
      outcomes: [
        {
          requestId: operationToFail.requestId,
          status: 'failed',
          failure: { code: 'SILENT_STORAGE_CAPACITY_EXCEEDED' },
        },
      ],
    });
  });

  it('reuses cached input for an approved re-encode with stable operation and fresh request IDs', async () => {
    const first = operation(4);
    const approved = new Set<string>();
    const firstBatch = runSilentVideoBatch(
      [first],
      candidates =>
        Promise.resolve(new Set(candidates.map(candidate => candidate.operation.operationId))),
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      approved
    );
    const firstWorker = workerAdapter.instance;
    if (!firstWorker) throw new Error('Expected the first worker to be created.');
    firstWorker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      if (request._tag === 'inspect')
        firstWorker.respond(inspected(request.operationId, request.requestId));
      if (request._tag === 'process')
        firstWorker.respond(
          SilentWorkerError.make({
            operationId: request.operationId,
            requestId: request.requestId,
            failure: OperationFailure.make({
              code: 'SILENT_COPY_FAILED',
              phase: 'silent-copy',
              scope: 'item',
            }),
          })
        );
    };
    await expect(firstBatch).resolves.toMatchObject({
      outcomes: [{ status: 'failed', failure: { code: 'SILENT_COPY_FAILED' } }],
    });

    approved.add(first.operationId);
    const second = {
      ...first,
      requestId: RequestIdSchema.make('00000000-0000-4000-8000-000000000104'),
    };
    const secondBatch = runSilentVideoBatch(
      [second],
      candidates =>
        Promise.resolve(new Set(candidates.map(candidate => candidate.operation.operationId))),
      () => {},
      'https://www.instagram.com/p/example/',
      () => {},
      approved
    );
    const secondWorker = workerAdapter.instance;
    if (!secondWorker) throw new Error('Expected the second worker to be created.');
    secondWorker.onRequest = request => {
      if (!request.requestId || !request.operationId) return;
      if (request._tag === 'inspect')
        secondWorker.respond(inspected(request.operationId, request.requestId));
      if (request._tag === 'process')
        secondWorker.respond(
          SilentProcessed.make({
            operationId: request.operationId,
            requestId: request.requestId,
          })
        );
      if (request._tag === 'release')
        secondWorker.respond(
          SilentReleased.make({
            operationId: request.operationId,
            requestId: request.requestId,
          })
        );
    };
    await expect(secondBatch).resolves.toMatchObject({ outcomes: [{ status: 'started' }] });
    const identity = { operationId: first.operationId, requestId: second.requestId };
    expect(secondWorker.requests).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ _tag: 'inspect', useCachedInput: true, ...identity }),
        expect.objectContaining({ _tag: 'process', transcode: true, ...identity }),
      ])
    );
  });
});
