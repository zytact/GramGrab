import { Effect, Fiber } from 'effect';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import restVideo from '../effect/__fixtures__/shortcode-rest-video.json';
import { protocolConfig } from '../instagram-protocol/config.ts';
import { json } from '../test/extension-harness.ts';
import { homePage, isHomePage } from '../test/watch-instagram.ts';
import { configuredRequests, resolveMediaEffect } from './acquisition.ts';
import { PersonRequests } from './requests.ts';

const POST = `https://www.instagram.com/p/${restVideo.items[0]!.code}/`;
const fallbacks = configuredRequests(protocolConfig.operations.mediaByShortcode);
const [firstFallback, secondFallback] = fallbacks;

const graphqlPhoto = {
  data: {
    xdt_shortcode_media: {
      __typename: 'XDTGraphImage',
      shortcode: 'instagram1',
      display_url: 'https://sanitized.invalid/photo.jpg',
    },
  },
};

type Answer = () => Response;

const dropped: Answer = () => {
  throw new TypeError('Failed to fetch');
};
const status =
  (code: number): Answer =>
  () =>
    new Response(null, { status: code });

const answerInOrder = (...answers: readonly [Answer, ...Answer[]]) => {
  const requested: string[] = [];
  const remaining = [...answers];
  let answer = answers[0];
  vi.stubGlobal('fetch', async (url: string) => {
    requested.push(url);
    if (isHomePage(url)) return homePage(null);
    answer = remaining.shift() ?? answer;
    return answer();
  });
  return requested;
};

const lookup = resolveMediaEffect(POST).pipe(
  Effect.map(({ items }) => items.map(item => item.type)),
  Effect.provide(PersonRequests())
);

const outcome = async () => {
  const pending = Effect.runPromise(Effect.either(lookup));
  await vi.runAllTimersAsync();
  return pending;
};

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('a Post lookup Instagram does not answer', () => {
  it('reports a network failure after one repeat and no fallback', async () => {
    const requested = answerInOrder(dropped);

    expect(await outcome()).toMatchObject({ left: { _tag: 'NetworkError' } });
    expect(requested).toHaveLength(2);
    expect(new Set(requested).size).toBe(1);
  });

  it('succeeds when only the first request is dropped', async () => {
    const requested = answerInOrder(dropped, () => json(restVideo));

    const started = Date.now();
    expect(await outcome()).toMatchObject({ right: ['video'] });
    expect(Date.now() - started).toBe(200);
    expect(requested).toHaveLength(2);
  });

  it('reports a network failure when the connection drops during a fallback', async () => {
    const requested = answerInOrder(status(503), dropped);

    expect(await outcome()).toMatchObject({ left: { _tag: 'NetworkError' } });
    expect(requested.slice(2)).toEqual([
      firstFallback?.request.endpoint,
      firstFallback?.request.endpoint,
    ]);
  });

  it('sends nothing more once the lookup is cancelled', async () => {
    const requested = answerInOrder(dropped);
    const fiber = Effect.runFork(lookup);
    await vi.advanceTimersByTimeAsync(100);
    const beforeCancel = requested.length;

    await Effect.runPromise(Fiber.interrupt(fiber));
    await vi.runAllTimersAsync();

    expect(beforeCancel).toBe(1);
    expect(requested).toHaveLength(1);
  });
});

describe('a Post lookup Instagram refuses', () => {
  it('reports a rate limited fallback without repeating it', async () => {
    const requested = answerInOrder(status(503), status(429));

    expect(await outcome()).toMatchObject({ left: { _tag: 'RateLimited' } });
    expect(requested).toHaveLength(3);
  });

  it('asks each endpoint once when all of them answer with a server error', async () => {
    const requested = answerInOrder(status(503));

    expect(await outcome()).toMatchObject({ left: { _tag: 'GraphQLRequestFailed', status: 503 } });
    expect(requested.filter(url => !isHomePage(url))).toHaveLength(1 + fallbacks.length);
  });

  it('asks the next fallback after a server error', async () => {
    const requested = answerInOrder(status(503), status(503), () => json(graphqlPhoto));

    expect(await outcome()).toMatchObject({ right: ['image'] });
    expect(requested.at(-1)).toContain(secondFallback?.request.endpoint);
  });

  it('asks the next fallback when Instagram rejects the endpoints before it', async () => {
    const requested = answerInOrder(status(404), status(400), () => json(graphqlPhoto));

    expect(await outcome()).toMatchObject({ right: ['image'] });
    expect(requested).toHaveLength(4);
    expect(requested.at(-1)).toContain(secondFallback?.request.endpoint);
  });
});
