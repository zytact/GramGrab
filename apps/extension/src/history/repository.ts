import { Either, Option, Schema } from 'effect';
import {
  ExportModeKind,
  ExportRecovery,
  ExportSettings,
  MediaType,
  SourceKind,
} from '@gramgrab/protocol';
import { browser } from '../lib/browser.ts';
import { CropSchema } from '../crop/contracts.ts';
import { RotationSchema } from '../rotation/contracts.ts';
import {
  DOWNLOAD_HISTORY_KEY,
  DOWNLOAD_HISTORY_LIMIT,
  DOWNLOAD_HISTORY_VERSION,
  decodeWhatsAppHistoryReceipt,
  isWhatsAppHistoryReceipt,
  type DownloadHistoryEntry,
  type DownloadHistoryStoreV4,
  type HistoryEntry,
  type HistoryOrigin,
  type HistoryReadResult,
  type WhatsAppHistoryReceipt,
} from './contracts.ts';
import type { HistoryMetadata } from './protocol.ts';
import { historySource, type HistorySource } from './source.ts';

type SourceCache = Map<string, HistorySource | null>;

let mutationQueue: Promise<void> = Promise.resolve();

const sourceKinds: ReadonlySet<unknown> = new Set<unknown>(SourceKind.literals);
const mediaTypes: ReadonlySet<unknown> = new Set<unknown>(MediaType.literals);
const exportModeKinds: ReadonlySet<unknown> = new Set<unknown>(ExportModeKind.literals);
const exportRecoveries: ReadonlySet<unknown> = new Set<unknown>(ExportRecovery.literals);
const rotations: ReadonlySet<unknown> = new Set<unknown>(RotationSchema.literals);
const isCrop = Schema.is(CropSchema);
const decodeRequestedExport = Schema.decodeUnknownOption(ExportSettings);
const supportedHistoryVersions = new Set([1, 2, 3, 4]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validInstagramMetadata(value: unknown, sources: SourceCache): value is HistoryMetadata {
  const item = value as Partial<HistoryMetadata> | null;
  return Boolean(
    item && hasValidIdentity(item, sources) && hasValidMedia(item) && hasValidOutcome(item)
  );
}

function decodeInstagramEntry(
  value: unknown,
  sources: SourceCache
): DownloadHistoryEntry | undefined {
  if (!isRecord(value) || !validInstagramMetadata(value, sources)) return undefined;
  if (value.requestedExport === undefined) return { ...value, requestedExport: undefined };
  return Option.match(decodeRequestedExport(value.requestedExport), {
    onNone: () => undefined,
    onSome: requestedExport => ({ ...value, requestedExport }),
  });
}

function cachedHistorySource(sourceUrl: string, sources: SourceCache): HistorySource | null {
  const cached = sources.get(sourceUrl);
  if (cached !== undefined) return cached;
  const source = historySource(sourceUrl);
  sources.set(sourceUrl, source);
  return source;
}

function hasValidIdentity(item: Partial<HistoryMetadata>, sources: SourceCache): boolean {
  return typeof item.id === 'string' && item.id.length > 0 && hasValidOrigin(item.origin, sources);
}

function hasValidOrigin(origin: HistoryOrigin | undefined, sources: SourceCache): boolean {
  if (origin?.kind === 'instants') return true;
  if (origin?.kind !== 'source' || typeof origin.sourceUrl !== 'string') return false;
  const source = cachedHistorySource(origin.sourceUrl, sources);
  return source?.url === origin.sourceUrl && source.kind === origin.sourceKind;
}

// fallow-ignore-next-line complexity
function hasValidMedia(item: Partial<HistoryMetadata>): boolean {
  return Boolean(
    (item.origin?.kind === 'instants' || sourceKinds.has(item.origin?.sourceKind)) &&
    typeof item.itemIndex === 'number' &&
    Number.isSafeInteger(item.itemIndex) &&
    item.itemIndex >= 0 &&
    (item.mediaId === undefined || typeof item.mediaId === 'string') &&
    mediaTypes.has(item.mediaType) &&
    typeof item.filenameHint === 'string' &&
    item.filenameHint.length > 0 &&
    (item.exportMode === undefined || exportModeKinds.has(item.exportMode)) &&
    (item.frameTimestampSeconds === undefined ||
      (Number.isFinite(item.frameTimestampSeconds) && item.frameTimestampSeconds >= 0)) &&
    (item.exportMode !== 'frame' || item.frameTimestampSeconds !== undefined) &&
    (item.rotation === undefined || rotations.has(item.rotation)) &&
    (item.crop === undefined || isCrop(item.crop))
  );
}

function hasValidOutcome(item: Partial<HistoryMetadata>): boolean {
  return (
    typeof item.downloadedAt === 'number' &&
    Number.isFinite(item.downloadedAt) &&
    item.downloadedAt >= 0 &&
    item.outcome === 'accepted' &&
    (item.recovery === undefined || exportRecoveries.has(item.recovery))
  );
}

function migrateLegacyEntry(
  entry: unknown,
  sources: SourceCache
): DownloadHistoryEntry | undefined {
  if (!isRecord(entry)) return undefined;
  const { sourceUrl, sourceKind, ...legacy } = entry;
  if (typeof sourceUrl !== 'string' || !sourceKind) return undefined;
  const migrated = {
    ...legacy,
    origin: {
      kind: 'source',
      sourceUrl,
      sourceKind,
    },
  };
  return decodeInstagramEntry(migrated, sources);
}

function decodeReceipt(entry: unknown): WhatsAppHistoryReceipt | undefined {
  if (!isRecord(entry) || entry.source !== 'whatsapp') return undefined;
  return Either.getOrUndefined(decodeWhatsAppHistoryReceipt(entry));
}

function decodeEntry(
  entry: unknown,
  version: number,
  sources: SourceCache
): HistoryEntry | undefined {
  if (version === DOWNLOAD_HISTORY_VERSION)
    return decodeReceipt(entry) ?? decodeInstagramEntry(entry, sources);
  if (version === 3) return decodeInstagramEntry(entry, sources);
  return migrateLegacyEntry(entry, sources);
}

function decode(value: unknown): HistoryReadResult {
  if (value === undefined) return { kind: 'ok', entries: [], repaired: false };
  const store = value as
    | (Omit<Partial<DownloadHistoryStoreV4>, 'version'> & { version?: number })
    | null;
  if (!store || typeof store.version !== 'number' || !Array.isArray(store.entries))
    return { kind: 'ok', entries: [], repaired: true };
  if (!supportedHistoryVersions.has(store.version)) return { kind: 'unknown-version', entries: [] };
  const version = store.version;
  const sources: SourceCache = new Map();
  const entries = store.entries.flatMap(entry => {
    const decoded = decodeEntry(entry, version, sources);
    return decoded ? [decoded] : [];
  });
  return {
    kind: 'ok',
    entries,
    repaired: version !== DOWNLOAD_HISTORY_VERSION || entries.length !== store.entries.length,
  };
}

async function read(): Promise<HistoryReadResult> {
  return decode((await browser.storage.get(DOWNLOAD_HISTORY_KEY))[DOWNLOAD_HISTORY_KEY]);
}

function enqueue<T>(operation: () => Promise<T>): Promise<T> {
  const result = mutationQueue.then(operation, operation);
  mutationQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
}

export async function getHistory(): Promise<HistoryReadResult> {
  return read();
}

/** Every mutation rewrites the whole store, so a batch is written once instead of once per entry. */
function append(added: readonly HistoryEntry[]): Promise<HistoryEntry[]> {
  return enqueue(async () => {
    const current = await read();
    if (current.kind === 'unknown-version')
      throw new Error('Download history uses a newer version.');
    const ids = new Set(added.flatMap(entry => ('id' in entry ? [entry.id] : [])));
    const entries = [
      ...current.entries.filter(entry => !('id' in entry) || !ids.has(entry.id)),
      ...added,
    ].slice(-DOWNLOAD_HISTORY_LIMIT);
    await browser.storage.set({
      [DOWNLOAD_HISTORY_KEY]: { version: DOWNLOAD_HISTORY_VERSION, entries },
    });
    return entries;
  });
}

export function appendHistory(entry: DownloadHistoryEntry): Promise<HistoryEntry[]> {
  return append([entry]);
}

export function appendHistoryEntries(
  entries: readonly DownloadHistoryEntry[]
): Promise<HistoryEntry[]> {
  return append(entries);
}

export function appendWhatsAppHistoryReceipt(
  receipt: WhatsAppHistoryReceipt
): Promise<HistoryEntry[]> {
  return append([receipt]);
}

const recordedAt = (entry: HistoryEntry) =>
  'downloadedAt' in entry ? entry.downloadedAt : entry.timestamp;

export function restoreHistoryEntry(value: unknown): Promise<HistoryEntry[]> {
  return enqueue(async () => {
    const restored = decodeEntry(value, DOWNLOAD_HISTORY_VERSION, new Map());
    if (!restored) throw new Error('The removed history entry is unreadable.');
    const current = await read();
    if (current.kind === 'unknown-version')
      throw new Error('Download history uses a newer version.');
    const others = current.entries.filter(
      entry => !('id' in entry && 'id' in restored && entry.id === restored.id)
    );
    const later = others.findIndex(entry => recordedAt(entry) > recordedAt(restored));
    const entries = others
      .toSpliced(later === -1 ? others.length : later, 0, restored)
      .slice(-DOWNLOAD_HISTORY_LIMIT);
    await browser.storage.set({
      [DOWNLOAD_HISTORY_KEY]: { version: DOWNLOAD_HISTORY_VERSION, entries },
    });
    return entries;
  });
}

export function removeHistoryEntries(ids: readonly string[]): Promise<HistoryEntry[]> {
  const removed = new Set(ids);
  return enqueue(async () => {
    const current = await read();
    if (current.kind === 'unknown-version')
      throw new Error('Download history uses a newer version.');
    const entries = current.entries.filter(entry => !('id' in entry && removed.has(entry.id)));
    await browser.storage.set({
      [DOWNLOAD_HISTORY_KEY]: { version: DOWNLOAD_HISTORY_VERSION, entries },
    });
    return entries;
  });
}

export function removeWhatsAppHistoryReceipt(
  receipt: WhatsAppHistoryReceipt
): Promise<HistoryEntry[]> {
  return enqueue(async () => {
    const current = await read();
    if (current.kind === 'unknown-version')
      throw new Error('Download history uses a newer version.');
    const index = current.entries.findIndex(
      entry =>
        isWhatsAppHistoryReceipt(entry) &&
        entry.source === receipt.source &&
        entry.mediaKind === receipt.mediaKind &&
        entry.timestamp === receipt.timestamp &&
        entry.savedFilename === receipt.savedFilename &&
        entry.outcome === receipt.outcome
    );
    const entries =
      index === -1
        ? current.entries
        : [...current.entries.slice(0, index), ...current.entries.slice(index + 1)];
    await browser.storage.set({
      [DOWNLOAD_HISTORY_KEY]: { version: DOWNLOAD_HISTORY_VERSION, entries },
    });
    return entries;
  });
}

export function clearHistory(): Promise<void> {
  return enqueue(async () => {
    const current = await read();
    if (current.kind === 'unknown-version')
      throw new Error('Download history uses a newer version.');
    await browser.storage.set({
      [DOWNLOAD_HISTORY_KEY]: { version: DOWNLOAD_HISTORY_VERSION, entries: [] },
    });
  });
}
