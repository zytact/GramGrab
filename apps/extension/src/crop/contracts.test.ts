import { FastCheck as fc, Schema } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import {
  CropSchema,
  cropPixels,
  fitAspect,
  FULL_FRAME,
  moveCrop,
  normalizeCrop,
  resizeCrop,
  rotateCropClockwise,
  stepCrop,
  type Crop,
  type CropHandle,
} from './contracts.ts';

const crop = { x: 0.1, y: 0.2, width: 0.3, height: 0.4 };

describe('crop', () => {
  it('accepts only a rectangle inside the frame', () => {
    const isCrop = Schema.is(CropSchema);
    expect(isCrop(crop)).toBe(true);
    expect(isCrop({ ...crop, x: 0.8 })).toBe(false);
    expect(isCrop({ ...crop, width: 0 })).toBe(false);
  });

  it('stores a whole-frame crop as no crop', () => {
    expect(normalizeCrop(FULL_FRAME)).toBeUndefined();
    expect(normalizeCrop(crop)).toEqual(crop);
    expect(normalizeCrop({ x: -1e-17, y: 0.5, width: 0.5, height: 0.6 })).toEqual({
      x: 0,
      y: 0.5,
      width: 0.5,
      height: 0.5,
    });
  });

  it('follows its region through four quarter turns back to where it started', () => {
    const turned = rotateCropClockwise(crop);
    expect(turned).toEqual({ x: 0.4, y: 0.1, width: 0.4, height: 0.3 });
    const full = [1, 2, 3].reduce(rotateCropClockwise, turned);
    expect(full.x).toBeCloseTo(crop.x);
    expect(full.y).toBeCloseTo(crop.y);
  });

  it('stays a valid crop when it sits on the bottom edge', () => {
    const height = 0.30004191191780444;
    const turned = rotateCropClockwise({ x: 0, y: 1 - height, width: 0.5, height });
    expect(Schema.is(CropSchema)(turned)).toBe(true);
  });

  it('converts to whole pixels that never leave the frame', () => {
    expect(cropPixels(crop, 1000, 500)).toEqual({ x: 100, y: 100, width: 300, height: 200 });
    expect(cropPixels({ x: 0.999, y: 0, width: 0.001, height: 1 }, 10, 10)).toEqual({
      x: 9,
      y: 0,
      width: 1,
      height: 10,
    });
  });

  it('moves without crossing an edge', () => {
    expect(moveCrop(crop, 1, -1)).toEqual({ ...crop, x: 0.7, y: 0 });
  });

  it('fits the largest crop of a preset aspect, centred on the current crop', () => {
    const square = fitAspect(FULL_FRAME, 1, 16 / 9);
    expect(square.height).toBe(1);
    expect(square.width * (16 / 9)).toBeCloseTo(1);
    expect(square.x).toBeCloseTo((1 - square.width) / 2);
    expect(fitAspect(FULL_FRAME, 9 / 16, 1)).toMatchObject({ height: 1, width: 9 / 16 });
  });

  it('resizes from a corner while holding the opposite corner', () => {
    expect(resizeCrop(crop, 'se', { x: 0.6, y: 0.9 })).toEqual({
      x: 0.1,
      y: 0.2,
      width: 0.5,
      height: expect.closeTo(0.7),
    });
    const flipped = resizeCrop(crop, 'nw', { x: 0.9, y: 0.9 });
    expect(flipped.x + flipped.width).toBeCloseTo(0.4);
    expect(flipped.width).toBeCloseTo(0.05);
  });

  it('keeps a locked aspect while resizing and stepping', () => {
    const lock = { ratio: 1, frameRatio: 2 };
    const resized = resizeCrop(crop, 'se', { x: 0.9, y: 0.3 }, lock);
    expect((resized.width * 2) / resized.height).toBeCloseTo(1);
    expect(resized.y + resized.height).toBeLessThanOrEqual(1);
    const stepped = stepCrop(resized, { dx: -1, dy: 0 }, true, lock);
    expect((stepped.width * 2) / stepped.height).toBeCloseTo(1);
    expect(stepped.width).toBeCloseTo(resized.width - 0.01);
  });

  it('never hands back a crop the schema rejects, even where floating point overshoots an edge', () => {
    const isCrop = Schema.is(CropSchema);
    const portraitOnNearSquare = fitAspect(FULL_FRAME, 4 / 5, 1.1616253976531445);
    const lockedCornerDrag = resizeCrop(
      { x: 0, y: 0.614973562024376, width: 1, height: 0.31640625 },
      'ne',
      { x: 0.7508942608492888, y: 0.941574192578706 },
      { ratio: 9 / 16, frameRatio: 16 / 9 }
    );
    expect(isCrop(portraitOnNearSquare)).toBe(true);
    expect(isCrop(lockedCornerDrag)).toBe(true);
    expect(isCrop(rotateCropClockwise(lockedCornerDrag))).toBe(true);
  });
});

