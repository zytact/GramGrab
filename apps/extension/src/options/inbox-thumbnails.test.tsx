// @vitest-environment jsdom

import { afterEach, beforeEach, expect, it, vi } from 'vite-plus/test';
import { act, render } from '@testing-library/react';
import { DiscoverySummary } from '@gramgrab/protocol';
import type { MessageOf, MessageResponse } from '../messaging/contracts.ts';
import { resetBrowserMocks, setMockMessageHandler } from '../test/setup.ts';
import { InboxThumbnail, useInboxThumbnails } from './inbox-thumbnails.tsx';

const entryOf = (entryId: string) =>
  DiscoverySummary.make({
    entryId,
    watchId: 'watch',
    accountId: '1',
    username: 'instagram',
    instagramUrl: 'https://www.instagram.com/instagram/',
    kind: 'posts',
    mediaType: 'image',
    discoveredAt: 1,
  });
const urlOf = (entryId: string) => `https://media.test/${entryId}.jpg`;

function Rows({ ids }: { ids: readonly string[] }) {
  const thumbnails = useInboxThumbnails(() => 'main');
  return ids.map(id => (
    <div key={id} data-testid={id}>
      <InboxThumbnail entry={entryOf(id)} thumbnails={thumbnails} />
    </div>
  ));
}

const requests = new Map<string, () => void>();
const observers = new Map<Element, (isIntersecting: boolean) => void>();

beforeEach(() => {
  resetBrowserMocks();
  requests.clear();
  observers.clear();
  setMockMessageHandler('WATCH_INBOX_PREVIEW', message => {
    const { entryId } = message as MessageOf<'WATCH_INBOX_PREVIEW'>;
    return new Promise<MessageResponse<'WATCH_INBOX_PREVIEW'>>(resolve => {
      requests.set(entryId, () =>
        resolve({
          media: [
            {
              itemIndex: 0,
              mediaId: entryId,
              type: 'image',
              url: urlOf(entryId),
              filenameHint: 'instagram',
            },
          ],
        })
      );
    });
  });
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(private readonly report: IntersectionObserverCallback) {}
      observe(target: Element) {
        observers.set(target, isIntersecting =>
          this.report(
            [{ isIntersecting, target } as IntersectionObserverEntry],
            this as unknown as IntersectionObserver
          )
        );
      }
      disconnect() {}
    }
  );
});

afterEach(() => vi.unstubAllGlobals());

async function queueThird() {
  const ids = ['a', 'b', 'c'];
  const page = render(<Rows ids={ids} />);
  const show = (id: string, visible: boolean) =>
    act(async () => {
      const target = page.getByTestId(id).querySelector('.opt-thumb');
      if (target) observers.get(target)?.(visible);
    });
  const finish = (id: string) => act(async () => requests.get(id)?.());
  const srcOf = (id: string) => page.getByTestId(id).querySelector('img')?.getAttribute('src');
  for (const id of ids) await show(id, true);
  expect([...requests.keys()]).toEqual(['a', 'b']);
  return { show, finish, srcOf, refresh: () => page.rerender(<Rows ids={ids} />) };
}

it('skips a queued row that scrolled away and loads it when it returns', async () => {
  const { show, finish, srcOf } = await queueThird();
  await show('c', false);
  await finish('a');
  await finish('b');
  expect([...requests.keys()]).toEqual(['a', 'b']);
  await show('c', true);
  await finish('c');
  expect(srcOf('c')).toBe(urlOf('c'));
});

it('still loads a visible queued row after a store refresh', async () => {
  const { finish, srcOf, refresh } = await queueThird();
  refresh();
  await finish('a');
  await finish('c');
  expect(srcOf('c')).toBe(urlOf('c'));
});
