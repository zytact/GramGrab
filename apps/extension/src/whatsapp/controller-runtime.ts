import { canonicalBase64ChunkLength, encodeBase64 } from './base64.ts';
import {
  WHATSAPP_IDLE_TIMEOUT_MS,
  WHATSAPP_MAX_CHUNK_BYTES,
  WHATSAPP_MAX_CHUNKS,
  WHATSAPP_MAX_DIMENSION,
  WHATSAPP_MAX_MEDIA_BYTES,
  WHATSAPP_MAX_UNACKNOWLEDGED_CHUNKS,
  WHATSAPP_MAX_VIDEO_DURATION_MS,
  WHATSAPP_MIN_DIMENSION,
  WHATSAPP_MIN_VIDEO_DURATION_MS,
  WHATSAPP_PHOTO_MIME_TYPES,
  WHATSAPP_PORT_NAME,
  WHATSAPP_PROTOCOL_VERSION,
  WHATSAPP_RETENTION_MS,
  WHATSAPP_TRANSFER_TIMEOUT_MS,
  WHATSAPP_VIDEO_MIME_TYPES,
  type WhatsAppMimeType,
} from './limits.ts';
import {
  pageReadResultEvent,
  WHATSAPP_PAGE_READER,
  type WhatsAppPageReadRequest,
} from './page-reader.ts';

const WHATSAPP_READINESS_TIMEOUT_MS = 4_000;

type WhatsAppMediaKind = 'photo' | 'video';

function isOneOf<T extends string>(values: readonly T[], value: string): value is T {
  return values.some(candidate => candidate === value);
}

function isWhatsAppMimeForKind(
  kind: WhatsAppMediaKind,
  mimeType: string
): mimeType is WhatsAppMimeType {
  return kind === 'video'
    ? isOneOf(WHATSAPP_VIDEO_MIME_TYPES, mimeType)
    : isOneOf(WHATSAPP_PHOTO_MIME_TYPES, mimeType);
}
export type VisibleStatusObservation =
  | { readonly tag: 'not-visible'; readonly reason: 'wrong-origin' | 'viewer-absent' }
  | { readonly tag: 'unsupported'; readonly reason: 'unsupported-media' }
  | { readonly tag: 'pending'; readonly reason: 'media-downloading' }
  | {
      readonly tag: 'not-ready';
      readonly reason: 'media-loading';
      readonly candidate: ForegroundCandidate;
    }
  | {
      readonly tag: 'format-changed';
      readonly shape: WhatsAppShapeEvidence;
    }
  | {
      readonly tag: 'ready';
      readonly candidate: ForegroundCandidate;
    };

export interface WhatsAppShapeEvidence {
  readonly playerCount: number;
  readonly imageCount: number;
  readonly blobImageCount: number;
  readonly dataImageCount: number;
  readonly videoCount: number;
  readonly markedVideoCount: number;
  readonly overflow: boolean;
}

export interface ForegroundCandidate {
  readonly kind: WhatsAppMediaKind;
  readonly player: Element;
  readonly media: HTMLImageElement | HTMLVideoElement;
  readonly source: string;
  readonly ready: boolean;
  readonly width: number;
  readonly height: number;
  readonly durationMs?: number;
}

interface AcquiredBytes {
  readonly candidate: ForegroundCandidate;
  readonly mimeType: WhatsAppMimeType;
  readonly bytes: Uint8Array;
}

function candidateFromObservation(observation: VisibleStatusObservation): ForegroundCandidate {
  if (observation.tag === 'not-visible') throw new ControllerFailure('not-visible');
  if (observation.tag === 'unsupported') throw new ControllerFailure('unsupported');
  if (observation.tag === 'pending') throw new ControllerFailure('not-ready');
  if (observation.tag === 'format-changed')
    throw new ControllerFailure('format-changed', observation.shape);
  return observation.candidate;
}

function ensureGuardMatches(candidate: ForegroundCandidate): void {
  if (!guardMatches(candidate, globalThis.document)) throw new ControllerFailure('status-changed');
}

function ensureCurrentCandidate(candidate: ForegroundCandidate): void {
  if (!isWhatsAppDocument()) throw new ControllerFailure('transfer-failed');
  ensureGuardMatches(candidate);
}

async function acquireControllerStatus(
  signal: AbortSignal
): Promise<{ readonly acquired: AcquiredBytes; readonly chunks: Uint8Array[] }> {
  if (!isWhatsAppDocument()) throw new ControllerFailure('transfer-failed');
  const initial = candidateFromObservation(inspectVisibleStatus(globalThis.document));
  const acquired = await acquireVisibleStatusBytes(initial, globalThis.document, signal);
  ensureCurrentCandidate(acquired.candidate);
  const chunks = splitBytes(acquired.bytes);
  if (chunks.length === 0 || chunks.length > WHATSAPP_MAX_CHUNKS)
    throw new ControllerFailure('transfer-failed');
  return { acquired, chunks };
}

function controllerMetadata(operationId: string, acquired: AcquiredBytes): OutboundMetadata {
  return {
    protocolVersion: WHATSAPP_PROTOCOL_VERSION,
    requestId: randomUuid(),
    operationId,
    tag: 'CaptureMetadata',
    kind: acquired.candidate.kind,
    mimeType: acquired.mimeType,
    byteLength: acquired.bytes.length,
    width: acquired.candidate.width,
    height: acquired.candidate.height,
    ...(acquired.candidate.kind === 'video' ? { durationMs: acquired.candidate.durationMs } : {}),
  };
}

export class ControllerFailure extends Error {
  readonly reason:
    | 'not-visible'
    | 'unsupported'
    | 'not-ready'
    | 'format-changed'
    | 'status-changed'
    | 'transfer-failed'
    | 'cancelled';
  readonly shape?: WhatsAppShapeEvidence;

