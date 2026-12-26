import { Effect, Schema } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import {
  decodeEvent,
  decodeRequest,
  Event,
  HumanItemNumber,
  InternalItemIndex,
  Request,
  WatchesFile,
} from '../src/index.ts';
import { eventFixtures, requestFixtures, requestId } from './fixtures.ts';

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
});
