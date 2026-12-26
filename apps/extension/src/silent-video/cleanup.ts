import { browser } from '../lib/browser.ts';
import { removeUnusedFiles, type ActiveDownloads } from './opfs.ts';

const abandoned = new Set<string>();
let running: Promise<void> = Promise.resolve();
let queued: Promise<void> | undefined;

async function readActiveDownloads(): Promise<ActiveDownloads> {
  const active = await browser.downloads.search({ state: 'in_progress' });
  const extensionFile = `blob:${browser.runtime.getURL('')}`;
  return {
    ids: new Set(active.map(download => download.id)),
    readsExtensionFile: active.some(download => download.url?.startsWith(extensionFile)),
  };
}

export function abandonTemporaryFiles(operationIds: readonly string[]): void {
  for (const operationId of operationIds) abandoned.add(operationId);
}

export function cleanTemporaryFiles(): Promise<void> {
  queued ??= running.then(() => {
    queued = undefined;
    running = removeUnusedFiles(abandoned, readActiveDownloads).catch(() => undefined);
    return running;
  });
  return queued;
}