  constructor(reason: ControllerFailure['reason'], shape?: WhatsAppShapeEvidence) {
    super(reason);
    this.name = 'ControllerFailure';
    this.reason = reason;
    this.shape = shape;
  }
}

function hasMarker(element: Element, marker: string): boolean {
  return (
    element.getAttribute('data-testid') === marker ||
    element.classList.contains(marker) ||
    element.getAttribute('aria-label') === marker
  );
}

function markedAncestorWithinPlayer(
  element: Element,
  player: Element,
  marker: string
): Element | undefined {
  for (let current = element.parentElement; current && current !== player;) {
    if (hasMarker(current, marker)) return current;
    current = current.parentElement;
  }
  return undefined;
}

function shareOneMediaProvider(images: HTMLImageElement[], player: Element): boolean {
  if (images.length <= 1) return true;
  const providers = new Set(
    images.map(image => markedAncestorWithinPlayer(image, player, 'media-url-provider'))
  );
  return providers.size === 1 && !providers.has(undefined);
}

function hasMarkerWithinPlayer(element: Element, player: Element, marker: string): boolean {
  let current: Element | null = element;
  while (current) {
    if (hasMarker(current, marker)) return true;
    if (current === player) return false;
    current = current.parentElement;
  }
  return false;
}

function sourceOf(media: HTMLImageElement | HTMLVideoElement): string {
  return media instanceof HTMLVideoElement
    ? media.currentSrc || media.src
    : media.currentSrc || media.src;
}

function isPageOwnedSource(source: string, document: Document): boolean {
  if (source.startsWith('blob:')) return true;
  try {
    return new URL(source, document.baseURI).origin === document.location.origin;
  } catch {
    return false;
  }
}

function emptyShape(): WhatsAppShapeEvidence {
  return {
    playerCount: 0,
    imageCount: 0,
    blobImageCount: 0,
    dataImageCount: 0,
    videoCount: 0,
    markedVideoCount: 0,
    overflow: false,
  };
}

function boundedCount(value: number, maximum: number): number {
  return Math.min(value, maximum);
}

function shapeFor(player: Element | undefined, playerCount: number): WhatsAppShapeEvidence {
  if (!player)
    return {
      ...emptyShape(),
      playerCount: boundedCount(playerCount, 2),
      overflow: playerCount > 2,
    };
  const images = Array.from(player.querySelectorAll('img'));
  const videos = Array.from(player.querySelectorAll('video'));
  const imageSources = images.map(image => sourceOf(image));
  const blobImageCount = imageSources.filter(source => source.startsWith('blob:')).length;
  const dataImageCount = imageSources.filter(source => source.startsWith('data:')).length;
  const markedVideoCount = videos.filter(video =>
    hasMarkerWithinPlayer(video, player, 'status-video')
  ).length;
  return {
    playerCount: boundedCount(playerCount, 2),
    imageCount: boundedCount(images.length, 8),
    blobImageCount: boundedCount(blobImageCount, 4),
    dataImageCount: boundedCount(dataImageCount, 8),
    videoCount: boundedCount(videos.length, 2),
    markedVideoCount: boundedCount(markedVideoCount, 2),
    overflow:
      playerCount > 2 ||
      images.length > 8 ||
      blobImageCount > 4 ||
      dataImageCount > 8 ||
      videos.length > 2 ||
      markedVideoCount > 2,
  };
}

function playerCandidates(document: Document): Element[] {
  const marked = Array.from(document.querySelectorAll('[data-testid="status-player-uie"]'));
  if (marked.length > 0) return marked;
  return Array.from(
    document.querySelectorAll('[data-testid*="status-player"], [class*="status-player"]')
  );
}

export function inspectVisibleStatus(
  document: Document = globalThis.document
): VisibleStatusObservation {
  const players = playerCandidates(document);
  if (players.length === 0) return { tag: 'not-visible', reason: 'viewer-absent' };
  if (players.length !== 1) {
    return { tag: 'format-changed', shape: shapeFor(players[0], players.length) };
  }

  const player = players[0];
  if (!player) return { tag: 'format-changed', shape: shapeFor(undefined, players.length) };
  const shape = shapeFor(player, players.length);
  const videos = Array.from(player.querySelectorAll('video'));
  if (videos.length > 0) return inspectVideo(player, videos, shape, document);
  return inspectPhoto(player, shape, document);
}

function candidateObservation(candidate: ForegroundCandidate): VisibleStatusObservation {
  return candidate.ready
    ? { tag: 'ready', candidate }
    : { tag: 'not-ready', reason: 'media-loading', candidate };
}

function dimensionsAreValid(width: number, height: number): boolean {
  return (
    Number.isFinite(width) &&
    Number.isFinite(height) &&
    width >= WHATSAPP_MIN_DIMENSION &&
    width <= WHATSAPP_MAX_DIMENSION &&
    height >= WHATSAPP_MIN_DIMENSION &&
    height <= WHATSAPP_MAX_DIMENSION
  );
}

function inspectVideo(
  player: Element,
  videos: HTMLVideoElement[],
  shape: WhatsAppShapeEvidence,
  document: Document
): VisibleStatusObservation {
  const markedVideos = videos.filter(video => hasMarkerWithinPlayer(video, player, 'status-video'));
  if (markedVideos.length !== 1) return { tag: 'format-changed', shape };
  const video = markedVideos[0];
  if (!video) return { tag: 'format-changed', shape };
  const source = sourceOf(video);
  if (!isPageOwnedSource(source, document)) return { tag: 'format-changed', shape };
  const durationMs = Number.isFinite(video.duration) ? Math.round(video.duration * 1000) : 0;
  const ready =
    video.readyState >= 2 &&
    dimensionsAreValid(video.videoWidth, video.videoHeight) &&
    durationMs >= WHATSAPP_MIN_VIDEO_DURATION_MS &&
    durationMs <= WHATSAPP_MAX_VIDEO_DURATION_MS;
  return candidateObservation({
    kind: 'video',
    player,
    media: video,
    source,
    ready,
    width: video.videoWidth,
    height: video.videoHeight,
    durationMs,
  });
}

