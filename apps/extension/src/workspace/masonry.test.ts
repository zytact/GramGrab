import { FastCheck as fc } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { distributeMasonryItems } from './masonry';

describe('distributeMasonryItems', () => {
  it('places each next item in the shortest column', () => {
    const items = [100, 300, 100, 100];
    expect(distributeMasonryItems(items, 2, item => item)).toEqual([[100, 100, 100], [300]]);
  });

  it('keeps every item in a single column when space is limited', () => {
    expect(distributeMasonryItems(['a', 'b'], 1, () => 1)).toEqual([['a', 'b']]);
  });

  it('falls back to one column when the requested count is not positive', () => {
    expect(distributeMasonryItems(['a', 'b'], 0, () => 1)).toEqual([['a', 'b']]);
  });

  it('preserves source order when columns have equal estimated heights', () => {
    expect(distributeMasonryItems(['a', 'b', 'c', 'd'], 2, () => 1)).toEqual([
      ['a', 'c'],
      ['b', 'd'],
    ]);
  });

  it('returns the requested empty columns when there are no items', () => {
    expect(distributeMasonryItems([], 3, () => 1)).toEqual([[], [], []]);
  });
});

describe('masonry properties', () => {
  const heights = fc.array(fc.integer({ min: 1, max: 2_000 }), { maxLength: 60 });
  const columnCount = fc.integer({ min: 1, max: 6 });

  it('places every item once and keeps source order within each column', () => {
    fc.assert(
      fc.property(heights, columnCount, (sizes, count) => {
        const columns = distributeMasonryItems(
          sizes.map((_, index) => index),
          count,
          index => sizes[index]!
        );
        expect(columns).toHaveLength(count);
        expect(columns.flat().sort((a, b) => a - b)).toEqual(sizes.map((_, index) => index));
        for (const column of columns) expect(column).toEqual([...column].sort((a, b) => a - b));
      })
    );
  });

  it('keeps column heights within one tallest item of each other', () => {
    fc.assert(
      fc.property(heights, columnCount, (sizes, count) => {
        const columns = distributeMasonryItems(sizes, count, size => size);
        const totals = columns.map(column => column.reduce((sum, size) => sum + size, 0));
        expect(Math.max(...totals) - Math.min(...totals)).toBeLessThanOrEqual(
          Math.max(0, ...sizes)
        );
      })
    );
  });
});
