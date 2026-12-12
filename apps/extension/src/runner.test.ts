import { describe, expect, it } from 'vite-plus/test';
import {
  DirectExport,
  ExportOperation,
  HumanItemNumber,
  InternalItemIndex,
  MediaIdentity,
  OperationId,
  SilentExport,
} from '@gramgrab/protocol';
import { requestedRunnerMedia, runnerOperation } from './runner.ts';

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

describe('runner operation planning', () => {
  const silent = ExportOperation.make({
    operationId: OperationId.make('00000000-0000-4000-8000-000000000002'),
    itemNumber: HumanItemNumber.make(1),
    mode: SilentExport.make({ reencode: 'forbid' }),
  });
  const media = (type: 'image' | 'video') => ({
    url: `https://cdn.instagram.com/instant.${type === 'video' ? 'mp4' : 'jpg'}`,
    itemIndex: 0,
    type,
    filenameHint: 'instagram_instant',
  });

  it('downloads a photo as is when silent mode applies to every item', () => {
    expect(runnerOperation(silent, media('image'), {})).toMatchObject({
      mode: 'direct',
      filename: 'instagram_instant_1.jpg',
    });
  });

  it('removes the audio from a video', () => {
    expect(runnerOperation(silent, media('video'), {})).toMatchObject({
      mode: 'silent',
      filename: 'instagram_instant_1_silent.mp4',
    });
  });
});
