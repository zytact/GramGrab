import { expect, it } from 'vite-plus/test';
import { settledRuntimes } from './media-item.ts';

it('leaves no preview or frame load stuck when results are shown again', () => {
  expect(
    settledRuntimes({
      0: { frame: { status: 'exporting', durationSeconds: 9 }, preview: 'failed' },
      1: { frame: { status: 'loading' }, preview: 'loading' },
      2: { frame: { status: 'idle' }, preview: 'idle', intrinsic: { width: 4, height: 5 } },
    })
  ).toEqual({
    0: { frame: { status: 'ready', durationSeconds: 9 }, preview: 'idle' },
    1: { frame: { status: 'failed', error: 'Loading the video stopped.' }, preview: 'idle' },
    2: { frame: { status: 'idle' }, preview: 'idle', intrinsic: { width: 4, height: 5 } },
  });
});
