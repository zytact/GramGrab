import { Effect, Layer } from 'effect';
import { describe, expect, it, vi } from 'vite-plus/test';
import { executorFor, processesVideo, type AttemptOperation } from './attempt.ts';
import {
  DownloadAcceptedResult,
  DownloadMediaResponse,
  OperationBatchOutcome,
  type DownloadOperation,
  type DownloadOperationResult,
} from './contracts.ts';
import {
  executeExportPlan,
  ExportCandidate,
  ExportEvents,
  ExportExecution,
  ExportPlan,
  planExportOperations,
} from './coordinator.ts';

const candidate = (overrides: Partial<ExportCandidate> = {}) =>
  ExportCandidate.make({
    index: 0,
    type: 'video',
    url: 'https://cdn.example/video.mp4',
    filenameHint: 'post',
    selected: true,
    frameEnabled: false,
    frameTimestampSeconds: 0,
    removeAudio: false,
    ...overrides,
  });

const started = ({ operationId, requestId }: DownloadOperation) =>
  DownloadAcceptedResult.make({ operationId, requestId, status: 'started' });

describe('export coordinator planning', () => {
  it('routes each crop to the executor that can make it', () => {
    const crop = { x: 0, y: 0, width: 0.5, height: 0.5 };
    const operations = planExportOperations([
      candidate({ crop, frameEnabled: true, frameDurationSeconds: 8 }),
      candidate({ index: 1, crop }),
      candidate({ index: 2, crop, removeAudio: true }),
      candidate({ index: 3, crop, type: 'image' }),
      candidate({ index: 4, rotation: 90 }),
    ]);

    expect(operations.map(executorFor)).toEqual([
      'frame',
      'video',
      'video',
      'modified',
      'modified',
    ]);
    expect(operations.map(processesVideo)).toEqual([false, true, true, false, true]);
  });

  it('plans only selected items with stable display and media identity', () => {
    const operations = planExportOperations([
      candidate({ itemIndex: 4, mediaId: 'media-1' }),
      candidate({ index: 1, selected: false }),
    ]);

    expect(operations).toHaveLength(1);
    expect(operations[0]).toMatchObject({
      itemIndex: 4,
      mediaId: 'media-1',
      displayIndex: 0,
      mode: 'direct',
      filename: 'post_1.mp4',
    });
  });

  it('gives silent export precedence over frame export', () => {
    const [operation] = planExportOperations([
      candidate({
        frameEnabled: true,
        frameTimestampSeconds: 7,
        frameDurationSeconds: 10,
        removeAudio: true,
      }),
    ]);

    expect(operation).toMatchObject({ mode: 'silent', filename: 'post_1_silent.mp4' });
    expect(operation).not.toHaveProperty('frameTimestampSeconds');
  });

  it('clamps frame timestamps and creates the frame filename', () => {
    const [operation] = planExportOperations([
      candidate({ frameEnabled: true, frameTimestampSeconds: 12, frameDurationSeconds: 8 }),
    ]);

    expect(operation?.mode).toBe('frame');
    expect(operation?.frameTimestampSeconds).toBeLessThan(8);
    expect(operation?.filename).toMatch(/^post_frame_/u);
  });

  it('hands over every other item while a video is still being prepared', async () => {
    const operations = planExportOperations([
      candidate({ removeAudio: true }),
      candidate({ index: 1, type: 'image' }),
      candidate({ index: 2, frameEnabled: true, frameDurationSeconds: 8 }),
      candidate({ index: 3, rotation: 90 }),
    ]);
    const video = Promise.withResolvers<OperationBatchOutcome>();
    const settled: DownloadOperationResult[] = [];
    const execution = Layer.succeed(ExportExecution, {
      frame: async operation => started(operation),
      direct: async direct => DownloadMediaResponse.make({ results: direct.map(started) }),
      modified: async operation => started(operation),
      video: () => video.promise,
    });
    const events = Layer.succeed(ExportEvents, {
      progress: vi.fn(),
      settle: results => settled.push(...results),
    });

    const finished = Effect.runPromise(
      executeExportPlan(ExportPlan.make({ operations }), new Set()).pipe(
        Effect.provide(Layer.merge(execution, events))
      )
    );
    const [silent, ...others] = operations.map(started);
    if (!silent) throw new Error('Expected a silent operation.');

    await vi.waitFor(() => expect(settled).toHaveLength(others.length));
    expect(settled).toEqual(expect.arrayContaining(others));

    video.resolve(OperationBatchOutcome.make({ outcomes: [silent] }));
    await finished;
    expect(settled).toHaveLength(operations.length);
    expect(settled.at(-1)).toEqual(silent);
  });

  it('keeps a photo result when the video batch rejects', async () => {
    const operations = planExportOperations([
      candidate({ removeAudio: true }),
      candidate({ index: 1, type: 'image' }),
    ]);
    const settled: DownloadOperationResult[] = [];
    const execution = Layer.succeed(ExportExecution, {
      frame: vi.fn(),
      direct: async direct => DownloadMediaResponse.make({ results: direct.map(started) }),
      modified: vi.fn(),
      video: async () => {
        throw new Error('inspection failed');
      },
    });
    const events = Layer.succeed(ExportEvents, {
      progress: vi.fn(),
      settle: results => settled.push(...results),
    });

    await Effect.runPromise(
      executeExportPlan(ExportPlan.make({ operations }), new Set()).pipe(
        Effect.provide(Layer.merge(execution, events))
      )
    );

    expect(
      operations.map(operation =>
        settled.filter(result => result.operationId === operation.operationId)
      )
    ).toMatchObject([
      [{ status: 'failed', failure: { code: 'SILENT_UNEXPECTED_FAILURE' } }],
      [{ status: 'started' }],
    ]);
  });

  it('settles each frame as soon as it is ready', async () => {
    const operations = planExportOperations([
      candidate({ frameEnabled: true, frameDurationSeconds: 8 }),
      candidate({ index: 1, frameEnabled: true, frameDurationSeconds: 8 }),
    ]);
    const [quick, slow] = operations;
    if (!quick || !slow) throw new Error('Expected two frame operations.');
    const waiting = Promise.withResolvers<void>();
    const settled: DownloadOperationResult[] = [];
    const execution = Layer.succeed(ExportExecution, {
      frame: async operation => {
        if (operation.requestId === slow.requestId) await waiting.promise;
        return started(operation);
      },
      direct: vi.fn(),
      modified: vi.fn(),
    });
    const events = Layer.succeed(ExportEvents, {
      progress: vi.fn(),
      settle: results => settled.push(...results),
    });

    const finished = Effect.runPromise(
      executeExportPlan(ExportPlan.make({ operations }), new Set()).pipe(
        Effect.provide(Layer.merge(execution, events))
      )
    );
    await vi.waitFor(() => expect(settled).toEqual([started(quick)]));

    waiting.resolve();
    await finished;
    expect(settled).toEqual([started(quick), started(slow)]);
  });

  it('hands modified direct items to the modified executor and the rest to one direct batch', async () => {
    const operations = planExportOperations([
      candidate({ type: 'image', rotation: 90 }),
      candidate({ index: 1, type: 'image' }),
      candidate({ index: 2, frameEnabled: true, frameDurationSeconds: 8, rotation: 180 }),
      candidate({ index: 3, type: 'image', crop: { x: 0, y: 0, width: 0.5, height: 0.5 } }),
    ]);
    const direct = vi.fn(async () => DownloadMediaResponse.make({ results: [] }));
    const modified = vi.fn(async (operation: AttemptOperation) => started(operation));
    const frame = vi.fn(async (operation: AttemptOperation) => started(operation));
    const execution = Layer.succeed(ExportExecution, { frame, direct, modified });
    const events = Layer.succeed(ExportEvents, { progress: vi.fn(), settle: vi.fn() });

    await Effect.runPromise(
      executeExportPlan(ExportPlan.make({ operations }), new Set()).pipe(
        Effect.provide(Layer.merge(execution, events))
      )
    );

    expect(modified).toHaveBeenCalledWith(
      expect.objectContaining({ displayIndex: 0, rotation: 90 })
    );
    expect(modified).toHaveBeenCalledWith(
      expect.objectContaining({ displayIndex: 3, crop: expect.any(Object) })
    );
    expect(direct).toHaveBeenCalledWith([expect.objectContaining({ displayIndex: 1 })]);
    expect(frame).toHaveBeenCalledWith(expect.objectContaining({ displayIndex: 2, rotation: 180 }));
  });
});
