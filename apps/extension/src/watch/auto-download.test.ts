import { createHash, webcrypto } from 'node:crypto';
import { Schema } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  AccountIdSelector,
  WatchAdd,
  WatchCheck,
  WatchInboxList,
  WatchList,
  WatchLifecycle,
  WatchRecover,
  type WatchAction,
  type WatchCommand,
} from '@gramgrab/protocol';
import type { WatchCommandResponse } from '../messaging/contracts.ts';
import { createExtensionHarness, type ExtensionHarness } from '../test/extension-harness.ts';
import {
  TARGET,
  avatarProfile,
  createWatchInstagram,
  isHomePage,
  postsPage,
  restMedia,
} from '../test/watch-instagram.ts';
import { WatchStore, type Watch } from './contracts.ts';

const START = Date.UTC(2026, 9, 1, 12);
const MINUTE = 60_000;
let harness: ExtensionHarness;
let instagram: ReturnType<typeof createWatchInstagram>;
const savedBrowser = globalThis.browser;
const savedFetch = globalThis.fetch;

beforeEach(async () => {
  vi.useFakeTimers({ now: START });
  vi.spyOn(Math, 'random').mockReturnValue(0);
  vi.stubGlobal('crypto', webcrypto);
  vi.spyOn(webcrypto.subtle, 'digest').mockImplementation(async (_algorithm, input) => {
    const bytes = ArrayBuffer.isView(input)
      ? new Uint8Array(input.buffer, input.byteOffset, input.byteLength)
      : new Uint8Array(input);
    return Uint8Array.from(createHash('sha256').update(bytes).digest()).buffer;
  });
  harness = createExtensionHarness();
  instagram = createWatchInstagram();
  harness.setFetch(instagram.handle);
  harness.grantedPermissions.add('notifications');
  await harness.loadWorker();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  globalThis.browser = savedBrowser;
  globalThis.fetch = savedFetch;
});

async function until(done: () => boolean) {
  for (let turn = 0; turn < 600; turn++) {
    if (done()) return;
    await vi.advanceTimersByTimeAsync(1000);
  }
  throw new Error('Worker did not settle within ten minutes.');
}

async function run(command: WatchCommand) {
  let answer: WatchCommandResponse | undefined;
  void harness.send<WatchCommandResponse>({ type: 'WATCH_COMMAND', command }).then(response => {
    answer = response;
  });
  await until(() => answer !== undefined);
  if (!answer?.result) throw new Error(JSON.stringify(answer?.failure));
  return answer.result;
}

const store = () =>
  Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'), {
    onExcessProperty: 'error',
  });
const discovery = () => store().watches[0]!.discoveries[0]!;
const children = () => discovery().download!.children;
const check = async () => {
  await vi.advanceTimersByTimeAsync(5 * MINUTE);
  return run(WatchCheck.make({ watches: [AccountIdSelector.make({ accountId: TARGET.id })] }));
};

async function discover(actions: readonly WatchAction[] = ['download', 'collect', 'notify']) {
  await run(
    WatchAdd.make({ target: TARGET.username, kinds: ['posts'], actions, acceptUnattended: true })
  );
  await check();
  expect(harness.downloads).toHaveLength(0);
  const post = { id: '500', takenAt: Math.floor(Date.now() / 1000) + 60, children: ['501', '502'] };
  instagram.state.posts = { '': postsPage([post]) };
  instagram.state.media.C500 = restMedia(post);
  return check;
}

const collects = () => store().watches[0]!.discoveries.map(entry => entry.collect);

async function seedPending(count: number, actions: readonly WatchAction[] = ['collect']) {
  await discover(actions);
  const watch = store().watches[0]!;
  const now = Date.now();
  const takenAt = Math.floor(now / 1000);
  const discoveries = Array.from({ length: count }, (_, index) => ({
    id: crypto.randomUUID(),
    checkId: crypto.randomUUID(),
    discoveredAt: now,
    ref: {
      _tag: 'Post' as const,
      mediaId: String(600 + index),
      shortcode: `C${600 + index}`,
      mediaType: 'video' as const,
      takenAt,
    },
    collect: { status: 'pending' as const },
    ...(actions.includes('download')
      ? { download: { children: [{ status: 'pending' as const }], dismissed: false } }
      : {}),
  }));
  for (const { ref } of discoveries)
    instagram.state.media[ref.shortcode] = restMedia({ id: ref.mediaId, takenAt });
  harness.local.write('watch-store', { version: 2, watches: [{ ...watch, discoveries }] });
  await harness.loadWorker();
  return { watch, discoveries };
}

