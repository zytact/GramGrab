#!/usr/bin/env node
import { connect } from 'node:net';
import { randomUUID } from 'node:crypto';

const endpoint = process.env.GRAMGRAB_IPC_PATH;
if (!endpoint) {
  process.stderr.write('Source .local/verify/session.env first: GRAMGRAB_IPC_PATH is unset.\n');
  process.exit(2);
}
const PROTOCOL_VERSION = 8;
const SETTLE_MS = 3_000;
const BROWSER_ACCEPTS_FROM_HOST_BYTES = 1024 * 1024;

const frame = value => {
  const body = Buffer.from(JSON.stringify(value));
  const header = Buffer.alloc(4);
  header.writeUInt32LE(body.length);
  return Buffer.concat([header, body]);
};

const ask = (version, command) =>
  new Promise(resolve => {
    const requestId = randomUUID();
    const socket = connect(endpoint);
    const events = [];
    let pending = Buffer.alloc(0);
    socket.on('connect', () => socket.write(frame({ version, requestId, command })));
    socket.on('data', chunk => {
      pending = Buffer.concat([pending, chunk]);
      while (pending.length >= 4 && pending.length >= 4 + pending.readUInt32LE(0)) {
        const length = pending.readUInt32LE(0);
        const event = JSON.parse(pending.subarray(4, 4 + length).toString());
        pending = pending.subarray(4 + length);
        events.push({ own: event.requestId === requestId, tag: event.event._tag });
      }
    });
    socket.on('error', () => undefined);
    socket.on('close', () => resolve(events));
    setTimeout(() => socket.destroy(), SETTLE_MS);
  });

const [current, skewed] = await Promise.all([
  ask(PROTOCOL_VERSION, { _tag: 'HistoryList' }),
  ask(PROTOCOL_VERSION - 1, { _tag: 'Status' }),
]);
const oversized = await ask(PROTOCOL_VERSION, {
  _tag: 'Echo',
  value: 'x'.repeat(BROWSER_ACCEPTS_FROM_HOST_BYTES),
});
const after = await ask(PROTOCOL_VERSION, { _tag: 'Status' });

const checks = {
  currentCompleted: current.some(event => event.own && event.tag === 'Completed'),
  skewedRejected: skewed.some(event => event.own && event.tag === 'Rejected'),
  noForeignEvents: [...current, ...skewed].every(event => event.own),
  oversizedGotNothing: oversized.length === 0,
  hostAnswersAfterOversized: after.some(event => event.own && event.tag === 'Completed'),
};
process.stdout.write(`${JSON.stringify({ checks, current, skewed, oversized, after }, null, 2)}\n`);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