function inspectPhoto(
  player: Element,
  shape: WhatsAppShapeEvidence,
  document: Document
): VisibleStatusObservation {
  const images = Array.from(player.querySelectorAll('img'));
  const markedImages = images.filter(image => hasMarkerWithinPlayer(image, player, 'status-image'));
  if (markedImages.length > 0) return inspectMarkedPhoto(player, markedImages, shape, document);
  if (player.querySelector('[data-testid="status-text"]'))
    return { tag: 'unsupported', reason: 'unsupported-media' };
  if (player.querySelector('[data-testid="status-image-thumbnail"]'))
    return { tag: 'pending', reason: 'media-downloading' };
  return inspectUnmarkedPhoto(player, images, shape);
}

function inspectMarkedPhoto(
  player: Element,
  images: HTMLImageElement[],
  shape: WhatsAppShapeEvidence,
  document: Document
): VisibleStatusObservation {
  const sources = images.map(image => sourceOf(image));
  if (
    sources.some(
      source =>
        source.length > 0 && !source.startsWith('data:') && !isPageOwnedSource(source, document)
    )
  )
    return { tag: 'format-changed', shape };
  const layers = images.filter((_, index) => {
    const source = sources[index] ?? '';
    return isPageOwnedSource(source, document) && !source.startsWith('data:');
  });
  if (!shareOneMediaProvider(layers, player)) return { tag: 'format-changed', shape };
  return photoObservation(player, layers.at(-1));
}

function inspectUnmarkedPhoto(
  player: Element,
  images: HTMLImageElement[],
  shape: WhatsAppShapeEvidence
): VisibleStatusObservation {
  const sources = images.map(image => sourceOf(image));
  if (
    sources.some(
      source => source.length > 0 && !source.startsWith('data:') && !source.startsWith('blob:')
    )
  )
    return { tag: 'format-changed', shape };
  const blobs = images.filter((_, index) => sources[index]?.startsWith('blob:'));
  if (blobs.length > 1) return { tag: 'format-changed', shape };
  return photoObservation(player, blobs[0]);
}

function photoObservation(
  player: Element,
  image: HTMLImageElement | undefined
): VisibleStatusObservation {
  if (!image) return { tag: 'unsupported', reason: 'unsupported-media' };
  return candidateObservation({
    kind: 'photo',
    player,
    media: image,
    source: sourceOf(image),
    ready: image.complete && dimensionsAreValid(image.naturalWidth, image.naturalHeight),
    width: image.naturalWidth,
    height: image.naturalHeight,
  });
}

function guardMatches(
  guard: ForegroundCandidate,
  document: Document = globalThis.document
): boolean {
  const observation = inspectVisibleStatus(document);
  const current =
    observation.tag === 'ready' || observation.tag === 'not-ready'
      ? observation.candidate
      : undefined;
  return (
    current !== undefined &&
    current.kind === guard.kind &&
    current.player === guard.player &&
    current.media === guard.media &&
    sourceOf(current.media) === guard.source
  );
}

function isWhatsAppDocument(): boolean {
  const location = globalThis.location;
  return (
    location?.protocol === 'https:' &&
    location.hostname === 'web.whatsapp.com' &&
    location.port === ''
  );
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise(resolve => globalThis.setTimeout(resolve, milliseconds));
}

async function waitForReady(
  initial: ForegroundCandidate,
  document: Document = globalThis.document,
  timeoutMs = WHATSAPP_READINESS_TIMEOUT_MS
): Promise<ForegroundCandidate> {
  const deadline = Date.now() + timeoutMs;
  let current = initial;
  while (!current.ready) {
    if (!guardMatches(initial, document)) throw new ControllerFailure('status-changed');
    const remaining = deadline - Date.now();
    if (remaining <= 0) throw new ControllerFailure('not-ready');
    await sleep(Math.min(50, remaining));
    const next = inspectVisibleStatus(document);
    if (next.tag === 'format-changed') throw new ControllerFailure('format-changed', next.shape);
    if (next.tag !== 'ready') {
      if (next.tag !== 'not-ready' || !guardMatches(initial, document))
        throw new ControllerFailure('status-changed');
      continue;
    }
    if (!guardMatches(initial, document)) throw new ControllerFailure('status-changed');
    current = next.candidate;
  }
  return current;
}

function responseMimeType(response: Response): string | undefined {
  const header = response.headers.get('content-type');
  if (!header) return undefined;
  return header.split(';', 1)[0]?.trim().toLowerCase();
}

const GENERIC_STREAM_MIME_TYPE = 'application/octet-stream';
const MP4_BRAND_BOX = [0x66, 0x74, 0x79, 0x70];

function acceptsDeclaredType(kind: WhatsAppMediaKind, mimeType: string): boolean {
  return (
    isWhatsAppMimeForKind(kind, mimeType) ||
    (kind === 'video' && mimeType === GENERIC_STREAM_MIME_TYPE)
  );
}

function isMp4(bytes: Uint8Array): boolean {
  return MP4_BRAND_BOX.every((byte, index) => bytes[index + 4] === byte);
}

