import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  Export,
  ExportOperation,
  HumanItemNumber,
  OperationId,
  SilentExport,
} from '@gramgrab/protocol';
import restVideo from '../effect/__fixtures__/shortcode-rest-video.json';
import { createExtensionHarness, json, type ExtensionHarness } from '../test/extension-harness.ts';
import { createMemoryDirectory, createMemoryLocks } from '../test/silent-browser.ts';
import { claimTemporaryFiles } from './opfs.ts';
import { ALARM_NAME } from '../watch/scheduler.ts';

const HOUR = 60 * 60 * 1000;
const savedBrowser = globalThis.browser;
let harness: ExtensionHarness;
let directory: ReturnType<typeof createMemoryDirectory>;

beforeEach(async () => {
  directory = createMemoryDirectory();
  vi.stubGlobal('navigator', {
    storage: { getDirectory: () => Promise.resolve(directory) },
    locks: createMemoryLocks(),
  });
  harness = createExtensionHarness();
  await harness.loadWorker();
});

afterEach(() => {
  vi.unstubAllGlobals();
  globalThis.browser = savedBrowser;
});

function writeFiles(operationId: string, ledger: object) {
  const names = [`${operationId}.source.mp4`, `${operationId}.mp4`, `${operationId}.json`];
  directory.files.set(names[0]!, ['input']);
  directory.files.set(names[1]!, ['output']);
  directory.files.set(names[2]!, [
    JSON.stringify({ operationId, updatedAt: Date.now(), ...ledger }),
  ]);
  return names;
}

async function startDownload(operationId: string) {
  const downloadId = await harness.browser.downloads.download({
    url: `blob:chrome-extension://test/${operationId}`,
  });
  return { downloadId, names: writeFiles(operationId, { owner: 'download', downloadId }) };
}

function settleDownload(downloadId: number, state: 'complete' | 'interrupted') {
  harness.downloads.find(download => download.id === downloadId)!.state = state;
}

const remaining = () => [...directory.files.keys()];

const settle = () => new Promise(resolve => setTimeout(resolve));

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(complete => {
    resolve = complete;
  });
  return { promise, resolve };
}

const silentExport = (operationId: OperationId) =>
  Export.make({
    sourceUrl: `https://www.instagram.com/p/${restVideo.items[0]!.code}/`,
    operations: [
      ExportOperation.make({
        operationId,
        itemNumber: HumanItemNumber.make(1),
        mode: SilentExport.make({ reencode: 'allow' }),
      }),
    ],
  });

async function exportSilent(operationId: OperationId, runners: number) {
  harness.setFetch(() => json(restVideo));
  void harness.command(silentExport(operationId));
  await vi.waitFor(() => expect(harness.browser.windows.create).toHaveBeenCalledTimes(runners));
  await harness.send({ type: 'RUNNER_READY' }, { tab: { id: 1 } });
  await vi.waitFor(() => expect(harness.browser.tabs.sendMessage).toHaveBeenCalledTimes(runners));
}

async function wake() {
  harness.browser.downloads.search.mockClear();
  harness.fireAlarm(ALARM_NAME);
  await vi.waitFor(() =>
    expect(harness.browser.downloads.search).toHaveBeenCalledWith({ state: 'in_progress' })
  );
  await settle();
}

