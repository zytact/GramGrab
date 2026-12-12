import { FastCheck as fc } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { HOUR_MS, watchHold, type LedgerView } from './request-state.ts';

const HOURLY_REQUEST_CAP = 60;
const NOW = 1_800_000_000_000;

const startedAgo = (min: number, max: number) =>
  fc.array(fc.integer({ min, max }), {
    minLength: HOURLY_REQUEST_CAP - 3,
    maxLength: HOURLY_REQUEST_CAP + 3,
  });

const ledger: fc.Arbitrary<LedgerView> = fc.record({
  attempts: fc
    .tuple(
      fc.oneof(
        startedAgo(0, HOUR_MS - 1),
        fc.array(fc.nat({ max: HOUR_MS - 1 }), { maxLength: 10 })
      ),
      fc.array(fc.oneof(fc.constant(HOUR_MS), fc.integer({ min: HOUR_MS, max: 2 * HOUR_MS })), {
        maxLength: 4,
      })
    )
    .map(([recent, older]) => [...recent, ...older].map(ago => NOW - ago).sort((a, b) => a - b)),
  nextWatchAt: fc.integer({ min: NOW - HOUR_MS, max: NOW + HOUR_MS }),
  pause: fc.option(
    fc.record({
      until: fc.integer({ min: NOW - HOUR_MS, max: NOW + 6 * HOUR_MS }),
      level: fc.nat({ max: 4 }),
    }),
    { nil: undefined, freq: 2 }
  ),
});

const attemptsInHourBefore = (view: LedgerView, at: number) =>
  view.attempts.filter(started => started > at - HOUR_MS).length;

describe('Watch hold', () => {
  it('lets Watch work run once its hold ends', () => {
    fc.assert(
      fc.property(ledger, view => {
        const hold = watchHold(view, NOW);
        if (hold) expect(watchHold(view, hold.until)).toBeUndefined();
      })
    );
  });

  it('holds Watch work at every moment before its hold ends', () => {
    fc.assert(
      fc.property(
        ledger,
        fc.double({ min: 0, max: 1, maxExcluded: true, noNaN: true }),
        (view, at) => {
          const hold = watchHold(view, NOW);
          if (!hold) return;
          const earlier = NOW + Math.floor((hold.until - NOW) * at);
          expect(watchHold(view, earlier)).toBeDefined();
        }
      )
    );
  });

  it('reports the cap exactly while the last hour holds the cap of attempts', () => {
    fc.assert(
      fc.property(ledger, view => {
        expect(watchHold(view, NOW)?.capped ?? false).toBe(
          attemptsInHourBefore(view, NOW) >= HOURLY_REQUEST_CAP
        );
      })
    );
  });

  it('reports a 429 pause exactly while it runs', () => {
    fc.assert(
      fc.property(ledger, view => {
        const running = view.pause && view.pause.until > NOW ? view.pause.until : undefined;
        expect(watchHold(view, NOW)?.pausedUntil).toBe(running);
      })
    );
  });
});
