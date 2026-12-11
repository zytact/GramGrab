import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { connect, createServer, Socket, type Server } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vite-plus/test';
import { Effect, FastCheck as fc, Schema } from 'effect';
import {
  decodeClientMessage,
  decodeJsonFrame,
  encodeFrame,
  encodeJsonFrame,
  FrameDecoder,
  PROTOCOL_VERSION,
  Request,
  Status,
} from '@gramgrab/protocol';
import { version as HOST_VERSION } from '../../../package.json';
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

  it.skipIf(process.platform === 'win32')(
    'creates a missing endpoint directory that only this user can enter',
    async () => {
      const directory = join(dirname(await temporarySocketFile()), 'missing');

      await prepareLocalIpcEndpoint(join(directory, 'gramgrab.sock'), 'linux');

      expect((await stat(directory)).mode & 0o777).toBe(0o700);
    }
  );

  it.skipIf(process.platform === 'win32')(
    'refuses an endpoint in a directory other users can write',
    async () => {
      const path = await temporarySocketFile();
      await writeFile(path, 'planted');
      await chmod(dirname(path), 0o777);

      await expect(prepareLocalIpcEndpoint(path, 'linux')).rejects.toThrow(
        `GramGrab refuses ${path} because ${dirname(path)} is not a directory`
      );
      expect(await readFile(path, 'utf8')).toBe('planted');
    }
  );

  it('leaves Windows named-pipe arbitration to the operating system', async () => {
    await expect(prepareLocalIpcEndpoint(String.raw`\\.\pipe\gramgrab`, 'win32')).resolves.toBe(
      undefined
    );
  });
});

function accepts(path: string): Promise<boolean> {
  return new Promise(settle => {
    const socket = connect(path);
    socket.once('connect', () => {
      socket.destroy();
      settle(true);
    });
    socket.once('error', () => settle(false));
  });
}

const NATIVE_HOST_BIN = fileURLToPath(new URL('../bin/gramgrab-native-host.mjs', import.meta.url));

function startHost(path: string) {
  const host = spawn(process.execPath, [NATIVE_HOST_BIN], {
    env: { ...process.env, GRAMGRAB_IPC_PATH: path },
    stdio: ['pipe', 'ignore', 'ignore'],
  });
  onTestFinished(() => void host.kill('SIGKILL'));
  return { host, exited: once(host, 'exit') };
}