async function act(watch: Watch) {
  const { runActions } = await import('./auto-download.ts');
  let settled = false;
  const work = runActions(watch.id, watch.viewerId).finally(() => (settled = true));
  await until(() => settled);
  await work;
}

const recover = (
  operation: 'retry' | 'dismiss' | 'confirm' | 'download-again',
  action: 'download' | 'collect' | 'notify' = 'download',
  child?: number
) =>
  run(
    WatchRecover.make({
      action,
      operation,
      entryIds: [discovery().id],
      ...(child === undefined ? {} : { child }),
    })
  );

async function resume() {
  await harness.loadWorker();
  harness.fireAlarm('watch-pump');
  await until(() =>
    children().every(child => child.status !== 'starting' && child.status !== 'pending')
  );
}

async function interrupted(keepBrowserRecord: boolean) {
  const find = await discover(['download']);
  const { browser } = await import('../lib/browser.ts');
  const original = vi.mocked(browser.downloads.download).getMockImplementation()!;
  const download = vi.spyOn(browser.downloads, 'download').mockImplementation(async options => {
    const id = await original(options);
    harness.local.failWrites = true;
    return id;
  });
  await find();
  expect(children()[0]?.status).toBe('starting');
  expect(harness.downloads).toHaveLength(1);
  if (!keepBrowserRecord) harness.downloads.splice(0);
  harness.local.failWrites = false;
  download.mockRestore();
  await resume();
}