function confirmedMimeType(
  kind: WhatsAppMediaKind,
  declared: string,
  bytes: Uint8Array
): WhatsAppMimeType | undefined {
  if (isWhatsAppMimeForKind(kind, declared)) return declared;
  return kind === 'video' && isMp4(bytes) ? 'video/mp4' : undefined;
}

function isPageBlobUrl(value: unknown, document: Document): value is string {
  return typeof value === 'string' && value.startsWith(`blob:${document.location.origin}/`);
}

function readThroughPage(source: string, document: Document, signal: AbortSignal): Promise<string> {
  if (signal.aborted) return Promise.reject(new ControllerFailure('cancelled'));
  const request: WhatsAppPageReadRequest = { id: randomUuid(), source };
  const resultEvent = pageReadResultEvent(request.id);
  return new Promise((resolve, reject) => {
    const onResult = (event: Event) => {
      signal.removeEventListener('abort', onAbort);
      const url = event instanceof CustomEvent ? event.detail : undefined;
      if (isPageBlobUrl(url, document)) resolve(url);
      else reject(new ControllerFailure('transfer-failed'));
    };
    const onAbort = () => {
      document.removeEventListener(resultEvent, onResult);
      reject(new ControllerFailure('cancelled'));
    };
    document.addEventListener(resultEvent, onResult, { once: true });
    signal.addEventListener('abort', onAbort, { once: true });
    document.dispatchEvent(
      new CustomEvent(WHATSAPP_PAGE_READER.requestEvent, { detail: JSON.stringify(request) })
    );
  });
}

async function fetchStatusMedia(source: string, signal: AbortSignal): Promise<Response> {
  try {
    return await fetch(source, { credentials: 'same-origin', signal });
  } catch {
    if (signal.aborted) throw new ControllerFailure('cancelled');
    throw new ControllerFailure('transfer-failed');
  }
}

async function readResponseBytes(
  response: Response,
  guard: ForegroundCandidate,
  document: Document,
  signal: AbortSignal
): Promise<Uint8Array> {
  if (!response.body) throw new ControllerFailure('transfer-failed');
  const reader = response.body.getReader();
  const { parts, total } = await readResponseParts(reader, guard, document);
  if (signal.aborted) throw new ControllerFailure('cancelled');
  ensureTransferStillValid(guard, document, total);
  return joinByteParts(parts, total);
}

async function readResponseParts(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  guard: ForegroundCandidate,
  document: Document
): Promise<{ readonly parts: Uint8Array[]; readonly total: number }> {
  const parts: Uint8Array[] = [];
  let total = 0;
  let completed = false;
  try {
    while (true) {
      if (!guardMatches(guard, document)) throw new ControllerFailure('status-changed');
      const result = await reader.read();
      if (result.done) {
        completed = true;
        break;
      }
      if (!result.value || result.value.length === 0) continue;
      total += result.value.length;
      if (total > WHATSAPP_MAX_MEDIA_BYTES) throw new ControllerFailure('transfer-failed');
      parts.push(result.value);
    }
  } finally {
    if (!completed) await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
  return { parts, total };
}

function ensureTransferStillValid(
  guard: ForegroundCandidate,
  document: Document,
  total: number
): void {
  if (!guardMatches(guard, document)) throw new ControllerFailure('status-changed');
  if (total === 0) throw new ControllerFailure('transfer-failed');
}

function joinByteParts(parts: Uint8Array[], total: number): Uint8Array {
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    bytes.set(part, offset);
    offset += part.length;
  }
  return bytes;
}

async function readStatusMedia(
  source: string,
  candidate: ForegroundCandidate,
  document: Document,
  signal: AbortSignal
): Promise<AcquiredBytes> {
  const response = await fetchStatusMedia(source, signal);
  if (!response.ok) throw new ControllerFailure('transfer-failed');
  const declared = responseMimeType(response);
  if (!declared || !acceptsDeclaredType(candidate.kind, declared)) {
    throw new ControllerFailure('format-changed');
  }
  const bytes = await readResponseBytes(response, candidate, document, signal);
  const mimeType = confirmedMimeType(candidate.kind, declared, bytes);
  if (!mimeType) throw new ControllerFailure('format-changed');
  return { candidate, mimeType, bytes };
}

export async function acquireVisibleStatusBytes(
  initial: ForegroundCandidate,
  document: Document = globalThis.document,
  signal: AbortSignal = new AbortController().signal
): Promise<AcquiredBytes> {
  const candidate = await waitForReady(initial, document);
  if (!guardMatches(candidate, document)) throw new ControllerFailure('status-changed');
  if (candidate.source.startsWith('blob:'))
    return readStatusMedia(candidate.source, candidate, document, signal);
  const pageCopy = await readThroughPage(candidate.source, document, signal);
  try {
    return await readStatusMedia(pageCopy, candidate, document, signal);
  } finally {
    URL.revokeObjectURL(pageCopy);
  }
}

function randomUuid(): string {
  const uuid = globalThis.crypto?.randomUUID?.();
  if (uuid) return uuid;
  const values = new Uint8Array(16);
  globalThis.crypto?.getRandomValues?.(values);
  values[6] = (values[6] ?? 0) & 0x0f;
  values[6] = (values[6] ?? 0) | 0x40;
  values[8] = (values[8] ?? 0) & 0x3f;
  values[8] = (values[8] ?? 0) | 0x80;
  const hex = [...values].map(value => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function exactKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
  const actual = Object.keys(value);
  return (
    actual.length === keys.length &&
    keys.every(key => Object.prototype.hasOwnProperty.call(value, key))
  );
}

function isUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)
  );
}

function isIntegerBetween(value: unknown, minimum: number, maximum: number): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= minimum && value <= maximum
  );
}

