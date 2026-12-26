import { afterEach, beforeEach, vi } from 'vite-plus/test';
import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Schema } from 'effect';
import { WatchStore } from '../watch/contracts.ts';
import { createExtensionHarness, type ExtensionHarness } from './extension-harness.ts';
import { TARGET, VIEWER, createWatchInstagram } from './watch-instagram.ts';

/** The sidebar's Inbox view, named with its count. */
export const INBOX_TAB = /^Inbox\s*\d+$/;
export const WATCH_ID = '6f1b2a9e-7c3d-4b8a-9e1f-2a3b4c5d6e7f';
export const CHECK_ID = '3e1a7c5b-9d2f-4a6e-8b0c-1d2e3f4a5b6c';
export let harness: ExtensionHarness;
export let instagram: ReturnType<typeof createWatchInstagram>;
const savedBrowser = globalThis.browser;
const savedFetch = globalThis.fetch;

beforeEach(async () => {
  harness = createExtensionHarness();
  instagram = createWatchInstagram();
  harness.setFetch(instagram.handle);
  await harness.loadWorker();
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  globalThis.browser = savedBrowser;
  globalThis.fetch = savedFetch;
});

/** A sidebar button, which no All inbox account chip can match. */
export const findSidebarButton = async (name: RegExp) =>
  within(await screen.findByRole('navigation')).findByRole('button', { name });

/** The pinned bar of selected inbox entries. */
export const BAR = 'Selected inbox entries';
export const bar = () => screen.getByRole('toolbar', { name: BAR });

/** Fake timers that still advance, so a removal's Undo window can be skipped. */
export function withUndoClock() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

/** Every Watch command of kind `tag` the page sent. */
export const commandsOf = (tag: string) =>
  vi
    .mocked(harness.browser.runtime.sendMessage)
    .mock.calls.flatMap(([message]) =>
      (message as { command?: { _tag: string } }).command?._tag === tag ? [message] : []
    );
export const removeCommands = () => commandsOf('WatchInboxRemove');

/** Reports every observed row as in view, so inbox thumbnails load at once. */
export function stubRowsInView() {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly report: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.report(
          [{ isIntersecting: true, target } as IntersectionObserverEntry],
          this as unknown as IntersectionObserver
        );
      }
      disconnect() {}
    }
  );
}

export async function addWatch(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: '+ Add' }));
  await user.type(screen.getByPlaceholderText(/username or instagram.com/), TARGET.username);
  await user.click(screen.getByText('Find account'));
  await screen.findByText(/Followed by account ID|You already watch this account/);
}

/** A stored Watch whose Stories check failed and which collected one Story. */
export function seedWatchWithProblemAndEntry(extra: readonly object[] = [], expiresAt = 3) {
  const now = Date.now();
  harness.local.write('watch-store', {
    version: 2,
    watches: [
      {
        id: WATCH_ID,
        viewerId: VIEWER.id,
        targetId: TARGET.id,
        username: TARGET.username,
        createdAt: now - 60_000,
        enabled: true,
        kinds: ['stories'],
        actions: ['collect'],
        tracking: {
          stories: {
            baselineCutoff: 1,
            lastSuccessAt: now - 60_000,
            lastCheckAt: now,
            problem: { code: 'IG_RESPONSE_SHAPE_UNKNOWN', at: now },
          },
        },
        discoveries: [
          {
            id: '0b8e3d5c-2a4f-4e6b-9c1d-7f8a9b0c1d2e',
            checkId: '1c9f4e6d-3b5a-4f7c-8d2e-8a9b0c1d2e3f',
            ref: { _tag: 'Story', mediaId: '31', mediaType: 'video', takenAt: 2, expiresAt },
            discoveredAt: now - 60_000,
            collect: { at: now - 60_000 },
          },
          ...extra,
        ],
      },
    ],
  });
}

/** Adds a Watch of `creators`, Instagram's other account, that collected one Post video. */
export function addCreatorsWatch() {
  const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
  const now = Date.now();
  harness.local.write('watch-store', {
    ...store,
    watches: [
      ...store.watches,
      {
        id: '9c4e5d2b-0f6a-4ebc-8b4c-5d6e7f8091a2',
        viewerId: VIEWER.id,
        targetId: '5005',
        username: 'creators',
        createdAt: now - 60_000,
        enabled: false,
        kinds: ['posts'],
        actions: ['collect'],
        tracking: {},
        discoveries: [
          {
            id: '4e1b6a8f-5d7c-4e9f-8a4b-0c1d2e3f4a5b',
            checkId: CHECK_ID,
            ref: {
              _tag: 'Post',
              mediaId: '500',
              shortcode: 'C500',
              mediaType: 'video',
              takenAt: 2,
            },
            discoveredAt: now - 30_000,
            collect: { at: now - 30_000 },
          },
        ],
      },
    ],
  });
}
