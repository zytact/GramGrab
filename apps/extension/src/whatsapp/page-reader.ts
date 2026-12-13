import { WHATSAPP_MAX_MEDIA_BYTES, WHATSAPP_TRANSFER_TIMEOUT_MS } from './limits.ts';

export interface WhatsAppPageReaderConfig {
  readonly requestEvent: string;
  readonly resultEvent: string;
  readonly maxBytes: number;
  readonly lifetimeMs: number;
}

export const WHATSAPP_PAGE_READER: WhatsAppPageReaderConfig = {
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

  const readWhole = async (source: string): Promise<Blob> => {
    const parts: Blob[] = [];
    let next = 0;
    let total: number | undefined;
    do {
      const response = await fetch(source, requestFrom(next));
      const part = await response.blob();
      const range = servedRange(response, part, next);
      if (!continuesFrom(range, next, total))
        throw new Error('The page served an unexpected range.');
      total = range.total;
      parts.push(part);
      next = range.end + 1;
    } while (next < total);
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

  const answer = (url: string) =>
    document.dispatchEvent(new CustomEvent(config.resultEvent, { detail: url }));

  const read = async (source: string) => {
    const url = URL.createObjectURL(await readWhole(source));
    setTimeout(() => URL.revokeObjectURL(url), config.lifetimeMs);
    answer(url);
  };

  const onRequest = (event: Event) => {
    stop();
    const source = event instanceof CustomEvent ? event.detail : undefined;
    if (typeof source === 'string' && isSameOriginPageUrl(source))
      read(source).catch(() => answer(''));
    else answer('');
  };

  const expiry = setTimeout(() => stop(), config.lifetimeMs);
  const stop = () => {
    clearTimeout(expiry);
    document.removeEventListener(config.requestEvent, onRequest);
  };

  document.addEventListener(config.requestEvent, onRequest);
}
