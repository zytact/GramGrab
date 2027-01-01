import { describe, expect, it } from 'vite-plus/test';
import { OperationIdSchema, RequestIdSchema } from '../download/contracts.ts';
import type { AttemptEntry } from '../download/attempt.ts';
import { silentProgressMessage } from './progress.ts';

describe('silent video progress message', () => {
  it('describes a direct video crop as cropping, not removing audio', () => {
    const cropping: AttemptEntry = {
      operation: {
        operationId: OperationIdSchema.make('10000000-0000-4000-8000-000000000001'),
        requestId: RequestIdSchema.make('00000000-0000-4000-8000-000000000001'),
        itemIndex: 1,
        displayIndex: 1,
        url: 'https://example.com/1.mp4',
        filename: '1.mp4',
        originalUrl: 'https://example.com/1.mp4',
        originalFilename: '1.mp4',
        mediaType: 'video',
        mode: 'direct',
        crop: { x: 0, y: 0, width: 0.5, height: 1 },
      },
      outcome: { status: 'pending', phase: 'processing', progress: 0.3 },
      executionCount: 1,
      manualRetryCount: 0,
    };
    expect(silentProgressMessage([cropping])).toBe('Cropping video… 30%');
  });
});
