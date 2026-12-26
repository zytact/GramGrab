import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  Export,
  ExportOperation,
  HumanItemNumber,
  OperationId,
  SilentExport,
} from '@gramgrab/protocol';
import { createExtensionHarness, type ExtensionHarness } from '../test/extension-harness.ts';
import { createMemoryDirectory } from '../test/silent-browser.ts';
import { ALARM_NAME } from '../watch/scheduler.ts';

const HOUR = 60 * 60 * 1000;
const savedBrowser = globalThis.browser;
let harness: ExtensionHarness;
let directory: ReturnType<typeof createMemoryDirectory>;

beforeEach(async () => {
  directory = createMemoryDirectory();
  vi.stubGlobal('navigator', {
    storage: { getDirectory: () => Promise.resolve(directory) },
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

const remaining = () => [...directory.files.keys()];

async function wake() {
  harness.browser.downloads.search.mockClear();
  harness.fireAlarm(ALARM_NAME);
  await vi.waitFor(() =>
    expect(harness.browser.downloads.search).toHaveBeenCalledWith({ state: 'in_progress' })
  );
  await new Promise(resolve => setTimeout(resolve));
}

describe('temporary file cleanup', () => {
  it.each(['complete', 'interrupted'] as const)(
    'deletes only the files of a download that is %s',
    async state => {
      const settled = await startDownload('settled');
      const reading = await startDownload('reading');

      harness.settleDownload(settled.downloadId, state);

      await vi.waitFor(() => expect(remaining()).toEqual(reading.names));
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
    harness.settleDownload(downloadId, 'complete');
    await vi.waitFor(() => expect(remaining()).toEqual([names[1], names[2]]));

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

    harness.settleDownload(downloadId, 'complete');
    await vi.waitFor(() => expect(remaining()).toEqual([]));
  });

  it('keeps a file set whose ledger is still being written', async () => {
    directory.files.set('writing.source.mp4', ['input']);
    directory.files.set('writing.json', []);
    await wake();
    expect(remaining()).toEqual(['writing.source.mp4', 'writing.json']);
  });

  it('deletes the files of a cancelled export once its runner closes', async () => {
    const operationId = OperationId.make('00000000-0000-4000-8000-000000000001');
    const retryable = writeFiles('retryable', { owner: 'worker' });
    harness.browser.tabs.sendMessage.mockReturnValue(new Promise(() => {}));
    void harness.command(
      Export.make({
        sourceUrl: 'https://www.instagram.com/p/example/',
        operations: [
          ExportOperation.make({
            operationId,
            itemNumber: HumanItemNumber.make(1),
            mode: SilentExport.make({ reencode: 'allow' }),
          }),
        ],
      })
    );
    await vi.waitFor(() => expect(harness.browser.windows.create).toHaveBeenCalled());
    await harness.send({ type: 'RUNNER_READY' }, { tab: { id: 1 } });
    await vi.waitFor(() => expect(harness.browser.tabs.sendMessage).toHaveBeenCalled());
    writeFiles(operationId, { owner: 'worker' });

    const [accepted] = harness.nativeMessages as { requestId: string }[];
    harness.cancel(accepted!.requestId);

    await vi.waitFor(() => expect(remaining()).toEqual(retryable));
    expect(harness.browser.windows.remove).toHaveBeenCalledWith(2);
  });
});
