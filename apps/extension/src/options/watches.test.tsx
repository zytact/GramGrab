// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UNATTENDED_DISCLOSURE, WatchList } from '@gramgrab/protocol';
import { Schema } from 'effect';
import { WatchStore } from '../watch/contracts.ts';
import { createExtensionHarness, type ExtensionHarness } from '../test/extension-harness.ts';
import {
  STUB_AVATAR,
  TARGET,
  VIEWER,
  createWatchInstagram,
  homePage,
  isHomePage,
  restMedia,
  storyResponse,
  stubAvatarScaling,
} from '../test/watch-instagram.ts';
import { processingBrowser, silentBrowser } from '../test/processing-browser.ts';
import type { MessageResponse, WatchAvatarsResponse } from '../messaging/contracts.ts';
import { WATCH_AVATAR_NOTE } from './copy.ts';
import { UNDO_MS } from './inbox-export.tsx';
import { ROW_CHUNK } from './inbox-rows.tsx';
import { STORAGE_SETTLE_MS, Watches } from './watches.tsx';

/** The sidebar's Inbox view, named with its count. */
const INBOX_TAB = /^Inbox\s*\d+$/;
const WATCH_ID = '6f1b2a9e-7c3d-4b8a-9e1f-2a3b4c5d6e7f';
const CHECK_ID = '3e1a7c5b-9d2f-4a6e-8b0c-1d2e3f4a5b6c';
let harness: ExtensionHarness;
let instagram: ReturnType<typeof createWatchInstagram>;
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
const findSidebarButton = async (name: RegExp) =>
  within(await screen.findByRole('navigation')).findByRole('button', { name });

/** The pinned bar of selected inbox entries. */
const BAR = 'Selected inbox entries';
const bar = () => screen.getByRole('toolbar', { name: BAR });

/** Fake timers that still advance, so a removal's Undo window can be skipped. */
function withUndoClock() {
  vi.useFakeTimers({ shouldAdvanceTime: true });
  return userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
}

/** Every Watch command of kind `tag` the page sent. */
const commandsOf = (tag: string) =>
  vi
    .mocked(harness.browser.runtime.sendMessage)
    .mock.calls.flatMap(([message]) =>
      (message as { command?: { _tag: string } }).command?._tag === tag ? [message] : []
    );
const removeCommands = () => commandsOf('WatchInboxRemove');

/** Reports every observed row as in view, so inbox thumbnails load at once. */
function stubRowsInView() {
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

function stubListEnd() {
  const reports = new Map<Element, () => void>();
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      private readonly targets = new Set<Element>();
      constructor(private readonly report: IntersectionObserverCallback) {}
      observe(target: Element) {
        this.targets.add(target);
        reports.set(target, () =>
          this.report(
            [{ isIntersecting: true, target } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          )
        );
      }
      disconnect() {
        for (const target of this.targets) reports.delete(target);
      }
    }
  );
  return () => act(() => reports.get(screen.getByText(/^Show more/))?.());
}

async function addWatch(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: '+ Add' }));
  await user.type(screen.getByPlaceholderText(/username or instagram.com/), TARGET.username);
  await user.click(screen.getByText('Find account'));
  await screen.findByText(/Followed by account ID|You already watch this account/);
}

