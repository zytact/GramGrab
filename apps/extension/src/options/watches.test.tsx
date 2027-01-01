// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { UNATTENDED_DISCLOSURE, WatchList } from '@gramgrab/protocol';
import { Schema } from 'effect';
import { WatchStore } from '../watch/contracts.ts';
import {
  STUB_AVATAR,
  TARGET,
  VIEWER,
  homePage,
  isHomePage,
  stubAvatarScaling,
} from '../test/watch-instagram.ts';
import type { WatchAvatarsResponse } from '../messaging/contracts.ts';
import { WATCH_AVATAR_NOTE } from './copy.ts';
import { STORAGE_SETTLE_MS, Watches } from './watches.tsx';
import {
  INBOX_TAB,
  BAR,
  WATCH_ID,
  CHECK_ID,
  findSidebarButton,
  commandsOf,
  addWatch,
  seedWatchWithProblemAndEntry,
  addCreatorsWatch,
  harness,
  instagram,
} from '../test/watches-page.ts';

describe('Watches options page', { timeout: 15_000 }, () => {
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

  it('asks in place before deleting a Watch, and Escape returns to the button', async () => {
    seedWatchWithProblemAndEntry();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await findSidebarButton(/@instagram/));
    await user.click(screen.getByRole('button', { name: 'Delete Watch' }));
    const confirmation = within(screen.getByRole('alertdialog', { name: 'Delete Watch' }));
    expect(document.activeElement).toBe(confirmation.getByRole('button', { name: 'Keep' }));

    await user.keyboard('{Escape}');

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(document.activeElement).toBe(screen.getByRole('button', { name: 'Delete Watch' }));
    expect(harness.local.read('watch-store')).toMatchObject({ watches: [{}] });
  });

  it('follows a login switch on window return without a Watch write or due check', async () => {
    seedWatchWithProblemAndEntry();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await user.click(await screen.findByRole('checkbox', { name: /^Select inbox item/ }));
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
    expect(screen.queryByRole('checkbox', { name: /^Select inbox item/ })).toBeNull();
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

  function seedEntryOfEachLogin() {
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
  }

  it('filters All inbox by login while both logins collected entries', async () => {
    seedEntryOfEachLogin();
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

  it('undoes what it can when one login cannot restore its entry', async () => {
    seedEntryOfEachLogin();
    const user = userEvent.setup();
    render(<Watches />);
    await user.click(await screen.findByRole('button', { name: INBOX_TAB }));
    await screen.findByRole('checkbox', { name: /Linked@instagram/ });
    await user.click(screen.getByRole('button', { name: 'Select all' }));
    await user.click(
      within(screen.getByRole('toolbar', { name: BAR })).getByRole('button', { name: 'Remove' })
    );
    const send = harness.browser.runtime.sendMessage.getMockImplementation()!;
    harness.browser.runtime.sendMessage.mockImplementation(async (message: unknown) => {
      const text = JSON.stringify(message);
      if (text.includes('WATCH_INBOX_RESTORE') && text.includes('"main"'))
        throw new Error('worker gone');
      return send(message);
    });

    await user.click(screen.getByRole('button', { name: 'Undo' }));

    const linked = await screen.findByRole<HTMLInputElement>('checkbox', {
      name: /Linked@instagram/,
    });
    await waitFor(() => expect(linked.checked).toBe(true));
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('button', { name: /^Preview .*Linked@instagram/ })
      )
    );
    expect(screen.getByRole('toolbar', { name: BAR }).textContent).toMatch(/^1 selected/);
    expect(screen.getByRole('alert')).toBeDefined();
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
