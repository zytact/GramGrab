import { Effect, Either, FastCheck as fc, Fiber, Schema } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createExtensionHarness, json, type ExtensionHarness } from '../test/extension-harness.ts';
import { protocolConfig } from '../instagram-protocol/config.ts';
import { configuredRequests } from './acquisition.ts';

let harness: ExtensionHarness;
const savedBrowser = globalThis.browser;
const savedFetch = globalThis.fetch;

beforeEach(() => {
  harness = createExtensionHarness();
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.browser = savedBrowser;
  globalThis.fetch = savedFetch;
});

const LedgerSnapshot = Schema.Struct({
  attempts: Schema.Array(Schema.Number),
  nextWatchAt: Schema.Number,
  pause: Schema.optional(Schema.Struct({ until: Schema.Number, level: Schema.Number })),
});

const ledger = async () =>
  Schema.decodeUnknownSync(LedgerSnapshot)(
    (await harness.local.get('instagram-requests'))['instagram-requests']
  );

const instagramCalls = () =>
  vi
    .mocked(globalThis.fetch)
    .mock.calls.filter(([input]) =>
      new URL(typeof input === 'string' ? input : 'about:blank').hostname.endsWith('instagram.com')
    );

describe('Instagram request accounting', () => {
  const settled = async <T>(operation: Promise<T>): Promise<T> => {
    let done = false;
    void operation.finally(() => (done = true));
    for (let tick = 0; tick < 60 && !done; tick++) await vi.advanceTimersByTimeAsync(1_000);
    expect(done).toBe(true);
    return operation;
  };

  it('counts each fallback when every endpoint fails', async () => {
    vi.useFakeTimers();
    harness.setFetch(() => new Response('unavailable', { status: 503 }));
    await harness.loadWorker();

    const response = await settled(
      harness.send<{ failure?: { code: string } }>({
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/p/C0000000000/',
      })
    );

    expect(response.failure?.code).toBe('SOURCE_SERVER_FAILED');
    const calls = instagramCalls();
    expect(
      calls.filter(([url]) => typeof url === 'string' && url.includes('graphql'))
    ).toHaveLength(configuredRequests(protocolConfig.operations.mediaByShortcode).length);
    expect((await ledger()).attempts).toHaveLength(calls.length);
  });

  it('counts failed attempts and leaves CDN transfers out', async () => {
    vi.useFakeTimers();
    harness.setFetch(url => {
      if (url.includes('fbcdn.net')) return new Response(new Blob(['x']));
      throw new TypeError('Failed to fetch');
    });
    await harness.loadWorker();

    await settled(
      harness.send({ type: 'FETCH_MEDIA', url: 'https://www.instagram.com/p/DAbcdefghij/' })
    );
    const instagramAttempts = instagramCalls().length;
    await harness.send({
      type: 'GET_PREVIEW_URL',
      url: 'https://scontent.cdninstagram.fbcdn.net/v/t51/a.jpg',
    });

    expect(instagramAttempts).toBe(2);
    expect((await ledger()).attempts).toHaveLength(instagramAttempts);
  });

  it('keeps requested results unchanged', async () => {
    const fixture = (await import('../effect/__fixtures__/shortcode-rest-video.json')).default;
    harness.setFetch(() => json(fixture));
    await harness.loadWorker();

    const response = await harness.send<{ media?: readonly { type: string }[] }>({
      type: 'FETCH_MEDIA',
      url: `https://www.instagram.com/p/${fixture.items[0]!.code}/`,
    });

    expect(response.media?.map(item => item.type)).toEqual(['video']);
  });
});