/** A stored Watch whose Stories check failed and which collected one Story. */
function seedWatchWithProblemAndEntry(extra: readonly object[] = [], expiresAt = 3) {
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

describe('Watches options page', { timeout: 15_000 }, () => {
  it.each(['Watch inbox', 'All inbox'])(
    'selects every entry, clears selection and removes only selected items in %s',
    async surface => {
      const unavailableId = '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a';
      const photoId = '3d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a';
      seedWatchWithProblemAndEntry([
        {
          id: unavailableId,
          checkId: CHECK_ID,
          ref: { _tag: 'Instant', mediaId: '41_2002', mediaType: 'image', takenAt: 2 },
          discoveredAt: Date.now() - 120_000,
          unavailable: 'WATCH_INSTANT_NOT_IN_FEED',
          collect: { at: Date.now() - 120_000 },
        },
        {
          id: photoId,
          checkId: CHECK_ID,
          ref: { _tag: 'Post', mediaId: '200', shortcode: 'C200', mediaType: 'image', takenAt: 2 },
          discoveredAt: Date.now() - 180_000,
          collect: { at: Date.now() - 180_000 },
        },
      ]);
      const user = withUndoClock();
      render(<Watches />);
      await user.click(
        await screen.findByRole('button', {
          name: surface === 'Watch inbox' ? /@instagram/ : INBOX_TAB,
        })
      );

      const checkboxes = await screen.findAllByRole('checkbox', { name: 'Select inbox item' });
      expect(screen.queryByRole('toolbar', { name: BAR })).toBeNull();
      await user.click(screen.getByRole('button', { name: 'Select all' }));
      expect(
        checkboxes.every(checkbox => checkbox instanceof HTMLInputElement && checkbox.checked)
      ).toBe(true);
      expect(bar().textContent).toMatch(/^3 selected · 2 files/);
      await user.click(within(bar()).getByRole('button', { name: 'Clear' }));
      expect(
        checkboxes.every(checkbox => checkbox instanceof HTMLInputElement && !checkbox.checked)
      ).toBe(true);
      await user.click(screen.getByRole('button', { name: 'Select all' }));
      await user.click(checkboxes[0]!);
      await user.click(checkboxes[2]!);
      expect(within(bar()).getByRole('button', { name: 'Edit before download' })).toHaveProperty(
        'disabled',
        true
      );
      await user.click(checkboxes[2]!);
      await user.click(within(bar()).getByRole('button', { name: 'Remove' }));

      expect(screen.getAllByRole('checkbox', { name: 'Select inbox item' })).toHaveLength(1);
      expect(screen.getByRole('status').textContent).toMatch(/Removed 2 entries/);
      await waitFor(() =>
        expect(removeCommands()).toEqual([
          {
            type: 'WATCH_COMMAND',
            command: { _tag: 'WatchInboxRemove', entryIds: [unavailableId, photoId] },
            login: 'main',
          },
        ])
      );
      const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
      expect(store.watches[0]?.enabled).toBe(true);
      expect(store.watches[0]?.discoveries).toHaveLength(3);
      expect(
        store.watches[0]?.discoveries.find(entry => entry.id === unavailableId)?.collect
      ).toHaveProperty('removedAt');
      expect(screen.queryByRole('toolbar', { name: BAR })).toBeNull();
      expect(harness.downloads).toEqual([]);
      await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
      expect(screen.queryByRole('status')).toBeNull();
    }
  );

  describe('with more entries than one chunk of rows', () => {
    const TOTAL = ROW_CHUNK * 3;

    async function openLongInbox() {
      seedWatchWithProblemAndEntry(
        Array.from({ length: TOTAL - 1 }, (_, index) => ({
          id: crypto.randomUUID(),
          checkId: CHECK_ID,
          ref: {
            _tag: 'Post',
            mediaId: String(1000 + index),
            shortcode: `C${1000 + index}`,
            mediaType: 'image',
            takenAt: 2,
          },
          discoveredAt: Date.now() - 120_000 - index,
          collect: { at: Date.now() - 120_000 },
        }))
      );
      const scrollToEnd = stubListEnd();
      const user = userEvent.setup();
      const { container } = render(<Watches />);
      await user.click(await findSidebarButton(INBOX_TAB));
      await screen.findByText('Select all');
      const rows = () => [...container.querySelectorAll<HTMLElement>('.opt-entries > li')];
      return { user, scrollToEnd, rows };
    }

    async function addNewerEntry() {
      const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
      const [watch] = store.watches;
      const newer = {
        ...watch!.discoveries[1]!,
        id: crypto.randomUUID(),
        discoveredAt: Date.now(),
      };
      await harness.local.set({
        'watch-store': {
          ...store,
          watches: [{ ...watch, discoveries: [newer, ...watch!.discoveries] }],
        },
      });
    }

    it('adds rows at the end of the list and starts over when the filter changes', async () => {
      const { user, scrollToEnd, rows } = await openLongInbox();
      expect(rows()).toHaveLength(ROW_CHUNK);
      expect(rows()[0]?.getAttribute('aria-setsize')).toBe(String(TOTAL));
      const first = rows()[0];
      scrollToEnd();
      expect(rows()).toHaveLength(ROW_CHUNK * 2);
      expect(rows()[0]).toBe(first);
      expect(rows().at(-1)?.getAttribute('aria-posinset')).toBe(String(ROW_CHUNK * 2));
      const photo = rows()[ROW_CHUNK - 1];
      await user.click(screen.getByText('Photos'));
      expect(rows()).toHaveLength(ROW_CHUNK);
      expect(rows()).toContain(photo);
    });

    it('selects and removes entries whose rows are not shown yet', async () => {
      const { user, rows } = await openLongInbox();
      await user.click(screen.getByText('Select all'));
      expect(rows()).toHaveLength(ROW_CHUNK);
      expect(bar().textContent).toContain(`${TOTAL} selected`);
      await user.click(within(bar()).getByText('Remove'));
      await waitFor(() => expect(removeCommands()).toHaveLength(1));
      expect(removeCommands()).toMatchObject([{ command: { entryIds: { length: TOTAL } } }]);
    });

    it('keeps the shown rows through a store refresh, a removal and Undo', async () => {
      const { user, scrollToEnd, rows } = await openLongInbox();
      scrollToEnd();
      const last = rows().at(-1);
      await addNewerEntry();
      await waitFor(() => expect(rows()).toHaveLength(ROW_CHUNK * 2 + 1));
      expect(rows().at(-1)).toBe(last);

      await user.click(within(rows()[0]!).getByText('Remove'));
      expect(rows()).toHaveLength(ROW_CHUNK * 2);
      expect(rows().at(-1)).toBe(last);
      await user.click(screen.getByText('Undo'));
      await waitFor(() => expect(rows()).toHaveLength(ROW_CHUNK * 2 + 1));
      expect(rows().at(-1)).toBe(last);
    });

    it('keeps a row that filled in for a removed one when newer entries arrive', async () => {
      const { user, rows } = await openLongInbox();
      await user.click(within(rows()[0]!).getByText('Remove'));
      expect(rows()).toHaveLength(ROW_CHUNK);
      const filledIn = rows().at(-1);
      await addNewerEntry();
      await waitFor(() => expect(rows()).toHaveLength(ROW_CHUNK + 1));
      expect(rows().at(-1)).toBe(filledIn);
    });

    it('moves focus to the first added row while a removal holds the row controls', async () => {
      const { user, rows } = await openLongInbox();
      const send = harness.browser.runtime.sendMessage.getMockImplementation()!;
      const removal = Promise.withResolvers<void>();
      harness.browser.runtime.sendMessage.mockImplementation(async (message: unknown) => {
        if (JSON.stringify(message).includes('WatchInboxRemove')) await removal.promise;
        return send(message);
      });
      await user.click(within(rows()[0]!).getByText('Remove'));
      expect(within(rows()[0]!).getByText('Download')).toHaveProperty('disabled', true);
      for (const shown of [ROW_CHUNK, ROW_CHUNK * 2]) {
        act(() => screen.getByText(/^Show more/).focus());
        await user.keyboard('{Enter}');
        expect(document.activeElement?.closest('li')).toBe(rows()[shown]);
      }
      expect(screen.queryByText(/^Show more/)).toBeNull();
      await act(async () => removal.resolve());
    });

    it('loads every row and scrolls to the last one when End is pressed', async () => {
      const { user, rows } = await openLongInbox();
      const feed = rows()[0]!.closest('.opt-feed')!;
      vi.spyOn(feed, 'scrollHeight', 'get').mockReturnValue(5000);
      act(() => within(rows()[0]!).getByRole('checkbox').focus());
      await user.keyboard('{End}');
      await waitFor(() => expect(rows()).toHaveLength(TOTAL));
      expect(feed.scrollTop).toBe(5000);
    });

    it('reaches every row from the keyboard when the observer never reports', async () => {
      const { user, rows } = await openLongInbox();
      act(() => screen.getByText(/^Show more/).focus());
      await user.keyboard('{Enter}');
      expect(document.activeElement?.closest('li')).toBe(rows()[ROW_CHUNK]);
      act(() => screen.getByText(/^Show more/).focus());
      await user.keyboard('{Enter}');
      expect(rows()).toHaveLength(TOTAL);
      expect(screen.queryByText(/^Show more/)).toBeNull();
    });
  });
  it('brings removed entries back with Undo', async () => {
    seedWatchWithProblemAndEntry();
    const user = withUndoClock();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await user.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(screen.queryByRole('checkbox', { name: 'Select inbox item' })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await screen.findByRole('checkbox', { name: 'Select inbox item' });
    expect(removeCommands()).toHaveLength(1);
    const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
    expect(store.watches[0]?.discoveries[0]?.collect).not.toHaveProperty('removedAt');
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
    expect(screen.getByRole('checkbox', { name: 'Select inbox item' })).toBeDefined();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('offers no Undo for an entry already removed elsewhere', async () => {
    seedWatchWithProblemAndEntry();
    const user = withUndoClock();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await screen.findByRole('checkbox', { name: 'Select inbox item' });
    const seeded = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
    const [watch] = seeded.watches;
    const [discovery] = watch!.discoveries;
    harness.local.write('watch-store', {
      ...seeded,
      watches: [{ ...watch, discoveries: [{ ...discovery, collect: { at: 1, removedAt: 2 } }] }],
    });
    await user.click(screen.getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull());
    const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
    expect(store.watches[0]?.discoveries[0]?.collect).toEqual({ at: 1, removedAt: 2 });
  });

  it('shows a failure and keeps the entry when removal cannot save', async () => {
    seedWatchWithProblemAndEntry();
    const user = withUndoClock();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await user.click(await screen.findByRole('button', { name: 'Select all' }));
    harness.local.set.mockRejectedValue(new Error('Storage write refused'));
    await user.click(within(bar()).getByRole('button', { name: 'Remove' }));
    await screen.findByText('The browser refused to save Watch data');
    expect(screen.getByRole('checkbox', { name: 'Select inbox item' })).toBeDefined();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('keeps the selection across Watches and downloads it as Original from the bar', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: CHECK_ID,
        ref: { _tag: 'Post', mediaId: '200', shortcode: 'C200', mediaType: 'image', takenAt: 2 },
        discoveredAt: Date.now(),
        collect: { at: Date.now() },
      },
    ]);
    instagram.state.media.C200 = restMedia({ id: '200', video: false, takenAt: 2 });
    addCreatorsWatch();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await findSidebarButton(/@instagram/));
    const photo = (await screen.findByRole('link', { name: 'Photo' })).closest('.opt-line');
    if (!(photo instanceof HTMLElement)) throw new Error('Missing Photo entry');
    await user.click(within(photo).getByRole('checkbox', { name: 'Select inbox item' }));
    expect(screen.getByText('Watch for')).toBeDefined();
    await user.click(await findSidebarButton(/@creators/));
    await user.click((await screen.findAllByRole('checkbox', { name: 'Select inbox item' }))[0]!);
    await user.click(await findSidebarButton(INBOX_TAB));
    expect(bar().textContent).toMatch(/^2 selected · 2 files across 2 Watches/);

    await user.click(within(bar()).getByRole('button', { name: 'Download 2' }));
    await waitFor(() => expect(harness.downloads.length).toBeGreaterThan(0));
    expect(screen.queryByRole('toolbar', { name: BAR })).toBeNull();
    expect(commandsOf('WatchInboxExport')).toMatchObject([
      { command: { entryIds: expect.arrayContaining(['2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a']) } },
    ]);
  });

  it('shows saved failed-export recovery on its row without selecting it', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: CHECK_ID,
        ref: { _tag: 'Post', mediaId: '200', shortcode: 'C200', mediaType: 'image', takenAt: 2 },
        discoveredAt: Date.now() - 120_000,
        collect: { at: Date.now() - 120_000 },
        manualExport: {
          id: '4e0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
          children: [
            {
              operationId: '5e0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
              requested: { mode: { _tag: 'DirectExport' } },
              state: 'failed',
              code: 'BROWSER_DOWNLOAD_NETWORK_FAILED',
            },
          ],
        },
      },
    ]);
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    expect(await screen.findByRole('button', { name: 'Retry' })).toBeDefined();
    expect(screen.getByText('Pick a Watch on the left to change it.')).toBeDefined();
  });

  it('opens on Needs you while a check problem needs attention, and lists collected entries', async () => {
    seedWatchWithProblemAndEntry();
    const user = userEvent.setup();
    render(<Watches />);

    expect(await screen.findByRole('heading', { name: 'Needs you' })).toBeDefined();
    expect(screen.getByText(/Instagram's format has changed/)).toBeDefined();
    await user.click(screen.getByRole('button', { name: INBOX_TAB }));
    expect((await screen.findByRole('link', { name: 'Video' })).parentElement?.textContent).toBe(
      `@${TARGET.username} · Video`
    );
    expect(screen.getByText(/leaves the inbox in 30 days/)).toBeDefined();
    expect(screen.getByText('Expired')).toBeDefined();
  });

  /** Adds a Watch of `creators`, Instagram's other account, that collected one Post video. */
  function addCreatorsWatch() {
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

  it('filters All inbox by account and media type, clearing the selection, and shows each account with its Avatar', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '3d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: CHECK_ID,
        ref: {
          _tag: 'Sidecar',
          mediaId: '300',
          shortcode: 'C300',
          takenAt: 2,
          children: [{ mediaId: '301', mediaType: 'image' }],
        },
        discoveredAt: Date.now() - 180_000,
        collect: { at: Date.now() - 180_000 },
      },
    ]);
    addCreatorsWatch();
    const user = userEvent.setup();
    const { container } = render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await screen.findAllByRole('checkbox', { name: 'Select inbox item' });
    const chips = (group: string) =>
      within(screen.getByRole('group', { name: group })).getAllByRole('button');
    const rows = () =>
      [...container.querySelectorAll('.opt-feed .opt-entry-head')].map(row => row.textContent);

    expect(chips('Account').map(chip => chip.textContent)).toEqual([
      'All accounts',
      '@creators',
      '@instagram',
    ]);
    expect(rows()).toEqual([
      'C@creators · Video',
      'I@instagram · Video',
      'I@instagram · Carousel of 1',
    ]);
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    await user.click(screen.getByRole('button', { name: 'Videos' }));
    expect(rows()).toEqual(['C@creators · Video']);
    expect(screen.queryByRole('toolbar', { name: BAR })).toBeNull();
    await user.click(screen.getByRole('checkbox', { name: 'Select inbox item' }));
    await user.click(screen.getByRole('button', { name: 'Videos' }));
    expect(screen.getByRole('toolbar', { name: BAR }).textContent).toMatch(/^1 selected/);
    await user.click(screen.getByRole('button', { name: 'Stories' }));
    expect(screen.queryByRole('toolbar', { name: BAR })).toBeNull();
    expect(rows()).toEqual(['I@instagram · Video']);
    await user.click(screen.getByRole('button', { name: '@creators' }));
    expect(screen.getByText('Nothing matches these filters.')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Everything' }));
    expect(rows()).toEqual(['C@creators · Video']);
    expect(screen.getByRole('button', { name: '@creators' }).getAttribute('aria-pressed')).toBe(
      'true'
    );
  });

  it('searches the Watch list by username', async () => {
    seedWatchWithProblemAndEntry();
    addCreatorsWatch();
    const user = userEvent.setup();
    render(<Watches />);
    const search = await screen.findByRole('searchbox', { name: 'Search Watches' });
    const watchRows = () =>
      screen.queryAllByRole('button', { name: /^@/ }).map(row => row.textContent);
    await screen.findByRole('button', { name: /^@creators/ });

    await user.type(search, '@CRE');
    expect(watchRows()).toEqual([expect.stringMatching(/^C@creators/)]);
    expect(screen.getByText('Watches (1)')).toBeDefined();
    await user.clear(search);
    await user.type(search, 'nobody');
    expect(screen.getByText('No Watch matches')).toBeDefined();
    expect(watchRows()).toEqual([]);
  });

  it('links inbox entries to their Instagram page in a new tab', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '1d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: CHECK_ID,
        ref: {
          _tag: 'Story',
          mediaId: '32_2002',
          mediaType: 'image',
          takenAt: 2,
          expiresAt: 4_000_000_000,
        },
        discoveredAt: Date.now() - 90_000,
        collect: { at: Date.now() - 90_000 },
      },
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: CHECK_ID,
        ref: { _tag: 'Instant', mediaId: '41_2002', mediaType: 'image', takenAt: 2 },
        discoveredAt: Date.now() - 120_000,
        collect: { at: Date.now() - 120_000 },
      },
      {
        id: '3d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: CHECK_ID,
        ref: {
          _tag: 'Sidecar',
          mediaId: '300',
          shortcode: 'C300',
          takenAt: 2,
          children: [{ mediaId: '301', mediaType: 'image' }],
        },
        discoveredAt: Date.now() - 180_000,
        collect: { at: Date.now() - 180_000 },
      },
    ]);
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await findSidebarButton(/@instagram/));
    const links = () =>
      screen
        .getAllByRole('link')
        .filter(link => link.classList.contains('opt-entry-link'))
        .map(link => [link.textContent, link.getAttribute('href'), link.getAttribute('target')]);

    await screen.findByRole('link', { name: 'Video' });
    expect(links()).toEqual([
      ['Video', 'https://www.instagram.com/instagram/', '_blank'],
      ['Photo', 'https://www.instagram.com/stories/instagram/32/', '_blank'],
      ['Photo', 'https://www.instagram.com/instagram/', '_blank'],
      ['Carousel of 1', 'https://www.instagram.com/p/C300/', '_blank'],
    ]);
  });

  it('shows an incomplete Posts check without update copy and previews the rule it broke', async () => {
    seedWatchWithProblemAndEntry();
    const store = harness.local.read('watch-store') as { watches: [object] };
    const now = Date.now();
    harness.local.write('watch-store', {
      ...store,
      watches: [
        {
          ...store.watches[0],
          kinds: ['posts'],
          tracking: {
            posts: {
              baselineCutoff: 1,
              lastCheckAt: now,
              problem: { code: 'WATCH_CHECK_INCOMPLETE', reason: 'not-json', at: now },
            },
          },
        },
      ],
    });
    harness.browser.runtime.getManifest.mockReturnValue({ version: '3.2.0' });
    const user = userEvent.setup();
    render(<Watches />);

    await user.click(await findSidebarButton(/@instagram/));
    await user.click(await screen.findByRole('button', { name: 'Preview diagnostics' }));

    expect(screen.getByText(/"reason": "not-json"/)).toBeDefined();
    expect(screen.queryByText(/Instagram's format has changed/)).toBeNull();
  });

  it('shows Story expiry in both inbox views and fetched preview cards', async () => {
    const expiresAt = Math.floor(Date.now() / 1000) + 3 * 3600 + 30;
    seedWatchWithProblemAndEntry([], expiresAt);
    instagram.state.stories[TARGET.id] = storyResponse(TARGET.id, [
      { id: '31', takenAt: 2, expiresAt },
    ]);
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    expect(await screen.findByText('Expires in 3h')).toBeDefined();
    await user.click(await findSidebarButton(/@instagram/));
    expect(await screen.findByText('Expires in 3h')).toBeDefined();
    await user.click(screen.getByRole('checkbox', { name: 'Select inbox item' }));
    await user.click(screen.getByRole('button', { name: 'Edit before download' }));
    await waitFor(() => expect(document.querySelectorAll('time.item-expiry')).toHaveLength(2));
    const deadline = new Date(expiresAt * 1000).toISOString();
    for (const label of document.querySelectorAll('time.item-expiry')) {
      expect(label.getAttribute('datetime')).toBe(deadline);
      expect(label.textContent).toBe('Expires in 3h');
    }
    expect(harness.downloads).toEqual([]);
  });

  it.each([false, true])(
    'keeps an expired Story reason visible when availability writes fail: %s',
    async failWrite => {
      seedWatchWithProblemAndEntry([
        {
          id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
          checkId: '1c9f4e6d-3b5a-4f7c-8d2e-8a9b0c1d2e3f',
          ref: { _tag: 'Instant', mediaId: '41_2002', mediaType: 'image', takenAt: 2 },
          discoveredAt: Date.now() - 120_000,
          unavailable: 'WATCH_INSTANT_NOT_IN_FEED',
          collect: { at: Date.now() - 120_000 },
        },
        {
          id: '3d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
          checkId: CHECK_ID,
          ref: { _tag: 'Post', mediaId: '200', shortcode: 'C200', mediaType: 'image', takenAt: 2 },
          discoveredAt: Date.now() - 180_000,
          collect: { at: Date.now() - 180_000 },
        },
      ]);
      const user = userEvent.setup();
      render(<Watches />);
      await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
      const [story, instant] = await screen.findAllByRole('checkbox', {
        name: 'Select inbox item',
      });

      expect(instant).toHaveProperty('disabled', false);
      await user.click(story!);
      if (failWrite) {
        const write = harness.local.set.getMockImplementation()!;
        harness.local.set.mockImplementation(async items => {
          if ('watch-store' in items) throw new Error('Storage write refused');
          await write(items);
        });
      }
      await user.click(screen.getByRole('button', { name: 'Edit before download' }));

      await screen.findAllByText(/Story expired/);
      if (failWrite) await screen.findAllByText('The browser refused to save Watch data');
      await user.click(screen.getAllByRole('checkbox', { name: 'Select inbox item' })[2]!);
      expect(screen.getAllByText(/Story expired/).length).toBeGreaterThan(0);
      if (failWrite)
        expect(
          screen.getAllByText('The browser refused to save Watch data').length
        ).toBeGreaterThan(0);
      expect(harness.downloads).toEqual([]);
    }
  );

  it('uses the export inspector and retries its frozen Frame settings after the controls change', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: '1c9f4e6d-3b5a-4f7c-8d2e-8a9b0c1d2e3f',
        ref: { _tag: 'Post', mediaId: '200', shortcode: 'C200', mediaType: 'video', takenAt: 2 },
        discoveredAt: Date.now() - 120_000,
        collect: { at: Date.now() - 120_000 },
      },
    ]);
    instagram.state.media.C200 = restMedia({ id: '200', video: true, takenAt: 2 });
    const { decodeFrame } = await processingBrowser(harness, instagram);
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    const [, video] = await screen.findAllByRole('checkbox', { name: 'Select inbox item' });
    await user.click(video!);
    await user.click(screen.getByRole('button', { name: 'Edit before download' }));
    const frame = await screen.findByRole('checkbox', { name: 'Frame' });
    expect(document.querySelector('.media-item video')).not.toBeNull();
    expect(harness.downloads).toHaveLength(0);
    expect(harness.browser.tabs.create).not.toHaveBeenCalled();
    await user.click(frame);
    const timestamp = screen.getByRole('slider');
    fireEvent.change(timestamp, { target: { value: '8' } });
    harness.failDownloads(new Error('network failure'));
    await user.click(screen.getByRole('button', { name: 'Download selected (1)' }));
    await screen.findByRole('button', { name: 'Retry' });
    await user.click(screen.getAllByRole('checkbox', { name: 'Select inbox item' })[1]!);
    await user.click(screen.getByRole('button', { name: 'Edit before download' }));
    const reopenedFrame = await screen.findByRole<HTMLInputElement>('checkbox', { name: 'Frame' });
    await user.click(reopenedFrame);
    const reopenedTimestamp = screen.getByRole<HTMLInputElement>('slider');
    fireEvent.change(reopenedTimestamp, { target: { value: '3' } });
    expect(reopenedFrame.checked).toBe(true);
    expect(reopenedTimestamp.value).toBe('3');
    harness.failDownloads(undefined);
    decodeFrame.mockClear();
    await user.click(screen.getByRole('button', { name: 'Retry' }));
    await waitFor(() => expect(harness.downloads).toHaveLength(1));
    const history = await harness.send<MessageResponse<'GET_DOWNLOAD_HISTORY'>>({
      type: 'GET_DOWNLOAD_HISTORY',
    });
    expect(history.entries).toMatchObject([{ exportMode: 'frame', frameTimestampSeconds: 8 }]);
    expect(decodeFrame.mock.calls.map(([second]) => second)).toEqual([8]);
    expect(harness.browser.tabs.create).not.toHaveBeenCalled();
  });

  it('offers Avatars rotate and crop with Original only, and exports both', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: '1c9f4e6d-3b5a-4f7c-8d2e-8a9b0c1d2e3f',
        ref: { _tag: 'Avatar', pictureId: 'PIC_A' },
        discoveredAt: Date.now() - 120_000,
        collect: { at: Date.now() - 120_000 },
      },
    ]);
    await processingBrowser(harness, instagram);
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    const [, avatar] = await screen.findAllByRole('checkbox', { name: 'Select inbox item' });
    await user.click(avatar!);
    await user.click(screen.getByRole('button', { name: 'Edit before download' }));
    await screen.findByAltText('Preview');
    expect(screen.queryByRole('checkbox', { name: 'Frame' })).toBeNull();
    expect(screen.queryByRole('checkbox', { name: 'Remove audio' })).toBeNull();
    expect(document.querySelector('.inbox-media time.item-expiry')).toBeNull();
    await user.click(screen.getByRole('button', { name: /Rotate item 01/ }));
    await user.click(screen.getByRole('button', { name: 'Crop item 01' }));
    await user.click(screen.getByRole('button', { name: '1:1' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(screen.getByRole('button', { name: 'Download selected (1)' }));
    await waitFor(() => expect(harness.downloads).toHaveLength(1));
    const history = await harness.send<MessageResponse<'GET_DOWNLOAD_HISTORY'>>({
      type: 'GET_DOWNLOAD_HISTORY',
    });
    expect(history.entries).toMatchObject([
      { exportMode: 'direct', rotation: 90, crop: expect.any(Object) },
    ]);
  });

  it('asks before a cropped video re-encodes and records the crop', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: '1c9f4e6d-3b5a-4f7c-8d2e-8a9b0c1d2e3f',
        ref: { _tag: 'Post', mediaId: '200', shortcode: 'C200', mediaType: 'video', takenAt: 2 },
        discoveredAt: Date.now() - 120_000,
        collect: { at: Date.now() - 120_000 },
      },
    ]);
    instagram.state.media.C200 = restMedia({ id: '200', video: true, takenAt: 2 });
    await processingBrowser(harness, instagram);
    silentBrowser();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    const [, video] = await screen.findAllByRole('checkbox', { name: 'Select inbox item' });
    await user.click(video!);
    await user.click(screen.getByRole('button', { name: 'Edit before download' }));
    await user.click(await screen.findByRole('button', { name: 'Crop item 01' }));
    await user.click(screen.getByRole('button', { name: '1:1' }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await user.click(screen.getByRole('button', { name: 'Download selected (1)' }));
    const consent = screen.getByRole('alertdialog');
    expect(consent.textContent).toContain('Cropping a video re-encodes it.');
    await user.click(within(consent).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(harness.downloads).toHaveLength(0);

    await user.click(screen.getByRole('button', { name: 'Download selected (1)' }));
    await user.click(screen.getByRole('button', { name: 'Re-encode cropped videos' }));
    await waitFor(() => expect(harness.downloads).toHaveLength(1));
    const history = await harness.send<MessageResponse<'GET_DOWNLOAD_HISTORY'>>({
      type: 'GET_DOWNLOAD_HISTORY',
    });
    expect(history.entries).toMatchObject([
      { crop: expect.any(Object), requestedExport: { crop: expect.any(Object) } },
    ]);
  });

  it('previews Sidecar children and exports only the selected recorded child', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: CHECK_ID,
        ref: {
          _tag: 'Sidecar',
          mediaId: '600',
          shortcode: 'C600',
          takenAt: 2,
          children: [
            { mediaId: '601', mediaType: 'image' },
            { mediaId: '602', mediaType: 'video' },
          ],
        },
        discoveredAt: Date.now(),
        collect: { at: Date.now() },
      },
    ]);
    instagram.state.media.C600 = restMedia({ id: '600', takenAt: 2, children: ['601', '602'] });
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    const row = (await screen.findByRole('link', { name: /Carousel/ })).closest('.opt-line');
    if (!(row instanceof HTMLElement)) throw new Error('Missing Sidecar entry');
    await user.click(within(row).getByRole('checkbox', { name: 'Select inbox item' }));
    await user.click(screen.getByRole('button', { name: 'Edit before download' }));
    await screen.findByAltText('Preview');
    expect(document.querySelectorAll('.media-item')).toHaveLength(2);
    expect(harness.downloads).toHaveLength(0);
    const second = document.querySelectorAll('.media-item')[1];
    if (!(second instanceof HTMLElement)) throw new Error('Missing second media card');
    await user.click(within(second).getByRole('checkbox', { name: 'Select item 02' }));
    await user.click(screen.getByRole('button', { name: 'Download selected (1)' }));
    await waitFor(() => expect(harness.downloads).toHaveLength(1));
    const history = await harness.send<MessageResponse<'GET_DOWNLOAD_HISTORY'>>({
      type: 'GET_DOWNLOAD_HISTORY',
    });
    expect(history.entries).toMatchObject([{ mediaId: '601', itemIndex: 0 }]);
    expect(harness.browser.tabs.create).not.toHaveBeenCalled();
  });

  it('shows a Carousel row thumbnail and downloads the whole entry from its row', async () => {
    const entryId = '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a';
    seedWatchWithProblemAndEntry([
      {
        id: entryId,
        checkId: CHECK_ID,
        ref: {
          _tag: 'Sidecar',
          mediaId: '600',
          shortcode: 'C600',
          takenAt: 2,
          children: [
            { mediaId: '601', mediaType: 'image' },
            { mediaId: '602', mediaType: 'video' },
          ],
        },
        discoveredAt: Date.now(),
        collect: { at: Date.now() },
      },
    ]);
    instagram.state.media.C600 = restMedia({ id: '600', takenAt: 2, children: ['601', '602'] });
    stubRowsInView();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    const row = (await screen.findByRole('link', { name: /Carousel/ })).closest('.opt-line');
    if (!(row instanceof HTMLElement)) throw new Error('Missing Sidecar entry');
    await waitFor(() => expect(row.querySelector('.opt-thumb img')).not.toBeNull());
    expect(row.querySelector('.opt-thumb-count')?.textContent).toBe('2');

    await user.click(within(row).getByRole('button', { name: 'Download' }));
    await within(row).findByText(/2 downloads started/);
    expect(harness.downloads).toHaveLength(2);
    expect(harness.browser.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'WATCH_COMMAND',
      command: { _tag: 'WatchInboxExport', entryIds: [entryId] },
      login: 'main',
    });
    expect(screen.getByText('Pick a Watch on the left to change it.')).toBeDefined();
  });

  it('reuses a thumbnail kept in session storage when the page opens again', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: CHECK_ID,
        ref: { _tag: 'Post', mediaId: '200', shortcode: 'C200', mediaType: 'image', takenAt: 2 },
        discoveredAt: Date.now(),
        collect: { at: Date.now() },
      },
    ]);
    instagram.state.media.C200 = restMedia({ id: '200', video: false, takenAt: 2 });
    stubRowsInView();
    const previews = () =>
      vi
        .mocked(harness.browser.runtime.sendMessage)
        .mock.calls.filter(
          ([message]) => (message as { type: string }).type === 'WATCH_INBOX_PREVIEW'
        ).length;
    const thumbnail = async () => {
      const user = userEvent.setup();
      const page = render(<Watches />);
      await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
      const row = (await screen.findByRole('link', { name: 'Photo' })).closest('.opt-line');
      await waitFor(() => expect(row?.querySelector('.opt-thumb img')).not.toBeNull());
      const src = row?.querySelector('.opt-thumb img')?.getAttribute('src');
      page.unmount();
      return src;
    };

    const first = await thumbnail();
    const requests = previews();
    expect(await thumbnail()).toBe(first);
    expect(previews()).toBe(requests);
    expect(JSON.stringify(harness.local.read('watch-store'))).not.toContain(first);
  });

  it('offers confirmation for uncertain files and dismissal for final download failures', async () => {
    const now = Date.now();
    seedWatchWithProblemAndEntry([
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: '1c9f4e6d-3b5a-4f7c-8d2e-8a9b0c1d2e3f',
        ref: {
          _tag: 'Sidecar',
          mediaId: '80',
          shortcode: 'C80',
          takenAt: 2,
          children: [
            { mediaId: '81', mediaType: 'image' },
            { mediaId: '82', mediaType: 'video' },
          ],
        },
        discoveredAt: now,
        download: {
          children: [
            { status: 'uncertain', at: now },
            { status: 'failed', code: 'WATCH_MEDIA_UNAVAILABLE', at: now },
          ],
          dismissed: false,
        },
        missingChildren: ['82'],
      },
    ]);
    const user = userEvent.setup();
    render(<Watches />);
    await screen.findByRole('button', { name: 'I have the file' });
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull();
    expect(harness.badge).toBe('3');
    await user.click(screen.getByRole('button', { name: 'I have the file' }));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'I have the file' })).toBeNull()
    );
    expect(harness.badge).toBe('2');
    await user.click(screen.getByRole('button', { name: 'Dismiss' }));
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull());
    expect(harness.badge).toBe('1');
    expect(harness.downloads).toEqual([]);
    expect(harness.local.read('download-history')).toBeUndefined();
  });

  it('adds a Watch only after the settled disclosure is acknowledged', async () => {
    const user = userEvent.setup();
    render(<Watches />);
    await addWatch(user);

    const add = screen.getByRole('button', { name: 'Add Watch' });
    expect(add).toHaveProperty('disabled', true);
    await user.click(screen.getByText(UNATTENDED_DISCLOSURE));
    await user.click(add);

    await screen.findAllByText(/First check pending/);
    expect(screen.getByText('Pause checks')).toBeDefined();
    expect(harness.local.read('watch-store')).toMatchObject({
      watches: [{ targetId: TARGET.id, kinds: ['posts', 'stories'] }],
    });
  });

  it('previews a Watches file, then imports only the accounts not yet watched', async () => {
    seedWatchWithProblemAndEntry();
    const watch = { enabled: true, kinds: ['posts'], actions: ['collect'] };
    const file = new File(
      [
        JSON.stringify({
          format: 'gramgrab-watches',
          version: 1,
          watches: [
            { ...watch, accountId: TARGET.id, username: TARGET.username },
            { ...watch, accountId: '4004', username: 'instagram', enabled: false },
          ],
        }),
      ],
      'watches.json',
      { type: 'application/json' }
    );
    instagram.state.profile = { data: { user: { id: '4004', pk: '4004', username: 'instagram' } } };
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByText('Export or import Watches'));
    await user.upload(screen.getByLabelText('Watches file'), file);

    expect(await screen.findByText('Will be added (1)')).toBeDefined();
    expect(screen.getByText(/^Account ID 4004 /)).toBeDefined();
    expect(screen.getByText('Already watched, skipped (1)')).toBeDefined();
    expect(screen.getByText(/Paused$/)).toBeDefined();
    const add = screen.getByRole('button', { name: 'Import 1 Watch' });
    expect(add).toHaveProperty('disabled', true);
    expect(harness.local.read('watch-store')).toMatchObject({ watches: [{}] });

    await user.click(screen.getByText(UNATTENDED_DISCLOSURE));
    await user.click(add);

    expect(await screen.findByText('Added 1 Watch.')).toBeDefined();
    expect(harness.local.read('watch-store')).toMatchObject({
      watches: [
        { targetId: TARGET.id, kinds: ['stories'] },
        { targetId: '4004', enabled: false },
      ],
    });
  });

  it('names an account Instagram did not confirm by the username in the file', async () => {
    const file = new File(
      [
        JSON.stringify({
          format: 'gramgrab-watches',
          version: 1,
          watches: [
            {
              accountId: '4004',
              username: 'instagram',
              enabled: false,
              kinds: ['posts'],
              actions: ['collect'],
            },
          ],
        }),
      ],
      'watches.json',
      { type: 'application/json' }
    );
    instagram.state.profile = { data: { user: null } };
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByText('Export or import Watches'));
    await user.upload(screen.getByLabelText('Watches file'), file);
    await user.click(await screen.findByText(UNATTENDED_DISCLOSURE));
    await user.click(screen.getByRole('button', { name: 'Import 1 Watch' }));

    expect(
      await screen.findByText(
        'Instagram did not confirm 1 account, so no Watch was added for it: @instagram.'
      )
    ).toBeDefined();
  });

  it('refuses a file that is not a Watches file of a version it knows', async () => {
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByText('Export or import Watches'));
    await user.upload(
      screen.getByLabelText('Watches file'),
      new File([JSON.stringify({ format: 'gramgrab-watches', version: 2, watches: [] })], 'w.json')
    );

    expect(await screen.findByText(/not a Watches file this version/)).toBeDefined();
    expect(screen.queryByRole('button', { name: /^Import/ })).toBeNull();
  });

  it('opens the existing Watch instead of adding a duplicate', async () => {
    const user = userEvent.setup();
    render(<Watches />);
    await addWatch(user);
    await user.click(screen.getByText(UNATTENDED_DISCLOSURE));
    await user.click(screen.getByRole('button', { name: 'Add Watch' }));
    await screen.findByText('Pause checks');

    await addWatch(user);
    await user.click(await screen.findByText('Open its Watch'));

    expect(await screen.findByText('Pause checks')).toBeDefined();
    expect(harness.local.read('watch-store')).toMatchObject({ watches: [{}] });
  });

  it('shows cached Avatars beside the login and the Watch, and an initial before one exists', async () => {
    stubAvatarScaling();
    seedWatchWithProblemAndEntry();
    const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
    harness.local.write('watch-store', {
      ...store,
      watches: [
        {
          ...store.watches[0],
          avatarImage: { pictureId: 'PIC_A', jpeg: '/9j/2Q==', checkedAt: 1 },
        },
      ],
    });
    const user = userEvent.setup();
    const { container } = render(<Watches />);
    await user.click(await screen.findByRole('button', { name: /@\s*instagram/ }));

    const pictures = () => [...container.querySelectorAll('img.opt-avatar')];
    await waitFor(() => expect(pictures()).toHaveLength(2));
    expect(pictures().map(picture => picture.getAttribute('src'))).toEqual([
      STUB_AVATAR,
      STUB_AVATAR,
    ]);
    expect(container.querySelector('.opt-logins-menu summary .opt-avatar')?.textContent).toBe('I');
    expect(screen.queryByText(WATCH_AVATAR_NOTE)).toBeNull();
    fireEvent.error(pictures()[0]!);
    expect(container.querySelector('.opt-item .opt-avatar')?.textContent).toBe('I');
    expect(container.querySelector('.opt-item .opt-avatar')?.getAttribute('title')).toBe(
      WATCH_AVATAR_NOTE
    );
    expect(container.querySelector('.opt-item .opt-avatar')?.getAttribute('aria-label')).toBe(
      WATCH_AVATAR_NOTE
    );
    expect(pictures()).toHaveLength(1);
  });

  it('explains missing pictures after the cache read and clears the note when a picture arrives', async () => {
    seedWatchWithProblemAndEntry();
    const send = harness.browser.runtime.sendMessage.getMockImplementation()!;
    const reads: ((value: WatchAvatarsResponse) => void)[] = [];
    harness.browser.runtime.sendMessage.mockImplementation(message => {
      if (
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'WATCH_AVATARS'
      )
        return new Promise<WatchAvatarsResponse>(resolve => reads.push(resolve));
      return send(message);
    });
    const { container } = render(<Watches />);
    await screen.findByRole('button', { name: /@\s*instagram/ });
    await waitFor(() => expect(reads.length).toBeGreaterThan(0));
    expect(screen.queryByText(WATCH_AVATAR_NOTE)).toBeNull();

    await act(async () => {
      reads.forEach(resolve => resolve({ watches: {} }));
    });
    expect(await screen.findByText(WATCH_AVATAR_NOTE)).toBeDefined();
    expect(container.querySelector('.opt-item .opt-avatar')?.getAttribute('title')).toBe(
      WATCH_AVATAR_NOTE
    );

    harness.browser.runtime.sendMessage.mockImplementation(send);
    const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
    await act(async () => {
      await harness.local.set({
        'watch-store': {
          ...store,
          watches: store.watches.map(watch => ({
            ...watch,
            avatarImage: { pictureId: 'PIC_A', jpeg: '/9j/2Q==', checkedAt: Date.now() },
          })),
        },
      });
    });
    await waitFor(() => expect(screen.queryByText(WATCH_AVATAR_NOTE)).toBeNull());
    expect(container.querySelector('.opt-item img.opt-avatar')?.getAttribute('src')).toBe(
      STUB_AVATAR
    );
  });

  it('shows only sign-in guidance and the stored count without a verified login', async () => {
    harness.local.write('watch-store', { version: 2, watches: [] });
    instagram.state.viewer = null;
    render(<Watches />);

    expect(await screen.findByText('Sign in to Instagram')).toBeDefined();
    expect(screen.getByText('0 Watches stored in this browser.')).toBeDefined();
    expect(screen.queryByRole('button', { name: '+ Add' })).toBeNull();
  });

  it('keeps the displayed login image during cached reads after the worker restarts', async () => {
    stubAvatarScaling();
    seedWatchWithProblemAndEntry();
    instagram.state.viewer = { ...VIEWER, profile_pic_url: 'https://sanitized.invalid/viewer' };
    const { container } = render(<Watches />);
    const login = () => container.querySelector('.opt-logins-menu summary img.opt-avatar');
    await waitFor(() => expect(login()?.getAttribute('src')).toBe(STUB_AVATAR));
    await harness.loadWorker();
    const verified = instagram.state.homePageReads;
    harness.browser.runtime.sendMessage.mockClear();
    await act(async () => {
      await harness.local.set({ 'watch-store': harness.local.read('watch-store') });
    });
    await waitFor(() =>
      expect(harness.browser.runtime.sendMessage).toHaveBeenCalledWith({
        type: 'WATCH_AVATARS',
        viewerId: VIEWER.id,
      })
    );
    await act(async () => {
      await Promise.all(
        harness.browser.runtime.sendMessage.mock.results.map(result => result.value)
      );
    });
    expect(login()?.getAttribute('src')).toBe(STUB_AVATAR);
    expect(instagram.state.homePageReads).toBe(verified);
  });

  it('shows the check the worker holds back across navigation, then the outcome it recorded', async () => {
    seedWatchWithProblemAndEntry();
    const schedule = { nextRoundAt: Date.now() + 60 * 60_000, remaining: [], earlyRetries: [] };
    const resumeAt = Date.now() + 10 * 60_000;
    harness.local.write('watch-scheduler', {
      version: 1,
      logins: {
        [VIEWER.id]: {
          ...schedule,
          manual: [
            {
              watchId: WATCH_ID,
              checkId: CHECK_ID,
              remainingKinds: ['stories'],
              outcomes: [],
              deferredUntil: resumeAt,
              deferredReason: 'paced',
            },
          ],
        },
      },
    });
    const user = userEvent.setup();
    render(<Watches />);
    const openWatch = async () =>
      user.click(await findSidebarButton(new RegExp(`^@${TARGET.username}`)));
    await openWatch();

    expect(await screen.findByRole('button', { name: 'Waiting…' })).toHaveProperty(
      'disabled',
      true
    );
    expect(
      screen.getByText(
        `Still to check: Stories. Watch requests are spaced out. This check can run at ${new Date(resumeAt).toLocaleTimeString()}.`
      )
    ).toBeDefined();
    await user.click(screen.getByRole('button', { name: INBOX_TAB }));
    await openWatch();
    expect(await screen.findByRole('button', { name: 'Waiting…' })).toBeDefined();

    await harness.local.set({
      'watch-scheduler': {
        version: 1,
        logins: {
          [VIEWER.id]: {
            ...schedule,
            manual: [],
            lastManual: [
              {
                watchId: WATCH_ID,
                finishedAt: Date.now(),
                outcomes: [
                  { _tag: 'KindCheckSucceeded', kind: 'stories', newCount: 2, catchUp: false },
                ],
              },
            ],
          },
        },
      },
    });
    expect(await screen.findByRole('button', { name: 'Check now' })).toBeDefined();
    expect(screen.getByText('Last check just now: Stories: 2 new.')).toBeDefined();
  });

  it('follows an unattended round while open without asking Instagram again', async () => {
    const now = Date.now();
    const watch = {
      id: WATCH_ID,
      viewerId: VIEWER.id,
      targetId: TARGET.id,
      username: TARGET.username,
      createdAt: now - 60_000,
      enabled: true,
      kinds: ['stories'],
      actions: ['collect'],
      tracking: {},
      discoveries: [],
    };
    const schedule = (nextRoundAt: number, remaining: readonly string[]) => ({
      version: 1,
      logins: { [VIEWER.id]: { nextRoundAt, remaining, earlyRetries: [] } },
    });
    harness.local.write('watch-store', { version: 2, watches: [watch] });
    harness.local.write('watch-scheduler', schedule(now, [WATCH_ID]));
    render(<Watches />);
    expect(await screen.findByText('First check pending')).toBeDefined();
    expect(screen.getByText(/^Checking, 1 left this round · /)).toBeDefined();
    const homePageReads = instagram.state.homePageReads;

    const nextRoundAt = now + 12 * 60 * 60_000;
    await harness.local.set({
      'watch-store': {
        version: 2,
        watches: [
          {
            ...watch,
            tracking: { stories: { baselineCutoff: 1, lastSuccessAt: now, lastCheckAt: now } },
          },
        ],
      },
    });
    await harness.local.set({ 'watch-scheduler': schedule(nextRoundAt, []) });

    const next = await screen.findByText(/^Next check in 12h · \d+% storage$/);
    expect(next.getAttribute('title')).toBe(new Date(nextRoundAt).toLocaleString());
    await waitFor(() => expect(screen.queryByText('First check pending')).toBeNull());
    expect(instagram.state.homePageReads).toBe(homePageReads);
  });

  it('rereads the lists once after a burst of Watch writes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    seedWatchWithProblemAndEntry();
    render(<Watches />);
    await screen.findByText(`@${VIEWER.username}`, {
      selector: '.opt-logins-menu summary .opt-name',
    });
    const settle = () => act(() => vi.advanceTimersByTimeAsync(STORAGE_SETTLE_MS));
    await settle();
    const avatarReads = () =>
      vi
        .mocked(harness.browser.runtime.sendMessage)
        .mock.calls.filter(([message]) => (message as { type?: string }).type === 'WATCH_AVATARS')
        .length;
    const lists = commandsOf('WatchList').length;
    const avatars = avatarReads();

    const store = harness.local.read('watch-store');
    for (let write = 0; write < 5; write++) await harness.local.set({ 'watch-store': store });
    await settle();

    expect(commandsOf('WatchList')).toHaveLength(lists + 1);
    expect(avatarReads()).toBe(avatars + 1);
  });

  it('follows another login once a background check verified it', async () => {
    seedWatchWithProblemAndEntry();
    render(<Watches />);
    expect(
      await screen.findByText(`@${VIEWER.username}`, {
        selector: '.opt-logins-menu summary .opt-name',
      })
    ).toBeDefined();
    const homePageReads = instagram.state.homePageReads;

    instagram.state.viewer = { id: '1002', username: 'instagram' };
    harness.session.write('watch-viewer', { accountId: '1002', username: 'instagram' });
    await harness.local.set({ 'watch-store': harness.local.read('watch-store') });

    expect(
      await screen.findByText('@instagram', { selector: '.opt-logins-menu summary .opt-name' })
    ).toBeDefined();
    await waitFor(() => expect(instagram.state.homePageReads).toBe(homePageReads + 1));
  });

  it('changes a Watch another login owns and moves it to the signed-in login', async () => {
    seedWatchWithProblemAndEntry();
    instagram.state.viewer = { id: '1002', username: 'instagram' };
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await findSidebarButton(/Paused · sign in as that login or move it/));
    expect(screen.getByRole('button', { name: 'Delete Watch' })).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Move to Main (@instagram)' }));

    await waitFor(() =>
      expect(screen.queryByText('Paused · sign in as that login or move it')).toBeNull()
    );
    const store = harness.local.read('watch-store') as { watches: { viewerId: string }[] };
    expect(store.watches.map(watch => watch.viewerId)).toEqual(['1002']);
    expect(screen.queryByRole('button', { name: /^Move to/ })).toBeNull();
  });

  it('follows a login switch on window return without a Watch write or due check', async () => {
    seedWatchWithProblemAndEntry();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await user.click(await screen.findByRole('checkbox', { name: 'Select inbox item' }));
    expect(screen.getByRole('button', { name: 'Edit before download' })).toHaveProperty(
      'disabled',
      false
    );
    const homePageReads = instagram.state.homePageReads;

    instagram.state.viewer = { id: '1002', username: 'instagram' };
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('focus'));

    expect(
      await screen.findByText('@instagram', { selector: '.opt-logins-menu summary .opt-name' })
    ).toBeDefined();
    expect(screen.getByText('Paused · sign in as that login or move it')).toBeDefined();
    expect(screen.queryByRole('checkbox', { name: 'Select inbox item' })).toBeNull();
    expect(screen.queryByRole('toolbar', { name: BAR })).toBeNull();
    expect(instagram.state.homePageReads).toBe(homePageReads + 1);
  });

  it('finds sign-out on return and recovers on the next return after signing in', async () => {
    seedWatchWithProblemAndEntry();
    render(<Watches />);
    await screen.findByRole('heading', { name: 'Needs you' });
    instagram.state.viewer = null;
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('focus'));

    expect(await screen.findByText('Sign in to Instagram')).toBeDefined();
    expect(screen.queryByText(`@${VIEWER.username}`)).toBeNull();
    expect(harness.badge).toBe('');
    instagram.state.viewer = VIEWER;
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('focus'));

    expect(await screen.findByRole('heading', { name: 'Needs you' })).toBeDefined();
  });

  it('drops to the sign-in gate when a CLI command finds the login gone, then follows its recovery', async () => {
    seedWatchWithProblemAndEntry();
    render(<Watches />);
    await screen.findByRole('heading', { name: 'Needs you' });
    instagram.state.viewer = null;
    expect(await harness.command(WatchList.make())).toMatchObject({ _tag: 'Rejected' });
    const homePageReads = instagram.state.homePageReads;

    expect(await screen.findByText('Sign in to Instagram')).toBeDefined();
    expect(screen.getByText('1 Watch stored in this browser.')).toBeDefined();
    expect(screen.queryByText(`@${VIEWER.username}`)).toBeNull();
    expect(instagram.state.homePageReads).toBe(homePageReads);

    instagram.state.viewer = VIEWER;
    expect(await harness.command(WatchList.make())).toMatchObject({ _tag: 'Completed' });
    expect(await screen.findByRole('heading', { name: 'Needs you' })).toBeDefined();
    expect(instagram.state.homePageReads).toBe(homePageReads + 2);
  });

  it('follows another login a CLI command verified, asking Instagram once', async () => {
    seedWatchWithProblemAndEntry();
    render(<Watches />);
    await screen.findByRole('heading', { name: 'Needs you' });
    instagram.state.viewer = { id: '1002', username: 'instagram' };
    expect(await harness.command(WatchList.make())).toMatchObject({ _tag: 'Completed' });
    const homePageReads = instagram.state.homePageReads;

    expect(await screen.findByText('Paused · sign in as that login or move it')).toBeDefined();
    expect(instagram.state.homePageReads).toBe(homePageReads + 1);
  });

  it('keeps the sign-in gate when a reply started before the CLI lost the login arrives later', async () => {
    seedWatchWithProblemAndEntry();
    render(<Watches />);
    await screen.findByRole('heading', { name: 'Needs you' });
    let release = () => {};
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    let held = false;
    harness.setFetch(async (url, init) => {
      const response = instagram.handle(url, init);
      if (!held) {
        held = true;
        await pending;
      }
      return response;
    });
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(held).toBe(true));
    instagram.state.viewer = null;
    expect(await harness.command(WatchList.make())).toMatchObject({ _tag: 'Rejected' });
    expect(await screen.findByText('Sign in to Instagram')).toBeDefined();

    await act(async () => {
      release();
      await pending;
    });
    expect(await screen.findByText('Sign in to Instagram')).toBeDefined();
    expect(screen.queryByText(`@${VIEWER.username}`)).toBeNull();
  });

  it('coalesces foreground events and waits for verification before reading changed storage', async () => {
    seedWatchWithProblemAndEntry();
    const { unmount } = render(<Watches />);
    await screen.findByRole('heading', { name: 'Needs you' });
    const homePageReads = instagram.state.homePageReads;
    let release = () => {};
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    harness.setFetch(async (url, init) => {
      const response = instagram.handle(url, init);
      if (isHomePage(url)) await pending;
      return response;
    });
    instagram.state.viewer = { id: '1002', username: 'instagram' };
    const visibility = vi.spyOn(document, 'visibilityState', 'get');
    visibility.mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('focus'));
    expect(instagram.state.homePageReads).toBe(homePageReads);
    visibility.mockReturnValue('visible');
    fireEvent(document, new Event('visibilitychange'));
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(instagram.state.homePageReads).toBe(homePageReads + 1));
    await harness.local.set({ 'watch-store': harness.local.read('watch-store') });
    release();

    expect(
      await screen.findByText('@instagram', { selector: '.opt-logins-menu summary .opt-name' })
    ).toBeDefined();
    expect(screen.getByText('Paused · sign in as that login or move it')).toBeDefined();
    expect(instagram.state.homePageReads).toBe(homePageReads + 1);
    unmount();
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('focus'));
    expect(instagram.state.homePageReads).toBe(homePageReads + 1);
  });

  it('rechecks a return during the initial query instead of accepting its earlier login', async () => {
    seedWatchWithProblemAndEntry();
    let release = () => {};
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    harness.setFetch(async (url, init) => {
      const response = instagram.handle(url, init);
      if (isHomePage(url)) await pending;
      return response;
    });
    render(<Watches />);
    await waitFor(() => expect(instagram.state.homePageReads).toBe(1));
    instagram.state.viewer = { id: '1002', username: 'instagram' };
    fireEvent(window, new Event('blur'));
    fireEvent(window, new Event('focus'));
    release();

    expect(
      await screen.findByText('@instagram', { selector: '.opt-logins-menu summary .opt-name' })
    ).toBeDefined();
    expect(screen.getByText('Paused · sign in as that login or move it')).toBeDefined();
    expect(instagram.state.homePageReads).toBe(2);
  });

  it('shows the login this browser session verified while it asks Instagram again', async () => {
    seedWatchWithProblemAndEntry();
    harness.session.write('watch-viewer', { accountId: VIEWER.id, username: VIEWER.username });
    let release = () => {};
    const pending = new Promise<void>(resolve => {
      release = resolve;
    });
    harness.setFetch(async (url, init) => {
      const response = instagram.handle(url, init);
      if (isHomePage(url)) await pending;
      return response;
    });
    instagram.state.viewer = null;
    render(<Watches />);

    expect(await screen.findByRole('heading', { name: 'Needs you' })).toBeDefined();
    await waitFor(() => expect(instagram.state.homePageReads).toBe(1));
    release();

    expect(await screen.findByText('Sign in to Instagram')).toBeDefined();
  });

  it('shows a rate-limit pause the worker starts while the page is open', async () => {
    seedWatchWithProblemAndEntry();
    render(<Watches />);
    await screen.findByRole('heading', { name: 'Needs you' });
    expect(screen.queryByText('Watches paused.')).toBeNull();
    const homePageReads = instagram.state.homePageReads;
    const attention = screen.getByRole('button', { name: /Needs you/ });
    expect(attention.textContent).toContain('1');

    const { ledgerOf } = await import('../instagram/requests.ts');
    ledgerOf('main').end({ kind: 'watch' }, Date.now(), 429);

    expect(await screen.findByText('Watches paused.')).toBeDefined();
    await waitFor(() => expect(attention.textContent).toContain('2'));
    expect(instagram.state.homePageReads).toBe(homePageReads);
  });

  it('shows the sign-in gate and clears the badge when an action finds the login gone', async () => {
    seedWatchWithProblemAndEntry();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(
      await screen.findByRole('button', { name: new RegExp(`^@${TARGET.username}`) })
    );
    expect(harness.badge).not.toBe('');
    instagram.state.viewer = null;
    await user.click(await screen.findByText('Pause checks'));

    expect(await screen.findByText('Sign in to Instagram')).toBeDefined();
    expect(harness.badge).toBe('');
  });

  it('shows a setting saving, then saved, on the row that changed', async () => {
    seedWatchWithProblemAndEntry();
    const write = harness.local.set.getMockImplementation()!;
    let release = () => {};
    const held = new Promise<void>(resolve => (release = resolve));
    harness.local.set.mockImplementation(async items => {
      if ('watch-store' in items) await held;
      return write(items);
    });
    const user = userEvent.setup();
    const { container } = render(<Watches />);
    await user.click(
      await screen.findByRole('button', { name: new RegExp(`^@${TARGET.username}`) })
    );
    const inspector = within(container.querySelector<HTMLElement>('.opt-inspector')!);
    await user.click(inspector.getByRole('checkbox', { name: /^Posts/ }));

    expect(inspector.getByRole('status').textContent).toBe('Saving');
    expect(inspector.getByRole('checkbox', { name: /^Posts/ })).toMatchObject({
      checked: true,
      disabled: true,
    });
    expect(inspector.getByRole('button', { name: 'Pause checks' })).toHaveProperty(
      'disabled',
      true
    );
    release();

    expect(await inspector.findByText('✓ Saved')).toBeDefined();
    expect(inspector.getByRole('checkbox', { name: /^Posts/ })).toMatchObject({
      checked: true,
      disabled: false,
    });
    expect(harness.local.read('watch-store')).toMatchObject({
      watches: [{ kinds: ['posts', 'stories'] }],
    });
    await waitFor(() => expect(inspector.queryByText('✓ Saved')).toBeNull(), { timeout: 3_000 });
  });

  it('shows a failed setting change under its row, not in the feed, and retries it', async () => {
    seedWatchWithProblemAndEntry();
    const user = userEvent.setup();
    const { container } = render(<Watches />);
    await user.click(
      await screen.findByRole('button', { name: new RegExp(`^@${TARGET.username}`) })
    );
    const inspector = within(container.querySelector<HTMLElement>('.opt-inspector')!);
    harness.local.failWrites = true;
    await user.click(inspector.getByRole('button', { name: 'Pause checks' }));

    const alert = await inspector.findByRole('alert');
    expect(alert.textContent).toContain('The browser refused to save Watch data');
    expect(inspector.getByRole('button', { name: 'Pause checks' })).toHaveProperty(
      'disabled',
      false
    );
    expect(container.querySelector('.opt-feed-body > p.opt-banner-error')).toBeNull();

    harness.local.failWrites = false;
    await user.click(within(alert).getByRole('button', { name: 'Try again' }));

    expect(await inspector.findByText('✓ Saved')).toBeDefined();
    expect(inspector.queryByRole('alert')).toBeNull();
    expect(inspector.getByRole('button', { name: 'Resume checks' })).toBeDefined();
    expect(harness.local.read('watch-store')).toMatchObject({ watches: [{ enabled: false }] });
  });

  it('says why and until when a rate-limit pause holds Check now back', async () => {
    seedWatchWithProblemAndEntry();
    const until = Date.now() + 30 * 60_000;
    harness.local.write('instagram-requests', {
      version: 1,
      attempts: [],
      nextWatchAt: 0,
      pause: { until, level: 0 },
    });
    await harness.loadWorker();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(
      await screen.findByRole('button', { name: new RegExp(`^@${TARGET.username}`) })
    );
    await user.click(await screen.findByRole('button', { name: 'Check now' }));

    expect(
      await screen.findByText(
        `Instagram rate limited a Watch request. Checks wait until ${new Date(until).toLocaleTimeString()}.`
      )
    ).toBeDefined();
  });

  it('says checks wait for the hourly cap while it holds, without reloading', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    seedWatchWithProblemAndEntry();
    const now = Date.now();
    harness.local.write('watch-scheduler', {
      version: 1,
      logins: {
        [VIEWER.id]: {
          nextRoundAt: now + 11 * 60 * 60_000,
          remaining: [WATCH_ID],
          earlyRetries: [],
        },
      },
    });
    render(<Watches />);
    expect(await screen.findByText(/^Checking, 1 left this round · /)).toBeDefined();

    const resumeAt = Date.now() + 10 * 60_000;
    await harness.local.set({
      'instagram-requests': {
        version: 1,
        attempts: Array.from({ length: 60 }, () => resumeAt - 60 * 60_000),
        nextWatchAt: 0,
      },
    });

    expect(await screen.findByText('Watches waiting.')).toBeDefined();
    expect(screen.getByText('in 10m').getAttribute('title')).toBe(
      new Date(resumeAt).toLocaleString()
    );
    expect(screen.getByText(/^Waiting, 1 left this round · /)).toBeDefined();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    await act(() => vi.advanceTimersByTimeAsync(4 * 60_000));
    expect(screen.getByText('in 6m')).toBeDefined();
    await act(() => vi.advanceTimersByTimeAsync(resumeAt - Date.now()));
    expect(screen.queryByText('Watches waiting.')).toBeNull();
    expect(screen.getByText(/^Checking, 1 left this round · /)).toBeDefined();
  });

  it('shows when a rate-limit pause and a full hourly cap together let checks resume', async () => {
    seedWatchWithProblemAndEntry();
    const now = Date.now();
    harness.local.write('instagram-requests', {
      version: 1,
      attempts: Array.from({ length: 60 }, () => now - 15 * 60_000),
      nextWatchAt: 0,
      pause: { until: now + 30 * 60_000, level: 0 },
    });
    await harness.loadWorker();
    render(<Watches />);

    expect(await screen.findByText('Watches paused.')).toBeDefined();
    expect(screen.getByText('in 45m').getAttribute('title')).toBe(
      new Date(now + 45 * 60_000).toLocaleString()
    );
  });

  it('says until when the hourly cap holds Check now back', async () => {
    seedWatchWithProblemAndEntry();
    const resumeAt = Date.now() + 10 * 60_000;
    harness.local.write('instagram-requests', {
      version: 1,
      attempts: Array.from({ length: 60 }, () => resumeAt - 60 * 60_000),
      nextWatchAt: 0,
    });
    await harness.loadWorker();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(
      await screen.findByRole('button', { name: new RegExp(`^@${TARGET.username}`) })
    );
    await user.click(await screen.findByRole('button', { name: 'Check now' }));

    expect(
      await screen.findByText(
        `Watch requests are spaced out. This check can run at ${new Date(resumeAt).toLocaleTimeString()}.`
      )
    ).toBeDefined();
    expect(screen.getByText('Watches waiting.')).toBeDefined();
  });

  it('stops with a red storage banner when the store cannot be read', async () => {
    harness.local.write('watch-store', { version: 2, watches: [{ id: 'broken' }] });
    render(<Watches />);

    await waitFor(() => expect(screen.getByText('Watches stopped.')).toBeDefined());
    expect(
      screen.getByText(
        'Saved Watch data could not be read. GramGrab did not reset anything and stopped all Watch checks. Copy diagnostics to report it. Saved Watch data was not dropped or reset.'
      )
    ).toBeDefined();
  });
});

