import { HistoryRedownload, type EventPayload } from '@gramgrab/protocol';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { createExtensionHarness, json } from '../test/extension-harness.ts';
import { createWatchInstagram, restMedia } from '../test/watch-instagram.ts';
import { DOWNLOAD_HISTORY_KEY, type DownloadHistoryEntry } from './contracts.ts';

const MINUTE_MS = 60_000;
const saved = { browser: globalThis.browser, fetch: globalThis.fetch };

const entry = (
  shortcode: string,
  mediaId: string,
  overrides: Partial<DownloadHistoryEntry> = {}
): DownloadHistoryEntry => ({
  id: `${shortcode}-${mediaId}`,
  origin: {
    kind: 'source',
    sourceUrl: `https://www.instagram.com/p/${shortcode}/`,
    sourceKind: 'post',
  },
  itemIndex: 1,
  mediaId,
  mediaType: 'video',
  filenameHint: shortcode,
  exportMode: 'direct',
  downloadedAt: 1,
  outcome: 'accepted',
  ...overrides,
});

const frame = { exportMode: 'frame', frameTimestampSeconds: 1 } as const;

function codes(event: EventPayload) {
  if (event._tag !== 'Completed' || event.result._tag !== 'HistoryRedownloadResult')
    throw new Error(`Unexpected ${event._tag}`);
  return event.result.outcomes.map(outcome =>
    outcome._tag === 'HistoryRedownloadStarted' ? 'started' : outcome.failure.code
  );
}

describe('CLI History re-download lookups', () => {
  let harness: ReturnType<typeof createExtensionHarness>;
  let instagram: ReturnType<typeof createWatchInstagram>;

  beforeEach(async () => {
    harness = createExtensionHarness();
    instagram = createWatchInstagram();
    for (const [id, children] of [
      ['600', ['7000', '7001', '7002', '7003']],
      ['601', ['8000', '8001']],
    ] as const)
      instagram.state.media[`C${id}`] = restMedia({ id, takenAt: 1_700_000_000, children });
    harness.setFetch(instagram.handle);
    await harness.loadWorker();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    globalThis.browser = saved.browser;
    globalThis.fetch = saved.fetch;
  });

  const redownload = (entries: readonly DownloadHistoryEntry[]) => {
    harness.local.write(DOWNLOAD_HISTORY_KEY, { version: 4, entries });
    return harness.command(HistoryRedownload.make({ entryIds: entries.map(({ id }) => id) }));
  };

  const answerRunner = (answer: (run: number) => string | undefined) => {
    harness.browser.windows.create.mockImplementation(async () => {
      setTimeout(() => void harness.send({ type: 'RUNNER_READY' }, { tab: { id: 1 } }));
      return { id: 2, tabs: [{ id: 1 }] };
    });
    let run = 0;
    harness.browser.tabs.sendMessage.mockImplementation(async () => {
      const code = answer(++run);
      const item = { operationId: crypto.randomUUID(), itemNumber: 2 };
      return {
        _tag: 'ExportResult',
        outcomes: [
          code
            ? { _tag: 'ItemFailed', ...item, failure: { code, scope: 'item' } }
            : { _tag: 'ItemSucceeded', ...item, mediaIdentity: { itemIndex: 1 } },
        ],
      };
    });
  };

  it('looks each source up once and keeps one outcome per entry in order', async () => {
    answerRunner(() => undefined);
    const event = await redownload([
      entry('C600', '7001'),
      entry('C601', '8001'),
      entry('C600', 'gone'),
      entry('C600', '7002', frame),
      entry('C600', '7003'),
    ]);

    expect(codes(event)).toEqual(['started', 'started', 'MEDIA_NOT_FOUND', 'started', 'started']);
    expect(instagram.state.mediaRequests).toBe(2);
    expect(harness.downloads.map(({ filename }) => filename)).toEqual([
      expect.stringMatching(/_2\.mp4$/),
      expect.stringMatching(/_2\.mp4$/),
      expect.stringMatching(/_4\.mp4$/),
    ]);
  });

  it('looks the source up again in the next command', async () => {
    const entries = [entry('C600', '7001'), entry('C600', '7002')];
    await redownload(entries);
    await redownload(entries);

    expect(instagram.state.mediaRequests).toBe(2);
  });

  it('shares a refusal with later entries of the same source', async () => {
    const refused = vi.fn((_url: string) => json({}, 401));
    harness.setFetch(refused);
    await redownload([entry('C600', '7001')]);
    const requestsForOne = refused.mock.calls.length;
    refused.mockClear();

    const event = await redownload([entry('C600', '7001'), entry('C600', '7002')]);

    expect(codes(event)).toEqual(['IG_NOT_AUTHENTICATED', 'IG_NOT_AUTHENTICATED']);
    expect(refused).toHaveBeenCalledTimes(requestsForOne);
  });

  it('tries again for the next entry after a dropped connection', async () => {
    let dropped = false;
    harness.setFetch((url, init) => {
      if (dropped) return instagram.handle(url, init);
      dropped = true;
      throw new TypeError('Failed to fetch');
    });

    const event = await redownload([
      entry('C600', '7001'),
      entry('C600', '7002'),
      entry('C600', '7003'),
    ]);

    expect(codes(event)).toEqual(['IG_REQUEST_REJECTED', 'started', 'started']);
    expect(instagram.state.mediaRequests).toBe(1);
  });

  it('looks the source up again once an answer is five minutes old', async () => {
    const start = Date.now();
    answerRunner(run => {
      vi.spyOn(Date, 'now').mockReturnValue(start + run * 3 * MINUTE_MS);
      return undefined;
    });

    const event = await redownload([
      entry('C600', '7001', frame),
      entry('C600', '7002', frame),
      entry('C600', '7003', frame),
    ]);

    expect(codes(event)).toEqual(['started', 'started', 'started']);
    expect(instagram.state.mediaRequests).toBe(2);
  });

  it.each(['MEDIA_URL_EXPIRED', 'FRAME_UNEXPECTED_FAILURE'])(
    'retries %s with a fresh link only when the link was reused',
    async code => {
      answerRunner(run => (run === 2 ? undefined : code));

      const event = await redownload([
        entry('C600', '7001', frame),
        entry('C600', '7002', frame),
        entry('C600', '7003', frame),
      ]);

      expect(codes(event)).toEqual([
        'DOWNLOAD_UNEXPECTED_FAILURE',
        'started',
        'DOWNLOAD_UNEXPECTED_FAILURE',
      ]);
      expect(harness.browser.tabs.sendMessage).toHaveBeenCalledTimes(4);
      expect(instagram.state.mediaRequests).toBe(2);
    }
  );
});
