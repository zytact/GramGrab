import { lstat } from 'node:fs/promises';
import { platform, tmpdir } from 'node:os';
import { dirname } from 'node:path';

export interface IpcEnvironment {
  readonly platform: string;
  readonly runtimeDirectory?: string;
  readonly temporaryDirectory: string;
  readonly userId: number;
  readonly override?: string;
}

const currentUserId = () => process.getuid?.() ?? -1;

const currentEnvironment = (): IpcEnvironment => ({
  platform: platform(),
  runtimeDirectory: process.env.XDG_RUNTIME_DIR,
  temporaryDirectory: platform() === 'darwin' ? tmpdir() : '/tmp',
  userId: currentUserId(),
  override: process.env.GRAMGRAB_IPC_PATH,
});

export function localIpcEndpoint(environment: IpcEnvironment = currentEnvironment()): string {
  if (environment.override) return environment.override;
  if (environment.platform === 'win32') return String.raw`\\.\pipe\gramgrab`;
  if (environment.runtimeDirectory)
    return `${environment.runtimeDirectory}/gramgrab-${environment.userId}.sock`;
  return `${environment.temporaryDirectory}/gramgrab-${environment.userId}/gramgrab.sock`;
}

async function lstatIfPresent(path: string) {
  try {
    return await lstat(path);
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') return undefined;
    throw error;
  }
}

export async function assertPrivateIpcEndpoint(
  endpoint: string,
  userId: number = currentUserId()
): Promise<void> {
  if (platform() === 'win32') return;
  const directory = dirname(endpoint);
  const directoryStats = await lstat(directory);
  if (
    !directoryStats.isDirectory() ||
    directoryStats.uid !== userId ||
    (directoryStats.mode & 0o022) !== 0
  )
    throw new Error(
      `GramGrab refuses ${endpoint} because ${directory} is not a directory that only this user owns and can write.`
    );
  const socketStats = await lstatIfPresent(endpoint);
  if (socketStats && socketStats.uid !== userId)
    throw new Error(`GramGrab refuses ${endpoint} because another user owns it.`);
}
