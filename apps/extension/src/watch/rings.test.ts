import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { createExtensionHarness, type ExtensionHarness } from '../test/extension-harness.ts';
import { storyRemaining, watchRings } from './rings.ts';

const NOW = Date.UTC(2026, 9, 8, 12);
const HOUR_MS = 60 * 60_000;
const savedBrowser = globalThis.browser;
let harness: ExtensionHarness;

beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  harness = createExtensionHarness();
  globalThis.browser = harness.browser;
});

afterEach(() => {
  vi.useRealTimers();
  globalThis.browser = savedBrowser;
});

function seedStories(...expiries: readonly number[]) {
  harness.local.write('watch-store', {
    version: 2,
    watches: [
      {
        id: '6f1b2a9e-7c3d-4b8a-9e1f-2a3b4c5d6e7f',
        viewerId: '1001',
        targetId: '2002',
        username: 'instagram',
        createdAt: NOW - HOUR_MS,
        enabled: true,
        kinds: ['stories'],
        actions: ['collect'],
        tracking: {},
        discoveries: expiries.map((expiresAt, index) => ({
          id: `0b8e3d5c-2a4f-4e6b-9c1d-7f8a9b0c1d2${index}`,
          checkId: '1c9f4e6d-3b5a-4f7c-8d2e-8a9b0c1d2e3f',
          ref: {
            _tag: 'Story',
            mediaId: `3${index}`,
            mediaType: 'video',
            takenAt: 2,
            expiresAt: expiresAt / 1000,
          },
          discoveredAt: NOW - HOUR_MS,
          collect: { at: NOW - HOUR_MS },
        })),
      },
    ],
  });
}

const verifyMainLogin = () =>
  harness.browser.sessionStorage.set({
    'watch-viewer': { accountId: '1001', username: 'instagram' },
  });

it('shows how long the soonest collected Story still active has left', async () => {
  const soonest = NOW + 6 * HOUR_MS;
  seedStories(NOW - HOUR_MS, NOW + 20 * HOUR_MS, soonest);
  await verifyMainLogin();

  const { rings } = await watchRings();

  expect(rings).toMatchObject([{ username: 'instagram', inboxCount: 3, expiresAt: soonest }]);
  expect(storyRemaining(soonest, NOW)).toBe(0.25);
});

it('hides the Watches of a login that is not verified, but still knows they exist', async () => {
  seedStories(NOW + HOUR_MS);

  expect(await watchRings()).toEqual({ watching: true, rings: [] });
});
