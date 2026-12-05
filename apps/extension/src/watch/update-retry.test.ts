import { FastCheck as fc } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { WATCH_KINDS, type FailureCode, type WatchKind } from '@gramgrab/protocol';
import { createExtensionHarness } from '../test/extension-harness.ts';
import { STORE_KEY, STORE_VERSION } from './contracts.ts';
import { decodeSchedulerState, SCHEDULER_KEY } from './schedule-state.ts';

const NOW = Date.UTC(2026, 9, 1, 12);
const VIEWER_IDS = ['1001', '1002'];
const ANSWER_PROBLEMS: readonly FailureCode[] = [
  'IG_RESPONSE_SHAPE_UNKNOWN',
  'WATCH_CHECK_INCOMPLETE',
];
const OTHER_PROBLEMS: readonly FailureCode[] = [
  'SOURCE_NETWORK_FAILED',
  'IG_RATE_LIMITED',
  'IG_NOT_AUTHENTICATED',
];
const watchId = (index: number) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`;
const savedBrowser = globalThis.browser;

afterEach(() => {
  vi.useRealTimers();
  globalThis.browser = savedBrowser;
});

const problem = fc.option(fc.constantFrom(...ANSWER_PROBLEMS, ...OTHER_PROBLEMS), {
  nil: undefined,
});

const watchShape = fc.record({
  viewerId: fc.constantFrom(...VIEWER_IDS),
  enabled: fc.boolean(),
  problems: fc.record({
    posts: problem,
    stories: problem,
    instants: problem,
    avatar: problem,
  } satisfies Record<WatchKind, fc.Arbitrary<FailureCode | undefined>>),
  kinds: fc.subarray([...WATCH_KINDS], { minLength: 1 }),
});
const earlierRetry = fc.record({
  watch: fc.nat({ max: 3 }),
  kind: fc.constantFrom(...WATCH_KINDS),
  at: fc.integer({ min: NOW - 3_600_000, max: NOW - 1 }),
});

describe('re-checking after an update', () => {
  it('books one retry due now for exactly the enabled kinds an older version could not read', async () => {
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
    const harness = createExtensionHarness();
    globalThis.browser = harness.browser;
    const { retryAfterUpdate } = await import('./scheduler.ts');
    await fc.assert(
      fc.asyncProperty(
        fc.array(watchShape, { minLength: 1, maxLength: 4 }),
        fc.array(earlierRetry, { maxLength: 4 }),
        async (shapes, earlier) => {
          const watches = shapes.map(({ viewerId, enabled, problems, kinds }, index) => ({
            id: watchId(index),
            viewerId,
            targetId: '2002',
            username: 'instagram',
            createdAt: NOW - 86_400_000,
            enabled,
            kinds,
            actions: ['collect'],
            tracking: Object.fromEntries(
              WATCH_KINDS.flatMap(kind => {
                const code = problems[kind];
                return code ? [[kind, { problem: { code, at: NOW - 60_000 } }]] : [];
              })
            ),
            discoveries: [],
          }));
          const retries = earlier
            .filter(retry => retry.watch < watches.length)
            .map(retry => ({
              ...retry,
              watchId: watchId(retry.watch),
              viewerId: watches[retry.watch]!.viewerId,
            }));
          await harness.local.set({
            [STORE_KEY]: { version: STORE_VERSION, watches },
            [SCHEDULER_KEY]: {
              version: 1,
              logins: Object.fromEntries(
                VIEWER_IDS.map(viewerId => [
                  viewerId,
                  {
                    nextRoundAt: NOW + 3_600_000,
                    remaining: [],
                    earlyRetries: retries
                      .filter(retry => retry.viewerId === viewerId)
                      .map(({ watchId: id, kind, at }) => ({ watchId: id, kind, at })),
                  },
                ])
              ),
            },
          });

          await retryAfterUpdate();

          const due = shapes.flatMap(({ enabled, kinds, problems }, index) =>
            kinds.flatMap(kind => {
              const code = problems[kind];
              return enabled && code && ANSWER_PROBLEMS.includes(code)
                ? [`${watchId(index)}:${kind}`]
                : [];
            })
          );
          const untouched = retries
            .filter(retry => !due.includes(`${retry.watchId}:${retry.kind}`))
            .map(retry => `${retry.watchId}:${retry.kind}@${retry.at}`);
          const state = decodeSchedulerState(
            (await harness.local.get(SCHEDULER_KEY))[SCHEDULER_KEY]
          );
          const booked = Object.values(state.logins).flatMap(login =>
            login.earlyRetries.map(retry => `${retry.watchId}:${retry.kind}@${retry.at}`)
          );
          expect(booked.sort()).toEqual([...untouched, ...due.map(key => `${key}@${NOW}`)].sort());
        }
      ),
      { numRuns: 50 }
    );
  });
});
