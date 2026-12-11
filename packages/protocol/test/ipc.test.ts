import { statSync } from 'node:fs';
import { chmod, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { assertPrivateIpcEndpoint, localIpcEndpoint } from '../src/ipc.ts';

const unix = { temporaryDirectory: '/var/folders/ab/T', userId: 501 };

describe('local IPC endpoint', () => {
  it('uses a per-user Unix socket in the runtime directory', () => {
    expect(
      localIpcEndpoint({
        ...unix,
        platform: 'linux',
        runtimeDirectory: '/run/user/1000',
        userId: 1000,
      })
    ).toBe('/run/user/1000/gramgrab-1000.sock');
  });

  it('falls back to a per-user directory inside the temporary directory', () => {
    expect(localIpcEndpoint({ ...unix, platform: 'darwin' })).toBe(
      '/var/folders/ab/T/gramgrab-501/gramgrab.sock'
    );
    expect(localIpcEndpoint({ ...unix, platform: 'linux', runtimeDirectory: '' })).toBe(
      '/var/folders/ab/T/gramgrab-501/gramgrab.sock'
    );
  });

  it('uses the stable Windows named pipe', () => {
    expect(localIpcEndpoint({ ...unix, platform: 'win32' })).toBe(String.raw`\\.\pipe\gramgrab`);
  });

  it('honors the development override on every platform', () => {
    expect(localIpcEndpoint({ ...unix, platform: 'win32', override: 'custom-endpoint' })).toBe(
      'custom-endpoint'
    );
  });
});

const homeParent = statSync(dirname(homedir()));
const homeHasForeignPrivateParent =
  homeParent.uid !== statSync(homedir()).uid && (homeParent.mode & 0o022) === 0;

describe.skipIf(process.platform === 'win32')('private IPC endpoint', () => {
  const directories: string[] = [];

  afterEach(async () => {
    await Promise.all(
      directories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))
    );
  });

  async function privateDirectory(): Promise<string> {
    const directory = await mkdtemp(join(tmpdir(), 'gramgrab-ipc-'));
    directories.push(directory);
    return directory;
  }

  it('accepts a socket this user owns in a directory only this user can write', async () => {
    const directory = await privateDirectory();
    const endpoint = join(directory, 'gramgrab.sock');
    await writeFile(endpoint, '');

    await expect(assertPrivateIpcEndpoint(endpoint)).resolves.toBeUndefined();
  });

  it('leaves a missing socket to the caller', async () => {
    const directory = await privateDirectory();

    await expect(
      assertPrivateIpcEndpoint(join(directory, 'gramgrab.sock'))
    ).resolves.toBeUndefined();
  });

  it('refuses a missing directory, which another user could still create', async () => {
    const directory = await privateDirectory();

    await expect(
      assertPrivateIpcEndpoint(join(directory, 'missing', 'gramgrab.sock'))
    ).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('refuses a directory another user owns', async () => {
    const directory = await privateDirectory();
    const endpoint = join(directory, 'gramgrab.sock');
    await writeFile(endpoint, '');

    await expect(assertPrivateIpcEndpoint(endpoint, userInfo().uid + 1)).rejects.toThrow(
      `GramGrab refuses ${endpoint} because ${directory} is not a directory`
    );
  });

  it.skipIf(!homeHasForeignPrivateParent)('refuses a socket another user owns', async () => {
    const home = homedir();
    const parentOwner = statSync(dirname(home)).uid;

    await expect(assertPrivateIpcEndpoint(home, parentOwner)).rejects.toThrow(
      `GramGrab refuses ${home} because another user owns it.`
    );
  });

  it('refuses a directory other users can write', async () => {
    const directory = await privateDirectory();
    await chmod(directory, 0o777);

    await expect(assertPrivateIpcEndpoint(join(directory, 'gramgrab.sock'))).rejects.toThrow(
      'is not a directory that only this user owns and can write'
    );
  });

  it('refuses a symlinked directory', async () => {
    const directory = await privateDirectory();
    const target = join(directory, 'target');
    const link = join(directory, 'link');
    await mkdir(target, { mode: 0o700 });
    await symlink(target, link);

    await expect(assertPrivateIpcEndpoint(join(link, 'gramgrab.sock'))).rejects.toThrow(
      'is not a directory'
    );
  });
});
