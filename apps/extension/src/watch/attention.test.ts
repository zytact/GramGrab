import { Arbitrary, FastCheck as fc, Schema } from 'effect';
import { WatchAttention } from '@gramgrab/protocol';
import { describe, expect, it } from 'vite-plus/test';
import { WatchStore } from './contracts.ts';
import { watchAttentionCount, watchAttentionItems } from './attention.ts';

const decodeAttention = Schema.decodeUnknownSync(WatchAttention);

describe('Watch attention count', () => {
  it('counts exactly the valid wire items the Watch lists', () => {
    fc.assert(
      fc.property(Arbitrary.make(WatchStore.fields.watches.value), watch => {
        const items = watchAttentionItems(watch);
        expect(watchAttentionCount(watch)).toBe(items.length);
        for (const item of items) expect(() => decodeAttention(item)).not.toThrow();
      }),
      { numRuns: 200 }
    );
  });
});
