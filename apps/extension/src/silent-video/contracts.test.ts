import { describe, expect, it } from 'vite-plus/test';
import { createRequestId } from '../download/contracts.ts';
import { decodeSilentWorkerRequest } from './contracts.ts';

describe('silent video worker protocol', () => {
  it('rejects an inspect request missing its operationId', async () => {
    await expect(
      decodeSilentWorkerRequest({
        _tag: 'inspect',
        requestId: createRequestId(),
        url: 'https://example.com/video.mp4',
        useCachedInput: false,
      })
    ).rejects.toThrow(/\["operationId"\].*is missing/s);
  });
});