function isControllerFailureReason(value: unknown): value is ControllerFailure['reason'] {
  return (
    value === 'not-visible' ||
    value === 'unsupported' ||
    value === 'not-ready' ||
    value === 'format-changed' ||
    value === 'status-changed' ||
    value === 'transfer-failed' ||
    value === 'cancelled'
  );
}

function isCancelReason(
  value: unknown
): value is
  | 'user-cancelled'
  | 'popup-closed'
  | 'protocol-error'
  | 'tab-invalidated'
  | 'port-disconnected' {
  return (
    value === 'user-cancelled' ||
    value === 'popup-closed' ||
    value === 'protocol-error' ||
    value === 'tab-invalidated' ||
    value === 'port-disconnected'
  );
}

function isShapeEvidence(value: unknown): value is WhatsAppShapeEvidence {
  return (
    isRecord(value) &&
    exactKeys(value, [
      'playerCount',
      'imageCount',
      'blobImageCount',
      'dataImageCount',
      'videoCount',
      'markedVideoCount',
      'overflow',
    ]) &&
    isIntegerBetween(value.playerCount, 0, 2) &&
    isIntegerBetween(value.imageCount, 0, 8) &&
    isIntegerBetween(value.blobImageCount, 0, 4) &&
    isIntegerBetween(value.dataImageCount, 0, 8) &&
    isIntegerBetween(value.videoCount, 0, 2) &&
    isIntegerBetween(value.markedVideoCount, 0, 2) &&
    typeof value.overflow === 'boolean'
  );
}

interface InboundBase {
  readonly protocolVersion: 1;
  readonly requestId: string;
  readonly operationId: string;
  readonly tag: string;
}
interface StartMessage extends InboundBase {
  readonly tag: 'CaptureStart';
}
interface AckMessage extends InboundBase {
  readonly tag: 'ChunkAck';
  readonly sequence: number;
}
interface AcceptMessage extends InboundBase {
  readonly tag: 'CaptureAccept';
  readonly captureId: string;
}
interface CancelMessage extends InboundBase {
  readonly tag: 'CaptureCancel';
  readonly reason:
    | 'user-cancelled'
    | 'popup-closed'
    | 'protocol-error'
    | 'tab-invalidated'
    | 'port-disconnected';
}
type InboundMessage = StartMessage | AckMessage | AcceptMessage | CancelMessage;

interface OutboundMetadata extends InboundBase {
  readonly tag: 'CaptureMetadata';
  readonly kind: WhatsAppMediaKind;
  readonly mimeType: WhatsAppMimeType;
  readonly byteLength: number;
  readonly width: number;
  readonly height: number;
  readonly durationMs?: number;
}
interface OutboundChunk extends InboundBase {
  readonly tag: 'CaptureChunk';
  readonly sequence: number;
  readonly decodedLength: number;
  readonly payload: string;
}
interface OutboundComplete extends InboundBase {
  readonly tag: 'CaptureComplete';
  readonly chunkCount: number;
  readonly byteLength: number;
}
interface OutboundFailure extends InboundBase {
  readonly tag: 'CaptureFailure';
  readonly reason: ControllerFailure['reason'];
  readonly shape?: WhatsAppShapeEvidence;
}
type OutboundMessage = OutboundMetadata | OutboundChunk | OutboundComplete | OutboundFailure;

const CONTROLLER_BASE_KEYS = ['protocolVersion', 'requestId', 'operationId', 'tag'];

function decodeControllerBase(value: Record<string, unknown>): InboundBase | undefined {
  if (
    value.protocolVersion !== WHATSAPP_PROTOCOL_VERSION ||
    !isUuid(value.requestId) ||
    !isUuid(value.operationId) ||
    typeof value.tag !== 'string'
  )
    return undefined;
  return {
    protocolVersion: WHATSAPP_PROTOCOL_VERSION,
    requestId: value.requestId,
    operationId: value.operationId,
    tag: value.tag,
  };
}

function decodeStart(value: Record<string, unknown>, base: InboundBase): StartMessage | undefined {
  const keys = [
    ...CONTROLLER_BASE_KEYS,
    'maxMediaBytes',
    'maxChunkBytes',
    'maxChunks',
    'maxUnacknowledgedChunks',
    'idleTimeoutMs',
    'transferTimeoutMs',
    'retentionMs',
  ];
  const limitsMatch =
    value.maxMediaBytes === WHATSAPP_MAX_MEDIA_BYTES &&
    value.maxChunkBytes === WHATSAPP_MAX_CHUNK_BYTES &&
    value.maxChunks === WHATSAPP_MAX_CHUNKS &&
    value.maxUnacknowledgedChunks === WHATSAPP_MAX_UNACKNOWLEDGED_CHUNKS &&
    value.idleTimeoutMs === WHATSAPP_IDLE_TIMEOUT_MS &&
    value.transferTimeoutMs === WHATSAPP_TRANSFER_TIMEOUT_MS &&
    value.retentionMs === WHATSAPP_RETENTION_MS;
  return exactKeys(value, keys) && limitsMatch ? { ...base, tag: 'CaptureStart' } : undefined;
}

function decodeAck(value: Record<string, unknown>, base: InboundBase): AckMessage | undefined {
  return exactKeys(value, [...CONTROLLER_BASE_KEYS, 'sequence']) &&
    isIntegerBetween(value.sequence, 0, WHATSAPP_MAX_CHUNKS - 1)
    ? { ...base, tag: 'ChunkAck', sequence: value.sequence }
    : undefined;
}

function decodeAccept(
  value: Record<string, unknown>,
  base: InboundBase
): AcceptMessage | undefined {
  return exactKeys(value, [...CONTROLLER_BASE_KEYS, 'captureId']) && isUuid(value.captureId)
    ? { ...base, tag: 'CaptureAccept', captureId: value.captureId }
    : undefined;
}

