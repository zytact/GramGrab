import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { connect, createServer, type Server, type Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vite-plus/test';
import { Effect, Schema } from 'effect';
import {
  decodeClientMessage,
  decodeJsonFrame,
  encodeJsonFrame,
  FrameDecoder,
  PROTOCOL_VERSION,
  Request,
  Status,
} from '@gramgrab/protocol';
import { attachClient, prepareLocalIpcEndpoint, relayExtensionFrame } from './index.ts';

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(
    temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true }))
  );
});

async function temporarySocketFile(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), 'gramgrab-native-host-'));
  temporaryDirectories.push(directory);
  return join(directory, 'gramgrab.sock');
}

async function testEndpoint(): Promise<string> {
  if (process.platform === 'win32')
    return String.raw`\\.\pipe\gramgrab-native-host-${crypto.randomUUID()}`;
  return temporarySocketFile();
}

async function connectedClient(server: Server, path: string): Promise<Socket> {
  const attached = new Promise<void>(resolve => server.once('connection', () => resolve()));
  const client = connect(path);
  await new Promise<void>((resolve, reject) => {
    client.once('error', reject);
    client.once('connect', resolve);
  });
  await attached;
  return client;
}

describe('native host endpoint ownership', () => {
  it('removes a stale Unix socket file', async () => {
    const path = await temporarySocketFile();
    await writeFile(path, 'stale');

    await prepareLocalIpcEndpoint(path, 'linux');

    await expect(readFile(path)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not remove a live Unix socket', async () => {
    const path = await testEndpoint();
    const server = createServer();
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });

    await expect(prepareLocalIpcEndpoint(path, 'linux')).rejects.toThrow(
      'Another GramGrab native host already owns'
    );

    expect(server.listening).toBe(true);
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  it('leaves Windows named-pipe arbitration to the operating system', async () => {
    await expect(prepareLocalIpcEndpoint(String.raw`\\.\pipe\gramgrab`, 'win32')).resolves.toBe(
      undefined
    );
  });
});

describe('native host request ownership', () => {
  it('relays protocol-skewed requests for the extension to reject explicitly', async () => {
    const path = await testEndpoint();
    const relayed: Uint8Array[] = [];
    const server = createServer(socket => attachClient(socket, payload => relayed.push(payload)));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    const client = connect(path);
    await new Promise<void>((resolve, reject) => {
      client.once('error', reject);
      client.once('connect', resolve);
    });
    const skewed = {
      version: PROTOCOL_VERSION + 1,
      requestId: crypto.randomUUID(),
      command: { _tag: 'Status' },
    };
    client.write(encodeJsonFrame(skewed));
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(decodeJsonFrame(relayed[0]!)).toEqual(skewed);
    client.end();
    await new Promise<void>(resolve => client.once('close', resolve));
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  it('relays a version rejection stamped with another protocol version', async () => {
    const path = await testEndpoint();
    const server = createServer(socket => attachClient(socket, () => undefined));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    const client = await connectedClient(server, path);
    const requestId = crypto.randomUUID();
    client.write(
      encodeJsonFrame({ version: PROTOCOL_VERSION - 1, requestId, command: { _tag: 'Status' } })
    );
    await new Promise(resolve => setTimeout(resolve, 10));
    const received = new Promise<Buffer>(resolve => client.once('data', resolve));
    const rejection = {
      version: PROTOCOL_VERSION - 1,
      requestId,
      event: {
        _tag: 'Rejected',
        failure: { _tag: 'TransportFailure', code: 'PROTOCOL_VERSION_UNSUPPORTED' },
      },
    };
    relayExtensionFrame(new TextEncoder().encode(JSON.stringify(rejection)));

    const decoder = new FrameDecoder();
    expect(decodeJsonFrame(decoder.push(await received)[0]!)).toEqual(rejection);
    client.end();
    await new Promise<void>(resolve => client.once('close', resolve));
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  it('delivers each event only to the client that sent its request', async () => {
    const path = await testEndpoint();
    const relayed: Uint8Array[] = [];
    const server = createServer(socket => attachClient(socket, payload => relayed.push(payload)));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    const current = await connectedClient(server, path);
    const skewed = await connectedClient(server, path);
    const currentRequest = crypto.randomUUID();
    const skewedRequest = crypto.randomUUID();
    current.write(
      encodeJsonFrame({
        version: PROTOCOL_VERSION,
        requestId: currentRequest,
        command: { _tag: 'Status' },
      })
    );
    skewed.write(
      encodeJsonFrame({
        version: PROTOCOL_VERSION + 1,
        requestId: skewedRequest,
        command: { _tag: 'Status' },
      })
    );
    await new Promise(resolve => setTimeout(resolve, 10));
    const reachedCurrent: unknown[] = [];
    current.on('data', chunk => reachedCurrent.push(chunk));
    skewed.write(
      encodeJsonFrame({
        _tag: 'CancelRequest',
        version: PROTOCOL_VERSION,
        requestId: currentRequest,
      })
    );
    relayExtensionFrame(
      encodeJsonFrame({
        version: PROTOCOL_VERSION + 1,
        requestId: skewedRequest,
        event: {
          _tag: 'Rejected',
          failure: { _tag: 'TransportFailure', code: 'PROTOCOL_VERSION_UNSUPPORTED' },
        },
      }).subarray(4)
    );
    await new Promise(resolve => setTimeout(resolve, 10));

    expect(reachedCurrent).toEqual([]);
    expect(relayed).toHaveLength(2);
    const closed = [current, skewed].map(
      client => new Promise<void>(resolve => client.once('close', resolve))
    );
    current.destroy();
    skewed.destroy();
    await Promise.all(closed);
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  it('closes a client whose request is larger than the browser accepts from a native host', async () => {
    const path = await testEndpoint();
    const relayed: Uint8Array[] = [];
    const server = createServer(socket => attachClient(socket, payload => relayed.push(payload)));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    const client = await connectedClient(server, path);
    const closed = new Promise<void>(resolve => client.once('close', resolve));
    client.on('error', () => undefined);
    client.write(
      encodeJsonFrame({
        version: PROTOCOL_VERSION,
        requestId: crypto.randomUUID(),
        command: { _tag: 'Echo', value: 'x'.repeat(1024 * 1024) },
      })
    );
    await closed;

    expect(relayed).toEqual([]);
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  it('cancels active requests when their client disconnects', async () => {
    const path = await testEndpoint();
    const relayed: Uint8Array[] = [];
    const server = createServer(socket => attachClient(socket, payload => relayed.push(payload)));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    const request = Schema.decodeUnknownSync(Request)({
      version: PROTOCOL_VERSION,
      requestId: crypto.randomUUID(),
      command: Status.make({}),
    });
    const client = connect(path);
    await new Promise<void>((resolve, reject) => {
      client.once('error', reject);
      client.once('connect', resolve);
    });
    client.write(encodeJsonFrame(Schema.encodeSync(Request)(request)));
    await new Promise(resolve => setTimeout(resolve, 10));
    client.end();
    await new Promise<void>(resolve => client.once('close', resolve));

    expect(relayed).toHaveLength(2);
    const cancellation = Effect.runSync(decodeClientMessage(decodeJsonFrame(relayed[1]!)));
    expect(cancellation).toMatchObject({
      _tag: 'CancelRequest',
      requestId: request.requestId,
    });
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });
});
