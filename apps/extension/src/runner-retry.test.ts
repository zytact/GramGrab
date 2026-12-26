// @vitest-environment jsdom

import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  DirectExport,
  ExportOperation,
  FrameExport,
  HumanItemNumber,
  InstantsExport,
  OperationId,
  SilentExport,
  type ExportMode,
} from '@gramgrab/protocol';
import { createExtensionHarness, json, type ExtensionHarness } from './test/extension-harness.ts';
import { silentBrowser } from './test/processing-browser.ts';
import { workerAdapter } from './test/silent-browser.ts';
import type { MessageResponse } from './messaging/contracts.ts';

const readFeed = (name: string): { data: { xdt_get_quick_snaps: Record<string, unknown> } } =>
  JSON.parse(readFileSync(`apps/extension/src/effect/__fixtures__/${name}`, 'utf8'));

function feedOf(...names: readonly string[]) {
  const feed = readFeed('instants-video.json');
  feed.data.xdt_get_quick_snaps.items_ordered_by_time = names.map((name, index) => {
    const items = readFeed(name).data.xdt_get_quick_snaps.items_ordered_by_time;
    if (!Array.isArray(items)) throw new Error('Expected fixture items.');
    return { ...items[0], id: `media-${index}`, strong_id__: `media-${index}` };
  });
  return feed;
}

const exportOf = (...modes: readonly ExportMode[]) =>
  InstantsExport.make({
    operations: modes.map((mode, index) =>
      ExportOperation.make({
        operationId: OperationId.make(`00000000-0000-4000-8000-00000000000${index}`),
        itemNumber: HumanItemNumber.make(index + 1),
        mode,
      })
    ),
  });

const silent = SilentExport.make({ reencode: 'allow' });
const direct = DirectExport.make({});