function decodeCancel(
  value: Record<string, unknown>,
  base: InboundBase
): CancelMessage | undefined {
  return exactKeys(value, [...CONTROLLER_BASE_KEYS, 'reason']) && isCancelReason(value.reason)
    ? { ...base, tag: 'CaptureCancel', reason: value.reason }
    : undefined;
}

function decodeControllerInbound(value: unknown): InboundMessage | undefined {
  if (!isRecord(value)) return undefined;
  const base = decodeControllerBase(value);
  if (!base) return undefined;
  switch (value.tag) {
    case 'CaptureStart':
      return decodeStart(value, base);
    case 'ChunkAck':
      return decodeAck(value, base);
    case 'CaptureAccept':
      return decodeAccept(value, base);
    case 'CaptureCancel':
      return decodeCancel(value, base);
    default:
      return undefined;
  }
}

function decodePhotoMetadata(
  value: Record<string, unknown>,
  base: InboundBase,
  commonKeys: string[]
): OutboundMetadata | undefined {
  if (
    !exactKeys(value, commonKeys) ||
    typeof value.mimeType !== 'string' ||
    !isWhatsAppMimeForKind('photo', value.mimeType) ||
    !isIntegerBetween(value.byteLength, 1, WHATSAPP_MAX_MEDIA_BYTES) ||
    !isIntegerBetween(value.width, WHATSAPP_MIN_DIMENSION, WHATSAPP_MAX_DIMENSION) ||
    !isIntegerBetween(value.height, WHATSAPP_MIN_DIMENSION, WHATSAPP_MAX_DIMENSION)
  )
    return undefined;
  return {
    ...base,
    tag: 'CaptureMetadata',
    kind: 'photo',
    mimeType: value.mimeType,
    byteLength: value.byteLength,
    width: value.width,
    height: value.height,
  };
}

function decodeVideoMetadata(
  value: Record<string, unknown>,
  base: InboundBase,
  commonKeys: string[]
): OutboundMetadata | undefined {
  if (
    !exactKeys(value, [...commonKeys, 'durationMs']) ||
    typeof value.mimeType !== 'string' ||
    !isWhatsAppMimeForKind('video', value.mimeType) ||
    !isIntegerBetween(value.byteLength, 1, WHATSAPP_MAX_MEDIA_BYTES) ||
    !isIntegerBetween(value.width, WHATSAPP_MIN_DIMENSION, WHATSAPP_MAX_DIMENSION) ||
    !isIntegerBetween(value.height, WHATSAPP_MIN_DIMENSION, WHATSAPP_MAX_DIMENSION) ||
    !isIntegerBetween(
      value.durationMs,
      WHATSAPP_MIN_VIDEO_DURATION_MS,
      WHATSAPP_MAX_VIDEO_DURATION_MS
    )
  )
    return undefined;
  return {
    ...base,
    tag: 'CaptureMetadata',
    kind: 'video',
    mimeType: value.mimeType,
    byteLength: value.byteLength,
    width: value.width,
    height: value.height,
    durationMs: value.durationMs,
  };
}

function decodeMetadata(
  value: Record<string, unknown>,
  base: InboundBase
): OutboundMetadata | undefined {
  const commonKeys = [...CONTROLLER_BASE_KEYS, 'kind', 'mimeType', 'byteLength', 'width', 'height'];
  if (value.kind === 'photo') return decodePhotoMetadata(value, base, commonKeys);
  if (value.kind === 'video') return decodeVideoMetadata(value, base, commonKeys);
  return undefined;
}

function decodeChunk(value: Record<string, unknown>, base: InboundBase): OutboundChunk | undefined {
  if (
    !exactKeys(value, [...CONTROLLER_BASE_KEYS, 'sequence', 'decodedLength', 'payload']) ||
    !isIntegerBetween(value.sequence, 0, WHATSAPP_MAX_CHUNKS - 1) ||
    !isIntegerBetween(value.decodedLength, 1, WHATSAPP_MAX_CHUNK_BYTES) ||
    typeof value.payload !== 'string' ||
    canonicalBase64ChunkLength(value.payload) !== value.decodedLength
  )
    return undefined;
  return {
    ...base,
    tag: 'CaptureChunk',
    sequence: value.sequence,
    decodedLength: value.decodedLength,
    payload: value.payload,
  };
}

function decodeComplete(
  value: Record<string, unknown>,
  base: InboundBase
): OutboundComplete | undefined {
  if (
    !exactKeys(value, [...CONTROLLER_BASE_KEYS, 'chunkCount', 'byteLength']) ||
    !isIntegerBetween(value.chunkCount, 1, WHATSAPP_MAX_CHUNKS) ||
    !isIntegerBetween(value.byteLength, 1, WHATSAPP_MAX_MEDIA_BYTES)
  )
    return undefined;
  return {
    ...base,
    tag: 'CaptureComplete',
    chunkCount: value.chunkCount,
    byteLength: value.byteLength,
  };
}

function decodeFailure(
  value: Record<string, unknown>,
  base: InboundBase
): OutboundFailure | undefined {
  const hasShape = Object.prototype.hasOwnProperty.call(value, 'shape');
  if (
    !exactKeys(value, [...CONTROLLER_BASE_KEYS, 'reason', ...(hasShape ? ['shape'] : [])]) ||
    !isControllerFailureReason(value.reason) ||
    (hasShape && !isShapeEvidence(value.shape))
  )
    return undefined;
  const shape = isShapeEvidence(value.shape) ? value.shape : undefined;
  return { ...base, tag: 'CaptureFailure', reason: value.reason, ...(shape ? { shape } : {}) };
}

