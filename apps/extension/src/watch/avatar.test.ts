import { Effect, Either } from 'effect';
import { afterEach, describe, expect, it, vi } from 'vite-plus/test';
import { readAvatar } from './avatar.ts';

const read = (pictureUrl: string) =>
  Effect.runPromise(
    Effect.either(readAvatar({ accountId: '2002', username: 'instagram', pictureUrl }))
  );

describe('readAvatar', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('reads the picture identity in browsers without URL.parse', async () => {
    vi.stubGlobal('URL', Object.assign(class extends URL {}, { parse: undefined }));
    const pictureUrl = 'https://sanitized.invalid/v/PIC_A.jpg?stp=s150x150';

    expect(await read(pictureUrl)).toEqual(
      Either.right({ pictureId: 'PIC_A', pictureUrl, hdPictureUrl: pictureUrl })
    );
    expect(await read('not a url')).toMatchObject({ left: { _tag: 'ResponseShapeUnknown' } });
  });
});