describe('an export whose runner dies', () => {
  let harness: ExtensionHarness;

  beforeEach(async () => {
    vi.unstubAllGlobals();
    harness = createExtensionHarness();
    await harness.loadWorker();
    await harness.loadRunner();
    let tabId = 1;
    harness.browser.windows.create.mockImplementation(async () => {
      await harness.loadRunner(++tabId);
      return { id: tabId, tabs: [] };
    });
  });

  function killFirstRunner(releaseLocks = () => {}) {
    const death = Promise.withResolvers<never>();
    const deliver = harness.browser.tabs.sendMessage.getMockImplementation();
    if (!deliver) throw new Error('Expected the harness runner.');
    harness.browser.tabs.sendMessage.mockImplementationOnce((tabId, message) =>
      Promise.race([deliver(tabId, message), death.promise])
    );
    return () => {
      releaseLocks();
      death.reject(new Error('The message channel closed.'));
    };
  }

  async function historyItems() {
    const { entries } = await harness.send<MessageResponse<'GET_DOWNLOAD_HISTORY'>>({
      type: 'GET_DOWNLOAD_HISTORY',
    });
    return entries
      .flatMap(entry => ('itemIndex' in entry ? [entry.itemIndex] : []))
      .toSorted((a, b) => a - b);
  }

  async function runExport(command: InstantsExport) {
    const event = await harness.command(command);
    if (event._tag !== 'Completed' || event.result._tag !== 'ExportResult')
      throw new Error(`Expected an export result, got ${JSON.stringify(event)}.`);
    return event.result;
  }

  const succeeded = (itemNumber: number) =>
    expect.objectContaining({ _tag: 'ItemSucceeded', itemNumber });

  it('retries only what was not handed over, and still reports every item', async () => {
    harness.setFetch(() =>
      json(feedOf('instants-video.json', 'instants-photo.json', 'instants-photo.json'))
    );
    const { locks } = silentBrowser();
    const answering = workerAdapter.onCreate;
    workerAdapter.onCreate = () => {
      workerAdapter.onCreate = answering;
    };
    const kill = killFirstRunner(locks.closeHolders);

    const finished = runExport(exportOf(silent, direct, direct));
    await vi.waitFor(async () => expect(await historyItems()).toEqual([1, 2]));
    kill();

    const { outcomes } = await finished;
    expect(outcomes).toEqual([succeeded(2), succeeded(3), succeeded(1)]);
    expect(harness.downloads).toHaveLength(3);
    expect(await historyItems()).toEqual([0, 1, 2]);
    expect(harness.browser.windows.create).toHaveBeenCalledTimes(2);
  });

  it('counts a repeated report once and ignores other tabs and other exports', async () => {
    harness.setFetch(() => json(feedOf('instants-photo.json', 'instants-photo.json')));
    const command = exportOf(FrameExport.make({ timestampSeconds: 1 }), direct);
    const report = (tab: number, operationId: string | undefined, itemNumber: number) =>
      harness.send(
        {
          type: 'RUNNER_SETTLED',
          outcomes: [
            { _tag: 'ItemSucceeded', operationId, itemNumber, mediaIdentity: { itemIndex: 0 } },
          ],
        },
        { tab: { id: tab } }
      );
    const [first, second] = command.operations;
    harness.browser.tabs.sendMessage.mockImplementationOnce(async tabId => {
      await report(tabId, first?.operationId, 1);
      await report(tabId, first?.operationId, 1);
      await report(tabId, '00000000-0000-4000-8000-000000000009', 9);
      await report(tabId + 7, second?.operationId, 2);
      throw new Error('The message channel closed.');
    });

    const { outcomes } = await runExport(command);

    expect(outcomes).toEqual([succeeded(1), succeeded(2)]);
    expect(harness.downloads).toHaveLength(1);
  });

  it('opens no second runner when everything was handed over', async () => {
    harness.setFetch(() => json(feedOf('instants-photo.json', 'instants-photo.json')));
    const kill = killFirstRunner();
    const deliver = harness.browser.runtime.sendMessage.getMockImplementation();
    if (!deliver) throw new Error('Expected the harness worker.');
    harness.browser.runtime.sendMessage.mockImplementation(message => {
      const answered = deliver(message);
      if (JSON.stringify(message).includes('RUNNER_SETTLED')) kill();
      return answered;
    });

    const event = await harness.command(
      exportOf(FrameExport.make({ timestampSeconds: 1 }), direct)
    );

    expect(event).toMatchObject({
      _tag: 'Completed',
      result: { outcomes: [{ itemNumber: 1 }, { itemNumber: 2 }] },
    });
    expect(harness.downloads).toHaveLength(2);
    expect(await historyItems()).toEqual([0, 1]);
    expect(harness.browser.windows.create).toHaveBeenCalledOnce();
  });

  it('retries the whole command when nothing had started', async () => {
    harness.setFetch(() => json(feedOf('instants-video.json', 'instants-photo.json')));
    silentBrowser();
    harness.browser.tabs.sendMessage.mockRejectedValueOnce(new Error('No receiver.'));
    const command = exportOf(silent, direct);

    const event = await harness.command(command);

    expect(event).toMatchObject({
      _tag: 'Completed',
      result: { outcomes: [{ _tag: 'ItemSucceeded' }, { _tag: 'ItemSucceeded' }] },
    });
    expect(harness.browser.tabs.sendMessage).toHaveBeenCalledTimes(2);
    expect(harness.browser.tabs.sendMessage).toHaveBeenLastCalledWith(
      3,
      expect.objectContaining({
        command: expect.objectContaining({
          operations: command.operations.map(({ operationId }) =>
            expect.objectContaining({ operationId })
          ),
        }),
      })
    );
    expect(harness.downloads).toHaveLength(2);
    expect(await historyItems()).toEqual([0, 1]);
  });
});

describe('an export whose media lookup fails', () => {
  it.each([
    [401, 'IG_NOT_AUTHENTICATED'],
    [429, 'IG_RATE_LIMITED'],
  ])('rejects a frame export with what Instagram answered: %i as %s', async (status, code) => {
    vi.unstubAllGlobals();
    const harness = createExtensionHarness();
    await harness.loadWorker();
    harness.browser.windows.create.mockImplementation(async () => {
      await harness.loadRunner();
      return { id: 2, tabs: [{ id: 1 }] };
    });
    harness.setFetch(() => json({}, status));

    const event = await harness.command(exportOf(FrameExport.make({ timestampSeconds: 1 })));

    expect(event).toMatchObject({
      _tag: 'Rejected',
      failure: { _tag: 'CommandFailure', failure: { code, scope: 'batch' } },
    });
    expect(harness.browser.windows.create).not.toHaveBeenCalled();
  });
});