export function decodeControllerOutbound(value: unknown): OutboundMessage | undefined {
  if (!isRecord(value)) return undefined;
  const base = decodeControllerBase(value);
  if (!base) return undefined;
  switch (value.tag) {
    case 'CaptureMetadata':
      return decodeMetadata(value, base);
    case 'CaptureChunk':
      return decodeChunk(value, base);
    case 'CaptureComplete':
      return decodeComplete(value, base);
    case 'CaptureFailure':
      return decodeFailure(value, base);
    default:
      return undefined;
  }
}

interface RuntimeEvent<T> {
  addListener(listener: T): void;
  removeListener?(listener: T): void;
}
interface RuntimePort {
  readonly name?: string;
  postMessage(message: unknown): void;
  disconnect(): void;
  onMessage: RuntimeEvent<(message: unknown) => void>;
  onDisconnect: RuntimeEvent<() => void>;
}
interface RuntimeApi {
  onConnect: RuntimeEvent<(port: unknown) => void>;
}
interface RuntimeContainer {
  runtime: RuntimeApi;
}

function isRuntimeEvent(value: unknown): value is RuntimeEvent<(...args: never[]) => void> {
  if (!isRecord(value)) return false;
  return typeof value.addListener === 'function';
}

function isRuntimeContainer(value: unknown): value is RuntimeContainer {
  if (!isRecord(value) || !isRecord(value.runtime)) return false;
  return isRuntimeEvent(value.runtime.onConnect);
}

function isRuntimePort(value: unknown): value is RuntimePort {
  if (!isRecord(value)) return false;
  if (typeof value.postMessage !== 'function' || typeof value.disconnect !== 'function')
    return false;
  if (!isRuntimeEvent(value.onMessage) || !isRuntimeEvent(value.onDisconnect)) return false;
  return typeof value.name === 'string';
}

function runtimeContainer(): RuntimeContainer | undefined {
  if (isRuntimeContainer(globalThis.browser)) return globalThis.browser;
  if (isRuntimeContainer(globalThis.chrome)) return globalThis.chrome;
  return undefined;
}

function splitBytes(bytes: Uint8Array): Uint8Array[] {
  const chunks: Uint8Array[] = [];
  for (let offset = 0; offset < bytes.length; offset += WHATSAPP_MAX_CHUNK_BYTES) {
    chunks.push(bytes.subarray(offset, Math.min(offset + WHATSAPP_MAX_CHUNK_BYTES, bytes.length)));
  }
  return chunks;
}

interface InstalledController {
  dispose: () => void;
}

declare global {
  var __gramgrabWhatsAppCaptureControllerV1: InstalledController | undefined;
}

