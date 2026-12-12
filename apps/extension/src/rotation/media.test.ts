// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { drawModified } from './media.ts';

describe('drawModified', () => {
  const context = { drawImage: vi.fn(), translate: vi.fn(), rotate: vi.fn() };
  const source = document.createElement('canvas');

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(
      context as unknown as CanvasRenderingContext2D
    );
  });

  it('turns first, then crops in the turned frame, drawing once onto one canvas', () => {
    const createElement = vi.spyOn(document, 'createElement');

    const canvas = drawModified(source, 400, 200, {
      rotation: 90,
      crop: { x: 0.5, y: 0.25, width: 0.5, height: 0.5 },
    })!;

    expect(createElement).toHaveBeenCalledTimes(1);
    expect([canvas.width, canvas.height]).toEqual([100, 200]);
    expect(context.translate).toHaveBeenCalledWith(0, 100);
    expect(context.rotate).toHaveBeenCalledWith(Math.PI / 2);
    expect(context.drawImage).toHaveBeenCalledTimes(1);
    expect(context.drawImage).toHaveBeenCalledWith(source, -200, -100, 400, 200);
  });

  it('keeps the whole turned frame without a crop', () => {
    const canvas = drawModified(source, 400, 200, { rotation: 270 })!;

    expect([canvas.width, canvas.height]).toEqual([200, 400]);
    expect(context.translate).toHaveBeenCalledWith(100, 200);
    expect(context.rotate).toHaveBeenCalledWith((3 * Math.PI) / 2);
    expect(context.drawImage).toHaveBeenCalledWith(source, -200, -100, 400, 200);
  });

  it('crops an unturned frame by shifting the source', () => {
    const canvas = drawModified(source, 400, 200, {
      crop: { x: 0.25, y: 0.5, width: 0.5, height: 0.5 },
    })!;

    expect([canvas.width, canvas.height]).toEqual([200, 100]);
    expect(context.translate).toHaveBeenCalledWith(100, 0);
    expect(context.rotate).toHaveBeenCalledWith(0);
    expect(context.drawImage).toHaveBeenCalledWith(source, -200, -100, 400, 200);
  });
});
