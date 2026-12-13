// @vitest-environment jsdom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  acquireVisibleStatusBytes,
  ControllerFailure,
  decodeControllerOutbound,
  installWhatsAppController,
  inspectVisibleStatus,
} from './controller-runtime.ts';
import { WHATSAPP_MAX_CHUNK_BYTES } from './limits.ts';
import {
  installWhatsAppPageReader,
  WHATSAPP_PAGE_READER,
  type WhatsAppPageReadRequest,
} from './page-reader.ts';
import {
  answerPageRead,
  MP4_HEAD,
  mp4File,
  onNextPageRead,
  servePageMedia,
} from '../test/whatsapp-page-media.ts';

function readyPhoto(document: Document) {
  const player = document.createElement('div');
  player.dataset.testid = 'status-player-uie';
  const backing = document.createElement('img');
  backing.src = 'data:image/jpeg;base64,backing';
  const foreground = document.createElement('img');
  foreground.src = 'blob:status-a';
  Object.defineProperty(foreground, 'complete', { configurable: true, value: true });
  Object.defineProperty(foreground, 'naturalWidth', { configurable: true, value: 640 });
  Object.defineProperty(foreground, 'naturalHeight', { configurable: true, value: 480 });
  player.append(backing, foreground);
  document.body.append(player);
  return { player, backing, foreground };
}

function readyVideo(document: Document) {
  const player = document.createElement('div');
  player.dataset.testid = 'status-player-uie';
  const video = document.createElement('video');
  video.dataset.testid = 'status-video';
  video.src = 'blob:status-video';
  video.poster = 'data:image/jpeg;base64,poster';
  Object.defineProperty(video, 'readyState', { configurable: true, value: 4 });
  Object.defineProperty(video, 'videoWidth', { configurable: true, value: 1280 });
  Object.defineProperty(video, 'videoHeight', { configurable: true, value: 720 });
  Object.defineProperty(video, 'duration', { configurable: true, value: 12.5 });
  player.append(video);
  document.body.append(player);
  return { player, video };
}

function streamedVideo(document: Document) {
  const { video } = readyVideo(document);
  video.src = '/stream/video?key=status';
  return video;
}

function readyCandidate(document: Document) {
  const observation = inspectVisibleStatus(document);
  if (observation.tag !== 'ready') throw new Error(`expected ready, got ${observation.tag}`);
  return observation.candidate;
}

function wrapWithMarker(document: Document, media: Element, marker: string) {
  const wrapper = document.createElement('div');
  wrapper.dataset.testid = marker;
  media.replaceWith(wrapper);
  wrapper.append(media);
  return wrapper;
}

