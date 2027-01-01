import { FastCheck as fc } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import {
  clampFrameSecond,
  DEFAULT_FRAME_SECOND,
  formatFrameTimestamp,
  frameFilename,
  frameTimestampAriaValue,
  maximumFrameSecond,
} from './timestamp.ts';

describe('frame timestamp policy', () => {
  it.each([
    [0.4, 0],
    [1, 0],
    [1.1, 1],
    [5, 4],
    [5.1, 5],
    [Number.POSITIVE_INFINITY, undefined],
    [Number.NaN, undefined],
  ])('selects the last whole second before %s', (duration, expected) => {
    expect(maximumFrameSecond(duration)).toBe(expected);
  });

  it('defaults to five seconds when safe and clamps all values', () => {
    expect(clampFrameSecond(DEFAULT_FRAME_SECOND, 12)).toBe(5);
    expect(clampFrameSecond(DEFAULT_FRAME_SECOND, 2.1)).toBe(2);
    expect(clampFrameSecond(99, 5)).toBe(4);
    expect(clampFrameSecond(-1, 5)).toBe(0);
  });

  it('formats display, accessible values, and filenames consistently', () => {
    expect(formatFrameTimestamp(65)).toBe('01:05');
    expect(frameTimestampAriaValue(1)).toBe('1 second');
    expect(frameTimestampAriaValue(65)).toBe('65 seconds');
    expect(frameFilename('clip', 65)).toBe('clip_frame_01-05.jpg');
  });
});

describe('frame timestamp properties', () => {
  it('clamps any requested second to a whole second the video contains', () => {
    fc.assert(
      fc.property(
        fc.double({ noNaN: true, min: -1e6, max: 1e6 }),
        fc.double({ min: 1e-3, max: 36_000, noNaN: true }),
        (requested, duration) => {
          const second = clampFrameSecond(requested, duration);
          expect(Number.isInteger(second)).toBe(true);
          expect(second).toBeGreaterThanOrEqual(0);
          expect(second).toBeLessThan(duration);
        }
      )
    );
  });
});