describe('Watch auto-download and recovery', () => {
  it('announces a delayed action failure once, including after worker reload', async () => {
    const find = await discover();
    for (let index = 0; index < 3; index++)
      await harness.browser.downloads.download({ url: 'https://cdn.invalid/person.mp4' });
    await find();
    expect(children().map(child => child.status)).toEqual(['pending', 'pending']);
    expect(harness.notifications.size).toBe(1);
    for (const download of harness.downloads) download.state = 'complete';
    harness.failDownloads(new Error('network failed'));
    await resume();
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(children().every(child => child.status === 'failed')).toBe(true);
    expect(harness.notifications.size).toBe(2);
    expect([...harness.notifications.values()].at(-1)?.message).toContain('Download:');

    await harness.loadWorker();
    harness.fireAlarm('watch-pump');
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(harness.notifications.size).toBe(2);
  });

  it('announces a retried failure that changes during notification delivery', async () => {
    const find = await discover(['download', 'notify']);
    harness.failDownloads(new Error('network failed'));
    harness.browser.notifications.create.mockImplementationOnce(async (id, options) => {
      harness.failDownloads(new Error('permission denied'));
      const response = await harness.send<WatchCommandResponse>({
        type: 'WATCH_COMMAND',
        command: WatchRecover.make({
          action: 'download',
          operation: 'retry',
          entryIds: [discovery().id],
          child: 0,
        }),
      });
      expect(response.result?._tag).toBe('WatchRecoverResult');
      harness.notifications.set(id, options);
      return id;
    });

    await find();
    expect(children()[0]).toMatchObject({ status: 'failed', code: 'BROWSER_DOWNLOAD_BLOCKED' });
    expect(children()[0]).not.toHaveProperty('notificationAttempted');
    expect(children()[1]).toMatchObject({ notificationAttempted: true });
    expect([...harness.notifications.values()][0]?.message).not.toContain('Browser blocked');
    await harness.loadWorker();
    harness.fireAlarm('watch-pump');
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(harness.notifications.size).toBe(2);
    expect([...harness.notifications.values()][1]?.message).toBe(
      'Download: Browser blocked the download'
    );
    harness.fireAlarm('watch-pump');
    await vi.advanceTimersByTimeAsync(4 * MINUTE);
    expect(harness.notifications.size).toBe(2);
  });

  it('persists independent actions, accepts each child once, and records History at acceptance', async () => {
    const find = await discover();
    await find();
    expect(children().map(child => child.status)).toEqual(['accepted', 'accepted']);
    expect(harness.downloads.map(download => download.state)).toEqual([
      'in_progress',
      'in_progress',
    ]);
    expect(harness.notifications.size).toBe(1);
    const inbox = await run(WatchInboxList.make());
    expect(inbox._tag === 'WatchInboxListResult' && inbox.entries.length).toBe(1);
    expect(harness.local.read('download-history')).toMatchObject({
      entries: [{ outcome: 'accepted' }, { outcome: 'accepted' }],
    });
    await check();
    expect(harness.downloads).toHaveLength(2);
    expect(harness.notifications.size).toBe(1);
    expect(JSON.stringify(store())).not.toMatch(
      /https:|cdn\.invalid|filenameHint|caption|csrf-token/
    );
  });

  it('retries only a failed child while preserving accepted children, notification, and collection', async () => {
    const find = await discover();
    const { browser } = await import('../lib/browser.ts');
    const original = vi.mocked(browser.downloads.download).getMockImplementation()!;
    const download = vi.spyOn(browser.downloads, 'download');
    download.mockImplementation(async options => {
      if (options.filename?.endsWith('_2.mp4')) throw new Error('network failed');
      return original(options);
    });
    await find();
    expect(children().map(child => child.status)).toEqual(['accepted', 'failed']);
    download.mockRestore();
    await recover('retry');
    expect(children().map(child => child.status)).toEqual(['accepted', 'accepted']);
    expect(harness.downloads).toHaveLength(2);
    expect(harness.notifications.size).toBe(1);
    expect(discovery().collect).toHaveProperty('at');
    const result = await recover('confirm');
    expect(result).toMatchObject({ refused: [{ code: 'WATCH_RECOVERY_NOT_APPLICABLE' }] });
  });

  it('does not start dependent downloads when the attempt record cannot be saved', async () => {
    const find = await discover(['download']);
    const set = harness.local.set.getMockImplementation()!;
    harness.local.set.mockImplementation(async items => {
      const next = items['watch-store'];
      if (next && JSON.stringify(next).includes('"starting"')) throw new Error('write rejected');
      return set(items);
    });
    await find();
    expect(harness.downloads).toHaveLength(0);
    expect(children().every(child => child.status === 'pending')).toBe(true);
    harness.local.set.mockImplementation(set);
    await resume();
    expect(harness.downloads).toHaveLength(2);
  });

  it('reconciles acceptance after its outcome write failed and repairs the receipt without redownloading', async () => {
    await interrupted(true);
    expect(children().map(child => child.status)).toEqual(['accepted', 'accepted']);
    expect(harness.downloads).toHaveLength(2);
    await check();
    expect(harness.downloads).toHaveLength(2);
    expect(harness.local.read('download-history')).toMatchObject({
      entries: [{ outcome: 'accepted' }, { outcome: 'accepted' }],
    });
  });

  it('marks an unreconciled attempt uncertain and only downloads again after an explicit choice', async () => {
    await interrupted(false);
    expect(children()[0]?.status).toBe('uncertain');
    expect(harness.downloads).toHaveLength(1);
    await check();
    expect(harness.downloads).toHaveLength(1);
    expect(await recover('retry')).toMatchObject({
      refused: [{ code: 'WATCH_RECOVERY_NOT_APPLICABLE' }],
    });
    await recover('download-again', 'download', 0);
    expect(children().map(child => child.status)).toEqual(['accepted', 'accepted']);
    expect(harness.downloads).toHaveLength(2);
  });

  it('confirms an uncertain file without claiming browser acceptance or adding a receipt', async () => {
    await interrupted(false);
    const before = harness.local.read('download-history');
    await recover('confirm', 'download', 0);
    expect(children()[0]?.status).toBe('confirmed');
    expect(harness.downloads).toHaveLength(1);
    expect(harness.local.read('download-history')).toEqual(before);
    expect(await run(WatchList.make())).toMatchObject({ attentionCount: 0 });
  });

  it('recovers failed collection without repeating successful download or notification work', async () => {
    const find = await discover();
    const set = harness.local.set.getMockImplementation()!;
    let rejected = false;
    harness.local.set.mockImplementation(async items => {
      const value = items['watch-store'];
      if (!rejected && value && JSON.stringify(value).includes('"collect":{"at":')) {
        rejected = true;
        throw new Error('write rejected');
      }
      return set(items);
    });
    await find();
    expect(discovery().collect).toMatchObject({ status: 'failed', code: 'WATCH_STORE_FAILED' });
    expect(children().map(child => child.status)).toEqual(['accepted', 'accepted']);
    await recover('retry', 'collect');
    expect(discovery().collect).toHaveProperty('at');
    expect(harness.downloads).toHaveLength(2);
    expect(harness.notifications.size).toBe(1);
    const list = await run(WatchList.make());
    expect(list).toMatchObject({ attentionCount: 0 });
  });
  it('yields while browser download slots are occupied and resumes the persisted pending children', async () => {
    const find = await discover(['download']);
    const { browser } = await import('../lib/browser.ts');
    for (let index = 0; index < 3; index++)
      await browser.downloads.download({
        url: 'https://cdn.invalid/person.mp4',
        filename: `person-${index}.mp4`,
      });
    await find();
    expect(children().map(child => child.status)).toEqual(['pending', 'pending']);
    expect(harness.downloads).toHaveLength(3);
    for (const download of harness.downloads) download.state = 'complete';
    await resume();
    expect(children().map(child => child.status)).toEqual(['accepted', 'accepted']);
    expect(harness.downloads).toHaveLength(5);
  });

  it('keeps accepted files and History when the Watch is deleted before its outcome can be saved', async () => {
    const find = await discover();
    const { browser } = await import('../lib/browser.ts');
    const original = vi.mocked(browser.downloads.download).getMockImplementation()!;
    vi.spyOn(browser.downloads, 'download').mockImplementation(async options => {
      const id = await original(options);
      await harness.send({
        type: 'WATCH_COMMAND',
        command: WatchLifecycle.make({
          operation: 'delete',
          watches: [AccountIdSelector.make({ accountId: TARGET.id })],
        }),
      });
      return id;
    });
    await find();
    expect(store().watches).toEqual([]);
    expect(harness.downloads).toHaveLength(1);
    expect(harness.notifications.size).toBe(0);
    expect(harness.local.read('download-history')).toMatchObject({
      entries: [{ outcome: 'accepted' }],
    });
  });

  it('rechecks the creating login before delivery after media reacquisition', async () => {
    const find = await discover(['download']);
    harness.setFetch((url, init) => {
      const answer = instagram.handle(url, init);
      if (new URL(url).pathname.includes('/media/'))
        instagram.state.viewer = { id: '3030', username: 'instagram' };
      return answer;
    });
    await find();
    expect(harness.downloads).toHaveLength(0);
    expect(children().map(child => child.status)).toEqual(['pending', 'pending']);
    expect(await run(WatchList.make())).toMatchObject({
      watches: [],
      heldWatches: [{ owner: 'other' }],
    });
  });

  it('only dismisses final missing children and keeps successful sibling work', async () => {
    const find = await discover(['download']);
    instagram.state.media.C500 = restMedia({
      id: '500',
      takenAt: Math.floor(Date.now() / 1000) + 60,
      children: ['503', '502'],
    });
    await find();
    expect(children().map(child => child.status)).toEqual(['failed', 'accepted']);
    expect(await recover('retry', 'download', 0)).toMatchObject({
      refused: [{ code: 'WATCH_RECOVERY_NOT_APPLICABLE' }],
    });
    await recover('dismiss', 'download', 0);
    expect(harness.downloads).toHaveLength(1);
    expect(await run(WatchList.make())).toMatchObject({ attentionCount: 0 });
  });

  it('records the downloaded Avatar picture in its History receipt', async () => {
    await run(
      WatchAdd.make({
        target: TARGET.username,
        kinds: ['avatar'],
        actions: ['download'],
        acceptUnattended: true,
      })
    );
    await check();
    instagram.state.profile = avatarProfile({ ...TARGET, pictureId: 'PIC_B' });
    await check();
    await until(() => children()[0]?.status === 'accepted');
    expect(harness.local.read('download-history')).toMatchObject({
      entries: [{ mediaId: 'profile-avatar:instagram:PIC_B', mediaType: 'image' }],
    });
  });

  it('collects every pending entry in one write without an Instagram request', async () => {
    const { watch, discoveries } = await seedPending(12);
    const removed = { at: 1, removedAt: 2 };
    const [first, ...pending] = discoveries;
    harness.local.write('watch-store', {
      version: 2,
      watches: [{ ...watch, discoveries: [{ ...first, collect: removed }, ...pending] }],
    });
    vi.mocked(globalThis.fetch).mockClear();
    harness.local.set.mockClear();
    await act(watch);
    expect(globalThis.fetch).not.toHaveBeenCalled();
    expect(harness.local.set).toHaveBeenCalledTimes(1);
    expect(collects()).toEqual([removed, ...pending.map(() => ({ at: expect.any(Number) }))]);
  });

  it('collects before downloads and still reads the page before each one', async () => {
    const { watch } = await seedPending(2, ['collect', 'download']);
    const steps: (string | undefined)[] = [];
    harness.setFetch((url, init) => {
      if (isHomePage(url))
        steps.push(collects().every(collect => collect && 'at' in collect) ? 'page' : 'early page');
      return instagram.handle(url, init);
    });
    const original = harness.browser.downloads.download.getMockImplementation()!;
    harness.browser.downloads.download.mockImplementation(async options => {
      steps.push(options.filename);
      return original(options);
    });
    await act(watch);
    expect(steps).toEqual([
      'page',
      'page',
      'C600_GraphVideo_1.mp4',
      'page',
      'page',
      'C601_GraphVideo_1.mp4',
    ]);
  });

  it.each([
    ['disabled', (watch: Watch) => [{ ...watch, enabled: false }]],
    ['deleted', () => []],
    ['moved to another login', (watch: Watch) => [{ ...watch, viewerId: '3030' }]],
  ])('does not collect for a Watch %s after its actions start', async (_change, next) => {
    const { watch } = await seedPending(2);
    const changed = { version: 2, watches: next(store().watches[0]!) };
    const get = harness.local.get.getMockImplementation()!;
    let reads = 0;
    harness.local.get.mockImplementation(async keys => {
      if (keys === 'watch-store' && ++reads === 2) harness.local.write('watch-store', changed);
      return get(keys);
    });
    await act(watch);
    expect(reads).toBe(2);
    expect(harness.local.read('watch-store')).toEqual(changed);
  });

  it('collects and keeps an entry another write adds after its actions start', async () => {
    const { watch, discoveries } = await seedPending(2);
    const added = { ...discoveries[0]!, id: crypto.randomUUID() };
    const get = harness.local.get.getMockImplementation()!;
    let reads = 0;
    harness.local.get.mockImplementation(async keys => {
      if (keys === 'watch-store' && ++reads === 2)
        harness.local.write('watch-store', {
          version: 2,
          watches: [{ ...watch, discoveries: [...discoveries, added] }],
        });
      return get(keys);
    });
    await act(watch);
    const collected = [...discoveries, added].map(({ id }) => ({
      id,
      collect: { at: expect.any(Number) },
    }));
    expect(store().watches[0]!.discoveries).toMatchObject(collected);
  });

  it('records the failure on every entry when the collect write is refused', async () => {
    const { watch } = await seedPending(3);
    harness.local.set.mockRejectedValueOnce(new Error('write rejected'));
    await act(watch);
    const failed = {
      status: 'failed',
      at: expect.any(Number),
      code: 'WATCH_STORE_FAILED',
      dismissed: false,
    };
    expect(collects()).toEqual([failed, failed, failed]);
  });
});