describe.skipIf(process.platform === 'win32')('native host lifetime', () => {
  it('exits when it refuses its endpoint while the browser still holds stdin', async () => {
    const path = await temporarySocketFile();
    await chmod(dirname(path), 0o777);

    const { exited } = startHost(path);

    expect(await exited).toEqual([1, null]);
  }, 15_000);

  it('exits when the browser sends a frame it cannot read', async () => {
    const path = await temporarySocketFile();
    const { host, exited } = startHost(path);
    while (!(await accepts(path))) await sleep(50);

    host.stdin.write(encodeFrame(new TextEncoder().encode('not json')));

    expect(await exited).toEqual([1, null]);
  }, 15_000);

  it.each(['SIGTERM', 'SIGINT'] as const)(
    'exits and removes its socket on %s while the browser still holds stdin',
    async signal => {
      const path = await temporarySocketFile();
      const { host, exited } = startHost(path);
      while (!(await accepts(path))) await sleep(50);

      host.kill(signal);

      expect(await exited).toEqual([0, null]);
      await expect(stat(path)).rejects.toMatchObject({ code: 'ENOENT' });
    },
    15_000
  );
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

describe('native host status metadata', () => {
  function clientAwaiting(requestId: string): Uint8Array[] {
    const socket = new Socket();
    const decoder = new FrameDecoder();
    const received: Uint8Array[] = [];
    vi.spyOn(socket, 'write').mockImplementation((chunk: Uint8Array | string) => {
      received.push(...decoder.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk));
      return true;
    });
    attachClient(socket, () => undefined);
    socket.emit(
      'data',
      Buffer.from(
        encodeJsonFrame({ version: PROTOCOL_VERSION, requestId, command: { _tag: 'Status' } })
      )
    );
    return received;
  }

  it('stamps its own version onto a StatusResult', () => {
    const requestId = crypto.randomUUID();
    const received = clientAwaiting(requestId);
    const status = {
      _tag: 'StatusResult',
      browser: 'chromium',
      extensionVersion: '1.2.3',
      hostVersion: '0.0.0',
      protocolVersion: PROTOCOL_VERSION,
      compatible: true,
    };
    relayExtensionFrame(
      encodeJsonFrame({
        version: PROTOCOL_VERSION,
        requestId,
        event: { _tag: 'Completed', result: status },
      }).subarray(4)
    );

    expect(received.map(decodeJsonFrame)).toEqual([
      {
        version: PROTOCOL_VERSION,
        requestId,
        event: { _tag: 'Completed', result: { ...status, hostVersion: HOST_VERSION } },
      },
    ]);
  });

  it('relays every other completion byte for byte', () => {
    const requestId = crypto.randomUUID();
    const received = clientAwaiting(requestId);
    const frame = new TextEncoder().encode(
      JSON.stringify({
        event: { result: { value: 'instagram', _tag: 'EchoResult' }, _tag: 'Completed' },
        requestId,
        version: PROTOCOL_VERSION,
      })
    );
    relayExtensionFrame(frame);

    expect(received).toEqual([frame]);
  });
});

describe('native host client isolation', () => {
  const CLIENTS = 3;
  const REQUESTS = 3;
  const requestIds = Array.from(
    { length: REQUESTS },
    (_, index) => `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  );
  const step = fc.oneof(
    fc.record({
      kind: fc.constant('send' as const),
      client: fc.nat({ max: CLIENTS - 1 }),
      request: fc.nat({ max: REQUESTS - 1 }),
      cancel: fc.boolean(),
    }),
    fc.record({
      kind: fc.constant('event' as const),
      request: fc.nat({ max: REQUESTS - 1 }),
      terminal: fc.boolean(),
    }),
    fc.record({ kind: fc.constant('close' as const), client: fc.nat({ max: CLIENTS - 1 }) })
  );

  const cancellation = (request: number) => ({
    _tag: 'CancelRequest',
    version: PROTOCOL_VERSION,
    requestId: requestIds[request],
  });
  const status = (request: number) => ({
    version: PROTOCOL_VERSION,
    requestId: requestIds[request],
    command: { _tag: 'Status' },
  });
  const extensionEvent = (request: number, terminal: boolean) => ({
    version: PROTOCOL_VERSION,
    requestId: requestIds[request],
    event: terminal
      ? { _tag: 'Completed', result: { _tag: 'EchoResult', value: 'instagram' } }
      : { _tag: 'Accepted' },
  });

  function fakeClient() {
    const socket = new Socket();
    const decoder = new FrameDecoder();
    const received: unknown[] = [];
    vi.spyOn(socket, 'write').mockImplementation((chunk: Uint8Array | string) => {
      const bytes = typeof chunk === 'string' ? new TextEncoder().encode(chunk) : chunk;
      received.push(...decoder.push(bytes).map(decodeJsonFrame));
      return true;
    });
    return { socket, received, expected: [] as unknown[], open: true };
  }

  function connectedHost() {
    const relayed: unknown[] = [];
    const expectedRelayed: unknown[] = [];
    const owners = new Map<number, number>();
    const clients = Array.from({ length: CLIENTS }, fakeClient);
    for (const { socket } of clients)
      attachClient(socket, payload => relayed.push(decodeJsonFrame(payload)));

    const close = (client: number) => {
      if (!clients[client]!.open) return;
      clients[client]!.open = false;
      for (const [request, owner] of owners)
        if (owner === client) {
          owners.delete(request);
          expectedRelayed.push(cancellation(request));
        }
      clients[client]!.socket.emit('close', false);
    };

    const send = (client: number, request: number, cancel: boolean) => {
      if (!clients[client]!.open) return;
      const owner = owners.get(request);
      const message = cancel ? cancellation(request) : status(request);
      const accepted = owner === undefined ? !cancel : owner === client;
      if (accepted && cancel) owners.delete(request);
      if (accepted && !cancel) owners.set(request, client);
      if (accepted) expectedRelayed.push(message);
      clients[client]!.socket.emit('data', Buffer.from(encodeJsonFrame(message)));
    };

    const answer = (request: number, terminal: boolean) => {
      const event = extensionEvent(request, terminal);
      const owner = owners.get(request);
      if (owner !== undefined) clients[owner]!.expected.push(event);
      if (terminal) owners.delete(request);
      relayExtensionFrame(new TextEncoder().encode(JSON.stringify(event)));
    };

    return { clients, relayed, expectedRelayed, close, send, answer };
  }

  it('answers and cancels each request only for the client that sent it', () => {
    fc.assert(
      fc.property(fc.array(step, { maxLength: 40 }), steps => {
        const host = connectedHost();
        for (const action of steps) {
          if (action.kind === 'close') host.close(action.client);
          else if (action.kind === 'send') host.send(action.client, action.request, action.cancel);
          else host.answer(action.request, action.terminal);
        }
        for (const client of host.clients.keys()) host.close(client);

        for (const client of host.clients) expect(client.received).toEqual(client.expected);
        expect(host.relayed).toEqual(host.expectedRelayed);
      })
    );
  });
});