describe('Watches of both logins', { timeout: 15_000 }, () => {
  // `creators` is Instagram's own account too; the two logins need different usernames.
  const LINKED = { id: '3003', username: 'creators' };
  const LINKED_WATCH_ID = '7a2c3b0f-8d4e-4c9b-8f2a-3b4c5d6e7f80';
  const OTHER_WATCH_ID = '8b3d4c1a-9e5f-4dab-9a3b-4c5d6e7f8091';

  /** Links `LINKED` as the second login and answers its viewer read. */
  beforeEach(() => {
    harness.local.write('linked-instagram-login', {
      version: 1,
      accountId: LINKED.id,
      cookies: { sessionid: 'linked-session', ds_user_id: LINKED.id, csrftoken: 'linked-csrf' },
    });
    harness.setFetch((url, init) =>
      new URL(url).searchParams.get('gg_login') === 'linked' && isHomePage(url)
        ? homePage(LINKED)
        : instagram.handle(url, init)
    );
  });

  const storedWatches = () =>
    Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store')).watches;

  it('lists every login’s Watches by owner, filters by login, and changes one as its owner', async () => {
    seedWatchWithProblemAndEntry();
    const watch = (id: string, viewerId: string) => ({
      id,
      viewerId,
      targetId: TARGET.id,
      username: TARGET.username,
      createdAt: Date.now(),
      enabled: true,
      kinds: ['posts'],
      actions: ['collect'],
      tracking: {},
      discoveries: [],
    });
    harness.local.write('watch-store', {
      version: 2,
      watches: [
        ...storedWatches(),
        watch(LINKED_WATCH_ID, LINKED.id),
        watch(OTHER_WATCH_ID, '4004'),
      ],
    });
    const user = userEvent.setup();
    render(<Watches />);

    const rows = await screen.findAllByRole('button', { name: /^@instagram/ });
    expect(rows.map(row => row.querySelector('.opt-owner')?.textContent)).toEqual([
      'Main',
      'Linked',
      'Other login',
    ]);
    expect(screen.getByText('Paused · sign in as that login or move it')).toBeDefined();
    await user.click(screen.getByRole('button', { name: 'Linked' }));
    await user.click(screen.getByRole('button', { name: /^@instagram/ }));
    await user.click(await screen.findByText('Pause checks'));

    await waitFor(() =>
      expect(storedWatches().find(stored => stored.id === LINKED_WATCH_ID)?.enabled).toBe(false)
    );
    expect(harness.browser.runtime.sendMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        type: 'WATCH_COMMAND',
        command: expect.objectContaining({ _tag: 'WatchLifecycle', operation: 'pause' }),
        login: 'linked',
      })
    );
    expect(storedWatches().filter(stored => stored.enabled)).toHaveLength(2);
  });

  it('filters All inbox by login while both logins collected entries', async () => {
    seedWatchWithProblemAndEntry();
    const now = Date.now();
    harness.local.write('watch-store', {
      version: 2,
      watches: [
        ...storedWatches(),
        {
          id: LINKED_WATCH_ID,
          viewerId: LINKED.id,
          targetId: TARGET.id,
          username: TARGET.username,
          createdAt: now,
          enabled: true,
          kinds: ['posts'],
          actions: ['collect'],
          tracking: {},
          discoveries: [
            {
              id: '4e1b6a8f-5d7c-4e9f-8a4b-0c1d2e3f4a5b',
              checkId: CHECK_ID,
              ref: {
                _tag: 'Post',
                mediaId: '200',
                shortcode: 'C200',
                mediaType: 'image',
                takenAt: 2,
              },
              discoveredAt: now - 30_000,
              collect: { at: now - 30_000 },
            },
          ],
        },
      ],
    });
    const user = userEvent.setup();
    const { container } = render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    const account = await screen.findByRole('group', { name: 'Account' });
    const rows = () =>
      [...container.querySelectorAll('.opt-feed .opt-entry-head')].map(row => row.textContent);

    expect(
      within(account)
        .getAllByRole('button')
        .map(chip => chip.textContent)
    ).toEqual(['All accounts', 'Main', 'Linked', 'Main@instagram', 'Linked@instagram']);
    await user.click(within(account).getByRole('button', { name: 'Linked' }));
    expect(rows()).toEqual(['ILinked@instagram · Photo']);
  });

  it('names both logins in the Logins control, and marks an ended one until it is unlinked', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<Watches />);
    const summary = () => document.querySelector('.opt-logins-menu summary');
    await waitFor(() => expect(summary()?.textContent).toContain('+ @creators'));
    expect(
      [...summary()!.querySelectorAll('.opt-name')].map(name => name.getAttribute('title'))
    ).toEqual(['@instagram', '@creators']);
    expect(summary()?.querySelector('.opt-dot')).toBeNull();
    unmount();

    harness.local.write('linked-instagram-login', {
      ...(harness.local.read('linked-instagram-login') as object),
      ended: true,
    });
    render(<Watches />);
    await waitFor(() => expect(summary()?.textContent).toContain('+ signed out'));
    expect(summary()?.querySelector('.opt-dot')).not.toBeNull();
    expect(summary()?.querySelector('.opt-login-ended .opt-avatar')).not.toBeNull();
    expect(screen.getByRole('button', { name: /^Link this login again/ })).toBeDefined();

    await user.click(screen.getByRole('button', { name: 'Unlink' }));
    await waitFor(() => expect(summary()?.textContent).not.toContain('+ '));
    expect(screen.getByRole('button', { name: /^Link a second login/ })).toBeDefined();
  });

  it('lists an ended linked login that owns Watches in Needs you, and links it again from there', async () => {
    harness.local.write('watch-store', {
      version: 2,
      watches: [
        {
          id: LINKED_WATCH_ID,
          viewerId: LINKED.id,
          targetId: TARGET.id,
          username: TARGET.username,
          createdAt: Date.now(),
          enabled: true,
          kinds: ['posts'],
          actions: ['collect'],
          tracking: {},
          discoveries: [],
        },
      ],
    });
    harness.local.write('linked-instagram-login', {
      ...(harness.local.read('linked-instagram-login') as object),
      ended: true,
    });
    const user = userEvent.setup();
    const { container } = render(<Watches />);
    const feed = () => within(container.querySelector<HTMLElement>('.opt-feed')!);

    expect(await screen.findByRole('heading', { name: 'Needs you' })).toBeDefined();
    expect(screen.getByRole('button', { name: /^Needs you\s*1$/ })).toBeDefined();
    expect(feed().getByText('Your linked login was signed out.')).toBeDefined();
    expect(feed().queryByText(/All clear/)).toBeNull();

    harness.incognito.cookies = {
      sessionid: 'linked-session',
      ds_user_id: LINKED.id,
      csrftoken: 'linked-csrf',
    };
    await user.click(feed().getByRole('button', { name: 'Link this login again' }));

    expect(await screen.findByRole('button', { name: /^Needs you$/ })).toBeDefined();
    expect(feed().queryByText('Your linked login was signed out.')).toBeNull();
    expect(feed().getByText(/^Linked @creators\. .*do not log out of it\.$/)).toBeDefined();
    expect(harness.local.read('linked-instagram-login')).not.toHaveProperty('ended');
  });

  it('adds a Watch as the login picked in Add Watch', async () => {
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: '+ Add' }));
    await user.selectOptions(screen.getByRole('combobox'), 'linked');
    await user.type(screen.getByPlaceholderText(/username or instagram.com/), TARGET.username);
    await user.click(screen.getByText('Find account'));
    await user.click(await screen.findByText(UNATTENDED_DISCLOSURE));
    await user.click(screen.getByRole('button', { name: 'Add Watch' }));

    await screen.findByText('Pause checks');
    expect(storedWatches()).toMatchObject([{ viewerId: LINKED.id, targetId: TARGET.id }]);
  });
});
