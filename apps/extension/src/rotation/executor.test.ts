import { Schema } from 'effect';
import { beforeEach, describe, expect, it, vi } from 'vite-plus/test';
import { AttemptOperationSchema } from '../download/attempt.ts';
import { browser } from '../lib/browser.ts';
import { getDownloadCalls, resetBrowserMocks } from '../test/setup.ts';
import { executeModifiedExport } from './executor.ts';
import { modifyImage } from './media.ts';

vi.mock('./media.ts', () => ({ modifyImage: vi.fn(), rotateVideo: vi.fn() }));

const operation = {
  ...Schema.decodeUnknownSync(AttemptOperationSchema)({
    operationId: '00000000-0000-4000-8000-000000000001',
    requestId: '00000000-0000-4000-8000-000000000002',
    itemIndex: 0,
    url: 'https://cdn.instagram.com/photo.jpg',
    filename: 'post_1.jpg',
    originalUrl: 'https://cdn.instagram.com/photo.jpg',
    originalFilename: 'post_1.jpg',
    mediaType: 'image',
    mode: 'direct',
    displayIndex: 0,
  }),
  mediaType: 'image' as const,
  mode: 'direct' as const,
  rotation: 90 as const,
};

describe('executeModifiedExport', () => {
  beforeEach(() => {
    resetBrowserMocks();
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: true,
        status: 200,
        statusText: '',
        blob: () => Promise.resolve(new Blob(['photo'])),
      })
    );
    vi.spyOn(browser.runtime, 'sendMessage').mockResolvedValue({});
  });

  it('offers the original when the media cannot be rotated', async () => {
    vi.mocked(modifyImage).mockRejectedValue(new Error('decode failed'));

    const result = await executeModifiedExport(
      operation,
      'https://www.instagram.com/p/abc/',
      'source'
    );

    expect(result).toMatchObject({
      status: 'failed',
      failure: { code: 'ROTATION_FAILED', phase: 'rotation' },
    });
    expect(getDownloadCalls()).toEqual([]);
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
  });

  it('names a crop failure as CROP_FAILED without downloading or writing history', async () => {
    const cropped = {
      ...operation,
      rotation: undefined,
      crop: { x: 0.1, y: 0.2, width: 0.5, height: 0.4 },
    };
    vi.mocked(modifyImage).mockRejectedValue(new Error('decode failed'));

    const result = await executeModifiedExport(
      cropped,
      'https://www.instagram.com/p/abc/',
      'source'
    );

    expect(result).toMatchObject({
      status: 'failed',
      failure: { code: 'CROP_FAILED', phase: 'crop' },
    });
    expect(getDownloadCalls()).toEqual([]);
    expect(browser.runtime.sendMessage).not.toHaveBeenCalled();
  });
});
