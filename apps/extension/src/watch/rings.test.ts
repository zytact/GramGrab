// @vitest-environment jsdom

import { beforeEach, expect, it, vi } from 'vite-plus/test';
import { WATCH_ID, seedWatchWithProblemAndEntry, harness } from '../test/watches-page.ts';
import { storyRemaining, watchRings } from './rings.ts';

const HOUR_MS = 60 * 60_000;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-10-08T12:00:00Z'), toFake: ['Date'] });
});

const verifyMainLogin = () =>
  harness.browser.sessionStorage.set({
    'watch-viewer': { accountId: '1001', username: 'instagram' },
  });

it('shows how long the soonest collected Story has left', async () => {
  const expiresAt = Date.now() + 6 * HOUR_MS;
  seedWatchWithProblemAndEntry([], expiresAt / 1000);
  await verifyMainLogin();

  const { rings } = await watchRings();

  expect(rings).toMatchObject([{ watchId: WATCH_ID, inboxCount: 1, expiresAt }]);
  expect(storyRemaining(expiresAt, Date.now())).toBe(0.25);
});

it('drops the time left once every Story expired', async () => {
  seedWatchWithProblemAndEntry([], 3);
  await verifyMainLogin();

  const { rings } = await watchRings();

  expect(rings).toMatchObject([{ inboxCount: 1, expiresAt: undefined }]);
});

it('hides the Watches of a login that is not verified, but still knows they exist', async () => {
  seedWatchWithProblemAndEntry();

  expect(await watchRings()).toEqual({ watching: true, rings: [] });
});
