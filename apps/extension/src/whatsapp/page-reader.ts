import { WHATSAPP_MAX_MEDIA_BYTES, WHATSAPP_TRANSFER_TIMEOUT_MS } from './limits.ts';

export interface WhatsAppPageReaderConfig {
  readonly installEvent: string;
  readonly requestEvent: string;
  readonly resultEvent: string;
  readonly maxBytes: number;
  readonly lifetimeMs: number;
}

export interface WhatsAppPageReadRequest {
  readonly id: string;
  readonly source: string;
}

export function pageReadResultEvent(id: string): string {
  return `${WHATSAPP_PAGE_READER.resultEvent}:${id}`;
}

export const WHATSAPP_PAGE_READER: WhatsAppPageReaderConfig = {
  installEvent: 'gramgrab:whatsapp-page-reader-installed',
  requestEvent: 'gramgrab:whatsapp-page-read',
  resultEvent: 'gramgrab:whatsapp-page-read-result',
  maxBytes: WHATSAPP_MAX_MEDIA_BYTES,
  lifetimeMs: WHATSAPP_TRANSFER_TIMEOUT_MS,
};

export function installWhatsAppPageReader(config: WhatsAppPageReaderConfig): void {
  interface ByteRange {
    readonly start: number;
    readonly end: number;
    readonly total: number;
  }

  const servedRange = (response: Response, part: Blob, next: number): ByteRange | undefined => {
    if (response.status === 200 && next === 0)
      return { start: 0, end: part.size - 1, total: part.size };
    if (response.status !== 206) return undefined;
    const match = /^bytes (\d+)-(\d+)\/(\d+)$/u.exec(response.headers.get('content-range') ?? '');
    if (!match) return undefined;
    const [start, end, total] = [Number(match[1]), Number(match[2]), Number(match[3])];
    return start <= end && end < total && part.size === end - start + 1
      ? { start, end, total }
      : undefined;
  };

  const requestFrom = (next: number): RequestInit => ({
    credentials: 'same-origin',
    ...(next === 0 ? {} : { headers: { Range: `bytes=${next}-` } }),
  });

  const continuesFrom = (
    range: ByteRange | undefined,
    next: number,
    total: number | undefined
  ): range is ByteRange =>
    range !== undefined &&
    range.start === next &&
    range.total <= config.maxBytes &&
    range.total === (total ?? range.total);

  const deadline = Date.now() + config.lifetimeMs;

  const readWhole = async (source: string): Promise<Blob> => {
    const parts: Blob[] = [];
    let next = 0;
    let total: number | undefined;
    do {
      if (Date.now() >= deadline) throw new Error('The page read outlived its reader.');
      const response = await fetch(source, requestFrom(next));
      const part = await response.blob();
      const range = servedRange(response, part, next);
      if (!continuesFrom(range, next, total))
        throw new Error('The page served an unexpected range.');
      total = range.total;
      parts.push(part);
      next = range.end + 1;
    } while (next < total);
    if (Date.now() >= deadline) throw new Error('The page read outlived its reader.');
    return new Blob(parts, { type: parts[0]?.type ?? '' });
  };

  const isSameOriginPageUrl = (source: string): boolean => {
    try {
      const url = new URL(source, location.href);
      return url.protocol !== 'blob:' && url.origin === location.origin;
    } catch {
      return false;
    }
  };

  const detailOf = (event: Event): unknown => {
    if (!(event instanceof CustomEvent) || typeof event.detail !== 'string') return undefined;
    try {
      return JSON.parse(event.detail);
    } catch {
      return undefined;
    }
  };

  const requestOf = (event: Event): { id: string; source: unknown } | undefined => {
    const value = detailOf(event);
    return typeof value === 'object' &&
      value !== null &&
      'id' in value &&
      typeof value.id === 'string'
      ? { id: value.id, source: 'source' in value ? value.source : undefined }
      : undefined;
  };

  const read = async (source: unknown): Promise<string> => {
    if (typeof source !== 'string' || !isSameOriginPageUrl(source)) return '';
    const url = URL.createObjectURL(await readWhole(source));
    setTimeout(() => URL.revokeObjectURL(url), config.lifetimeMs);
    return url;
  };

  const onRequest = (event: Event) => {
    stop();
    const request = requestOf(event);
    if (!request) return;
    const answer = (url: string) =>
      document.dispatchEvent(
        new CustomEvent(`${config.resultEvent}:${request.id}`, { detail: url })
      );
    read(request.source).then(answer, () => answer(''));
  };

  const expiry = setTimeout(() => stop(), config.lifetimeMs);
  const stop = () => {
    clearTimeout(expiry);
    document.removeEventListener(config.requestEvent, onRequest);
    document.removeEventListener(config.installEvent, stop);
  };

  document.dispatchEvent(new CustomEvent(config.installEvent));
  document.addEventListener(config.installEvent, stop);
  document.addEventListener(config.requestEvent, onRequest);
}