export function installWhatsAppController(): void {
  globalThis.__gramgrabWhatsAppCaptureControllerV1?.dispose();
  const runtime = runtimeContainer();
  if (!runtime) return;

  let disposed = false;
  let usedPort = false;
  let port: RuntimePort | undefined;
  let runStarted = false;
  let completeSent = false;
  let terminal = false;
  let abortController: AbortController | undefined;
  let absoluteTimer: ReturnType<typeof setTimeout> | undefined;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  let pendingAck:
    | {
        sequence: number;
        resolve: () => void;
        reject: (error: ControllerFailure) => void;
        timer: ReturnType<typeof setTimeout>;
      }
    | undefined;
  let bytes: Uint8Array | undefined;
  const seenRequestIds = new Set<string>();
  let removePortListeners: (() => void) | undefined;

  const clearTimers = () => {
    if (absoluteTimer !== undefined) globalThis.clearTimeout(absoluteTimer);
    if (idleTimer !== undefined) globalThis.clearTimeout(idleTimer);
    absoluteTimer = undefined;
    idleTimer = undefined;
    const pending = pendingAck;
    pendingAck = undefined;
    if (pending) {
      globalThis.clearTimeout(pending.timer);
      pending.reject(new ControllerFailure('cancelled'));
    }
  };

  const resetIdleTimer = (timeoutMs = WHATSAPP_IDLE_TIMEOUT_MS) => {
    if (idleTimer !== undefined) globalThis.clearTimeout(idleTimer);
    idleTimer = globalThis.setTimeout(() => fail('transfer-failed'), timeoutMs);
  };

  const cleanupPort = () => {
    clearTimers();
    abortController?.abort();
    abortController = undefined;
    bytes = undefined;
    removePortListeners?.();
    removePortListeners = undefined;
    const current = port;
    port = undefined;
    if (current) {
      try {
        current.disconnect();
      } catch {
        // The browser already disconnected the tab port.
      }
    }
    runtime.runtime.onConnect.removeListener?.(onConnect);
    if (globalThis.__gramgrabWhatsAppCaptureControllerV1 === installed)
      globalThis.__gramgrabWhatsAppCaptureControllerV1 = undefined;
  };

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    terminal = true;
    cleanupPort();
    runtime.runtime.onConnect.removeListener?.(onConnect);
  };

  const installed: InstalledController = { dispose };
  globalThis.__gramgrabWhatsAppCaptureControllerV1 = installed;

  const post = (message: unknown): boolean => {
    if (disposed || !port) return false;
    const decoded = decodeControllerOutbound(message);
    if (!decoded || seenRequestIds.has(decoded.requestId)) {
      fail('transfer-failed');
      return false;
    }
    seenRequestIds.add(decoded.requestId);
    try {
      port.postMessage(message);
      if (!disposed && !terminal && port) resetIdleTimer();
      return true;
    } catch {
      fail('transfer-failed');
      return false;
    }
  };

  const sendFailure = (reason: ControllerFailure['reason'], shape?: WhatsAppShapeEvidence) => {
    if (terminal || !port) return;
    terminal = true;
    if (!isUuid(currentOperationId)) {
      cleanupPort();
      return;
    }
    post({
      protocolVersion: WHATSAPP_PROTOCOL_VERSION,
      requestId: randomUuid(),
      operationId: currentOperationId,
      tag: 'CaptureFailure',
      reason,
      ...(shape ? { shape } : {}),
    });
    cleanupPort();
  };

  let currentOperationId = '';

  const fail = (reason: ControllerFailure['reason'], shape?: WhatsAppShapeEvidence) => {
    if (reason === 'cancelled' || disposed) {
      terminal = true;
      cleanupPort();
      return;
    }
    sendFailure(reason, shape);
  };

  const awaitAck = (sequence: number): Promise<void> => {
    if (pendingAck) return Promise.reject(new ControllerFailure('transfer-failed'));
    return new Promise((resolve, reject) => {
      const timer = globalThis.setTimeout(() => {
        pendingAck = undefined;
        reject(new ControllerFailure('transfer-failed'));
        fail('transfer-failed');
      }, WHATSAPP_IDLE_TIMEOUT_MS);
      pendingAck = { sequence, resolve, reject, timer };
    });
  };

  const postChunks = async (
    start: StartMessage,
    acquired: AcquiredBytes,
    chunks: Uint8Array[]
  ): Promise<boolean> => {
    for (const [sequence, chunk] of chunks.entries()) {
      ensureGuardMatches(acquired.candidate);
      const acknowledged = awaitAck(sequence);
      const posted = post({
        protocolVersion: WHATSAPP_PROTOCOL_VERSION,
        requestId: randomUuid(),
        operationId: start.operationId,
        tag: 'CaptureChunk',
        sequence,
        decodedLength: chunk.length,
        payload: encodeBase64(chunk),
      });
      if (!posted) {
        await acknowledged.catch(() => undefined);
        return false;
      }
      await acknowledged;
      if (disposed || terminal) return false;
    }
    return true;
  };

  const postComplete = (
    start: StartMessage,
    acquired: AcquiredBytes,
    chunkCount: number
  ): boolean => {
    ensureCurrentCandidate(acquired.candidate);
    return post({
      protocolVersion: WHATSAPP_PROTOCOL_VERSION,
      requestId: randomUuid(),
      operationId: start.operationId,
      tag: 'CaptureComplete',
      chunkCount,
      byteLength: acquired.bytes.length,
    });
  };

  const transferStopped = () => disposed || terminal;

  const finishTransfer = () => {
    completeSent = true;
    clearTimers();
    if (!transferStopped()) resetIdleTimer(WHATSAPP_RETENTION_MS);
  };

  const handleRunError = (error: unknown) => {
    const failure =
      error instanceof ControllerFailure ? error : new ControllerFailure('transfer-failed');
    fail(failure.reason, failure.shape);
  };

  const run = async (start: StartMessage) => {
    currentOperationId = start.operationId;
    abortController = new AbortController();
    absoluteTimer = globalThis.setTimeout(
      () => fail('transfer-failed'),
      WHATSAPP_TRANSFER_TIMEOUT_MS
    );
    resetIdleTimer();
    try {
      const { acquired, chunks } = await acquireControllerStatus(abortController.signal);
      if (!post(controllerMetadata(start.operationId, acquired)) || transferStopped()) return;
      bytes = acquired.bytes;
      if (!(await postChunks(start, acquired, chunks))) return;
      if (!postComplete(start, acquired, chunks.length) || transferStopped()) return;
      finishTransfer();
    } catch (error) {
      handleRunError(error);
    }
  };

  const handleStart = (message: StartMessage) => {
    if (runStarted) return fail('transfer-failed');
    runStarted = true;
    void run(message);
  };

  const handleAck = (message: AckMessage) => {
    if (!pendingAck || pendingAck.sequence !== message.sequence) return fail('transfer-failed');
    globalThis.clearTimeout(pendingAck.timer);
    const pending = pendingAck;
    pendingAck = undefined;
    pending.resolve();
  };

  const handleAccept = () => {
    if (!runStarted || !completeSent || terminal || !bytes) return fail('transfer-failed');
    terminal = true;
    cleanupPort();
  };

  const onMessage = (raw: unknown) => {
    const message = decodeControllerInbound(raw);
    if (
      !message ||
      (message.operationId !== currentOperationId && message.tag !== 'CaptureStart')
    ) {
      fail('transfer-failed');
      return;
    }
    if (seenRequestIds.has(message.requestId)) {
      fail('transfer-failed');
      return;
    }
    seenRequestIds.add(message.requestId);
    resetIdleTimer();
    switch (message.tag) {
      case 'CaptureStart':
        handleStart(message);
        return;
      case 'ChunkAck':
        handleAck(message);
        return;
      case 'CaptureAccept':
        handleAccept();
        return;
      case 'CaptureCancel':
        fail('cancelled');
        return;
    }
  };

  const onDisconnect = () => {
    if (disposed || terminal) return;
    terminal = true;
    cleanupPort();
  };

  const onConnect = (rawPort: unknown) => {
    if (!isRuntimePort(rawPort) || rawPort.name !== WHATSAPP_PORT_NAME) return;
    if (usedPort || port || disposed) {
      rawPort.disconnect();
      return;
    }
    usedPort = true;
    port = rawPort;
    rawPort.onMessage.addListener(onMessage);
    rawPort.onDisconnect.addListener(onDisconnect);
    removePortListeners = () => {
      rawPort.onMessage.removeListener?.(onMessage);
      rawPort.onDisconnect.removeListener?.(onDisconnect);
    };
  };

  runtime.runtime.onConnect.addListener(onConnect);
}
