import { Schema } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  AccountIdSelector,
  WatchAdd,
  WatchCheck,
  WatchList,
  WatchLifecycle,
  WatchIdSelector,
  WatchMove,
  WatchSet,
  WatchesImport,
  type WatchCommand,
  type WatchResult,
} from '@gramgrab/protocol';
import { createExtensionHarness, json, type ExtensionHarness } from '../test/extension-harness.ts';
import {
  TARGET,
  VIEWER,
  createWatchInstagram,
  isHomePage,
  postsPage,
  storyResponse,
  storyRequest,
} from '../test/watch-instagram.ts';
import type { WatchKind } from '@gramgrab/protocol';
import type { WatchCommandResponse } from '../messaging/contracts.ts';
import { WatchStore } from './contracts.ts';

const START = Date.UTC(2026, 9, 1, 12);
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const OTHER = { id: '3003', username: 'target.two' };

let harness: ExtensionHarness;
let instagram: ReturnType<typeof createWatchInstagram>;
const savedBrowser = globalThis.browser;
const savedFetch = globalThis.fetch;

beforeEach(async () => {
  vi.useFakeTimers({ now: START });
  vi.spyOn(Math, 'random').mockReturnValue(0);
  harness = createExtensionHarness();
  instagram = createWatchInstagram();
  instagram.state.accounts[OTHER.username] = { id: OTHER.id };
  harness.setFetch((url, init) => {
    if (init?.body instanceof URLSearchParams && init.body.get('doc_id') === '28036671149327607') {
      const id = JSON.parse(init.body.get('variables') ?? '{}').id as string;
      const username = id === OTHER.id ? OTHER.username : TARGET.username;
      return json({ data: { user: { id, username } } });
    }
    return instagram.handle(url, init);
  });
  await harness.session.set({ 'watch-browser-session': true });
  await harness.loadWorker();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  globalThis.browser = savedBrowser;
  globalThis.fetch = savedFetch;
});

async function run<T extends WatchResult['_tag']>(command: WatchCommand, expected: T) {
  let response: WatchCommandResponse | undefined;
  void harness
    .send<WatchCommandResponse>({ type: 'WATCH_COMMAND', command })
    .then(answer => (response = answer));
  while (!response) await vi.advanceTimersByTimeAsync(1_000);
  if (response.result?._tag !== expected) throw new Error(JSON.stringify(response));
  return response.result as Extract<WatchResult, { _tag: T }>;
}

const add = (username: string, kinds: readonly [WatchKind, ...WatchKind[]] = ['stories']) =>
  run(
    WatchAdd.make({
      target: username,
      kinds,
      actions: ['collect'],
      acceptUnattended: true,
    }),
    'WatchAddResult'
  );

/** Story requests made so far, in order, by target ID. */
const storyRequests = () =>
  vi.mocked(globalThis.fetch).mock.calls.flatMap(([, init]) => storyRequest(init)?.reelId ?? []);

/** Every Story and Posts request so far, in order, as `stories:<target>` or `posts:<cursor>`. */
const acquisitions = () =>
  vi.mocked(globalThis.fetch).mock.calls.flatMap(([, init]) => {
    const story = storyRequest(init);
    if (story) return [`stories:${story.reelId}`];
    const body = init?.body instanceof URLSearchParams ? init.body : undefined;
    if (!body?.get('variables')?.includes('"username"')) return [];
    return [`posts:${JSON.parse(body.get('variables')!).after ?? ''}`];
  });

/** Delivers the periodic alarm and lets the work it starts run on the fake clock. */
async function wake(minutes = 3) {
  harness.fireAlarm('watch-pump');
  await vi.advanceTimersByTimeAsync(minutes * MINUTE);
}

const schedule = async () => (await run(WatchList.make(), 'WatchListResult')).schedule;