describe('isolated WhatsApp foreground extraction', () => {
  beforeEach(() => document.body.replaceChildren());
  afterEach(() => vi.unstubAllGlobals());

  it('selects the foreground blob photo and excludes its data backing image', async () => {
    const { foreground } = readyPhoto(document);
    const observation = inspectVisibleStatus(document);
    expect(observation.tag).toBe('ready');
    if (observation.tag !== 'ready') return;
    expect(observation.candidate.media).toBe(foreground);

    const bytes = new Uint8Array([1, 2, 3, 4]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } }))
    );
    const acquired = await acquireVisibleStatusBytes(observation.candidate, document);
    expect(acquired.mimeType).toBe('image/jpeg');
    expect([...acquired.bytes]).toEqual([...bytes]);
  });

  it('selects the active video and never treats its poster as media', async () => {
    const { video } = readyVideo(document);
    const observation = inspectVisibleStatus(document);
    expect(observation.tag).toBe('ready');
    if (observation.tag !== 'ready') return;
    expect(observation.candidate.media).toBe(video);
    expect(observation.candidate.durationMs).toBe(12_500);

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(new Uint8Array([5, 6]), { headers: { 'Content-Type': 'video/mp4' } })
        )
    );
    const acquired = await acquireVisibleStatusBytes(observation.candidate, document);
    expect(acquired.mimeType).toBe('video/mp4');
  });

  it('recognizes a video whose stable marker moved to an ancestor wrapper', () => {
    const { video } = readyVideo(document);
    delete video.dataset.testid;
    wrapWithMarker(document, video, 'status-video');

    const observation = inspectVisibleStatus(document);
    expect(observation.tag).toBe('ready');
    if (observation.tag !== 'ready') return;
    expect(observation.candidate.media).toBe(video);
  });

  it('accepts a marked video served by the page-owned streaming endpoint', () => {
    const { video } = readyVideo(document);
    delete video.dataset.testid;
    video.src = '/stream/video?key=status';
    wrapWithMarker(document, video, 'status-video');

    const observation = inspectVisibleStatus(document);
    expect(observation.tag).toBe('ready');
    if (observation.tag !== 'ready') return;
    expect(observation.candidate.media).toBe(video);
    expect(new URL(observation.candidate.source).origin).toBe(document.location.origin);
  });

  it('scopes photo selection to the marked wrapper when the player retains other blobs', () => {
    const { player, backing, foreground } = readyPhoto(document);
    const marker = wrapWithMarker(document, backing, 'status-image');
    marker.append(foreground);
    const retained = document.createElement('img');
    retained.src = 'blob:retained-status';
    player.append(retained);

    const observation = inspectVisibleStatus(document);
    expect(observation.tag).toBe('ready');
    if (observation.tag !== 'ready') return;
    expect(observation.candidate.media).toBe(foreground);
  });

  it('waits for a stable loading photo before acquiring it', async () => {
    const { foreground } = readyPhoto(document);
    Object.defineProperty(foreground, 'complete', { configurable: true, value: false });
    Object.defineProperty(foreground, 'naturalWidth', { configurable: true, value: 0 });
    Object.defineProperty(foreground, 'naturalHeight', { configurable: true, value: 0 });
    const observation = inspectVisibleStatus(document);
    expect(observation.tag).toBe('not-ready');
    if (observation.tag !== 'not-ready') return;

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(new Uint8Array([1, 2]), { headers: { 'Content-Type': 'image/jpeg' } })
        )
    );
    globalThis.setTimeout(() => {
      Object.defineProperty(foreground, 'complete', { configurable: true, value: true });
      Object.defineProperty(foreground, 'naturalWidth', { configurable: true, value: 640 });
      Object.defineProperty(foreground, 'naturalHeight', { configurable: true, value: 480 });
    }, 10);

    await expect(acquireVisibleStatusBytes(observation.candidate, document)).resolves.toMatchObject(
      {
        mimeType: 'image/jpeg',
      }
    );
  });

  it('selects the final progressive layer of an unopened photo', () => {
    const player = document.createElement('div');
    player.dataset.testid = 'status-player-uie';
    player.innerHTML = `
      <div data-testid="media-url-provider">
        <div><img data-testid="status-image-thumbnail" src="data:image/jpeg;base64,thumb"></div>
        <div><div data-testid="status-image"><img src="blob:scan-1"></div></div>
        <div><div data-testid="status-image"><img src="blob:scan-2"></div></div>
        <div><div data-testid="status-image"><img src="blob:final"></div></div>
      </div>`;
    document.body.append(player);

    const observation = inspectVisibleStatus(document);
    if (observation.tag !== 'ready' && observation.tag !== 'not-ready')
      throw new Error(`expected a candidate, got ${observation.tag}`);
    expect(observation.candidate.source).toBe('blob:final');
  });

  it('classifies text and not-yet-downloaded photos despite cross-origin avatars', () => {
    const player = document.createElement('div');
    player.dataset.testid = 'status-player-uie';
    player.innerHTML = `
      <img src="https://avatars.example/a.jpg">
      <div data-testid="status-text"><img src="data:image/gif;base64,emoji"></div>`;
    document.body.append(player);
    expect(inspectVisibleStatus(document).tag).toBe('unsupported');

    player.innerHTML = `
      <img src="https://avatars.example/a.jpg">
      <img data-testid="status-image-thumbnail" src="data:image/jpeg;base64,thumb">`;
    expect(inspectVisibleStatus(document).tag).toBe('pending');
  });

  it('reports a format change when marked photos do not share one media provider', () => {
    const player = document.createElement('div');
    player.dataset.testid = 'status-player-uie';
    player.innerHTML = `
      <div data-testid="media-url-provider"><div data-testid="status-image"><img src="blob:a"></div></div>
      <div data-testid="media-url-provider"><div data-testid="status-image"><img src="blob:b"></div></div>`;
    document.body.append(player);

    expect(inspectVisibleStatus(document).tag).toBe('format-changed');
  });

  it('reports absent and unsupported players without scanning unrelated document media', () => {
    expect(inspectVisibleStatus(document)).toEqual({ tag: 'not-visible', reason: 'viewer-absent' });
    const player = document.createElement('div');
    player.dataset.testid = 'status-player-uie';
    player.textContent = 'STATUS_A';
    document.body.append(player);
    expect(inspectVisibleStatus(document)).toEqual({
      tag: 'unsupported',
      reason: 'unsupported-media',
    });
  });

  it('fails the advancement race rather than returning the next Status', async () => {
    const { foreground } = readyPhoto(document);
    const observation = inspectVisibleStatus(document);
    expect(observation.tag).toBe('ready');
    if (observation.tag !== 'ready') return;
    const fetchBlob = vi.fn().mockImplementation(() => {
      let first = true;
      const stream = new ReadableStream<Uint8Array>({
        pull(controller) {
          if (first) {
            first = false;
            controller.enqueue(new Uint8Array([1, 2]));
            foreground.src = 'blob:next-status';
          } else {
            controller.enqueue(new Uint8Array([3, 4]));
            controller.close();
          }
        },
      });
      return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'image/jpeg' } }));
    });
    vi.stubGlobal('fetch', fetchBlob);
    await expect(acquireVisibleStatusBytes(observation.candidate, document)).rejects.toMatchObject({
      reason: 'status-changed',
    } satisfies Partial<ControllerFailure>);
    expect(fetchBlob).toHaveBeenCalledExactlyOnceWith(
      'blob:status-a',
      expect.objectContaining({ credentials: 'same-origin' })
    );
  });

  it('validates controller outbound envelopes as closed canonical JSON', () => {
    const base = {
      protocolVersion: 1,
      requestId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      tag: 'CaptureChunk',
      sequence: 0,
      decodedLength: 1,
      payload: 'AQ==',
    };
    expect(decodeControllerOutbound(base)?.tag).toBe('CaptureChunk');
    expect(
      decodeControllerOutbound({
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        operationId: crypto.randomUUID(),
        tag: 'CaptureFailure',
        reason: 'not-visible',
      })?.tag
    ).toBe('CaptureFailure');
    expect(decodeControllerOutbound({ ...base, unexpected: true })).toBeUndefined();
    expect(decodeControllerOutbound({ ...base, payload: 'AQ' })).toBeUndefined();
    expect(decodeControllerOutbound({ ...base, payload: 'AR==' })).toBeUndefined();
    expect(decodeControllerOutbound({ ...base, payload: 'AAF=' })).toBeUndefined();
    expect(decodeControllerOutbound({ ...base, decodedLength: 2 })).toBeUndefined();
    expect(decodeControllerOutbound({ ...base, decodedLength: 2, payload: 'AAE=' })?.tag).toBe(
      'CaptureChunk'
    );
  });

  it('streams a happy-path capture with one acknowledged chunk and final guard validation', async () => {
    readyPhoto(document);
    const runtimeListeners = new Set<(port: unknown) => void>();
    const runtime = {
      runtime: {
        onConnect: {
          addListener: (listener: (port: unknown) => void) => runtimeListeners.add(listener),
          removeListener: (listener: (port: unknown) => void) => runtimeListeners.delete(listener),
        },
      },
    };
    const messageListeners = new Set<(message: unknown) => void>();
    const disconnectListeners = new Set<() => void>();
    let disconnected = false;
    const outgoing: unknown[] = [];
    const port = {
      name: 'gramgrab-whatsapp-capture-v1',
      postMessage: (message: unknown) => outgoing.push(message),
      disconnect: () => {
        disconnected = true;
        disconnectListeners.forEach(listener => listener());
      },
      onMessage: {
        addListener: (listener: (message: unknown) => void) => messageListeners.add(listener),
        removeListener: (listener: (message: unknown) => void) => messageListeners.delete(listener),
      },
      onDisconnect: {
        addListener: (listener: () => void) => disconnectListeners.add(listener),
        removeListener: (listener: () => void) => disconnectListeners.delete(listener),
      },
    };
    vi.stubGlobal('browser', runtime);
    vi.stubGlobal('location', {
      protocol: 'https:',
      hostname: 'web.whatsapp.com',
      port: '',
    });
    const bytes = new Uint8Array(WHATSAPP_MAX_CHUNK_BYTES + 3);
    bytes.set([1, 2, 3]);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(bytes, { headers: { 'Content-Type': 'image/jpeg' } }))
    );
    installWhatsAppController();
    expect(runtimeListeners.size).toBe(1);
    runtimeListeners.forEach(listener => listener(port));
    expect(messageListeners.size).toBe(1);
    const operationId = crypto.randomUUID();
    messageListeners.forEach(listener =>
      listener({
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        operationId,
        tag: 'CaptureStart',
        maxMediaBytes: 64 * 1024 * 1024,
        maxChunkBytes: 256 * 1024,
        maxChunks: 256,
        maxUnacknowledgedChunks: 1,
        idleTimeoutMs: 5_000,
        transferTimeoutMs: 30_000,
        retentionMs: 60_000,
      })
    );
    await vi.waitFor(() =>
      expect(
        outgoing.some(message => decodeControllerOutbound(message)?.tag === 'CaptureChunk')
      ).toBe(true)
    );
    const chunks = () =>
      outgoing
        .map(message => decodeControllerOutbound(message))
        .filter(
          (
            message
          ): message is Extract<
            ReturnType<typeof decodeControllerOutbound>,
            { tag: 'CaptureChunk' }
          > => message?.tag === 'CaptureChunk'
        );
    expect(chunks()).toHaveLength(1);
    const firstChunk = chunks()[0];
    if (!firstChunk) throw new Error('Expected first chunk');
    messageListeners.forEach(listener =>
      listener({
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        operationId,
        tag: 'ChunkAck',
        sequence: firstChunk.sequence,
      })
    );
    await vi.waitFor(() => expect(chunks()).toHaveLength(2));
    expect(chunks()[1]?.sequence).toBe(1);
    messageListeners.forEach(listener =>
      listener({
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        operationId,
        tag: 'ChunkAck',
        sequence: 1,
      })
    );
    await vi.waitFor(() =>
      expect(
        outgoing.some(message => decodeControllerOutbound(message)?.tag === 'CaptureComplete')
      ).toBe(true)
    );
    const complete = outgoing.find(
      message => decodeControllerOutbound(message)?.tag === 'CaptureComplete'
    );
    expect(decodeControllerOutbound(complete)).toMatchObject({
      tag: 'CaptureComplete',
      chunkCount: 2,
      byteLength: bytes.length,
    });
    messageListeners.forEach(listener =>
      listener({
        protocolVersion: 1,
        requestId: crypto.randomUUID(),
        operationId,
        tag: 'CaptureAccept',
        captureId: crypto.randomUUID(),
      })
    );
    expect(disconnected).toBe(true);
    expect(
      outgoing.some(message => decodeControllerOutbound(message)?.tag === 'CaptureFailure')
    ).toBe(false);
  });

  it('reads a stream video through the page reader and releases its page copy', async () => {
    streamedVideo(document);
    const file = mp4File(10);
    const { blobs, createObjectURL, revokeObjectURL } = servePageMedia(file, 4);
    installWhatsAppPageReader(WHATSAPP_PAGE_READER);

    const acquired = await acquireVisibleStatusBytes(readyCandidate(document), document);

    expect(acquired.mimeType).toBe('video/mp4');
    expect([...acquired.bytes]).toEqual([...file]);
    expect(revokeObjectURL).toHaveBeenCalledWith(createObjectURL.mock.results[0]?.value);
    expect(blobs.size).toBe(0);
  });

  it('rejects page bytes that are not MP4', async () => {
    streamedVideo(document);
    servePageMedia(new Uint8Array(10), 4);
    installWhatsAppPageReader(WHATSAPP_PAGE_READER);

    await expect(
      acquireVisibleStatusBytes(readyCandidate(document), document)
    ).rejects.toMatchObject({ reason: 'format-changed' });
  });

  it.each([
    ['an empty answer', ''],
    ['a blob URL from another origin', 'blob:https://media.example/status'],
  ])('fails the transfer when the page reader sends %s', async (_case, answer) => {
    streamedVideo(document);
    const { fetchMedia } = servePageMedia(mp4File(4), 4);
    onNextPageRead(({ id }) => answerPageRead(id, answer));

    await expect(
      acquireVisibleStatusBytes(readyCandidate(document), document)
    ).rejects.toMatchObject({ reason: 'transfer-failed' });
    expect(fetchMedia).not.toHaveBeenCalled();
  });

  it('never takes a late answer to an earlier, cancelled page read', async () => {
    streamedVideo(document);
    const file = mp4File(10);
    servePageMedia(file, 4);
    const cancelled = new AbortController();
    let earlier: WhatsAppPageReadRequest | undefined;
    onNextPageRead(request => {
      earlier = request;
      cancelled.abort();
    });
    await expect(
      acquireVisibleStatusBytes(readyCandidate(document), document, cancelled.signal)
    ).rejects.toMatchObject({ reason: 'cancelled' });
    const stale = URL.createObjectURL(new Blob([mp4File(6).reverse()]));
    onNextPageRead(() => {
      if (earlier) answerPageRead(earlier.id, stale);
    });
    installWhatsAppPageReader(WHATSAPP_PAGE_READER);

    const acquired = await acquireVisibleStatusBytes(readyCandidate(document), document);

    expect([...acquired.bytes]).toEqual([...file]);
  });

  it('fails with status-changed when the Status advances during the page read', async () => {
    const video = streamedVideo(document);
    servePageMedia(mp4File(10), 4);
    installWhatsAppPageReader(WHATSAPP_PAGE_READER);
    onNextPageRead(() => {
      video.src = '/stream/video?key=next-status';
    });

    await expect(
      acquireVisibleStatusBytes(readyCandidate(document), document)
    ).rejects.toMatchObject({ reason: 'status-changed' });
  });

  it.each([
    ['before the page read starts', (abort: AbortController) => abort.abort()],
    ['while the page reads', (abort: AbortController) => onNextPageRead(() => abort.abort())],
  ])('ends as cancelled when the capture is cancelled %s', async (_case, cancel) => {
    streamedVideo(document);
    const abort = new AbortController();
    cancel(abort);

    await expect(
      acquireVisibleStatusBytes(readyCandidate(document), document, abort.signal)
    ).rejects.toMatchObject({ reason: 'cancelled' });
  });

  it('rejects an octet-stream photo', async () => {
    readyPhoto(document);
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(new Uint8Array(MP4_HEAD), {
          headers: { 'Content-Type': 'application/octet-stream' },
        })
      )
    );

    await expect(
      acquireVisibleStatusBytes(readyCandidate(document), document)
    ).rejects.toMatchObject({ reason: 'format-changed' });
  });

  it('rejects a MIME and kind mismatch before any snapshot can be built', async () => {
    readyPhoto(document);
    const result = inspectVisibleStatus(document);
    if (result.tag !== 'ready') throw new Error('expected ready synthetic photo');
    const candidate = result.candidate;
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValue(
          new Response(new Uint8Array([1]), { headers: { 'Content-Type': 'video/mp4' } })
        )
    );
    await expect(acquireVisibleStatusBytes(candidate, document)).rejects.toMatchObject({
      reason: 'format-changed',
    });
  });
});
