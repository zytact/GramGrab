// @vitest-environment jsdom

import { describe, expect, it, vi } from 'vite-plus/test';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Schema } from 'effect';
import { WatchStore } from '../watch/contracts.ts';
import { TARGET, restMedia, storyResponse } from '../test/watch-instagram.ts';
import { processingBrowser, silentBrowser } from '../test/processing-browser.ts';
import type { MessageResponse } from '../messaging/contracts.ts';
import { UNDO_MS } from './inbox-export.tsx';
import { ROW_CHUNK } from './row-chunk.ts';
import { Watches } from './watches.tsx';
import {
  INBOX_TAB,
  BAR,
  CHECK_ID,
  findSidebarButton,
  bar,
  withUndoClock,
  commandsOf,
  removeCommands,
  stubRowsInView,
  seedWatchWithProblemAndEntry,
  addCreatorsWatch,
  harness,
  instagram,
} from '../test/watches-page.ts';

vi.mock('./row-chunk.ts', () => ({ ROW_CHUNK: 10 }));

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

describe('Watches inbox', { timeout: 15_000 }, () => {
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

      const checkboxes = await screen.findAllByRole('checkbox', { name: /^Select inbox item/ });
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

      expect(screen.getAllByRole('checkbox', { name: /^Select inbox item/ })).toHaveLength(1);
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
      expect(within(rows()[0]!).getByRole('button', { name: /^Download / })).toHaveProperty(
        'disabled',
        true
      );
      for (const shown of [ROW_CHUNK, ROW_CHUNK * 2]) {
        act(() => screen.getByText(/^Show more/).focus());
        await user.keyboard('{Enter}');
        expect(document.activeElement?.closest('li')).toBe(rows()[shown]);
      }
      expect(screen.queryByText(/^Show more/)).toBeNull();
      await act(async () => removal.resolve());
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
    await user.click(await screen.findByRole('button', { name: /^Remove / }));
    expect(screen.queryByRole('checkbox', { name: /^Select inbox item/ })).toBeNull();
    await user.click(screen.getByRole('button', { name: 'Undo' }));
    await screen.findByRole('checkbox', { name: /^Select inbox item/ });
    expect(removeCommands()).toHaveLength(1);
    const store = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
    expect(store.watches[0]?.discoveries[0]?.collect).not.toHaveProperty('removedAt');
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS));
    expect(screen.getByRole('checkbox', { name: /^Select inbox item/ })).toBeDefined();
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('undoes a removal with Ctrl+Z, ticked again and focused, after a pause on the toast', async () => {
    seedWatchWithProblemAndEntry();
    const user = withUndoClock();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await user.click(await screen.findByRole('checkbox', { name: /^Select inbox item/ }));
    await user.click(within(bar()).getByRole('button', { name: 'Remove' }));
    act(() => screen.getByRole('button', { name: 'Undo' }).focus());
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS * 2));

    await user.keyboard('{Control>}z{/Control}');

    const checkbox = await screen.findByRole<HTMLInputElement>('checkbox', {
      name: /^Select inbox item .*@instagram/,
    });
    expect(checkbox.checked).toBe(true);
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: /^Preview .*@instagram/ })
      )
    );
  });

  it('keeps the toast while it is still focused after the pointer leaves, and undoes once', async () => {
    seedWatchWithProblemAndEntry();
    const user = withUndoClock();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await user.click(await screen.findByRole('button', { name: /^Remove / }));
    const undo = screen.getByRole('button', { name: 'Undo' });
    await user.hover(undo);
    act(() => undo.focus());
    await user.unhover(undo);
    await act(() => vi.advanceTimersByTimeAsync(UNDO_MS * 2));
    expect(screen.getByRole('button', { name: 'Undo' })).toBe(undo);

    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });
    fireEvent.keyDown(document.body, { key: 'z', ctrlKey: true });

    await screen.findByRole('checkbox', { name: /^Select inbox item/ });
    const restores = harness.browser.runtime.sendMessage.mock.calls.filter(([message]) =>
      JSON.stringify(message).includes('WATCH_INBOX_RESTORE')
    );
    expect(restores).toHaveLength(1);
  });

  it('leaves a restored entry unticked when the restore fails', async () => {
    seedWatchWithProblemAndEntry();
    const user = withUndoClock();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await user.click(await screen.findByRole('checkbox', { name: /^Select inbox item/ }));
    await user.click(within(bar()).getByRole('button', { name: 'Remove' }));
    const send = harness.browser.runtime.sendMessage.getMockImplementation()!;
    harness.browser.runtime.sendMessage.mockImplementation(async (message: unknown) => {
      if (JSON.stringify(message).includes('WATCH_INBOX_RESTORE')) throw new Error('worker gone');
      return send(message);
    });

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: 'Undo' })).toBeNull();
    expect(screen.queryByRole('toolbar', { name: BAR })).toBeNull();
  });

  it('offers no Undo for an entry already removed elsewhere', async () => {
    seedWatchWithProblemAndEntry();
    const user = withUndoClock();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await screen.findByRole('checkbox', { name: /^Select inbox item/ });
    const seeded = Schema.decodeUnknownSync(WatchStore)(harness.local.read('watch-store'));
    const [watch] = seeded.watches;
    const [discovery] = watch!.discoveries;
    harness.local.write('watch-store', {
      ...seeded,
      watches: [{ ...watch, discoveries: [{ ...discovery, collect: { at: 1, removedAt: 2 } }] }],
    });
    await user.click(screen.getByRole('button', { name: /^Remove / }));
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
    expect(screen.getByRole('checkbox', { name: /^Select inbox item/ })).toBeDefined();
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
    await user.click(within(photo).getByRole('checkbox', { name: /^Select inbox item/ }));
    expect(screen.getByText('Watch for')).toBeDefined();
    await user.click(await findSidebarButton(/@creators/));
    await user.click((await screen.findAllByRole('checkbox', { name: /^Select inbox item/ }))[0]!);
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
    await screen.findAllByRole('checkbox', { name: /^Select inbox item/ });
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
    await user.click(screen.getByRole('checkbox', { name: /^Select inbox item/ }));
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
    await user.click(screen.getByRole('checkbox', { name: /^Select inbox item/ }));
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
        name: /^Select inbox item/,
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
      await user.click(screen.getAllByRole('checkbox', { name: /^Select inbox item/ })[2]!);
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
    const [, video] = await screen.findAllByRole('checkbox', { name: /^Select inbox item/ });
    await user.click(video!);
    await user.click(screen.getByRole('button', { name: 'Edit before download' }));
    const frame = await screen.findByRole('checkbox', { name: 'Frame' });
    expect(document.querySelector('.stage-media video')).not.toBeNull();
    expect(harness.downloads).toHaveLength(0);
    expect(harness.browser.tabs.create).not.toHaveBeenCalled();
    await user.click(frame);
    const timestamp = screen.getByRole('slider');
    fireEvent.change(timestamp, { target: { value: '8' } });
    harness.failDownloads(new Error('network failure'));
    await user.click(screen.getByRole('button', { name: 'Download selected (1)' }));
    await screen.findByRole('button', { name: 'Retry' });
    await user.click(screen.getAllByRole('checkbox', { name: /^Select inbox item/ })[1]!);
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
    const [, avatar] = await screen.findAllByRole('checkbox', { name: /^Select inbox item/ });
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

  it('keeps edits when the editor closes, and only the editor downloads while it is open', async () => {
    seedWatchWithProblemAndEntry([
      {
        id: '2d0a5f7e-4c6b-4d8e-9f3a-9b0c1d2e3f4a',
        checkId: '1c9f4e6d-3b5a-4f7c-8d2e-8a9b0c1d2e3f',
        ref: { _tag: 'Post', mediaId: '200', shortcode: 'C200', mediaType: 'image', takenAt: 2 },
        discoveredAt: Date.now() - 120_000,
        collect: { at: Date.now() - 120_000 },
      },
    ]);
    instagram.state.media.C200 = restMedia({ id: '200', video: false, takenAt: 2 });
    await processingBrowser(harness, instagram);
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    const [, photo] = await screen.findAllByRole('checkbox', { name: /^Select inbox item/ });
    await user.click(photo!);
    const bar = () => within(screen.getByRole('toolbar', { name: 'Selected inbox entries' }));
    await user.click(bar().getByRole('button', { name: 'Edit before download' }));
    await user.click(await screen.findByRole('button', { name: /Rotate item 01/ }));
    expect(bar().queryByRole('button', { name: /^Download/ })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Close' }));
    expect(bar().getByRole('button', { name: 'Download 1 original' })).toBeDefined();
    await user.click(bar().getByRole('button', { name: 'Continue editing' }));
    await user.click(screen.getByRole('button', { name: 'Download selected (1)' }));

    await waitFor(() => expect(harness.downloads).toHaveLength(1));
    const history = await harness.send<MessageResponse<'GET_DOWNLOAD_HISTORY'>>({
      type: 'GET_DOWNLOAD_HISTORY',
    });
    expect(history.entries).toMatchObject([{ rotation: 90 }]);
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
    const [, video] = await screen.findAllByRole('checkbox', { name: /^Select inbox item/ });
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
    await user.click(within(row).getByRole('checkbox', { name: /^Select inbox item/ }));
    await user.click(screen.getByRole('button', { name: 'Edit before download' }));
    await screen.findByRole('button', { name: 'Open item 02' });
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

    await user.click(within(row).getByRole('button', { name: /^Download / }));
    await within(row).findByText(/2 downloads started/);
    expect(harness.downloads).toHaveLength(2);
    expect(harness.browser.runtime.sendMessage).toHaveBeenCalledWith({
      type: 'WATCH_COMMAND',
      command: { _tag: 'WatchInboxExport', entryIds: [entryId] },
      login: 'main',
    });
    expect(screen.getByText('Pick a Watch on the left to change it.')).toBeDefined();
  });

  it('shows a clicked entry larger beside the list until another view opens', async () => {
    seedWatchWithProblemAndEntry();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await user.click(await screen.findByRole('button', { name: /^Preview (?!diagnostics)/ }));

    const peek = screen.getByRole('region', { name: 'Preview of @instagram' });
    expect(within(peek).getByRole('link', { name: 'Open in Instagram' })).toBeDefined();

    await user.click(screen.getByRole('button', { name: /^Needs you/ }));
    expect(screen.queryByRole('region', { name: 'Preview of @instagram' })).toBeNull();

    await user.click(await findSidebarButton(/^@instagram/));
    await user.click(await screen.findByRole('button', { name: /^Preview (?!diagnostics)/ }));
    expect(screen.getByRole('region', { name: 'Preview of @instagram' })).toBeDefined();
    expect(screen.getByRole('button', { name: 'Pause checks' })).toBeDefined();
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
});
