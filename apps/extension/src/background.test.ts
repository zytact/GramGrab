/**
 * Unit tests for the background message dispatcher.
 *
 * Strategy: install a fake `browser` global with spy stubs, then dynamically
 * import background.ts (which registers the listener synchronously), capture
 * the registered listener, and invoke it directly with test messages.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vite-plus/test';
import { Schema } from 'effect';
import {
  CancelRequest,
  DirectExport,
  Event,
  Export,
  ExportOperation,
  FrameExport,
  HistoryRedownload,
  HumanItemNumber,
  Inspect,
  InstantsExport,
  InternalItemIndex,
  MediaIdentity,
  OperationId,
  PROTOCOL_VERSION,
  Request,
} from '@gramgrab/protocol';
import { protocolConfig } from './instagram-protocol/config.ts';
import { homePage, isHomePage } from './test/watch-instagram.ts';
import { ReelsMediaResponseSchema } from './effect/schemas.ts';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

type Listener = (
  msg: unknown,
  sender: unknown,
  sendResponse: (r: unknown) => void
) => boolean | void;

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function makeFakeBrowser() {
  let registeredListener: Listener | null = null;
  let nativeMessageListener: ((message: unknown) => void) | null = null;
  let startupListener: (() => void) | null = null;
  const nativeMessages: unknown[] = [];
  let contextClickListener:
    | ((info: { menuItemId: string; pageUrl?: string; linkUrl?: string }) => void)
    | null = null;

  const fakeBrowser = {
    runtime: {
      getURL: vi.fn().mockImplementation((path: string) => `chrome-extension://test/${path}`),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      onMessage: {
        addListener: vi.fn((cb: Listener) => {
          registeredListener = cb;
        }),
      },
      onStartup: {
        addListener: vi.fn((listener: () => void) => {
          startupListener = listener;
        }),
      },
      connectNative: vi.fn(() => ({
        postMessage: (message: unknown) => nativeMessages.push(message),
        onMessage: {
          addListener: (listener: (message: unknown) => void) => {
            nativeMessageListener = listener;
          },
        },
        onDisconnect: { addListener: vi.fn() },
      })),
      getManifest: vi.fn(() => ({ version: 'test' })),
    },
    tabs: {
      query: vi.fn().mockResolvedValue([]),
      create: vi.fn().mockResolvedValue({ id: 1 }),
      update: vi.fn().mockResolvedValue(undefined),
      sendMessage: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    downloads: {
      download: vi.fn().mockResolvedValue(1),
      search: vi.fn().mockResolvedValue([{ id: 1, state: 'complete', fileSize: 100 }]),
      onChanged: { addListener: vi.fn(), removeListener: vi.fn() },
    },
    cookies: {
      get: vi.fn().mockResolvedValue({ value: 'current-csrf-token' }),
    },
    storage: {
      get: vi.fn().mockResolvedValue({}),
      set: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    sessionStorage: {
      get: vi.fn().mockResolvedValue({ 'watch-browser-session': true }),
      set: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    windows: {
      create: vi.fn().mockResolvedValue({ id: 2, tabs: [{ id: 1 }] }),
      update: vi.fn().mockResolvedValue(undefined),
      remove: vi.fn().mockResolvedValue(undefined),
    },
    contextMenus: {
      create: vi.fn(),
      removeAll: vi.fn().mockResolvedValue(undefined),
      update: vi.fn().mockResolvedValue(undefined),
      refresh: vi.fn().mockResolvedValue(undefined),
      onClicked: { addListener: vi.fn(callback => (contextClickListener = callback)) },
      onShown: { addListener: vi.fn() },
    },
  };

  return {
    fakeBrowser,
    getListener: () => registeredListener,
    getStartupListener: () => startupListener,
    getNativeMessageListener: () => nativeMessageListener,
    nativeMessages,
    getContextClickListener: () => contextClickListener,
  };
}

/** Invoke a listener and collect the response via sendResponse. */
function invoke(listener: Listener, msg: unknown): Promise<unknown> {
  return new Promise(resolve => {
    const ret = listener(msg, {}, resolve);
    // If the listener returns false/undefined (unknown type), resolve immediately
    if (!ret) resolve(undefined);
  });
}

const configuredShortcodeRequests = protocolConfig.operations.mediaByShortcode.candidates.flatMap(
  candidate => candidate.requests.map(request => ({ candidate, request }))
);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function instantFixture(name: string): unknown {
  return JSON.parse(
    readFileSync(join(process.cwd(), 'apps/extension/src/effect/__fixtures__', name), 'utf8')
  );
}

function missingShortcodeResponse(): Response {
  return jsonResponse({ data: {}, errors: [{ message: 'not found' }] });
}

function fetchMock(
  implementation: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>
): typeof fetch {
  return Object.assign(vi.fn(implementation), { preconnect: vi.fn() });
}

const PROFILE_POSTS_ID = protocolConfig.operations.profilePosts.candidates[0]!.id;
const PROFILE_BY_ID = protocolConfig.operations.profileById.candidates[0]!.id;

const postsOf = (...owners: { pk: string; username: string }[]) => ({
  data: {
    xdt_api__v1__feed__user_timeline_graphql_connection: {
      edges: owners.map(user => ({ node: { user } })),
      page_info: { end_cursor: null, has_next_page: false },
    },
  },
});

const urlOf = (input: RequestInfo | URL) =>
  typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;

const bodyOf = (init: RequestInit | undefined) =>
  init?.body instanceof URLSearchParams ? init.body.toString() : '';

interface LookupRoutes {
  readonly home?: () => Response;
  readonly posts: () => Response;
  readonly page?: () => Response;
  readonly profile?: () => Response;
  readonly other?: (url: string) => Response;
}

/**
 * Answers the username lookup: the home page's `fb_dtsg`, the Posts page, the profile page, and the
 * ID-keyed profile.
 */
function lookupFetchMock({
  home = () => homePage(null),
  posts,
  page = () => new Response('', { status: 404 }),
  profile = () => jsonResponse({}, 500),
  other = () => jsonResponse({}, 500),
}: LookupRoutes) {
  return fetchMock(async (input, init) => {
    const url = urlOf(input);
    const body = bodyOf(init);
    if (isHomePage(url)) return home();
    if (body.includes(PROFILE_POSTS_ID)) return posts();
    if (body.includes(PROFILE_BY_ID)) return profile();
    return /^https:\/\/www\.instagram\.com\/[^/]+\/$/.test(url) ? page() : other(url);
  });
}

/** Answers the home page's tokens, and every other request from `responses` in order. */
function installFetchSequence(responses: readonly Response[]): void {
  let index = 0;
  globalThis.fetch = fetchMock(async input => {
    if (isHomePage(urlOf(input))) return homePage(null);
    const response = responses[index++];
    if (!response) throw new Error('Unexpected extra configured GraphQL request');
    return response;
  });
}

/** The fetch calls other than home page reads. */
const apiCalls = () =>
  vi.mocked(globalThis.fetch).mock.calls.filter(([input]) => !isHomePage(urlOf(input)));

