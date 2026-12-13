import { Blob as FetchBlob } from 'node:buffer';
import { vi } from 'vite-plus/test';
import {
  pageReadResultEvent,
  WHATSAPP_PAGE_READER,
  type WhatsAppPageReadRequest,
} from '../whatsapp/page-reader.ts';

export const MP4_HEAD = [0, 0, 0, 0x18, 0x66, 0x74, 0x79, 0x70];

export function mp4File(length: number): Uint8Array<ArrayBuffer> {
  return new Uint8Array(length).map((_, index) => MP4_HEAD[index] ?? index);
}

export function rangeResponse(file: Uint8Array, start: number, end: number, total = file.length) {
  return new Response(file.slice(start, end + 1), {
    status: 206,
    headers: {
      'Content-Type': 'application/octet-stream',
      'Content-Range': `bytes ${start}-${end}/${total}`,
    },
  });
}

function requestedStart(init: RequestInit | undefined): number {
  const range = new Headers(init?.headers).get('range');
  return range ? Number(/^bytes=(\d+)-$/u.exec(range)?.[1]) : 0;
}

export function servePageMedia(file: Uint8Array, rangeSize: number) {
  vi.stubGlobal('Blob', FetchBlob);
  const blobs = new Map<string, Blob>();
  const createObjectURL = vi.fn((blob: Blob) => {
    const url = `blob:${location.origin}/${crypto.randomUUID()}`;
    blobs.set(url, blob);
    return url;
  });
  const revokeObjectURL = vi.fn((url: string) => blobs.delete(url));
  vi.stubGlobal('URL', Object.assign(class extends URL {}, { createObjectURL, revokeObjectURL }));
  const fetchMedia = vi.fn((input: string, init?: RequestInit) => {
    const blob = blobs.get(input);
    if (blob) return Promise.resolve(new Response(blob));
    const start = requestedStart(init);
    return Promise.resolve(
      rangeResponse(file, start, Math.min(start + rangeSize, file.length) - 1)
    );
  });
  vi.stubGlobal('fetch', fetchMedia);
  return { blobs, createObjectURL, revokeObjectURL, fetchMedia };
}

export function requestedRanges(fetchMedia: ReturnType<typeof servePageMedia>['fetchMedia']) {
  return fetchMedia.mock.calls.map(([, init]) => new Headers(init?.headers).get('range'));
}

export function requestPageRead(source: unknown, id = crypto.randomUUID()): Promise<string> {
  return new Promise(resolve => {
    document.addEventListener(
      pageReadResultEvent(id),
      event => resolve(event instanceof CustomEvent ? String(event.detail) : ''),
      { once: true }
    );
    document.dispatchEvent(
      new CustomEvent(WHATSAPP_PAGE_READER.requestEvent, {
        detail: JSON.stringify({ id, source }),
      })
    );
  });
}

export function answerPageRead(id: string, url: string): void {
  document.dispatchEvent(new CustomEvent(pageReadResultEvent(id), { detail: url }));
}

export function onNextPageRead(handle: (request: WhatsAppPageReadRequest) => void): void {
  document.addEventListener(
    WHATSAPP_PAGE_READER.requestEvent,
    event => {
      if (event instanceof CustomEvent && typeof event.detail === 'string')
        handle(JSON.parse(event.detail));
    },
    { once: true }
  );
}
