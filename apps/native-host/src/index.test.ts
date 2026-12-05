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

function relayRecorder() {
  const frames: Uint8Array[] = [];
  const waiters: Array<{ count: number; resolve: () => void }> = [];
  return {
    frames,
    write: (payload: Uint8Array) => {
      frames.push(payload);
      for (const waiter of waiters.filter(waiter => frames.length >= waiter.count))
        waiter.resolve();
    },
    reach: (count: number) =>
      frames.length >= count
        ? Promise.resolve()
        : new Promise<void>(resolve => waiters.push({ count, resolve })),
  };
}

function nextFrame(client: Socket): Promise<unknown> {
  const decoder = new FrameDecoder();
  return new Promise(resolve => {
    const read = (chunk: Buffer) => {
      const [frame] = decoder.push(chunk);
      if (!frame) return;
      client.off('data', read);
      resolve(decodeJsonFrame(frame));
    };
    client.on('data', read);
  });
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
    const relayed = relayRecorder();
    const server = createServer(socket => attachClient(socket, relayed.write));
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
    await relayed.reach(1);

    expect(decodeJsonFrame(relayed.frames[0]!)).toEqual(skewed);
    client.end();
    await new Promise<void>(resolve => client.once('close', resolve));
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  it('relays a version rejection stamped with another protocol version', async () => {
    const path = await testEndpoint();
    const relayed = relayRecorder();
    const server = createServer(socket => attachClient(socket, relayed.write));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    const client = await connectedClient(server, path);
    const requestId = crypto.randomUUID();
    client.write(
      encodeJsonFrame({ version: PROTOCOL_VERSION - 1, requestId, command: { _tag: 'Status' } })
    );
    await relayed.reach(1);
    const received = nextFrame(client);
    const rejection = {
      version: PROTOCOL_VERSION - 1,
      requestId,
      event: {
        _tag: 'Rejected',
        failure: { _tag: 'TransportFailure', code: 'PROTOCOL_VERSION_UNSUPPORTED' },
      },
    };
    relayExtensionFrame(new TextEncoder().encode(JSON.stringify(rejection)));

    expect(await received).toEqual(rejection);
    client.end();
    await new Promise<void>(resolve => client.once('close', resolve));
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });

  it('delivers each event only to the client that sent its request', async () => {
    const path = await testEndpoint();
    const relayed = relayRecorder();
    const server = createServer(socket => attachClient(socket, relayed.write));
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(path, resolve);
    });
    const current = await connectedClient(server, path);
    const skewed = await connectedClient(server, path);
    const status = (version: number, requestId: string) =>
      encodeJsonFrame({ version, requestId, command: { _tag: 'Status' } });
    const currentRequest = crypto.randomUUID();
    const skewedRequest = crypto.randomUUID();
    const laterSkewedRequest = crypto.randomUUID();
    current.write(status(PROTOCOL_VERSION, currentRequest));
    skewed.write(status(PROTOCOL_VERSION + 1, skewedRequest));
    await relayed.reach(2);
    skewed.write(
      encodeJsonFrame({
        _tag: 'CancelRequest',
        version: PROTOCOL_VERSION,
        requestId: currentRequest,
      })
    );
    skewed.write(status(PROTOCOL_VERSION + 1, laterSkewedRequest));
    await relayed.reach(3);
    const skewedReceived = nextFrame(skewed);
    const currentReceived = nextFrame(current);
    const rejection = {
      version: PROTOCOL_VERSION + 1,
      requestId: skewedRequest,
      event: {
        _tag: 'Rejected',
        failure: { _tag: 'TransportFailure', code: 'PROTOCOL_VERSION_UNSUPPORTED' },
      },
    };
    const echo = {
      version: PROTOCOL_VERSION,
      requestId: currentRequest,
      event: { _tag: 'Completed', result: { _tag: 'EchoResult', value: 'current' } },
    };
    relayExtensionFrame(new TextEncoder().encode(JSON.stringify(rejection)));
    expect(await skewedReceived).toEqual(rejection);
    relayExtensionFrame(new TextEncoder().encode(JSON.stringify(echo)));

    expect(await currentReceived).toEqual(echo);
    expect(decodeJsonFrame(relayed.frames[2]!)).toMatchObject({ requestId: laterSkewedRequest });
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
    const relayed = relayRecorder();
    const server = createServer(socket => attachClient(socket, relayed.write));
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
    await relayed.reach(1);
    client.end();
    await relayed.reach(2);

    expect(relayed.frames).toHaveLength(2);
    const cancellation = Effect.runSync(decodeClientMessage(decodeJsonFrame(relayed.frames[1]!)));
    expect(cancellation).toMatchObject({
      _tag: 'CancelRequest',
      requestId: request.requestId,
    });
    await new Promise<void>((resolve, reject) =>
      server.close(error => (error ? reject(error) : resolve()))
    );
  });
});
