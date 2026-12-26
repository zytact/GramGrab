import type { StreamTargetChunk } from 'mediabunny';
import { isOperationFailure, instagramFailure } from '../errors/contracts.ts';

const DIRECTORY = 'gramgrab-silent-v1';
const WORKER_STALE_MS = 24 * 60 * 60 * 1000;

interface OwnershipLedger {
  operationId: string;
  inputName?: string;
  outputName?: string;
  owner: 'worker' | 'download';
  updatedAt: number;
  downloadId?: number;
}

async function directory(): Promise<FileSystemDirectoryHandle> {
  if (!navigator.storage?.getDirectory)
    throw instagramFailure('SILENT_STORAGE_UNAVAILABLE', 'silent-storage');
  try {
    const root = await navigator.storage.getDirectory();
    return await root.getDirectoryHandle(DIRECTORY, { create: true });
  } catch (cause) {
    throw instagramFailure('SILENT_STORAGE_UNAVAILABLE', 'silent-storage', cause);
  }
}

export async function assertStorageAvailable(): Promise<void> {
  await directory();
}

export function outputName(requestId: string): string {
  return `${requestId}.mp4`;
}

function inputName(requestId: string): string {
  return `${requestId}.source.mp4`;
}

function ledgerName(requestId: string): string {
  return `${requestId}.json`;
}

async function writeLedger(ledger: OwnershipLedger): Promise<void> {
  const handle = await (
    await directory()
  ).getFileHandle(ledgerName(ledger.operationId), {
    create: true,
  });
  const writable = await handle.createWritable();
  await writable.write(JSON.stringify(ledger));
  await writable.close();
}

async function readLedger(requestId: string): Promise<OwnershipLedger | undefined> {
  try {
    const file = await (await directory()).getFileHandle(ledgerName(requestId));
    return JSON.parse(await (await file.getFile()).text()) as OwnershipLedger;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return undefined;
    throw error;
  }
}

export async function cacheInput(
  operationId: string,
  url: string,
  onProgress: (progress: number) => void
): Promise<File> {
  const response = await fetch(url);
  if (!response.ok) {
    const code =
      response.status === 401 || response.status === 403
        ? 'MEDIA_URL_EXPIRED'
        : response.status === 404
          ? 'MEDIA_NOT_FOUND'
          : 'MEDIA_NETWORK_FAILED';
    throw instagramFailure(code, 'media-transfer');
  }
  if (!response.body) throw instagramFailure('MEDIA_RESPONSE_EMPTY', 'media-transfer');

  const parent = await directory();
  const name = inputName(operationId);
  const handle = await parent.getFileHandle(name, { create: true });
  await writeLedger({ operationId, inputName: name, owner: 'worker', updatedAt: Date.now() });
  const writable = await handle.createWritable();
  const contentLength = Number(response.headers.get('Content-Length')) || 0;
  let received = 0;
  const progress = new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      received += chunk.byteLength;
      onProgress(contentLength > 0 ? Math.min(0.99, received / contentLength) : 0);
      controller.enqueue(chunk);
    },
  });
  try {
    await response.body.pipeThrough(progress).pipeTo(writable);
    onProgress(1);
    return handle.getFile();
  } catch (error) {
    await removeOutput(outputName(operationId)).catch(() => undefined);
    if (error instanceof DOMException && error.name === 'QuotaExceededError')
      throw instagramFailure('SILENT_STORAGE_CAPACITY_EXCEEDED', 'silent-storage', error);
    if (isOperationFailure(error)) throw error;
    throw instagramFailure('SILENT_STORAGE_WRITE_FAILED', 'silent-storage', error);
  }
}

export async function readInput(operationId: string): Promise<File> {
  try {
    return await (await (await directory()).getFileHandle(inputName(operationId))).getFile();
  } catch (cause) {
    if (isOperationFailure(cause)) throw cause;
    throw instagramFailure('SILENT_STORAGE_READ_FAILED', 'silent-storage', cause);
  }
}

export async function createOutput(operationId: string) {
  const parent = await directory();
  const name = outputName(operationId);
  const existing = await readLedger(operationId);
  await writeLedger({
    operationId,
    ...(existing?.inputName ? { inputName: existing.inputName } : {}),
    outputName: name,
    owner: 'worker',
    updatedAt: Date.now(),
  });
  const handle = await parent.getFileHandle(name, { create: true });
  const writable = await handle.createWritable();
  return { name, handle, writable: writable as WritableStream<StreamTargetChunk> };
}

export async function transferOutputToDownload(
  operationId: string,
  downloadId: number
): Promise<void> {
  const existing = await readLedger(operationId);
  await writeLedger({
    operationId,
    ...(existing?.inputName ? { inputName: existing.inputName } : {}),
    outputName: outputName(operationId),
    owner: 'download',
    downloadId,
    updatedAt: Date.now(),
  });
}

