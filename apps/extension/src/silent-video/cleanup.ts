import { browser } from '../lib/browser.ts';
import { removeUnusedFiles, type ActiveDownloads } from './opfs.ts';

async function readActiveDownloads(): Promise<ActiveDownloads> {
  const active = await browser.downloads.search({ state: 'in_progress' });
  const extensionFile = `blob:${browser.runtime.getURL('')}`;
  return {
    ids: new Set(active.map(download => download.id)),
    readsExtensionFile: active.some(download => download.url?.startsWith(extensionFile)),
  };
}

export function cleanTemporaryFiles(runnerOperationIds: ReadonlySet<string>): Promise<void> {
  return removeUnusedFiles(runnerOperationIds, readActiveDownloads).catch(() => undefined);
}