const isCrop = Schema.is(CropSchema);
const span = fc
  .double({ min: 0, max: 0.95, noNaN: true })
  .chain(start =>
    fc.double({ min: 1e-6, max: 1 - start, noNaN: true }).map(size => [start, size] as const)
  );
const anyCrop: fc.Arbitrary<Crop> = fc
  .tuple(span, span)
  .map(([[x, width], [y, height]]) => ({ x, y, width, height }));
const point = fc.record({
  x: fc.double({ min: -0.5, max: 1.5, noNaN: true }),
  y: fc.double({ min: -0.5, max: 1.5, noNaN: true }),
});
const ratio = fc.double({ min: 0.2, max: 5, noNaN: true });
const aspectLock = fc.option(fc.record({ ratio, frameRatio: ratio }), { nil: undefined });
const handle = fc.constantFrom<CropHandle>('nw', 'ne', 'sw', 'se');
const unit = fc.integer({ min: -1, max: 1 });

describe('crop geometry properties', () => {
  it('keeps every edited crop inside the frame', () => {
    fc.assert(
      fc.property(anyCrop, handle, point, aspectLock, ratio, (crop, corner, to, lock, aspect) => {
        const edited = [
          normalizeCrop(crop) ?? FULL_FRAME,
          rotateCropClockwise(crop),
          fitAspect(crop, aspect, lock?.frameRatio ?? 1),
          resizeCrop(crop, corner, to, lock),
          moveCrop(crop, to.x - crop.x, to.y - crop.y),
        ];
        expect(edited.filter(result => !isCrop(result))).toEqual([]);
      })
    );
  });

  it('keeps every arrow-key step inside the frame', () => {
    fc.assert(
      fc.property(anyCrop, unit, unit, fc.boolean(), aspectLock, (crop, dx, dy, resize, lock) => {
        expect(isCrop(stepCrop(crop, { dx, dy }, resize, lock))).toBe(true);
      })
    );
  });

  it('returns to the same region after four quarter turns', () => {
    fc.assert(
      fc.property(anyCrop, crop => {
        const turned = [1, 2, 3, 4].reduce(rotateCropClockwise, crop);
        for (const side of ['x', 'y', 'width', 'height'] as const)
          expect(turned[side]).toBeCloseTo(crop[side], 9);
      })
    );
  });

  it('converts to a non-empty pixel rectangle inside any frame size', () => {
    const pixels = fc.integer({ min: 1, max: 8192 });
    fc.assert(
      fc.property(anyCrop, pixels, pixels, (crop, width, height) => {
        const region = cropPixels(crop, width, height);
        expect(region.width).toBeGreaterThanOrEqual(1);
        expect(region.height).toBeGreaterThanOrEqual(1);
        expect(region.x + region.width).toBeLessThanOrEqual(width);
        expect(region.y + region.height).toBeLessThanOrEqual(height);
      })
    );
  });
});