function expectConfiguredShortcodeCall(callIndex: number): void {
  const configured = configuredShortcodeRequests[callIndex];
  const call = apiCalls()[callIndex + 1];
  if (!configured || !call) throw new Error(`Missing configured request call ${callIndex + 1}`);

  const [input, init] = call;
  if (configured.request.transport === 'form') {
    expect(input).toBe(configured.request.endpoint);
    expect(init).toEqual(
      expect.objectContaining({ method: 'POST', body: expect.any(URLSearchParams) })
    );
    return;
  }

  const requestUrl =
    typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
  expect(requestUrl).toContain(configured.request.endpoint);
  expect(requestUrl).toContain(`${configured.candidate.kind}=${configured.candidate.id}`);
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('background dispatcher', () => {
  let savedBrowser: typeof globalThis.browser;
  let savedFetch: typeof globalThis.fetch;
  let fakeBrowserObj: ReturnType<typeof makeFakeBrowser>;

  beforeEach(() => {
    savedBrowser = globalThis.browser;
    savedFetch = globalThis.fetch;
    vi.resetModules();

    fakeBrowserObj = makeFakeBrowser();
    globalThis.browser = fakeBrowserObj.fakeBrowser;
    globalThis.chrome = undefined;

    // Provide a default no-op fetch so graphqlFetch doesn't throw on tests
    // that don't mock fetch themselves (e.g. tests that expect parse errors).
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({}),
      blob: async () => new Blob([], { type: 'application/octet-stream' }),
    }) as unknown as typeof fetch;
  });

  afterEach(() => {
    globalThis.browser = savedBrowser;
    globalThis.fetch = savedFetch;
    vi.resetModules();
  });

  async function loadBackground() {
    await import('./background');
    return fakeBrowserObj.getListener()!;
  }

  function sendFrameExport(operationId: OperationId): Request {
    const request = Schema.decodeUnknownSync(Request)({
      version: PROTOCOL_VERSION,
      requestId: crypto.randomUUID(),
      command: Export.make({
        sourceUrl: 'https://www.instagram.com/p/example/',
        operations: [
          ExportOperation.make({
            operationId,
            itemNumber: HumanItemNumber.make(1),
            mode: FrameExport.make({ timestampSeconds: 0 }),
          }),
        ],
      }),
    });
    fakeBrowserObj.getNativeMessageListener()?.(Schema.encodeSync(Request)(request));
    return request;
  }

  // ── Listener registration ─────────────────────────────────────────────────

  it('registers exactly one onMessage listener synchronously', async () => {
    await import('./background');
    expect(fakeBrowserObj.fakeBrowser.runtime.onMessage.addListener).toHaveBeenCalledTimes(1);
  });

  it('re-activates the native bridge when the browser starts', async () => {
    await import('./background');

    const startup = fakeBrowserObj.getStartupListener();
    expect(startup).not.toBeNull();
    startup?.();

    expect(fakeBrowserObj.fakeBrowser.runtime.connectNative).toHaveBeenCalledTimes(1);
  });

  it('registers an idempotent GramGrab submenu and routes link commands', async () => {
    await import('./background');
    await Promise.resolve();
    expect(fakeBrowserObj.fakeBrowser.contextMenus.create).toHaveBeenCalledTimes(3);
    const click = fakeBrowserObj.getContextClickListener()!;
    click({
      menuItemId: 'gramgrab-fetch',
      pageUrl: 'https://elsewhere.example/',
      linkUrl: 'http://instagram.com/stories/person/123/',
    });
    await vi.waitFor(() => {
      expect(fakeBrowserObj.fakeBrowser.sessionStorage.set).toHaveBeenCalledWith(
        expect.objectContaining({
          'workspace-transfer-v1': expect.objectContaining({
            url: 'https://www.instagram.com/stories/person/',
            intent: 'fetch',
          }),
        })
      );
    });
  });

  it('returns true for known message types (indicates async sendResponse)', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ data: {} }),
    }) as unknown as typeof fetch;
    const listener = await loadBackground();

    // Awaiting the answer matters: the dispatch keeps issuing configured requests after the
    // listener returns, and an unawaited one would consume a later test's mocked fetch.
    let answer!: () => void;
    const answered = new Promise<void>(resolve => (answer = resolve));
    const ret = listener(
      { type: 'FETCH_MEDIA', url: 'https://www.instagram.com/p/abc123/' },
      {},
      answer
    );

    expect(ret).toBe(true);
    await answered;
  });

  it('returns false for unknown message types', async () => {
    const listener = await loadBackground();
    const sendResponse = vi.fn();
    const ret = listener({ type: 'UNKNOWN_TYPE' }, {}, sendResponse);
    expect(ret).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
  });

  it('decodes a plain runner failure before encoding it to the native protocol', async () => {
    const listener = await loadBackground();
    const operationId = OperationId.make('00000000-0000-4000-8000-000000000001');
    fakeBrowserObj.fakeBrowser.tabs.sendMessage.mockResolvedValue({
      _tag: 'ExportResult',
      outcomes: [
        {
          _tag: 'ItemFailed',
          operationId,
          itemNumber: 1,
          mediaIdentity: { itemIndex: 0 },
          failure: { code: 'FRAME_TIMEOUT', scope: 'item' },
        },
      ],
    });
    sendFrameExport(operationId);
    await vi.waitFor(() =>
      expect(fakeBrowserObj.fakeBrowser.windows.create).toHaveBeenCalledWith({
        url: 'chrome-extension://test/runner.html',
        focused: false,
        state: 'minimized',
        type: 'popup',
      })
    );
    listener({ type: 'RUNNER_READY' }, { tab: { id: 1 } }, vi.fn());

    await vi.waitFor(() =>
      expect(fakeBrowserObj.nativeMessages).toContainEqual(
        expect.objectContaining({
          event: expect.objectContaining({
            _tag: 'Completed',
            result: expect.objectContaining({
              _tag: 'ExportResult',
              outcomes: [
                expect.objectContaining({
                  _tag: 'ItemFailed',
                  failure: { code: 'FRAME_TIMEOUT', scope: 'item' },
                }),
              ],
            }),
          }),
        })
      )
    );
  });

  it('closes a runner window that finishes opening after the export is cancelled', async () => {
    let finishOpening!: (window: { id: number; tabs: { id: number }[] }) => void;
    fakeBrowserObj.fakeBrowser.windows.create.mockReturnValue(
      new Promise(resolve => (finishOpening = resolve))
    );
    await loadBackground();

    const request = sendFrameExport(OperationId.make('00000000-0000-4000-8000-000000000003'));
    await vi.waitFor(() =>
      expect(fakeBrowserObj.fakeBrowser.windows.create).toHaveBeenCalledTimes(1)
    );
    fakeBrowserObj.getNativeMessageListener()?.(
      Schema.encodeSync(CancelRequest)(
        CancelRequest.make({ version: PROTOCOL_VERSION, requestId: request.requestId })
      )
    );
    await new Promise(settle => setTimeout(settle));
    finishOpening({ id: 2, tabs: [{ id: 1 }] });

    await vi.waitFor(() =>
      expect(fakeBrowserObj.fakeBrowser.windows.remove).toHaveBeenCalledWith(2)
    );
    expect(fakeBrowserObj.fakeBrowser.tabs.sendMessage).not.toHaveBeenCalled();
  });

  it('keeps the next export runner when a cancelled runner window finishes opening', async () => {
    let finishOpening!: (window: { id: number; tabs: { id: number }[] }) => void;
    fakeBrowserObj.fakeBrowser.windows.create
      .mockReturnValueOnce(new Promise(resolve => (finishOpening = resolve)))
      .mockResolvedValueOnce({ id: 3, tabs: [{ id: 4 }] });
    fakeBrowserObj.fakeBrowser.tabs.sendMessage.mockReturnValue(new Promise(() => {}));
    const listener = await loadBackground();

    const cancelled = sendFrameExport(OperationId.make('00000000-0000-4000-8000-000000000004'));
    await vi.waitFor(() =>
      expect(fakeBrowserObj.fakeBrowser.windows.create).toHaveBeenCalledTimes(1)
    );
    fakeBrowserObj.getNativeMessageListener()?.(
      Schema.encodeSync(CancelRequest)(
        CancelRequest.make({ version: PROTOCOL_VERSION, requestId: cancelled.requestId })
      )
    );
    sendFrameExport(OperationId.make('00000000-0000-4000-8000-000000000005'));
    await vi.waitFor(() =>
      expect(fakeBrowserObj.fakeBrowser.windows.create).toHaveBeenCalledTimes(2)
    );
    finishOpening({ id: 2, tabs: [{ id: 1 }] });
    listener({ type: 'RUNNER_READY' }, { tab: { id: 4 } }, vi.fn());

    await vi.waitFor(() =>
      expect(fakeBrowserObj.fakeBrowser.tabs.sendMessage).toHaveBeenCalledWith(
        4,
        expect.objectContaining({ type: 'RUN_EXPORT' })
      )
    );
    expect(fakeBrowserObj.fakeBrowser.windows.remove).toHaveBeenCalledWith(2);
    expect(fakeBrowserObj.fakeBrowser.windows.remove).not.toHaveBeenCalledWith(3);
  });

  it('reports a batch command failure as a decodable Rejected event', async () => {
    await loadBackground();
    const request = Schema.decodeUnknownSync(Request)({
      version: PROTOCOL_VERSION,
      requestId: crypto.randomUUID(),
      command: Inspect.make({ sourceUrl: 'https://example.com/not-instagram' }),
    });

    fakeBrowserObj.getNativeMessageListener()?.(Schema.encodeSync(Request)(request));

    await vi.waitFor(() => {
      const rejected = fakeBrowserObj.nativeMessages
        .map(message => Schema.decodeUnknownSync(Event)(message))
        .find(decoded => decoded.event._tag === 'Rejected');
      expect(rejected?.event).toMatchObject({
        _tag: 'Rejected',
        failure: {
          _tag: 'CommandFailure',
          failure: { code: 'INPUT_INVALID_SOURCE_URL', scope: 'batch' },
        },
      });
    });
  });

  it('direct native Instant export reconciles a reordered feed by media ID', async () => {
    const fixture = instantFixture('instants-photo.json') as {
      data: { xdt_get_quick_snaps: { items_ordered_by_time: Record<string, unknown>[] } };
    };
    const target = fixture.data.xdt_get_quick_snaps.items_ordered_by_time[0]!;
    const targetId = String(target.id);
    const other = structuredClone(target);
    other.id = 'other-instant';
    for (const candidate of (target.image_versions2 as { candidates: { url: string }[] })
      .candidates)
      candidate.url = 'https://cdn.instagram.com/fresh-target.jpg';
    for (const candidate of (other.image_versions2 as { candidates: { url: string }[] }).candidates)
      candidate.url = 'https://cdn.instagram.com/wrong-item.jpg';
    fixture.data.xdt_get_quick_snaps.items_ordered_by_time = [other, target];
    globalThis.fetch = fetchMock(async () => jsonResponse(fixture));
    await loadBackground();
    const operationId = OperationId.make('00000000-0000-4000-8000-000000000002');
    const request = Schema.decodeUnknownSync(Request)({
      version: PROTOCOL_VERSION,
      requestId: crypto.randomUUID(),
      command: InstantsExport.make({
        operations: [
          ExportOperation.make({
            operationId,
            itemNumber: HumanItemNumber.make(1),
            mediaIdentity: MediaIdentity.make({
              itemIndex: InternalItemIndex.make(0),
              mediaId: targetId,
            }),
            mode: DirectExport.make({}),
          }),
        ],
      }),
    });

    fakeBrowserObj.getNativeMessageListener()?.(Schema.encodeSync(Request)(request));

    await vi.waitFor(() =>
      expect(fakeBrowserObj.fakeBrowser.downloads.download).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'https://cdn.instagram.com/fresh-target.jpg' })
      )
    );
    expect(fakeBrowserObj.fakeBrowser.downloads.download).not.toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://cdn.instagram.com/wrong-item.jpg' })
    );
  });

  // ── DOWNLOAD_MEDIA ────────────────────────────────────────────────────────
  // Happy-path, error, and partial-failure cases are covered by integration tests.
  // We keep the concurrency cap test here as it is not observable through the UI.

  describe('DOWNLOAD_MEDIA', () => {
    it('caps concurrent browser.downloads.download calls at 3', async () => {
      let inflight = 0;
      let maxInflight = 0;
      fakeBrowserObj.fakeBrowser.downloads.download.mockImplementation(() => {
        inflight++;
        maxInflight = Math.max(maxInflight, inflight);
        return new Promise<number>(resolve =>
          setTimeout(() => {
            inflight--;
            resolve(1);
          }, 10)
        );
      });

      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'DOWNLOAD_MEDIA',
        operations: Array.from({ length: 10 }, (_, i) => ({
          operationId: `10000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          requestId: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
          itemIndex: i,
          url: `https://cdn.instagram.com/${i}.jpg`,
          filename: `hint_${i}.jpg`,
          originalUrl: `https://cdn.instagram.com/${i}.jpg`,
          originalFilename: `hint_${i}.jpg`,
          mediaType: 'image',
        })),
      })) as { results: { requestId: string; status: string }[] };

      expect(maxInflight).toBeLessThanOrEqual(3);
      expect(fakeBrowserObj.fakeBrowser.downloads.download).toHaveBeenCalledTimes(10);
      expect(result.results).toHaveLength(10);
    });

    it('returns a correlated failure for each rejected browser download with its diagnostic cause', async () => {
      fakeBrowserObj.fakeBrowser.downloads.download.mockRejectedValue(
        new Error('signed url token=secret')
      );
      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'DOWNLOAD_MEDIA',
        operations: [
          {
            operationId: '10000000-0000-4000-8000-000000000001',
            requestId: '00000000-0000-4000-8000-000000000001',
            itemIndex: 0,
            url: 'https://cdn.instagram.com/secret.jpg',
            filename: 'secret.jpg',
            originalUrl: 'https://cdn.instagram.com/secret.jpg',
            originalFilename: 'secret.jpg',
            mediaType: 'image',
          },
        ],
      })) as {
        results: {
          requestId: string;
          status: string;
          failure?: { code: string; cause?: unknown };
        }[];
      };
      expect(result.results).toEqual([
        expect.objectContaining({
          requestId: '00000000-0000-4000-8000-000000000001',
          status: 'failed',
          failure: expect.objectContaining({
            code: 'DOWNLOAD_UNEXPECTED_FAILURE',
            cause: expect.objectContaining({ message: 'signed url token=secret' }),
          }),
        }),
      ]);
    });

    const historyOperations = [0, 1].map(index => ({
      operationId: `10000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      requestId: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
      itemIndex: index,
      url: `https://cdn.instagram.com/${index}.jpg`,
      filename: `hint_${index}.jpg`,
      originalUrl: `https://cdn.instagram.com/${index}.jpg`,
      originalFilename: `hint_${index}.jpg`,
      mediaType: 'image',
    }));

    it('records the whole accepted batch in one history write', async () => {
      const listener = await loadBackground();
      await invoke(listener, {
        type: 'DOWNLOAD_MEDIA',
        sourceUrl: 'https://www.instagram.com/p/example/',
        operations: historyOperations,
      });

      expect(fakeBrowserObj.fakeBrowser.storage.set).toHaveBeenCalledTimes(1);
      expect(fakeBrowserObj.fakeBrowser.storage.set.mock.calls[0]?.[0]).toMatchObject({
        'download-history': {
          entries: [
            expect.objectContaining({ filenameHint: 'hint_0' }),
            expect.objectContaining({ filenameHint: 'hint_1' }),
          ],
        },
      });
    });

    it('warns every accepted item when the batch history write fails', async () => {
      fakeBrowserObj.fakeBrowser.storage.set.mockRejectedValueOnce(
        new Error('storage unavailable')
      );
      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'DOWNLOAD_MEDIA',
        sourceUrl: 'https://www.instagram.com/p/example/',
        operations: historyOperations,
      })) as { results: { status: string; warning?: { code: string } }[] };

      expect(result.results).toEqual([
        expect.objectContaining({ status: 'started', warning: { code: 'HISTORY_SAVE_FAILED' } }),
        expect.objectContaining({ status: 'started', warning: { code: 'HISTORY_SAVE_FAILED' } }),
      ]);
    });

    it('rejects legacy and malformed payloads as a batch error', async () => {
      const listener = await loadBackground();
      const result = await invoke(listener, {
        type: 'DOWNLOAD_MEDIA',
        urls: ['https://cdn.instagram.com/legacy.jpg'],
      });
      expect(result).toMatchObject({
        results: [],
        failure: expect.objectContaining({ code: 'DOWNLOAD_UNEXPECTED_FAILURE' }),
      });
    });
  });

  describe('WhatsApp history receipts', () => {
    const receipt = {
      source: 'whatsapp',
      mediaKind: 'photo',
      timestamp: 1,
      savedFilename: 'whatsapp-visible-status-20260101T000000Z.jpg',
      outcome: 'accepted',
    } as const;

    it('stores only the exact safe receipt shape', async () => {
      const response = await invoke(await loadBackground(), {
        type: 'RECORD_WHATSAPP_HISTORY',
        receipt,
      });

      expect(response).toEqual({ saved: true });
      const stored = fakeBrowserObj.fakeBrowser.storage.set.mock.calls[0]?.[0];
      const recorded = (stored['download-history'] as { entries: unknown[] }).entries[0];
      expect(recorded).toEqual(receipt);
      expect(Object.keys(recorded as object).sort()).toEqual([
        'mediaKind',
        'outcome',
        'savedFilename',
        'source',
        'timestamp',
      ]);
    });

    it('returns HISTORY_SAVE_FAILED and persists nothing when writing a receipt fails', async () => {
      fakeBrowserObj.fakeBrowser.storage.set.mockRejectedValueOnce(
        new Error('storage unavailable')
      );
      const response = await invoke(await loadBackground(), {
        type: 'RECORD_WHATSAPP_HISTORY',
        receipt,
      });

      expect(response).toEqual({ warning: 'HISTORY_SAVE_FAILED' });
    });

    it('rejects a receipt carrying an extra field', async () => {
      const response = await invoke(await loadBackground(), {
        type: 'RECORD_WHATSAPP_HISTORY',
        receipt: { ...receipt, captureId: 'must-not-persist' },
      });

      expect(response).toEqual({ warning: 'HISTORY_SAVE_FAILED' });
      expect(fakeBrowserObj.fakeBrowser.storage.set).not.toHaveBeenCalled();
    });
  });

  describe('frame export history', () => {
    it('records history only after a non-empty frame download completes', async () => {
      const listener = await loadBackground();
      const result = await invoke(listener, {
        type: 'DOWNLOAD_FRAME_EXPORT',
        dataUrl: 'data:image/jpeg;base64,ZmFrZQ==',
        sourceUrl: 'https://www.instagram.com/p/abc123/',
        item: {
          itemIndex: 0,
          url: 'https://cdn.instagram.com/video.mp4',
          filename: 'post_frame.jpg',
          mediaType: 'video',
          frameTimestampSeconds: 0,
        },
      });

      expect(result).toEqual({});
      expect(fakeBrowserObj.fakeBrowser.downloads.search).toHaveBeenCalledWith({ id: 1 });
      expect(fakeBrowserObj.fakeBrowser.storage.set).toHaveBeenCalled();
    });

    it('does not record an empty completed frame download', async () => {
      fakeBrowserObj.fakeBrowser.downloads.search.mockResolvedValue([
        { id: 1, state: 'complete', fileSize: 0 },
      ]);
      const listener = await loadBackground();
      const result = await invoke(listener, {
        type: 'DOWNLOAD_FRAME_EXPORT',
        dataUrl: 'data:image/jpeg;base64,',
        sourceUrl: 'https://www.instagram.com/p/abc123/',
        item: {
          itemIndex: 0,
          url: 'https://cdn.instagram.com/video.mp4',
          filename: 'post_frame.jpg',
          mediaType: 'video',
          frameTimestampSeconds: 0,
        },
      });

      expect(result).toMatchObject({ failure: { code: 'BROWSER_DOWNLOAD_FILE_FAILED' } });
      expect(fakeBrowserObj.fakeBrowser.storage.set).not.toHaveBeenCalled();
    });

    it('records the frame filename and timestamp in history', async () => {
      const listener = await loadBackground();
      const result = await invoke(listener, {
        type: 'DOWNLOAD_FRAME_EXPORT',
        dataUrl: 'data:image/jpeg;base64,ZmFrZQ==',
        sourceUrl: 'https://www.instagram.com/p/abc123/',
        item: {
          itemIndex: 0,
          url: 'https://cdn.instagram.com/video.mp4',
          filename: 'post_frame_00-05.jpg',
          mediaType: 'video',
          frameTimestampSeconds: 5,
        },
      });
      expect(result).toEqual({});
      expect(fakeBrowserObj.fakeBrowser.storage.set).toHaveBeenCalledWith({
        'download-history': expect.objectContaining({
          entries: [
            expect.objectContaining({
              filenameHint: 'post_frame_00-05',
              exportMode: 'frame',
              frameTimestampSeconds: 5,
            }),
          ],
        }),
      });
    });
  });

  describe('rotated export history', () => {
    it('records a document-made direct export with its rotation', async () => {
      const result = await invoke(await loadBackground(), {
        type: 'RECORD_DIRECT_EXPORT',
        sourceUrl: 'https://www.instagram.com/p/abc123/',
        item: {
          itemIndex: 0,
          url: 'https://cdn.instagram.com/photo.jpg',
          filename: 'post_1.jpg',
          mediaType: 'image',
          rotation: 90,
        },
      });

      expect(result).toEqual({});
      expect(fakeBrowserObj.fakeBrowser.storage.set).toHaveBeenCalledWith({
        'download-history': expect.objectContaining({
          entries: [expect.objectContaining({ exportMode: 'direct', rotation: 90 })],
        }),
      });
    });
  });

  describe('Instant history re-download', () => {
    const historyStore = (mediaId: string) => ({
      'download-history': {
        version: 3,
        entries: [
          {
            id: 'instant-history',
            origin: { kind: 'instants' },
            itemIndex: 0,
            mediaId,
            mediaType: 'image',
            filenameHint: 'original_filename',
            exportMode: 'direct',
            downloadedAt: 1,
            outcome: 'accepted',
          },
        ],
      },
    });

    it('uses fresh media identity after the active feed reorders', async () => {
      const fixture = instantFixture('instants-photo.json') as {
        data: { xdt_get_quick_snaps: { items_ordered_by_time: Record<string, unknown>[] } };
      };
      const target = fixture.data.xdt_get_quick_snaps.items_ordered_by_time[0]!;
      const mediaId = String(target.id);
      const other = structuredClone(target);
      other.id = 'other-instant';
      const targetImages = target.image_versions2 as {
        candidates: { url: string }[];
      };
      const otherImages = other.image_versions2 as {
        candidates: { url: string }[];
      };
      for (const candidate of targetImages.candidates)
        candidate.url = 'https://cdn.instagram.com/fresh-target.jpg';
      for (const candidate of otherImages.candidates)
        candidate.url = 'https://cdn.instagram.com/wrong-item.jpg';
      fixture.data.xdt_get_quick_snaps.items_ordered_by_time = [other, target];
      fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(historyStore(mediaId));
      globalThis.fetch = fetchMock(async () => jsonResponse(fixture));

      const response = await invoke(await loadBackground(), {
        type: 'REDOWNLOAD_HISTORY_ENTRY',
        entryId: 'instant-history',
      });

      expect(response).toMatchObject({ results: [{ status: 'started' }] });
      expect(fakeBrowserObj.fakeBrowser.downloads.download).toHaveBeenCalledWith(
        expect.objectContaining({ url: 'https://cdn.instagram.com/fresh-target.jpg' })
      );
    });

    it('hands a modified entry back to the popup instead of downloading it unmodified', async () => {
      const fixture = instantFixture('instants-photo.json') as {
        data: { xdt_get_quick_snaps: { items_ordered_by_time: Record<string, unknown>[] } };
      };
      const mediaId = String(fixture.data.xdt_get_quick_snaps.items_ordered_by_time[0]!.id);
      const store = historyStore(mediaId);
      const crop = { x: 0, y: 0.25, width: 1, height: 0.5 };
      Object.assign(store['download-history'].entries[0]!, { rotation: 270, crop });
      fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(store);
      globalThis.fetch = fetchMock(async () => jsonResponse(fixture));

      const response = await invoke(await loadBackground(), {
        type: 'REDOWNLOAD_HISTORY_ENTRY',
        entryId: 'instant-history',
      });

      expect(response).toMatchObject({
        modified: { mediaId, mediaType: 'image', rotation: 270, crop, originKind: 'instants' },
      });
      expect(fakeBrowserObj.fakeBrowser.downloads.download).not.toHaveBeenCalled();
    });

    describe('from the CLI', () => {
      const frameStore = (mediaId: string) => {
        const store = historyStore(mediaId);
        const [entry] = store['download-history'].entries;
        const frame = { ...entry!, exportMode: 'frame', frameTimestampSeconds: 3 };
        store['download-history'].entries = [frame, { ...frame, id: 'second-history' }];
        return store;
      };

      function redownload(entryIds: string[]) {
        const request = Schema.decodeUnknownSync(Request)({
          version: PROTOCOL_VERSION,
          requestId: crypto.randomUUID(),
          command: HistoryRedownload.make({ entryIds }),
        });
        fakeBrowserObj.getNativeMessageListener()?.(Schema.encodeSync(Request)(request));
        return request;
      }

      it('resolves each entry once and keeps one runner for the whole command', async () => {
        const fixture = instantFixture('instants-photo.json') as {
          data: { xdt_get_quick_snaps: { items_ordered_by_time: Record<string, unknown>[] } };
        };
        const mediaId = String(fixture.data.xdt_get_quick_snaps.items_ordered_by_time[0]!.id);
        fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(frameStore(mediaId));
        globalThis.fetch = fetchMock(async () => jsonResponse(fixture));
        fakeBrowserObj.fakeBrowser.tabs.sendMessage.mockImplementation(
          async (
            _tabId: number,
            message: { command: { operations: { operationId: string }[] } }
          ) => ({
            _tag: 'ExportResult',
            outcomes: [
              {
                _tag: 'ItemSucceeded',
                operationId: message.command.operations[0]!.operationId,
                itemNumber: 1,
                mediaIdentity: { itemIndex: 0, mediaId },
              },
            ],
          })
        );
        const listener = await loadBackground();

        redownload(['instant-history', 'second-history']);
        await vi.waitFor(() =>
          expect(fakeBrowserObj.fakeBrowser.windows.create).toHaveBeenCalledTimes(1)
        );
        listener({ type: 'RUNNER_READY' }, { tab: { id: 1 } }, vi.fn());

        await vi.waitFor(() =>
          expect(fakeBrowserObj.nativeMessages).toContainEqual(
            expect.objectContaining({
              event: expect.objectContaining({
                _tag: 'Completed',
                result: expect.objectContaining({
                  outcomes: [
                    expect.objectContaining({ _tag: 'HistoryRedownloadStarted' }),
                    expect.objectContaining({ _tag: 'HistoryRedownloadStarted' }),
                  ],
                }),
              }),
            })
          )
        );
        const runs = fakeBrowserObj.fakeBrowser.tabs.sendMessage.mock.calls;
        expect(runs).toHaveLength(2);
        for (const [, message] of runs)
          expect(message).toMatchObject({
            type: 'RUN_EXPORT',
            preparedMedia: [expect.objectContaining({ mediaId })],
          });
        expect(apiCalls()).toHaveLength(2);
        expect(fakeBrowserObj.fakeBrowser.windows.create).toHaveBeenCalledTimes(1);
        expect(fakeBrowserObj.fakeBrowser.windows.remove).toHaveBeenCalledTimes(1);
      });

      it('downloads a direct entry without opening the runner', async () => {
        const fixture = instantFixture('instants-photo.json') as {
          data: { xdt_get_quick_snaps: { items_ordered_by_time: Record<string, unknown>[] } };
        };
        const mediaId = String(fixture.data.xdt_get_quick_snaps.items_ordered_by_time[0]!.id);
        fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(historyStore(mediaId));
        globalThis.fetch = fetchMock(async () => jsonResponse(fixture));
        await loadBackground();

        redownload(['instant-history']);

        await vi.waitFor(() =>
          expect(fakeBrowserObj.nativeMessages).toContainEqual(
            expect.objectContaining({
              event: expect.objectContaining({
                _tag: 'Completed',
                result: expect.objectContaining({
                  outcomes: [expect.objectContaining({ _tag: 'HistoryRedownloadStarted' })],
                }),
              }),
            })
          )
        );
        expect(fakeBrowserObj.fakeBrowser.downloads.download).toHaveBeenCalledTimes(1);
        expect(fakeBrowserObj.fakeBrowser.windows.create).not.toHaveBeenCalled();
      });

      it('closes the runner when the command is cancelled', async () => {
        const fixture = instantFixture('instants-photo.json') as {
          data: { xdt_get_quick_snaps: { items_ordered_by_time: Record<string, unknown>[] } };
        };
        const mediaId = String(fixture.data.xdt_get_quick_snaps.items_ordered_by_time[0]!.id);
        fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(frameStore(mediaId));
        globalThis.fetch = fetchMock(async () => jsonResponse(fixture));
        fakeBrowserObj.fakeBrowser.tabs.sendMessage.mockReturnValue(new Promise(() => {}));
        const listener = await loadBackground();

        const request = redownload(['instant-history']);
        await vi.waitFor(() =>
          expect(fakeBrowserObj.fakeBrowser.windows.create).toHaveBeenCalledTimes(1)
        );
        listener({ type: 'RUNNER_READY' }, { tab: { id: 1 } }, vi.fn());
        await vi.waitFor(() =>
          expect(fakeBrowserObj.fakeBrowser.tabs.sendMessage).toHaveBeenCalledTimes(1)
        );
        fakeBrowserObj.getNativeMessageListener()?.(
          Schema.encodeSync(CancelRequest)(
            CancelRequest.make({ version: PROTOCOL_VERSION, requestId: request.requestId })
          )
        );

        await vi.waitFor(() =>
          expect(fakeBrowserObj.fakeBrowser.windows.remove).toHaveBeenCalledWith(2)
        );
      });
    });

    it('keeps History and reports an inactive Instant without downloading', async () => {
      fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(historyStore('expired-instant'));
      globalThis.fetch = fetchMock(async () => jsonResponse(instantFixture('instants-empty.json')));

      const response = await invoke(await loadBackground(), {
        type: 'REDOWNLOAD_HISTORY_ENTRY',
        entryId: 'instant-history',
      });

      expect(response).toMatchObject({ failure: { code: 'INSTANT_NOT_ACTIVE' } });
      expect(fakeBrowserObj.fakeBrowser.downloads.download).not.toHaveBeenCalled();
      expect(fakeBrowserObj.fakeBrowser.storage.remove).not.toHaveBeenCalled();
    });

    it('preserves authentication failure identity while refreshing Instant History', async () => {
      fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(historyStore('instant-media'));
      globalThis.fetch = fetchMock(async () => jsonResponse({}, 401));

      const response = await invoke(await loadBackground(), {
        type: 'REDOWNLOAD_HISTORY_ENTRY',
        entryId: 'instant-history',
      });

      expect(response).toMatchObject({ failure: { code: 'IG_NOT_AUTHENTICATED' } });
      expect(fakeBrowserObj.fakeBrowser.downloads.download).not.toHaveBeenCalled();
    });
  });

  // ── FETCH_MEDIA (shortcode fallback) ─────────────────────────────────────

  describe('FETCH_INSTANTS', () => {
    it.each([
      ['photo', 'instants-photo.json', 3],
      ['video', 'instants-video.json', 1],
      ['empty', 'instants-empty.json', 0],
      ['unknown typename', 'instants-unknown.json', 0],
    ])('loads the sanitized %s fixture', async (_label, name, expectedCount) => {
      const fixture = instantFixture(name);
      globalThis.fetch = fetchMock(async () => jsonResponse(fixture));
      const response = (await invoke(await loadBackground(), { type: 'FETCH_INSTANTS' })) as {
        media?: unknown[];
        failure?: unknown;
      };
      expect(response.failure).toBeUndefined();
      expect(response.media).toHaveLength(expectedCount);
      const [input, init] = vi.mocked(globalThis.fetch).mock.calls[0]!;
      expect(input).toBe(
        protocolConfig.operations.instantsFeed?.candidates[0]?.requests[0]?.endpoint
      );
      expect(init?.headers).toEqual(
        expect.objectContaining({
          'X-IG-App-ID': protocolConfig.operations.instantsFeed?.appId,
          'X-FB-Friendly-Name': 'IGQuickSnapGetQuickSnapsQuery',
          'X-CSRFToken': 'current-csrf-token',
        })
      );
      expect(fakeBrowserObj.fakeBrowser.cookies.get).toHaveBeenCalledWith({
        url: 'https://www.instagram.com/',
        name: 'csrftoken',
      });
      const body = init?.body;
      expect(body).toBeInstanceOf(URLSearchParams);
      if (!(body instanceof URLSearchParams)) throw new Error('Expected an Instant form body');
      expect(new Set(body.keys())).toEqual(
        new Set(['fb_api_req_friendly_name', 'client_doc_id', 'variables', 'server_timestamps'])
      );
      expect(body.toString()).not.toContain('seen');
    });

    it.each([
      ['instants-photo.json', 'https://sanitized.invalid/media/51/instant-image'],
      ['instants-video.json', 'https://sanitized.invalid/media/52/instant-video'],
    ])('selects the verified candidate policy for %s', async (name, url) => {
      const fixture = instantFixture(name) as {
        data: {
          xdt_get_quick_snaps: {
            items_ordered_by_time: { user?: { username?: string } }[];
          };
        };
      };
      // The fixture pseudonym is read rather than hardcoded: sanitizer numbering is batch-wide,
      // so adding any fixture renumbers it.
      const username =
        fixture.data.xdt_get_quick_snaps.items_ordered_by_time[0]?.user?.username?.toLowerCase();
      expect(username).toBeDefined();
      globalThis.fetch = fetchMock(async () => jsonResponse(fixture));
      const response = (await invoke(await loadBackground(), { type: 'FETCH_INSTANTS' })) as {
        media?: { url: string; creatorUsername?: string }[];
      };
      expect(response.media?.[0]).toMatchObject({ url, creatorUsername: username });
    });

    it('fails loudly for an invalid known shape and DASH-only video', async () => {
      for (const [name, code] of [
        ['instants-invalid-known.json', 'IG_RESPONSE_SHAPE_UNKNOWN'],
        ['instants-dash-only.json', 'MEDIA_DASH_ONLY_UNSUPPORTED'],
      ] as const) {
        vi.resetModules();
        fakeBrowserObj = makeFakeBrowser();
        globalThis.browser = fakeBrowserObj.fakeBrowser;
        const fixture = instantFixture(name);
        globalThis.fetch = fetchMock(async () => jsonResponse(fixture));
        const response = (await invoke(await loadBackground(), { type: 'FETCH_INSTANTS' })) as {
          failure?: { code: string };
        };
        expect(response.failure?.code).toBe(code);
      }
    });
  });

  describe('FETCH_MEDIA shortcode fallback', () => {
    it.each([
      [401, 'IG_NOT_AUTHENTICATED'],
      [403, 'IG_ACCESS_FORBIDDEN'],
      [429, 'IG_RATE_LIMITED'],
    ] as const)('does not try GraphQL after REST returns %i', async (status, code) => {
      installFetchSequence([new Response(null, { status })]);
      const result = await invoke(await loadBackground(), {
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/p/terminal1/',
      });
      expect(result).toMatchObject({ failure: { code } });
      expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    });

    it('tries the next configured request when the first response has no node', async () => {
      const fallbackMedia = {
        data: {
          xdt_shortcode_media: {
            __typename: 'XDTGraphImage',
            shortcode: 'fallback1',
            display_url: 'https://cdn.instagram.com/fallback.jpg',
          },
        },
      };
      installFetchSequence([
        new Response(null, { status: 503 }),
        missingShortcodeResponse(),
        jsonResponse(fallbackMedia),
      ]);

      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/p/fallback1/',
      })) as {
        media: { url: string; type: string; filenameHint: string; previewUrl?: string }[];
        failure: undefined;
      };

      expect(result.failure).toBeUndefined();
      expect(result.media).toHaveLength(1);
      expect(result.media[0]?.url).toBe('https://cdn.instagram.com/fallback.jpg');
      expectConfiguredShortcodeCall(1);
    });

    it('tries the next configured request when the first response is non-json', async () => {
      const fallbackMedia = {
        data: {
          xdt_shortcode_media: {
            __typename: 'XDTGraphVideo',
            shortcode: 'fallback2',
            video_url: 'https://cdn.instagram.com/fallback.mp4',
            display_url: 'https://cdn.instagram.com/fallback.jpg',
          },
        },
      };
      installFetchSequence([
        new Response(null, { status: 503 }),
        new Response('<!doctype html>', { status: 200 }),
        jsonResponse(fallbackMedia),
      ]);

      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/reel/fallback2/',
      })) as {
        media: { url: string; type: string; filenameHint: string; previewUrl?: string }[];
        failure: undefined;
      };

      expect(result.failure).toBeUndefined();
      expect(result.media[0]?.type).toBe('video');
      expect(result.media[0]?.url).toBe('https://cdn.instagram.com/fallback.mp4');
      expect(apiCalls()).toHaveLength(3);
      expectConfiguredShortcodeCall(1);
    });

    it('tries the next configured candidate after exhausting the first candidate', async () => {
      const fallbackMedia = {
        data: {
          xdt_shortcode_media: {
            __typename: 'XDTGraphSidecar',
            shortcode: 'newdoc1',
            edge_sidecar_to_children: {
              edges: [
                {
                  node: {
                    __typename: 'XDTGraphImage',
                    shortcode: 'newdoc1child',
                    display_url: 'https://cdn.instagram.com/newdoc.jpg',
                  },
                },
              ],
            },
          },
        },
      };
      const firstRequest = configuredShortcodeRequests[0];
      if (!firstRequest) throw new Error('No configured shortcode requests');
      const nextCandidateIndex = configuredShortcodeRequests.findIndex(
        configured => configured.candidate.id !== firstRequest.candidate.id
      );
      if (nextCandidateIndex < 1) throw new Error('No shortcode fallback candidate configured');
      installFetchSequence([
        new Response(null, { status: 503 }),
        ...configuredShortcodeRequests
          .slice(0, nextCandidateIndex)
          .map(() => missingShortcodeResponse()),
        jsonResponse(fallbackMedia),
      ]);

      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/p/newdoc1/',
      })) as {
        media: { url: string; type: string; filenameHint: string; previewUrl?: string }[];
        failure: undefined;
      };

      expect(result.failure).toBeUndefined();
      expect(result.media[0]?.url).toBe('https://cdn.instagram.com/newdoc.jpg');
      expect(apiCalls()).toHaveLength(nextCandidateIndex + 2);
      expectConfiguredShortcodeCall(nextCandidateIndex);
    });

    it('surfaces the last failure when every configured shortcode request fails', async () => {
      installFetchSequence([
        new Response(null, { status: 503 }),
        ...configuredShortcodeRequests.map((_, index) =>
          index === configuredShortcodeRequests.length - 1
            ? new Response(null, { status: 403 })
            : missingShortcodeResponse()
        ),
      ]);

      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/p/forbidden1/',
      })) as { media: undefined; failure: { code: string } };

      expect(result.media).toBeUndefined();
      expect(result.failure.code).toBe('IG_ACCESS_FORBIDDEN');
      expect(apiCalls()).toHaveLength(configuredShortcodeRequests.length + 1);
    });

    it('surfaces malformed shortcode responses when every fallback is empty', async () => {
      installFetchSequence([
        new Response(null, { status: 503 }),
        ...configuredShortcodeRequests.map((_, index) =>
          index === 0 ? jsonResponse({ data: [] }) : missingShortcodeResponse()
        ),
      ]);

      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/p/broken1/',
      })) as { media: undefined; failure: { code: string } };

      expect(result.media).toBeUndefined();
      expect(result.failure.code).toBe('IG_RESPONSE_SHAPE_UNKNOWN');
      expect(apiCalls()).toHaveLength(configuredShortcodeRequests.length + 1);
    });

    it('surfaces known shortcode nodes that have no usable media url', async () => {
      installFetchSequence([
        new Response(null, { status: 503 }),
        jsonResponse({
          data: {
            xdt_shortcode_media: {
              __typename: 'XDTGraphImage',
              shortcode: 'emptyimage1',
            },
          },
        }),
      ]);

      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/p/emptyimage1/',
      })) as { media: undefined; failure: { code: string } };

      expect(result.media).toBeUndefined();
      expect(result.failure.code).toBe('IG_RESPONSE_SHAPE_UNKNOWN');
      expect(apiCalls()).toHaveLength(2);
    });

    it('reports a missing post when Instagram calls its media ID invalid', async () => {
      installFetchSequence([
        jsonResponse({ message: 'Invalid media_id 3993125428256372249', status: 'fail' }, 400),
      ]);

      const listener = await loadBackground();
      const result = (await invoke(listener, {
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/p/DdqbmumzPYZ/',
      })) as { media: undefined; failure: { code: string } };

      expect(result.failure.code).toBe('SOURCE_MEDIA_NOT_FOUND');
      expect(apiCalls()).toHaveLength(1);
    });
  });

  // ── Media transfer and history failures ───────────────────────────────────

  describe('typed failures on the media-transfer and history paths', () => {
    it.each(['GET_PREVIEW_URL', 'FETCH_VIDEO_BLOB'] as const)(
      'reports an expired media link from %s as a typed failure',
      async type => {
        globalThis.fetch = fetchMock(async () => new Response('', { status: 403 }));

        const result = await invoke(await loadBackground(), {
          type,
          url: 'https://cdn.instagram.com/signed.mp4',
        });

        expect(result).toMatchObject({
          failure: { code: 'MEDIA_URL_EXPIRED', phase: 'media-transfer', scope: 'item' },
        });
      }
    );

    it('reports a history store written by a newer build as a typed failure', async () => {
      fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue({
        'download-history': { version: 999, entries: [] },
      });

      const result = await invoke(await loadBackground(), { type: 'GET_DOWNLOAD_HISTORY' });

      expect(result).toMatchObject({
        entries: [],
        failure: { code: 'HISTORY_VERSION_UNSUPPORTED', phase: 'history', scope: 'batch' },
      });
    });

    it('reports a missing history entry as a typed failure', async () => {
      const result = await invoke(await loadBackground(), {
        type: 'REDOWNLOAD_HISTORY_ENTRY',
        entryId: 'not-a-real-entry',
      });

      expect(result).toMatchObject({ failure: { code: 'HISTORY_ENTRY_NOT_FOUND' } });
    });
  });

  describe('FETCH_MEDIA story', () => {
    const storyUrl = 'https://www.instagram.com/stories/instagram/';
    const storyReels = {
      data: {
        xdt_api__v1__feed__reels_media: {
          reels_media: [
            {
              id: '4242',
              items: [
                {
                  __typename: 'XDTMediaDict',
                  pk: '99',
                  media_type: 1,
                  taken_at: 1_700_000_000,
                  expiring_at: 1_700_086_400,
                  original_width: 1,
                  original_height: 1,
                  image_versions2: {
                    candidates: [
                      { url: 'https://sanitized.invalid/story.jpg', width: 1, height: 1 },
                    ],
                  },
                },
              ],
            },
          ],
        },
      },
    };

    it('returns Story expiry through native inspect', async () => {
      const raw: unknown = JSON.parse(
        readFileSync(join(import.meta.dirname, 'effect/__fixtures__/story.json'), 'utf8')
      );
      const { reels_media } =
        Schema.decodeUnknownSync(ReelsMediaResponseSchema)(raw).data.xdt_api__v1__feed__reels_media;
      const payload = {
        data: {
          xdt_api__v1__feed__reels_media: {
            reels_media: reels_media.map(reel => ({
              ...reel,
              items: reel.items.map(item => ({ ...item, expiring_at: 1_700_000_000 })),
            })),
          },
        },
      };
      globalThis.fetch = lookupFetchMock({
        posts: () => jsonResponse(postsOf({ pk: '4242', username: 'instagram' })),
        other: () => jsonResponse(payload),
      });
      await loadBackground();
      const request = Schema.decodeUnknownSync(Request)({
        version: PROTOCOL_VERSION,
        requestId: crypto.randomUUID(),
        command: Inspect.make({ sourceUrl: storyUrl }),
      });
      fakeBrowserObj.getNativeMessageListener()?.(Schema.encodeSync(Request)(request));
      await vi.waitFor(() => {
        const terminal = fakeBrowserObj.nativeMessages
          .map(message => Schema.decodeUnknownSync(Event)(message))
          .find(({ event }) => event._tag === 'Completed');
        expect(terminal?.event._tag).toBe('Completed');
        if (terminal?.event._tag !== 'Completed' || terminal.event.result._tag !== 'InspectResult')
          throw new Error('Expected an inspect result');
        expect(terminal.event.result.items.length).toBeGreaterThan(0);
        for (const item of terminal.event.result.items)
          expect(item.expiresAt).toBe('2023-11-14T22:13:20.000Z');
      });
    });

    it('requests a Highlight by its prefixed reel ID and names it by the bare ID', async () => {
      const highlightReels = structuredClone(storyReels);
      highlightReels.data.xdt_api__v1__feed__reels_media.reels_media[0]!.id = 'highlight:17900';
      const fetchSpy = lookupFetchMock({
        posts: () => jsonResponse(postsOf()),
        other: () => jsonResponse(highlightReels),
      });
      globalThis.fetch = fetchSpy;

      const listener = await loadBackground();
      const result = await invoke(listener, {
        type: 'FETCH_MEDIA',
        url: 'https://www.instagram.com/stories/highlights/17900/',
      });

      expect(result).toMatchObject({ media: [{ filenameHint: '17900_99' }] });
      const reels = vi
        .mocked(fetchSpy)
        .mock.calls.map(([, init]) => bodyOf(init))
        .find(body => body.includes('reel_ids_arr'));
      expect(JSON.parse(new URLSearchParams(reels).get('variables')!)).toMatchObject({
        reel_ids_arr: ['highlight:17900'],
      });
    });

    it('preserves a username lookup rate limit', async () => {
      globalThis.fetch = fetchMock(async () => jsonResponse({}, 429));

      const listener = await loadBackground();
      const result = await invoke(listener, { type: 'FETCH_MEDIA', url: storyUrl });

      expect(result).toMatchObject({ failure: { code: 'IG_RATE_LIMITED' } });
    });

    it('takes the account ID from its own Post, not a collab owner', async () => {
      const fetchSpy = lookupFetchMock({
        posts: () =>
          jsonResponse(
            postsOf({ pk: '7', username: 'collaborator' }, { pk: '4242', username: 'Instagram' })
          ),
        other: () => jsonResponse(storyReels),
      });
      globalThis.fetch = fetchSpy;

      const listener = await loadBackground();
      const result = await invoke(listener, { type: 'FETCH_MEDIA', url: storyUrl });

      expect(result).toMatchObject({ media: [{ type: 'image' }] });
      const reels = vi
        .mocked(fetchSpy)
        .mock.calls.map(([, init]) => bodyOf(init))
        .find(body => body.includes('reel_ids_arr'));
      expect(JSON.parse(new URLSearchParams(reels).get('variables')!)).toMatchObject({
        reel_ids_arr: ['4242'],
      });
    });

    it('reads the account ID from the profile page when the account has no Posts', async () => {
      globalThis.fetch = lookupFetchMock({
        posts: () => jsonResponse(postsOf()),
        page: () => new Response('{"page_id":"profilePage_4242","profile_id":"4242"}'),
        other: () => jsonResponse(storyReels),
      });

      const listener = await loadBackground();
      const result = await invoke(listener, { type: 'FETCH_MEDIA', url: storyUrl });

      expect(result).toMatchObject({ media: [{ type: 'image' }] });
    });

    it('sends no lookup without a token when Instagram refuses its home page', async () => {
      const fetchSpy = lookupFetchMock({
        home: () => new Response('', { status: 429 }),
        posts: () => jsonResponse(postsOf({ pk: '4242', username: 'instagram' })),
      });
      globalThis.fetch = fetchSpy;

      const listener = await loadBackground();
      const result = await invoke(listener, { type: 'FETCH_MEDIA', url: storyUrl });

      expect(result).toMatchObject({ failure: { code: 'IG_RATE_LIMITED' } });
      expect(vi.mocked(fetchSpy).mock.calls.some(([, init]) => bodyOf(init) !== '')).toBe(false);
    });

    it.each([storyUrl, 'https://www.instagram.com/instagram/'])(
      'reports an unresolved username for %s when no lookup knows the account',
      async url => {
        globalThis.fetch = lookupFetchMock({
          posts: () =>
            jsonResponse({
              errors: [
                {
                  message: 'A server error field_exception occured.',
                  path: ['xdt_api__v1__feed__user_timeline_graphql_connection'],
                },
              ],
              extensions: { is_final: true },
            }),
          page: () => new Response('<!DOCTYPE html><title>Instagram</title>'),
        });

        const listener = await loadBackground();
        const result = await invoke(listener, { type: 'FETCH_MEDIA', url });

        expect(result).toMatchObject({ failure: { code: 'SOURCE_USERNAME_UNRESOLVED' } });
      }
    );

    it('reports an unknown shape when the Posts query fails elsewhere', async () => {
      globalThis.fetch = lookupFetchMock({
        posts: () => jsonResponse({ errors: [{ message: 'Unknown doc_id' }] }),
        page: () => new Response('{"page_id":"profilePage_4242","profile_id":"4242"}'),
      });

      const listener = await loadBackground();
      const result = await invoke(listener, { type: 'FETCH_MEDIA', url: storyUrl });

      expect(result).toMatchObject({ failure: { code: 'IG_RESPONSE_SHAPE_UNKNOWN' } });
    });
  });

  // ── FETCH_MEDIA (profile) ─────────────────────────────────────────────────

  describe('FETCH_MEDIA profile', () => {
    const profileUrl = 'https://www.instagram.com/someuser/';
    const COVER_URL = 'https://cdn.instagram.com/crop2.jpg';
    const profile = (user: Record<string, unknown>) => () =>
      jsonResponse({ data: { user: { id: '999', pk: '999', username: 'someuser', ...user } } });

    function mockProfileFetch(routes: Partial<LookupRoutes> & { tray?: () => Response }) {
      const fetchSpy = lookupFetchMock({
        posts: () => jsonResponse(postsOf({ pk: '999', username: 'someuser' })),
        profile: profile({
          profile_pic_url: 'https://cdn.instagram.com/pic_s150.jpg',
          hd_profile_pic_url_info: { url: 'https://cdn.instagram.com/pic_hd.jpg' },
        }),
        other: url =>
          url.includes('/highlights_tray/')
            ? (routes.tray?.() ?? jsonResponse({ tray: [] }))
            : jsonResponse({}, 500),
        ...routes,
      });
      globalThis.fetch = fetchSpy;
      return fetchSpy;
    }

    it('returns avatar + highlight covers in one response', async () => {
      mockProfileFetch({
        tray: () =>
          jsonResponse({
            tray: [
              {
                id: 'highlight:17900123',
                title: 'Travel',
                cover_media: {
                  full_image_version: {
                    url: 'https://cdn.instagram.com/full1.jpg',
                    width: 1080,
                    height: 1920,
                  },
                  cropped_image_version: {
                    url: 'https://cdn.instagram.com/crop1.jpg',
                    width: 1080,
                    height: 1080,
                  },
                },
              },
              {
                id: 17900456,
                cover_media: {
                  cropped_image_version: { url: 'https://cdn.instagram.com/crop2.jpg' },
                },
              },
            ],
          }),
      });

      const listener = await loadBackground();
      const result = (await invoke(listener, { type: 'FETCH_MEDIA', url: profileUrl })) as {
        media: { url: string; type: string; filenameHint: string; previewUrl?: string }[];
        failure: undefined;
      };

      expect(result.failure).toBeUndefined();
      expect(result.media).toHaveLength(3);
      expect(result.media[0]).toMatchObject({
        url: 'https://cdn.instagram.com/pic_hd.jpg',
        filenameHint: 'someuser_profile',
      });
      expect(result.media[1]?.url).toBe('https://cdn.instagram.com/full1.jpg');
      expect(result.media[1]?.previewUrl).toBe('https://cdn.instagram.com/crop1.jpg');
      expect(result.media[1]).toMatchObject({ width: 1080, height: 1080 });
      expect(result.media[1]?.filenameHint).toBe('someuser_highlight_travel_17900123');
      expect(result.media[2]?.url).toBe('https://cdn.instagram.com/crop2.jpg');
      expect(result.media[2]?.previewUrl).toBeUndefined();
      expect(result.media[2]?.filenameHint).toBe('someuser_highlight_untitled_17900456');
    });

    it('returns Highlight covers for a profile without a picture', async () => {
      mockProfileFetch({
        profile: profile({ profile_pic_url: null }),
        tray: () =>
          jsonResponse({
            tray: [{ id: 17900456, cover_media: { cropped_image_version: { url: COVER_URL } } }],
          }),
      });

      const listener = await loadBackground();
      const result = await invoke(listener, { type: 'FETCH_MEDIA', url: profileUrl });

      expect(result).toMatchObject({ media: [{ url: COVER_URL }] });
      expect(result).not.toHaveProperty('failure');
    });

    it('still returns avatar when highlights_tray fetch fails (swallowed)', async () => {
      mockProfileFetch({ tray: () => jsonResponse({}, 403) });
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

      const listener = await loadBackground();
      const result = (await invoke(listener, { type: 'FETCH_MEDIA', url: profileUrl })) as {
        media: { url: string }[];
        failure: undefined;
      };

      expect(result.failure).toBeUndefined();
      expect(result.media).toHaveLength(1);
      expect(result.media[0]?.url).toBe('https://cdn.instagram.com/pic_hd.jpg');
      expect(warnSpy).toHaveBeenCalledWith('highlights_tray failed:', expect.anything());
      warnSpy.mockRestore();
    });

    it('looks the account up with the signed-in session', async () => {
      const fetchSpy = mockProfileFetch({});

      const listener = await loadBackground();
      await invoke(listener, { type: 'FETCH_MEDIA', url: profileUrl });

      const lookup = vi
        .mocked(fetchSpy)
        .mock.calls.find(([, init]) => bodyOf(init).includes(PROFILE_POSTS_ID));
      expect(lookup?.[1]).toMatchObject({ credentials: 'include' });
    });

    it('reports an unresolved username when the profile names another account', async () => {
      mockProfileFetch({ profile: profile({ id: '1000', pk: '1000' }) });

      const listener = await loadBackground();
      const result = await invoke(listener, { type: 'FETCH_MEDIA', url: profileUrl });
      expect(result).toMatchObject({ failure: { code: 'SOURCE_USERNAME_UNRESOLVED' } });
    });

    describe('Avatar history re-download', () => {
      const avatarReceipt = (mediaId: string) => ({
        'download-history': {
          version: 4,
          entries: [
            {
              id: 'avatar-history',
              origin: { kind: 'source', sourceUrl: profileUrl, sourceKind: 'profile' },
              itemIndex: 0,
              mediaId,
              mediaType: 'image',
              filenameHint: 'someuser_profile',
              exportMode: 'direct',
              downloadedAt: 1,
              outcome: 'accepted',
            },
          ],
        },
      });

      it('downloads the recorded picture while the profile still shows it', async () => {
        mockProfileFetch({});
        fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(
          avatarReceipt('profile-avatar:someuser:pic_s150')
        );

        const response = await invoke(await loadBackground(), {
          type: 'REDOWNLOAD_HISTORY_ENTRY',
          entryId: 'avatar-history',
        });

        expect(response).toMatchObject({ results: [{ status: 'started' }] });
        expect(fakeBrowserObj.fakeBrowser.downloads.download).toHaveBeenCalledWith(
          expect.objectContaining({ url: 'https://cdn.instagram.com/pic_hd.jpg' })
        );
      });

      it('reports a download recorded at time 0 as the latest one', async () => {
        mockProfileFetch({});
        const store = avatarReceipt('profile-avatar:someuser:pic_s150');
        store['download-history'].entries[0]!.downloadedAt = 0;
        fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(store);

        const result = await invoke(await loadBackground(), {
          type: 'FETCH_MEDIA',
          url: profileUrl,
        });

        expect(result).toMatchObject({
          media: [{ history: { downloaded: true, count: 1, latestDownloadedAt: 0 } }],
        });
      });

      it.each([
        ['an older picture', 'profile-avatar:someuser:pic_old'],
        ['no picture, as older receipts do', 'profile-avatar:someuser'],
      ])('reports a changed Avatar for a receipt naming %s', async (_, mediaId) => {
        mockProfileFetch({});
        fakeBrowserObj.fakeBrowser.storage.get.mockResolvedValue(avatarReceipt(mediaId));

        const response = await invoke(await loadBackground(), {
          type: 'REDOWNLOAD_HISTORY_ENTRY',
          entryId: 'avatar-history',
        });

        expect(response).toMatchObject({ failure: { code: 'WATCH_AVATAR_CHANGED' } });
        expect(fakeBrowserObj.fakeBrowser.downloads.download).not.toHaveBeenCalled();
      });
    });
  });
});
