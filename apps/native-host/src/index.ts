import { createServer, Socket } from 'node:net';
import { chmod, mkdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import { platform } from 'node:os';
import { Effect, Schema } from 'effect';
import {
  CancelRequest,
  Completed,
  decodeEvent,
  decodeJsonFrame,
  encodeFrame,
  encodeJsonFrame,
  Event,
  FrameDecoder,
  PROTOCOL_VERSION,
  type RequestId,
  RequestId as RequestIdSchema,
  StatusResult,
} from '@gramgrab/protocol';
import { assertPrivateIpcEndpoint, localIpcEndpoint } from '@gramgrab/protocol/ipc';
import { version as HOST_VERSION } from '../../../package.json';

const endpoint = localIpcEndpoint();
const BROWSER_ACCEPTS_FROM_HOST_BYTES = 1024 * 1024;
const clients = new Set<Socket>();
const owners = new Map<RequestId, Socket>();
const ClientEnvelope = Schema.Struct({
  version: Schema.Number,
  requestId: RequestIdSchema,
  _tag: Schema.optional(Schema.Literal('CancelRequest')),
});

/** Just enough of an extension event to track its request, whatever its protocol version. */
const ExtensionEnvelope = Schema.Struct({
  version: Schema.Number,
  requestId: RequestIdSchema,
  event: Schema.Struct({ _tag: Schema.String }),
});
const StatusCompletion = Schema.Struct({
  event: Schema.Struct({
    _tag: Schema.Literal('Completed'),
    result: Schema.Struct({ _tag: Schema.Literal('StatusResult') }),
  }),
});
const decodeClientEnvelope = Schema.decodeUnknownSync(ClientEnvelope);
const decodeExtensionEnvelope = Schema.decodeUnknownSync(ExtensionEnvelope);
const isStatusCompletion = Schema.is(StatusCompletion);
const encodeEvent = Schema.encodeSync(Event);
const encodeCancelRequest = Schema.encodeSync(CancelRequest);
const textEncoder = new TextEncoder();

async function socketIsActive(path: string): Promise<boolean> {
  return new Promise(resolve => {
    const socket = new Socket();
    const finish = (active: boolean) => {
      socket.destroy();
      resolve(active);
    };
    socket.setTimeout(250, () => finish(false));
    socket.once('connect', () => finish(true));
    socket.once('error', () => finish(false));
    socket.connect(path);
  });
}

export async function prepareLocalIpcEndpoint(
  path: string,
  currentPlatform: string
): Promise<void> {
  if (currentPlatform === 'win32') return;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await assertPrivateIpcEndpoint(path);
  if (await socketIsActive(path)) {
    throw new Error(`Another GramGrab native host already owns ${path}`);
  }
  await rm(path, { force: true });
}

function writeNative(payload: Uint8Array): void {
  process.stdout.write(encodeFrame(payload));
}

function enrichHostMetadata(payload: Uint8Array, raw: unknown): Uint8Array {
  try {
    const event = Effect.runSync(decodeEvent(raw));
    if (event.event._tag !== 'Completed' || event.event.result._tag !== 'StatusResult')
      return encodeFrame(payload);
    const status = event.event.result;
    return encodeJsonFrame(
      encodeEvent(
        Event.make({
          version: event.version,
          requestId: event.requestId,
          event: Completed.make({
            result: StatusResult.make({
              browser: status.browser,
              extensionVersion: status.extensionVersion,
              hostVersion: HOST_VERSION,
              protocolVersion: status.protocolVersion,
              compatible: status.compatible,
            }),
          }),
        })
      )
    );
  } catch {
    return encodeFrame(payload);
  }
}

function releaseRequestsOf(socket: Socket, write: (payload: Uint8Array) => void): void {
  for (const [requestId, owner] of owners) {
    if (owner !== socket) continue;
    owners.delete(requestId);
    const cancellation = encodeCancelRequest(
      CancelRequest.make({ version: PROTOCOL_VERSION, requestId })
    );
    write(textEncoder.encode(JSON.stringify(cancellation)));
  }
}

export function attachClient(
  socket: Socket,
  write: (payload: Uint8Array) => void = writeNative
): void {
  clients.add(socket);
  const decoder = new FrameDecoder(BROWSER_ACCEPTS_FROM_HOST_BYTES);
  socket.on('data', chunk => {
    try {
      if (typeof chunk === 'string') return socket.destroy();
      for (const frame of decoder.push(chunk)) {
        const envelope = decodeClientEnvelope(decodeJsonFrame(frame));
        const owner = owners.get(envelope.requestId);
        if (owner && owner !== socket) continue;
        if (envelope._tag !== 'CancelRequest') owners.set(envelope.requestId, socket);
        else if (owner) owners.delete(envelope.requestId);
        else continue;
        write(frame);
      }
    } catch {
      socket.destroy();
    }
  });
  socket.on('close', () => {
    clients.delete(socket);
    releaseRequestsOf(socket, write);
  });
  socket.on('error', () => socket.destroy());
}

/**
 * Forwards one extension event to the client whose request it answers. Any protocol version
 * passes through, so an extension's version rejection reaches a client that speaks another
 * version, and no other client ever sees it.
 */
export function relayExtensionFrame(frame: Uint8Array): void {
  const raw = decodeJsonFrame(frame);
  const event = decodeExtensionEnvelope(raw);
  const owner = owners.get(event.requestId);
  if (event.event._tag === 'Completed' || event.event._tag === 'Rejected')
    owners.delete(event.requestId);
  if (!owner) return;
  owner.write(isStatusCompletion(raw) ? enrichHostMetadata(frame, raw) : encodeFrame(frame));
}

export async function startNativeHost(): Promise<void> {
  await prepareLocalIpcEndpoint(endpoint, platform());
  const nativeDecoder = new FrameDecoder();
  process.stdin.on('data', chunk => {
    try {
      if (typeof chunk === 'string') return process.stdin.destroy();
      for (const frame of nativeDecoder.push(chunk)) relayExtensionFrame(frame);
    } catch {
      process.exitCode = 1;
      process.stdin.destroy();
    }
  });
  const server = createServer(attachClient);
  let closing = false;
  const close = () => {
    if (closing) return;
    closing = true;
    for (const client of clients) client.destroy();
    server.close(async notListening => {
      if (!notListening && platform() !== 'win32') await rm(endpoint, { force: true });
      process.exit();
    });
  };
  server.on('error', error => {
    console.error(`GramGrab native host failed: ${error.message}`);
    process.exitCode = 1;
    close();
  });
  server.listen(endpoint, async () => {
    if (platform() !== 'win32') {
      try {
        await chmod(endpoint, 0o600);
      } catch (error) {
        console.error(
          `GramGrab native host could not secure its local socket: ${error instanceof Error ? error.message : String(error)}`
        );
        process.exitCode = 1;
        close();
      }
    }
  });
  process.stdin.on('end', close);
  process.on('SIGTERM', close);
  process.on('SIGINT', close);
  if (process.stdin.readableEnded) close();
}

if (import.meta.main) void startNativeHost();
