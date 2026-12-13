// @vitest-environment jsdom

import { runInThisContext } from 'node:vm';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import {
  mp4File,
  rangeResponse,
  requestedRanges,
  requestPageRead,
  servePageMedia,
} from '../test/whatsapp-page-media.ts';
import { installWhatsAppPageReader, WHATSAPP_PAGE_READER } from './page-reader.ts';

const SOURCE = '/stream/video?key=status';

const injectReader: typeof installWhatsAppPageReader = runInThisContext(
  `(${installWhatsAppPageReader.toString()})`
);

async function bytesAt(url: string, blobs: Map<string, Blob>): Promise<number[]> {
  const blob = blobs.get(url);
  if (!blob) throw new Error(`no page blob at ${url}`);
  return [...new Uint8Array(await blob.arrayBuffer())];
}

describe('WhatsApp page reader, injected from its own source text', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('joins every range the service worker serves into one page blob', async () => {
    const file = mp4File(10);
    const { blobs, fetchMedia } = servePageMedia(file, 4);
    injectReader(WHATSAPP_PAGE_READER);

    const url = await requestPageRead(SOURCE);

    expect(await bytesAt(url, blobs)).toEqual([...file]);
    expect(requestedRanges(fetchMedia)).toEqual([null, 'bytes=4-', 'bytes=8-']);
  });

  it('reads a whole 200 response in one request', async () => {
    const file = mp4File(6);
    const { blobs, fetchMedia } = servePageMedia(file, 4);
    fetchMedia.mockResolvedValueOnce(new Response(file));
    injectReader(WHATSAPP_PAGE_READER);

    const url = await requestPageRead(SOURCE);

    expect(await bytesAt(url, blobs)).toEqual([...file]);
    expect(fetchMedia).toHaveBeenCalledOnce();
  });

  it('refuses a file longer than the media cap before reading further ranges', async () => {
    const { fetchMedia } = servePageMedia(mp4File(8), 8);
    fetchMedia.mockResolvedValueOnce(
      rangeResponse(mp4File(8), 0, 7, WHATSAPP_PAGE_READER.maxBytes + 1)
    );
    injectReader(WHATSAPP_PAGE_READER);

    await expect(requestPageRead(SOURCE)).resolves.toBe('');
    expect(fetchMedia).toHaveBeenCalledOnce();
  });

  it.each([
    ['skips ahead', 6, 9, 12],
    ['changes total length', 4, 7, 14],
  ])('refuses a range that %s', async (_case, start, end, total) => {
    const file = mp4File(14);
    const { fetchMedia } = servePageMedia(file, 4);
    fetchMedia
      .mockResolvedValueOnce(rangeResponse(file, 0, 3, 12))
      .mockResolvedValueOnce(rangeResponse(file, start, end, total));
    injectReader(WHATSAPP_PAGE_READER);

    await expect(requestPageRead(SOURCE)).resolves.toBe('');
  });

  it.each([
    ['a blob URL', 'blob:https://web.whatsapp.com/status'],
    ['another origin', 'https://media.example/status.mp4'],
    ['a non-string', 7],
  ])('fetches nothing for %s', async (_case, source) => {
    const { fetchMedia } = servePageMedia(mp4File(4), 4);
    injectReader(WHATSAPP_PAGE_READER);

    await expect(requestPageRead(source)).resolves.toBe('');
    expect(fetchMedia).not.toHaveBeenCalled();
  });

  it('answers one request and stops listening', async () => {
    const { fetchMedia } = servePageMedia(mp4File(4), 4);
    injectReader(WHATSAPP_PAGE_READER);
    await requestPageRead(SOURCE);

    void requestPageRead(SOURCE);

    expect(fetchMedia).toHaveBeenCalledOnce();
  });

  it('leaves requests to the newest reader', async () => {
    const { blobs, fetchMedia } = servePageMedia(mp4File(4), 4);
    injectReader({ ...WHATSAPP_PAGE_READER, maxBytes: 1 });
    injectReader(WHATSAPP_PAGE_READER);

    const url = await requestPageRead(SOURCE);

    expect(blobs.has(url)).toBe(true);
    expect(fetchMedia).toHaveBeenCalledOnce();
  });

  it('stops listening once its lifetime ends', () => {
    vi.useFakeTimers();
    const { fetchMedia } = servePageMedia(mp4File(4), 4);
    injectReader(WHATSAPP_PAGE_READER);

    vi.advanceTimersByTime(WHATSAPP_PAGE_READER.lifetimeMs);
    void requestPageRead(SOURCE);

    expect(fetchMedia).not.toHaveBeenCalled();
  });

  it('revokes its page copy once its lifetime ends', async () => {
    vi.useFakeTimers();
    const { blobs } = servePageMedia(mp4File(4), 4);
    injectReader(WHATSAPP_PAGE_READER);
    const url = await requestPageRead(SOURCE);

    vi.advanceTimersByTime(WHATSAPP_PAGE_READER.lifetimeMs);

    expect(blobs.has(url)).toBe(false);
  });

  it.each([
    ['before its next range', 10],
    ['as its last range arrives', 4],
  ])('abandons a read that runs past its lifetime %s', async (_case, length) => {
    vi.useFakeTimers();
    const file = mp4File(length);
    const { fetchMedia } = servePageMedia(file, 4);
    fetchMedia.mockImplementationOnce(() => {
      vi.setSystemTime(Date.now() + WHATSAPP_PAGE_READER.lifetimeMs);
      return Promise.resolve(rangeResponse(file, 0, 3));
    });
    injectReader(WHATSAPP_PAGE_READER);

    await expect(requestPageRead(SOURCE)).resolves.toBe('');
    expect(fetchMedia).toHaveBeenCalledOnce();
  });
});