describe('Watch request admission', () => {
  const runWatch = async (url: string) => {
    const { WatchRequests, InstagramRequests } = await import('./requests.ts');
    return Effect.runPromise(
      Effect.flatMap(InstagramRequests, requests => requests.fetch(url)).pipe(
        Effect.either,
        Effect.provide(WatchRequests('main'))
      )
    );
  };

  const runPerson = async (url: string) => {
    const { PersonRequests, InstagramRequests } = await import('./requests.ts');
    return Effect.runPromise(
      Effect.flatMap(InstagramRequests, requests => requests.fetch(url)).pipe(
        Effect.provide(PersonRequests())
      )
    );
  };

  it('starts no Watch request while person-initiated work is in flight', async () => {
    vi.useFakeTimers();
    let releasePerson: (response: Response) => void = () => undefined;
    harness.setFetch(url =>
      url.endsWith('/person')
        ? new Promise<Response>(resolve => (releasePerson = resolve))
        : json({ ok: true })
    );
    await harness.loadWorker();

    const person = runPerson('https://www.instagram.com/person');
    await vi.advanceTimersByTimeAsync(0);
    const watch = runWatch('https://www.instagram.com/watch');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(instagramCalls().map(([input]) => input)).toEqual(['https://www.instagram.com/person']);

    releasePerson(json({ ok: true }));
    await person;
    await vi.advanceTimersByTimeAsync(19_000);
    expect(instagramCalls()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(7_000);

    expect(Either.isRight(await watch)).toBe(true);
    expect(instagramCalls()).toHaveLength(2);
  });

  it.each(['person', 'capacity'])('rechecks %s admission after a preflight', async condition => {
    vi.useFakeTimers();
    harness.setFetch(() => json({ ok: true }));
    await harness.loadWorker();
    const { ledgerOf, withWatchAdmission } = await import('./requests.ts');
    const requestLedger = ledgerOf('main');
    const result = await Effect.runPromise(
      withWatchAdmission('main', requests =>
        Effect.gen(function* () {
          if (condition === 'person')
            yield* Effect.promise(() => runPerson('https://www.instagram.com/person'));
          else
            for (let index = 0; index < 60; index++) {
              requestLedger.begin({ kind: 'person' }, Date.now());
              requestLedger.end({ kind: 'person' }, Date.now(), 200);
            }
          return yield* requests.fetch('https://www.instagram.com/watch');
        })
      ).pipe(Effect.either)
    );
    expect(Either.isLeft(result) && result.left._tag).toBe('WatchRequestDeferred');
    expect(instagramCalls().map(([input]) => input)).toEqual(
      condition === 'person' ? ['https://www.instagram.com/person'] : []
    );
    await vi.advanceTimersByTimeAsync(0);
    expect((await ledger()).attempts).toHaveLength(condition === 'person' ? 1 : 60);
    vi.setSystemTime(Date.now() + 60 * 60_000);
    expect(requestLedger.admitWatch(Date.now())).toMatchObject({ _tag: 'admit' });
  });

  it('aborts an interrupted request and releases it so Watch work is not held behind it', async () => {
    vi.useFakeTimers();
    let personSignal: AbortSignal | null | undefined;
    harness.setFetch((url, init) => {
      if (!url.endsWith('/person')) return json({ ok: true });
      personSignal = init?.signal;
      return new Promise<Response>(() => undefined);
    });
    await harness.loadWorker();
    const { PersonRequests, InstagramRequests, ledgerOf } = await import('./requests.ts');

    const person = Effect.runFork(
      Effect.flatMap(InstagramRequests, requests =>
        requests.fetch('https://www.instagram.com/person')
      ).pipe(Effect.provide(PersonRequests()))
    );
    await vi.advanceTimersByTimeAsync(0);
    expect(ledgerOf('main').personBusy).toBe(true);
    await Effect.runPromise(Fiber.interrupt(person));

    expect(personSignal?.aborted).toBe(true);
    expect(ledgerOf('main').personBusy).toBe(false);
  });

  it('never holds person-initiated requests behind Watch work', async () => {
    vi.useFakeTimers();
    let releaseWatch: (response: Response) => void = () => undefined;
    harness.setFetch(url =>
      url.endsWith('/watch')
        ? new Promise<Response>(resolve => (releaseWatch = resolve))
        : json({ ok: true })
    );
    await harness.loadWorker();

    const watch = runWatch('https://www.instagram.com/watch');
    await vi.advanceTimersByTimeAsync(0);
    const person = await runPerson('https://www.instagram.com/person');

    expect(person.ok).toBe(true);
    releaseWatch(json({ ok: true }));
    expect(Either.isRight(await watch)).toBe(true);
  });

  it("leaves Watch work running after a person request's 429", async () => {
    vi.useFakeTimers();
    let status = 429;
    harness.setFetch(() => new Response('{}', { status }));
    await harness.loadWorker();

    expect((await runPerson('https://www.instagram.com/person')).status).toBe(429);
    status = 200;
    await vi.advanceTimersByTimeAsync(30_000);

    expect(Either.isRight(await runWatch('https://www.instagram.com/watch'))).toBe(true);
    expect((await ledger()).pause).toBeUndefined();
  });

  it("pauses Watch work after a Watch request's 429 and lets one probe end the pause", async () => {
    vi.useFakeTimers();
    let status = 429;
    harness.setFetch(() => new Response('{}', { status }));
    await harness.loadWorker();

    await runWatch('https://www.instagram.com/watch');
    const deferred = await runWatch('https://www.instagram.com/watch');
    expect(Either.isLeft(deferred) && deferred.left._tag === 'WatchRequestDeferred').toBe(true);
    if (Either.isLeft(deferred) && deferred.left._tag === 'WatchRequestDeferred')
      expect(deferred.left.until - Date.now()).toBe(30 * 60_000);

    await vi.advanceTimersByTimeAsync(30 * 60_000);
    await runWatch('https://www.instagram.com/watch');
    expect(((await ledger()).pause?.until ?? 0) - Date.now()).toBe(60 * 60_000);

    status = 200;
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(Either.isRight(await runWatch('https://www.instagram.com/watch'))).toBe(true);
    expect((await ledger()).pause?.until).toBeUndefined();

    // The probe reset the backoff, so the next 429 pauses for the base 30 minutes again.
    status = 429;
    await vi.advanceTimersByTimeAsync(60_000);
    await runWatch('https://www.instagram.com/watch');
    expect(((await ledger()).pause?.until ?? 0) - Date.now()).toBe(30 * 60_000);
  });

  it('starts the shared pause without repeating a rate limited request', async () => {
    vi.useFakeTimers();
    harness.setFetch(() => new Response('{}', { status: 429 }));
    await harness.loadWorker();
    const { WatchRequests } = await import('./requests.ts');
    const { graphqlFetch } = await import('../effect/instagram.ts');

    const request = () =>
      Effect.runPromise(
        graphqlFetch('https://www.instagram.com/graphql/query/', 'doc_id', '1', {}, {}).pipe(
          Effect.either,
          Effect.provide(WatchRequests('main'))
        )
      );
    const result = request();
    await vi.advanceTimersByTimeAsync(5_000);
    const outcome = await result;
    const started = Date.now();
    const deferred = request();
    await vi.runAllTimersAsync();
    expect(await deferred).toMatchObject({ left: { _tag: 'WatchRequestDeferred' } });
    expect(Date.now()).toBe(started);

    expect(instagramCalls()).toHaveLength(1);
    expect(Either.isLeft(outcome) && outcome.left._tag).toBe('RateLimited');
    expect((await ledger()).pause?.until).toBeGreaterThan(Date.now());
  });

  it('recovers an expired probe after the worker reloads', async () => {
    vi.useFakeTimers();
    harness.local.write('instagram-requests', {
      version: 1,
      attempts: [],
      nextWatchAt: 0,
      pause: { until: Date.now() - 1, level: 1, probing: true },
    });
    harness.setFetch(() => json({}));
    await harness.loadWorker();

    expect(Either.isRight(await runWatch('https://www.instagram.com/watch'))).toBe(true);
    expect(instagramCalls()).toHaveLength(1);
    expect((await ledger()).pause).toBeUndefined();
  });

  it.each([503, 'network'])('preserves backoff after a failed probe: %s', async failure => {
    vi.useFakeTimers();
    harness.local.write('instagram-requests', {
      version: 1,
      attempts: [],
      nextWatchAt: 0,
      pause: { until: Date.now() - 1, level: 1 },
    });
    harness.setFetch(() => {
      if (typeof failure === 'string') throw new TypeError('Failed to fetch');
      return new Response('{}', { status: failure });
    });
    await harness.loadWorker();
    await runWatch('https://www.instagram.com/watch');
    expect((await ledger()).pause?.level).toBe(1);

    await vi.advanceTimersByTimeAsync(30_000);
    harness.setFetch(() => new Response('{}', { status: 429 }));
    await runWatch('https://www.instagram.com/watch');
    expect((await ledger()).pause).toMatchObject({
      level: 2,
      until: Date.now() + 2 * 60 * 60_000,
    });
  });

  it('holds Watch work once the rolling hour has 60 attempts, including person requests', async () => {
    vi.useFakeTimers();
    harness.setFetch(() => json({}));
    await harness.loadWorker();
    for (let index = 0; index < 60; index++) await runPerson('https://www.instagram.com/person');

    const deferred = await runWatch('https://www.instagram.com/watch');

    expect(Either.isLeft(deferred) && deferred.left._tag).toBe('WatchRequestDeferred');
    if (Either.isLeft(deferred) && deferred.left._tag === 'WatchRequestDeferred')
      expect(deferred.left.until).toBeGreaterThan(Date.now() + 59 * 60_000);
    expect((await ledger()).attempts).toHaveLength(60);
  });
});

describe('Watch request pause', () => {
  const SIX_HOURS = 6 * 60 * 60_000;
  const status = fc.constantFrom(200, 204, 404, 429, 500, 'failed' as const);
  const lasted = fc.nat({ max: 2 * 60 * 60_000 });
  const attempt = fc.oneof(
    fc.record({
      origin: fc.constant('person' as const),
      status,
      probe: fc.constant(false),
      lasted,
    }),
    fc.record({ origin: fc.constant('watch' as const), status, probe: fc.boolean(), lasted }),
    {
      weight: 2,
      arbitrary: fc.record({
        origin: fc.constant('watch' as const),
        status: fc.constant(429 as const),
        probe: fc.boolean(),
        lasted,
      }),
    }
  );

  it('pauses only on a Watch 429, for at most six hours, and lifts only on a passing probe', async () => {
    const { ledgerOf } = await import('./requests.ts');
    const requestLedger = ledgerOf('linked');
    let now = 1_800_000_000_000;
    fc.assert(
      fc.property(fc.array(attempt, { maxLength: 30 }), attempts => {
        now += SIX_HOURS + 1;
        requestLedger.begin({ kind: 'watch' }, now);
        requestLedger.end({ kind: 'watch' }, now, 200, true);
        for (const { origin, status, probe, lasted } of attempts) {
          requestLedger.begin({ kind: origin }, now);
          now += lasted;
          const before = requestLedger.pausedUntil(now);
          requestLedger.end({ kind: origin }, now, status, probe);
          const after = requestLedger.pausedUntil(now);
          if (origin === 'watch' && status === 429) {
            expect(after).toBeGreaterThanOrEqual(Math.max(before ?? 0, now + 1));
            expect(after! - now).toBeLessThanOrEqual(SIX_HOURS);
          } else if (probe && typeof status === 'number' && status < 300) {
            expect(after).toBeUndefined();
          } else expect(after).toBe(before);
        }
      })
    );
  });
});
