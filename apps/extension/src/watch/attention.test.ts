import { Arbitrary, FastCheck as fc } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { WatchStore } from './contracts.ts';
import { watchAttentionCount, watchAttentionItems } from './attention.ts';

describe('Watch attention count', () => {
  it('counts exactly the items the Watch lists', () => {
    fc.assert(
      fc.property(Arbitrary.make(WatchStore.fields.watches.value), watch => {
        expect(watchAttentionCount(watch)).toBe(watchAttentionItems(watch).length);
      }),
      { numRuns: 200 }
    );
  });
});