describe('Watch scheduling', () => {
  describe('first checks between rounds', () => {
    const watchOf = (targetId: string) =>
      Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store')).watches.find(
        watch => watch.targetId === targetId
      )!;
    const selector = (accountId: string) => AccountIdSelector.make({ accountId });
    const lifecycle = (operation: 'pause' | 'resume') =>
      run(
        WatchLifecycle.make({ operation, watches: [selector(OTHER.id)] }),
        'WatchLifecycleResult'
      );
    const otherChecks = () => storyRequests().filter(id => id === OTHER.id).length;

    beforeEach(async () => {
      await add(TARGET.username);
      await wake();
      await vi.advanceTimersByTimeAsync(HOUR);
    });

    async function nextRoundFinds(targetId: string) {
      await vi.advanceTimersByTimeAsync((await schedule()).nextRoundAt! - Date.now());
      await wake(5);
      return watchOf(targetId).discoveries.map(({ ref }) => ref._tag);
    }

    it('checks a new Watch without waiting for the round, so the round finds later media', async () => {
      const before = (await schedule()).nextRoundAt;
      await add(OTHER.username);
      await wake();
      expect(otherChecks()).toBe(1);
      expect((await schedule()).nextRoundAt).toBe(before);

      await vi.advanceTimersByTimeAsync(30 * MINUTE);
      instagram.state.stories[OTHER.id] = storyResponse(OTHER.id, [
        { id: '777', takenAt: Math.floor(Date.now() / 1000) },
      ]);
      expect(await nextRoundFinds(OTHER.id)).toEqual(['Story']);
    });

    it('checks only the kind turned on later, so the round finds its later media', async () => {
      await run(
        WatchSet.make({ watch: selector(TARGET.id), kinds: ['stories', 'posts'] }),
        'WatchSetResult'
      );
      await wake();
      expect(storyRequests()).toHaveLength(1);
      expect(watchOf(TARGET.id).tracking.posts?.baselineCutoff).toBeTypeOf('number');

      await vi.advanceTimersByTimeAsync(30 * MINUTE);
      instagram.state.posts = {
        '': postsPage([{ id: '888', takenAt: Math.floor(Date.now() / 1000) }]),
      };
      expect(await nextRoundFinds(TARGET.id)).toEqual(['Post']);
    });

    it('gives a failed first check the usual single retry an hour later', async () => {
      await add(OTHER.username);
      instagram.state.storyStatus = 500;
      await wake();
      await wake();
      const failed = otherChecks();
      await vi.advanceTimersByTimeAsync(HOUR);
      await wake();
      const retried = otherChecks();
      await vi.advanceTimersByTimeAsync(2 * HOUR);
      await wake();

      expect(failed).toBe(1);
      expect(retried).toBe(2);
      expect(otherChecks()).toBe(2);
    });

    function refuseWrites(area: 'local' | 'session', refused: (key: string) => boolean) {
      const { set } = harness[area];
      const accept = set.getMockImplementation()!;
      set.mockImplementation(async items => {
        if (Object.keys(items).some(refused)) throw new Error('refused');
        return accept(items);
      });
      return () => void set.mockImplementation(accept);
    }

    async function stopAndRestartWorker() {
      const now = Date.now();
      vi.clearAllTimers();
      vi.setSystemTime(now);
      await harness.loadWorker();
    }

    async function idle(hours: number) {
      for (let quarter = 0; quarter < hours * 4; quarter++) {
        if (quarter % 4 === 3) await stopAndRestartWorker();
        for (let minute = 0; minute < 15; minute++) await wake(1);
      }
    }

    const requests = () => vi.mocked(globalThis.fetch).mock.calls.length;

    it.each([
      ['session', ['session']],
      ['local', ['local']],
      ['both', ['local', 'session']],
    ] as const)(
      'sends nothing in 3 hours while %s storage refuses writes',
      async (_name, areas) => {
        await add(OTHER.username);
        for (const area of areas) harness[area].failWrites = true;
        const before = requests();
        await idle(3);
        expect(requests()).toBe(before);

        for (const area of areas) harness[area].failWrites = false;
        await wake();
        expect(otherChecks()).toBe(1);
      }
    );

    it.each(['ok', 'refused'])(
      'tries an unrecorded first check twice, then waits for the round, with session writes %s',
      async session => {
        await add(OTHER.username);
        const acceptStore = refuseWrites('local', key => key === 'watch-store');
        if (session === 'refused') refuseWrites('session', key => key === 'watch-store-health');
        await wake(5);
        await wake(5);
        expect(otherChecks()).toBe(1);
        await idle(5);
        expect(otherChecks()).toBe(2);

        acceptStore();
        await idle(1);
        expect(otherChecks()).toBe(2);
        await nextRoundFinds(OTHER.id);
        expect(otherChecks()).toBe(3);
        expect(watchOf(OTHER.id).tracking.stories?.baselineCutoff).toBeTypeOf('number');
      }
    );

    it('finishes a check that stopped between two kinds with one retry each', async () => {
      await add(OTHER.username, ['stories', 'posts']);
      instagram.state.postRequests.length = 0;
      const answer = vi.mocked(globalThis.fetch).getMockImplementation()!;
      vi.mocked(globalThis.fetch).mockImplementation((url, init) =>
        otherChecks() > 0 && storyRequest(init) === undefined
          ? new Promise<never>(() => undefined)
          : answer(url, init)
      );
      await wake(2);
      expect(watchOf(OTHER.id).tracking.stories?.baselineCutoff).toBeTypeOf('number');
      expect(watchOf(OTHER.id).tracking.posts).toBeUndefined();

      vi.mocked(globalThis.fetch).mockImplementation(answer);
      await stopAndRestartWorker();
      await wake();
      expect(instagram.state.postRequests).toHaveLength(0);
      await idle(3);
      expect(instagram.state.postRequests).toHaveLength(1);
      expect(otherChecks()).toBe(2);
      expect(watchOf(OTHER.id).tracking.posts?.baselineCutoff).toBeTypeOf('number');
    });

    it('retries both kinds a failed profile blocked once each', async () => {
      await add(OTHER.username, ['posts', 'avatar']);
      let lookups = 0;
      harness.setFetch((url, init) => {
        const body = init?.body instanceof URLSearchParams ? init.body : undefined;
        if (body?.get('doc_id') !== '28036671149327607') return instagram.handle(url, init);
        lookups++;
        return json({}, 500);
      });
      await wake();
      expect(lookups).toBe(1);
      await idle(4);
      expect(lookups).toBe(3);
    });

    it('checks a moved Watch and each imported one once', async () => {
      const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
      const [own] = store.watches;
      const moved = {
        ...own!,
        id: Schema.decodeUnknownSync(Schema.UUID)(crypto.randomUUID()),
        viewerId: '4004',
        targetId: '4005',
        tracking: {},
      };
      harness.local.write('watch-store', { ...store, watches: [own, moved] });
      await wake();
      expect(storyRequests()).toEqual([TARGET.id]);

      await run(
        WatchMove.make({ watches: [WatchIdSelector.make({ watchId: moved.id })] }),
        'WatchMoveResult'
      );
      await run(
        WatchesImport.make({
          acceptUnattended: true,
          file: {
            format: 'gramgrab-watches',
            version: 1,
            watches: [
              {
                accountId: OTHER.id,
                username: OTHER.username,
                enabled: true,
                kinds: ['stories'],
                actions: ['collect'],
              },
            ],
          },
        }),
        'WatchesImportResult'
      );
      await wake(5);
      await idle(2);
      expect(storyRequests()).toEqual([TARGET.id, '4005', OTHER.id]);
    });

    it('does not check a kind again for being turned off and on', async () => {
      const kinds = (selected: readonly [WatchKind, ...WatchKind[]]) =>
        run(WatchSet.make({ watch: selector(TARGET.id), kinds: selected }), 'WatchSetResult');
      instagram.state.postRequests.length = 0;
      await kinds(['stories', 'posts']);
      await wake();
      await kinds(['stories']);
      await wake();
      await kinds(['stories', 'posts']);
      await wake();
      expect(instagram.state.postRequests).toHaveLength(1);
    });

    it('waits while the last hour holds half the cap', async () => {
      await add(OTHER.username);
      const attempts = Array.from({ length: 30 }, () => Date.now() - 50 * MINUTE);
      harness.local.write('instagram-requests', { version: 1, attempts, nextWatchAt: 0 });
      await harness.loadWorker();
      const before = requests();
      await wake(5);
      expect(requests()).toBe(before);
      await vi.advanceTimersByTimeAsync(6 * MINUTE);
      await wake();
      expect(otherChecks()).toBe(1);
    });

    it('never answers a first Instants check with a failure another check read', async () => {
      instagram.state.accounts['target.three'] = { id: '4005' };
      await add(OTHER.username, ['instants']);
      const feed = instagram.state.instants;
      instagram.state.instants = { data: {} };
      await wake();
      expect(watchOf(OTHER.id).tracking.instants?.problem).toBeDefined();

      instagram.state.instants = feed;
      harness.setFetch((url, init) => {
        const body = init?.body instanceof URLSearchParams ? init.body : undefined;
        if (body?.get('doc_id') !== '28036671149327607') return instagram.handle(url, init);
        return json({ data: { user: { id: '4005', username: 'target.three' } } });
      });
      await add('target.three', ['instants']);
      await wake();
      expect(watchOf('4005').tracking.instants?.baselineCutoff).toBeTypeOf('number');
    });

    describe('order', () => {
      const JOBS = ['3101', '3102', '3103', '3104', '3105'] as const;
      const [MANUAL, RETRY, ROUND, FIRST, CATCH_UP] = JOBS;

      async function seed(nextRoundAt: number, targets: readonly string[] = JOBS) {
        const checked = {
          baselineCutoff: Math.floor(Date.now() / 1000) - 60,
          lastSuccessAt: Date.now(),
          lastCheckAt: Date.now(),
        };
        const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
        const watches = targets.map(targetId => ({
          ...store.watches[0]!,
          id: Schema.decodeUnknownSync(Schema.UUID)(crypto.randomUUID()),
          targetId,
          avatarLookupAt: Date.now(),
          kinds: [targetId === CATCH_UP ? 'posts' : 'stories'] as const,
          tracking:
            targetId === FIRST ? {} : { [targetId === CATCH_UP ? 'posts' : 'stories']: checked },
        }));
        const watchId = (target: string) => watches.find(watch => watch.targetId === target)!.id;
        harness.local.write('watch-store', { ...store, watches });
        const queued = targets === JOBS;
        harness.local.write('watch-scheduler', {
          version: 1,
          logins: {
            [VIEWER.id]: {
              nextRoundAt,
              remaining: queued ? [watchId(ROUND)] : [],
              catchUp: queued ? [watchId(CATCH_UP)] : [],
              earlyRetries: queued
                ? [{ watchId: watchId(RETRY), kind: 'stories', at: Date.now() - 1 }]
                : [],
              manual: queued
                ? [
                    {
                      watchId: watchId(MANUAL),
                      checkId: crypto.randomUUID(),
                      remainingKinds: ['stories'],
                    },
                  ]
                : [],
            },
          },
        });
      }

      it('runs manual, retry, round, first check, then catch-up', async () => {
        await seed(Date.now() + 6 * HOUR);
        const before = acquisitions().length;
        await wake(5);
        await wake(5);
        expect(acquisitions().slice(before)).toEqual([
          `stories:${MANUAL}`,
          `stories:${RETRY}`,
          `stories:${ROUND}`,
          `stories:${FIRST}`,
          'posts:',
        ]);
      });

      it('lets a round that is due cover the first check', async () => {
        await seed(Date.now() - 1, [ROUND, FIRST]);
        const before = acquisitions().length;
        await wake(5);
        await wake(5);
        expect(acquisitions().slice(before)).toEqual([`stories:${FIRST}`, `stories:${ROUND}`]);
      });
    });

    it('leaves a paused Watch alone until it is resumed', async () => {
      await add(OTHER.username);
      await lifecycle('pause');
      await wake();
      expect(otherChecks()).toBe(0);

      await lifecycle('resume');
      await wake();
      expect(otherChecks()).toBe(1);
    });

    it('reads the viewer once, not every wake, while another login is signed in', async () => {
      await add(OTHER.username);
      instagram.state.viewer = { id: '4004', username: 'instagram' };
      const reads = instagram.state.homePageReads;
      for (let minute = 0; minute < 10; minute++) await wake(1);
      expect(otherChecks()).toBe(0);
      expect(instagram.state.homePageReads).toBe(reads + 1);
    });
  });

  it('makes no idle requests between rounds or while all Watches are paused', async () => {
    await add(TARGET.username);
    await wake();
    expect(storyRequests()).toEqual([TARGET.id]);
    vi.mocked(globalThis.fetch).mockClear();
    for (let minute = 0; minute < 60; minute++) await wake(1);
    expect(globalThis.fetch).not.toHaveBeenCalled();

    await run(
      WatchLifecycle.make({
        operation: 'pause',
        watches: [AccountIdSelector.make({ accountId: TARGET.id })],
      }),
      'WatchLifecycleResult'
    );
    vi.mocked(globalThis.fetch).mockClear();
    await vi.advanceTimersByTimeAsync(12 * HOUR);
    await wake();
    expect(globalThis.fetch).not.toHaveBeenCalled();
  });

  it('orders single-kind Watches by their selected-kind success time', async () => {
    await add(TARGET.username);
    await add(OTHER.username);
    const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
    harness.local.write('watch-store', {
      ...store,
      watches: store.watches.map(watch => ({
        ...watch,
        tracking: {
          stories: {
            baselineCutoff: Math.floor(START / 1000),
            lastSuccessAt: START - (watch.targetId === TARGET.id ? HOUR : 2 * HOUR),
          },
        },
      })),
    });

    await wake(4);
    expect(storyRequests()).toEqual([OTHER.id, TARGET.id]);
  });

  it('suspends a round when the login changes between Watches', async () => {
    await add(TARGET.username);
    await add(OTHER.username);
    harness.setFetch((url, init) => {
      const response = instagram.handle(url, init);
      if (storyRequest(init) !== undefined)
        instagram.state.viewer = { id: '4004', username: 'instagram' };
      return response;
    });

    await wake();
    expect(storyRequests()).toEqual([TARGET.id]);
    expect(harness.local.read('watch-scheduler')).toMatchObject({ suspended: true });
    const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
    expect(
      store.watches.find(watch => watch.targetId === OTHER.id)?.tracking.stories
    ).toBeUndefined();
    await harness.loadWorker();
    await wake();
    expect(storyRequests()).toEqual([TARGET.id]);
  });

  it.each(['round', 'manual'])('stops the active %s after loss of authorization', async job => {
    await add(TARGET.username, ['stories', 'avatar']);
    await add(OTHER.username);
    if (job === 'manual') {
      const { queueManual } = await import('./scheduler.ts');
      const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
      const queued = await queueManual(VIEWER.id, crypto.randomUUID(), store.watches);
      queued.release();
    }
    let rejectedViewerReads = 0;
    harness.setFetch((url, init) => {
      if (
        init?.body instanceof URLSearchParams &&
        init.body.get('doc_id') === '28036671149327607'
      ) {
        instagram.state.viewer = { id: '4004', username: 'instagram' };
        return json({ data: { user: { id: '9999', username: TARGET.username } } });
      }
      if (isHomePage(url) && instagram.state.viewer?.id !== VIEWER.id) rejectedViewerReads++;
      return instagram.handle(url, init);
    });
    await wake();
    expect(storyRequests()).toEqual([TARGET.id]);
    expect(rejectedViewerReads).toBe(1);
    expect(harness.local.read('watch-scheduler')).toMatchObject({ suspended: true });
  });

  it.each(['changed', 'unverifiable'])(
    'suspends remaining kinds when the login is %s',
    async mode => {
      await add(TARGET.username, ['stories', 'posts']);
      vi.mocked(globalThis.fetch).mockClear();
      harness.setFetch((url, init) => {
        const response = instagram.handle(url, init);
        if (storyRequest(init) !== undefined)
          instagram.state.viewer =
            mode === 'changed' ? { id: '4004', username: 'instagram' } : null;
        return response;
      });

      await wake();
      expect(acquisitions()).toEqual([`stories:${TARGET.id}`]);
      expect(
        vi
          .mocked(globalThis.fetch)
          .mock.calls.some(
            ([, init]) =>
              init?.body instanceof URLSearchParams &&
              init.body.get('doc_id') === '28036671149327607'
          )
      ).toBe(false);
      const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
      expect(store.watches[0]?.tracking.stories?.lastSuccessAt).toBeTypeOf('number');
      expect(store.watches[0]?.tracking.posts).toBeUndefined();
      expect(store.watches[0]?.discoveries).toEqual([]);
      expect(harness.local.read('watch-scheduler')).toMatchObject({ suspended: true });
      const attempts = vi.mocked(globalThis.fetch).mock.calls.length;
      await harness.loadWorker();
      await wake();
      expect(globalThis.fetch).toHaveBeenCalledTimes(attempts);
    }
  );

  it('keeps exactly one periodic alarm and recreates it when the browser dropped it', async () => {
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.alarms.get('watch-pump')).toMatchObject({ periodInMinutes: 1 });
    const created = vi.mocked(harness.browser.alarms.create).mock.calls.length;

    harness.fireInstalled('update');
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.browser.alarms.create).toHaveBeenCalledTimes(created);

    harness.alarms.clear();
    harness.fireStartup();
    await vi.advanceTimersByTimeAsync(0);
    expect(harness.alarms.get('watch-pump')).toMatchObject({ periodInMinutes: 1 });
  });

  it('holds a new browser session without a startup event and preserves the deadline across worker restarts', async () => {
    const hold = () =>
      Schema.decodeUnknownSync(Schema.Struct({ startupHoldUntil: Schema.Number }))(
        harness.local.read('watch-scheduler')
      ).startupHoldUntil;
    await harness.session.remove('watch-browser-session');
    await harness.loadWorker();
    await vi.advanceTimersByTimeAsync(0);
    await add(TARGET.username);
    const original = hold();
    await vi.advanceTimersByTimeAsync(30_000);
    await harness.loadWorker();
    await vi.advanceTimersByTimeAsync(0);
    expect(hold()).toBe(original);
    await wake(1);
    expect(storyRequests()).toEqual([]);
    await harness.session.remove('watch-browser-session');
    await harness.loadWorker();
    await vi.advanceTimersByTimeAsync(0);
    expect(hold()).toBe(Date.now() + 2 * MINUTE);
    await wake(1);
    expect(storyRequests()).toEqual([]);
    await vi.advanceTimersByTimeAsync(MINUTE);
    await wake(2);
    expect(storyRequests()).toEqual([TARGET.id]);
  });

  it('runs a round oldest-first, then waits 12 hours less jitter for the next', async () => {
    await add(TARGET.username);
    await add(OTHER.username);

    await wake(4);
    expect(storyRequests()).toEqual([TARGET.id, OTHER.id]);
    const next = (await schedule()).nextRoundAt!;
    expect(next - START).toBeGreaterThanOrEqual(0.9 * 12 * HOUR);
    expect(next - START).toBeLessThan(0.9 * 12 * HOUR + 10 * MINUTE);

    await wake();
    expect(storyRequests()).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(next - Date.now());
    await wake();
    expect(storyRequests()).toHaveLength(4);
  });

  it('holds overdue work for two minutes after the browser starts', async () => {
    await add(TARGET.username);
    harness.fireStartup();
    await vi.advanceTimersByTimeAsync(0);

    harness.fireAlarm('watch-pump');
    await vi.advanceTimersByTimeAsync(MINUTE);
    expect(storyRequests()).toEqual([]);

    await vi.advanceTimersByTimeAsync(MINUTE + 1_000);
    await wake();
    expect(storyRequests()).toEqual([TARGET.id]);
  });

  it('resumes a round after the worker restarts mid-round', async () => {
    await add(TARGET.username);
    await add(OTHER.username);
    harness.fireAlarm('watch-pump');
    while (storyRequests().length === 0) await vi.advanceTimersByTimeAsync(1_000);
    await vi.advanceTimersByTimeAsync(1_000);

    await harness.loadWorker();
    await wake();

    expect(new Set(storyRequests())).toEqual(new Set([TARGET.id, OTHER.id]));
  });

  it('retries a kind that broke once, an hour later, and only that once', async () => {
    await add(TARGET.username);
    instagram.state.storyStatus = 500;

    await wake();
    const failed = storyRequests().length;
    await vi.advanceTimersByTimeAsync(HOUR);
    await wake();
    const retried = storyRequests().length;
    await vi.advanceTimersByTimeAsync(HOUR);
    await wake();

    expect(retried).toBeGreaterThan(failed);
    expect(storyRequests()).toHaveLength(retried);
  });

  it('retries a Posts check that one bad answer left incomplete, an hour later', async () => {
    await add(TARGET.username, ['posts']);
    instagram.state.postRequests.length = 0;
    instagram.state.posts = { '': new Response('<html>') };

    await wake();
    const failed = instagram.state.postRequests.length;
    await vi.advanceTimersByTimeAsync(HOUR);
    await wake();

    expect(failed).toBe(1);
    expect(instagram.state.postRequests).toHaveLength(2);
  });

  it('re-checks a kind an older version could not read once GramGrab updates', async () => {
    await add(TARGET.username, ['posts']);
    instagram.state.postRequests.length = 0;
    instagram.state.posts = { '': new Response('<html>') };
    await wake();
    await vi.advanceTimersByTimeAsync(HOUR);
    await wake();
    const problem = () =>
      Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store')).watches[0]?.tracking
        .posts?.problem;
    expect(problem()?.code).toBe('WATCH_CHECK_INCOMPLETE');
    expect(instagram.state.postRequests).toHaveLength(2);

    instagram.state.posts = { '': postsPage([]) };
    harness.fireInstalled('update');
    await vi.advanceTimersByTimeAsync(0);
    await wake();

    expect(instagram.state.postRequests).toHaveLength(3);
    expect(problem()).toBeUndefined();
  });

  it('pauses every Watch after a 429 and shows one attention item with the pause end', async () => {
    await add(TARGET.username);
    await add(OTHER.username);
    instagram.state.storyStatus = 429;

    await wake();
    const listed = await run(WatchList.make(), 'WatchListResult');

    expect(storyRequests()).toEqual([TARGET.id]);
    expect(listed.schedule.pausedUntil).toBeGreaterThan(Date.now());
    expect(listed.attentionCount).toBe(1);
    expect(harness.badge).toBe('1');
  });

  it('shows when the hourly cap holds Watch work, counting person requests, and does not pause', async () => {
    const attempts = Array.from({ length: 60 }, (_, index) => START - 30 * MINUTE + index * 1_000);
    harness.local.write('instagram-requests', { version: 1, attempts, nextWatchAt: 0 });
    await harness.loadWorker();
    await add(TARGET.username);

    await wake();
    const held = await schedule();

    expect(storyRequests()).toEqual([]);
    expect(held.cappedUntil).toBeGreaterThan(Date.now() + 20 * MINUTE);
    expect(held.pausedUntil).toBeUndefined();
  });

  it("never runs another login's Watches", async () => {
    await add(TARGET.username);
    instagram.state.viewer = { id: '4004', username: 'someone.else' };

    await wake();

    expect(storyRequests()).toEqual([]);
  });

  it('suspends unverifiable login work through reload until a person verifies the login', async () => {
    await add(TARGET.username);
    harness.setFetch(() => json({ data: {} }));
    await wake();
    expect(harness.local.read('watch-scheduler')).toMatchObject({ suspended: true });
    const attempts = vi.mocked(globalThis.fetch).mock.calls.length;
    await harness.loadWorker();
    await wake();
    expect(vi.mocked(globalThis.fetch).mock.calls).toHaveLength(attempts);
    expect(storyRequests()).toEqual([]);

    harness.setFetch(instagram.handle);
    await run(WatchList.make(), 'WatchListResult');
    await wake();
    expect(storyRequests()).toEqual([TARGET.id]);
  });

  it('runs a manual check at once without moving the next round', async () => {
    await add(TARGET.username);
    await wake();
    const before = (await schedule()).nextRoundAt;
    instagram.state.stories[TARGET.id] = storyResponse(TARGET.id, []);

    await vi.advanceTimersByTimeAsync(10 * MINUTE);
    await run(
      WatchCheck.make({ watches: [AccountIdSelector.make({ accountId: TARGET.id })] }),
      'WatchCheckResult'
    );

    expect(storyRequests()).toHaveLength(2);
    expect((await schedule()).nextRoundAt).toBe(before);
  });

  it('continues a long Posts traversal after the rest of the round had its turn', async () => {
    await add(TARGET.username, ['stories', 'posts']);
    await add(OTHER.username);
    await wake(5);
    const baselines = acquisitions().length;
    await vi.advanceTimersByTimeAsync(12 * HOUR);
    const now = Math.floor(Date.now() / 1000);
    instagram.state.posts = Object.fromEntries(
      [0, 1, 2, 3].map(page => [
        page === 0 ? '' : `c${page}`,
        postsPage(
          [{ id: String(90 - page), takenAt: now - page }],
          page < 3 ? `c${page + 1}` : undefined
        ),
      ])
    );

    await wake(5);
    await wake();

    expect(acquisitions().slice(baselines)).toEqual([
      `stories:${TARGET.id}`,
      'posts:',
      'posts:c1',
      'posts:c2',
      `stories:${OTHER.id}`,
      'posts:c3',
    ]);
  });

  it('shares one Instants feed between the Watches of a round, and only that round', async () => {
    await add(TARGET.username, ['instants']);
    await add(OTHER.username, ['instants']);

    await wake();
    expect(instagram.state.instantsRequests).toBe(1);
    const next = (await schedule()).nextRoundAt!;
    await vi.advanceTimersByTimeAsync(next - Date.now());
    await wake();

    expect(instagram.state.instantsRequests).toBe(2);
  });
});
