import { describe, expect, it } from 'vite-plus/test';
import { KindProblem } from '@gramgrab/protocol';
import { healthText } from './watch-detail.tsx';

const INCOMPLETE =
  "Check stopped before it finished. Instagram's answer was not complete or consistent enough to trust. The baseline is kept and the next check starts again.";

describe('healthText for a check problem', () => {
  it('ends with the explanation when the kind never succeeded', () => {
    const health = KindProblem.make({ kind: 'posts', code: 'WATCH_CHECK_INCOMPLETE', since: 0 });
    expect(healthText(health, true)).toBe(INCOMPLETE);
  });

  it('adds the last success after one space', () => {
    const health = KindProblem.make({
      kind: 'posts',
      code: 'WATCH_CHECK_INCOMPLETE',
      since: 0,
      lastSuccessAt: Date.now() - 2 * 3_600_000,
    });
    expect(healthText(health, true)).toBe(`${INCOMPLETE} Last success 2h ago.`);
  });
});
