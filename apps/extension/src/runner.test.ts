import { describe, expect, it } from 'vite-plus/test';
import {
  DirectExport,
  ExportOperation,
  HumanItemNumber,
  InternalItemIndex,
  MediaIdentity,
  OperationId,
} from '@gramgrab/protocol';
import { requestedRunnerMedia } from './runner.ts';

describe('runner media reconciliation', () => {
  const operation = ExportOperation.make({
    operationId: OperationId.make('00000000-0000-4000-8000-000000000001'),
    itemNumber: HumanItemNumber.make(1),
    mediaIdentity: MediaIdentity.make({
      itemIndex: InternalItemIndex.make(0),
      mediaId: 'target',
    }),
    mode: DirectExport.make({}),
  });

  it('resolves a reordered Instant by stable media ID', () => {
    const media = [
      {
        url: 'https://cdn.instagram.com/wrong.jpg',
        itemIndex: 0,
        mediaId: 'other',
        type: 'image' as const,
        filenameHint: 'other',
      },
      {
        url: 'https://cdn.instagram.com/fresh.jpg',
        itemIndex: 1,
        mediaId: 'target',
        type: 'image' as const,
        filenameHint: 'target',
      },
    ];

    expect(requestedRunnerMedia(media)(operation)).toBe(media[1]);
  });

  it('resolves nothing when two items share the requested media ID', () => {
    const item = {
      url: 'https://cdn.instagram.com/target.jpg',
      mediaId: 'target',
      type: 'image' as const,
      filenameHint: 'instagram',
    };
    const media = [
      { ...item, itemIndex: 0 },
      { ...item, itemIndex: 1 },
    ];

    expect(requestedRunnerMedia(media)(operation)).toBeUndefined();
  });
});