describe('temporary file cleanup', () => {
  it.each(['complete', 'interrupted'] as const)(
    'deletes only the files of a download that is %s',
    async state => {
      const settled = await startDownload('settled');
      const reading = await startDownload('reading');

      settleDownload(settled.downloadId, state);
      await wake();
      expect(remaining()).toEqual(reading.names);
    }
  );

  it('deletes files of a download that settled while the worker slept', async () => {
    await startDownload('slept');
    harness.downloads[0]!.state = 'complete';
    await harness.loadWorker();
    await wake();
    expect(remaining()).toEqual([]);
  });

  it('deletes files whose download record was erased', async () => {
    writeFiles('erased', { owner: 'download', downloadId: 404 });
    await wake();
    expect(remaining()).toEqual([]);
  });

  it('retries a locked file set on the next wake', async () => {
    const { downloadId, names } = await startDownload('locked');
    directory.locked.add(names[1]!);
    settleDownload(downloadId, 'complete');
    await wake();
    expect(remaining()).toEqual([names[1], names[2]]);

    directory.locked.clear();
    await wake();
    expect(remaining()).toEqual([]);
  });

  it('keeps a retryable input for a day, then deletes it', async () => {
    const recent = writeFiles('recent', { owner: 'worker', updatedAt: Date.now() - 23 * HOUR });
    writeFiles('stale', { owner: 'worker', updatedAt: Date.now() - 25 * HOUR });
    await wake();
    expect(remaining()).toEqual(recent);
  });

  it('keeps files without a recorded owner while any extension file is downloading', async () => {
    const stale = writeFiles('stale', { owner: 'worker', updatedAt: Date.now() - 25 * HOUR });
    const { downloadId, names } = await startDownload('reading');
    await wake();
    expect(remaining()).toEqual([...stale, ...names]);

    settleDownload(downloadId, 'complete');
    await wake();
    expect(remaining()).toEqual([]);
  });

  it('keeps a file set whose ledger is still being written', async () => {
    directory.files.set('writing.source.mp4', ['input']);
    directory.files.set('writing.json', []);
    await wake();
    expect(remaining()).toEqual(['writing.source.mp4', 'writing.json']);
  });

  it('waits for a batch to finish before judging its files', async () => {
    const { downloadId, names } = await startDownload('retried');
    settleDownload(downloadId, 'interrupted');
    const claim = await claimTemporaryFiles(['retried']);
    harness.fireAlarm(ALARM_NAME);
    await settle();
    expect(remaining()).toEqual(names);

    writeFiles('retried', { owner: 'worker' });
    claim.releaseAll();
    await wake();
    expect(remaining()).toEqual(names);
  });

  it('keeps the files of a video that a batch lists twice until both are finished', async () => {
    const names = writeFiles('twice', { owner: 'worker', updatedAt: Date.now() - 25 * HOUR });
    const retryable = writeFiles('retryable', { owner: 'worker' });
    const files = await claimTemporaryFiles(['twice', 'twice']);

    files.release('twice');
    await wake();
    expect(remaining()).toEqual([...names, ...retryable]);

    files.release('twice');
    await wake();
    expect(remaining()).toEqual(retryable);
  });

  it('keeps a download that starts while a pass is running', async () => {
    const { downloadId, names } = await startDownload('retried');
    settleDownload(downloadId, 'complete');
    const search = deferred<typeof harness.downloads>();
    harness.browser.downloads.search.mockReturnValueOnce(search.promise);
    harness.fireAlarm(ALARM_NAME);
    await vi.waitFor(() => expect(harness.browser.downloads.search).toHaveBeenCalled());
    const batch = claimTemporaryFiles(['retried']).then(async claim => {
      await startDownload('retried');
      claim.releaseAll();
    });
    await settle();
    search.resolve([]);
    await batch;
    await settle();
    expect(remaining()).toEqual(names);
  });

  it('deletes the files of a cancelled export once its runner closes', async () => {
    const operationId = OperationId.make('00000000-0000-4000-8000-000000000001');
    const retryable = writeFiles('retryable', { owner: 'worker' });
    const closing = deferred<undefined>();
    harness.browser.windows.remove.mockReturnValueOnce(closing.promise);
    harness.browser.tabs.sendMessage.mockReturnValue(new Promise(() => {}));
    await exportSilent(operationId, 1);
    const names = writeFiles(operationId, { owner: 'worker' });

    const [accepted] = harness.nativeMessages as { requestId: string }[];
    harness.cancel(accepted!.requestId);
    await settle();
    expect(remaining()).toEqual([...retryable, ...names]);

    closing.resolve(undefined);
    await vi.waitFor(() => expect(remaining()).toEqual(retryable));
    expect(harness.browser.windows.remove).toHaveBeenCalledTimes(1);
  });

  it('deletes cancelled files on a later wake when a download was active at the close', async () => {
    const operationId = OperationId.make('00000000-0000-4000-8000-000000000003');
    const reading = await startDownload('reading');
    harness.browser.tabs.sendMessage.mockReturnValue(new Promise(() => {}));
    await exportSilent(operationId, 1);
    const names = writeFiles(operationId, { owner: 'worker' });
    const [accepted] = harness.nativeMessages as { requestId: string }[];
    harness.cancel(accepted!.requestId);
    await wake();
    expect(remaining()).toEqual([...reading.names, ...names]);

    settleDownload(reading.downloadId, 'complete');
    await wake();
    expect(remaining()).toEqual([]);
  });

  it('keeps the files of a retry that reuses the ID of a finished export', async () => {
    const operationId = OperationId.make('00000000-0000-4000-8000-000000000002');
    harness.browser.tabs.sendMessage.mockResolvedValueOnce({
      _tag: 'ExportResult',
      outcomes: [],
    });
    await exportSilent(operationId, 1);
    harness.browser.tabs.sendMessage.mockReturnValue(new Promise(() => {}));
    await exportSilent(operationId, 2);
    const claim = await claimTemporaryFiles([operationId]);
    const names = writeFiles(operationId, { owner: 'worker' });

    harness.fireAlarm(ALARM_NAME);
    await settle();
    expect(remaining()).toEqual(names);
    claim.releaseAll();
  });
});