/** A video that was already silent is downloaded from its cached input, so the download owns it. */
export async function transferInputToDownload(
  operationId: string,
  downloadId: number
): Promise<void> {
  const existing = await readLedger(operationId);
  await writeLedger({
    operationId,
    inputName: existing?.inputName ?? inputName(operationId),
    owner: 'download',
    downloadId,
    updatedAt: Date.now(),
  });
}

export async function readOutput(name: string): Promise<File> {
  return (await (await directory()).getFileHandle(name)).getFile();
}

async function removeEntry(parent: FileSystemDirectoryHandle, name: string): Promise<boolean> {
  try {
    await parent.removeEntry(name);
    return true;
  } catch (error) {
    if (error instanceof DOMException && error.name === 'NotFoundError') return true;
    if (error instanceof DOMException && error.name === 'NoModificationAllowedError') return false;
    throw error;
  }
}

export async function removeOutput(name: string): Promise<void> {
  const operationId = name.replace(/\.mp4$/, '');
  const ledger = await readLedger(operationId);
  const artifacts = [ledger?.inputName, ledger?.outputName, name].filter(
    (artifact, index, all): artifact is string =>
      Boolean(artifact) && all.indexOf(artifact) === index
  );
  const parent = await directory();
  let locked = false;
  for (const artifact of artifacts) {
    if (!(await removeEntry(parent, artifact))) locked = true;
  }
  if (locked) return;
  await removeEntry(parent, ledgerName(operationId));
}

export async function removeGeneratedOutput(name: string): Promise<void> {
  const operationId = name.replace(/\.mp4$/, '');
  const ledger = await readLedger(operationId);
  const parent = await directory();
  if (!(await removeEntry(parent, ledger?.outputName ?? name))) return;
  if (ledger?.inputName) {
    await writeLedger({
      operationId,
      inputName: ledger.inputName,
      owner: 'worker',
      updatedAt: Date.now(),
    });
    return;
  }
  await removeEntry(parent, ledgerName(operationId));
}

interface FileSet {
  operationId: string;
  names: readonly string[];
  ledger: OwnershipLedger | undefined;
  usedAt: number;
}

export interface ActiveDownloads {
  ids: ReadonlySet<number>;
  readsExtensionFile: boolean;
}

async function existingDirectory(): Promise<FileSystemDirectoryHandle | undefined> {
  const root = await navigator.storage.getDirectory();
  return root.getDirectoryHandle(DIRECTORY).catch(() => undefined);
}

async function namesByOperation(parent: FileSystemDirectoryHandle): Promise<Map<string, string[]>> {
  const entries = (
    parent as unknown as { entries: () => AsyncIterableIterator<[string, FileSystemHandle]> }
  ).entries();
  const grouped = new Map<string, string[]>();
  for await (const [name] of entries) {
    const operationId = name.replace(/\..*$/, '');
    grouped.set(operationId, [...(grouped.get(operationId) ?? []), name]);
  }
  return grouped;
}

async function lastModified(parent: FileSystemDirectoryHandle, name: string): Promise<number> {
  try {
    return (await (await parent.getFileHandle(name)).getFile()).lastModified;
  } catch {
    return Date.now();
  }
}

async function readFileSet(
  parent: FileSystemDirectoryHandle,
  operationId: string,
  names: readonly string[]
): Promise<FileSet> {
  const ledger = await readLedger(operationId).catch(() => undefined);
  const usedAt =
    ledger?.updatedAt ??
    Math.max(...(await Promise.all(names.map(name => lastModified(parent, name)))));
  return { operationId, names, ledger, usedAt };
}

function isUnused(
  { operationId, ledger, usedAt }: FileSet,
  downloads: ActiveDownloads,
  abandoned: ReadonlySet<string>
): boolean {
  if (ledger?.owner === 'download' && ledger.downloadId !== undefined)
    return !downloads.ids.has(ledger.downloadId);
  if (downloads.readsExtensionFile) return false;
  return abandoned.has(operationId) || Date.now() - usedAt > WORKER_STALE_MS;
}

async function removeFileSet(
  parent: FileSystemDirectoryHandle,
  { operationId, names }: FileSet
): Promise<boolean> {
  const ledger = ledgerName(operationId);
  const removed = await Promise.all(
    names.filter(name => name !== ledger).map(name => removeEntry(parent, name))
  );
  return removed.every(Boolean) && removeEntry(parent, ledger);
}

export async function removeUnusedFiles(
  abandoned: Set<string>,
  readActiveDownloads: () => Promise<ActiveDownloads>
): Promise<void> {
  const parent = await existingDirectory();
  if (!parent) return;
  const fileSets = await Promise.all(
    Array.from(await namesByOperation(parent), ([operationId, names]) =>
      readFileSet(parent, operationId, names)
    )
  );
  if (fileSets.length === 0) return;
  const downloads = await readActiveDownloads();
  await Promise.allSettled(
    fileSets
      .filter(fileSet => isUnused(fileSet, downloads, abandoned))
      .map(async fileSet => {
        if (await removeFileSet(parent, fileSet)) abandoned.delete(fileSet.operationId);
      })
  );
}
