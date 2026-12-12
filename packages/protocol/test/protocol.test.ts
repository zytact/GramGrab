import { Effect, Schema } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import {
  decodeEvent,
  decodeRequest,
  Event,
  HumanItemNumber,
  InternalItemIndex,
  OperationId,
  Request,
  RequestId,
  WatchesFile,
} from '../src/index.ts';
import {
  eventFixtures,
  operationId,
  requestFixtures,
  requestId,
  retryRequestId,
} from './fixtures.ts';

describe('protocol version 8', () => {
  it.each(requestFixtures)('decodes and round-trips command fixture %#', fixture => {
    const decoded = Effect.runSync(decodeRequest(fixture));
    expect(Effect.runSync(decodeRequest(Schema.encodeSync(Request)(decoded)))).toEqual(decoded);
  });

  it.each(eventFixtures)('decodes and round-trips event fixture %#', fixture => {
    const decoded = Effect.runSync(decodeEvent(fixture));
    expect(Effect.runSync(decodeEvent(Schema.encodeSync(Event)(decoded)))).toEqual(decoded);
  });

  it('keeps human item numbers 1-based and internal item indexes 0-based', () => {
    expect(() => Schema.decodeUnknownSync(HumanItemNumber)(0)).toThrow();
    expect(() => Schema.decodeUnknownSync(InternalItemIndex)(-1)).toThrow();
    expect(Schema.decodeUnknownSync(InternalItemIndex)(0)).toBe(0);
  });

  it('rejects unsupported protocol versions and out-of-range progress', () => {
    for (const version of [1, 2, 3, 4, 5, 6, 7, 9]) {
      expect(() =>
        Effect.runSync(decodeRequest({ version, requestId, command: { _tag: 'HistoryList' } }))
      ).toThrow();
      expect(() =>
        Effect.runSync(decodeEvent({ version, requestId, event: { _tag: 'Accepted' } }))
      ).toThrow();
    }
    expect(() =>
      Schema.decodeUnknownSync(Event)({
        version: 8,
        requestId,
        event: { _tag: 'Progress', phase: 'resolving', progress: 1.01 },
      })
    ).toThrow();
  });

  it('reads a Watches file only at its own version, with each account once and no other field', () => {
    const watch = {
      accountId: '2002',
      username: 'instagram',
      enabled: true,
      kinds: ['posts'],
      actions: ['collect'],
    };
    const decode = Schema.decodeUnknownSync(WatchesFile);
    const file = { format: 'gramgrab-watches', version: 1, watches: [watch] };

    expect(decode(file)).toEqual(file);
    expect(() => decode({ ...file, version: 2 })).toThrow();
    expect(() => decode({ ...file, watches: [watch, watch] })).toThrow();
    expect(() => decode({ ...file, watches: [{ ...watch, baselineCutoff: 1 }] })).toThrow();
  });

  it('preserves operation identity while transport retries receive fresh request identities', () => {
    const exportFixture = requestFixtures.find(
      fixture =>
        typeof fixture === 'object' &&
        fixture !== null &&
        'command' in fixture &&
        typeof fixture.command === 'object' &&
        fixture.command !== null &&
        '_tag' in fixture.command &&
        fixture.command._tag === 'Export'
    );
    const original = Schema.decodeUnknownSync(Request)(exportFixture);
    const encoded = Schema.encodeSync(Request)(original);
    const retry = Schema.decodeUnknownSync(Request)({
      ...encoded,
      requestId: retryRequestId,
    });

    expect(original.requestId).not.toBe(retry.requestId);
    if (original.command._tag !== 'Export' || retry.command._tag !== 'Export') {
      throw new Error('Expected export fixtures');
    }
    expect(original.command.operations[0]?.operationId).toBe(operationId);
    expect(retry.command.operations[0]?.operationId).toBe(operationId);
  });

  it('decodes canonical branded identities', () => {
    expect(Schema.decodeUnknownSync(RequestId)(requestId)).toBe(requestId);
    expect(Schema.decodeUnknownSync(OperationId)(operationId)).toBe(operationId);
  });
});
