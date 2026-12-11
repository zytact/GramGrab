import { Effect, FastCheck as fc, Schema } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import {
  normalizeInstantItems,
  normalizeProfilePicture,
  normalizeReelsMediaItems,
} from './normalize.ts';
import { ReelsMediaResponseSchema } from '../effect/schemas.ts';
import storyFixture from '../effect/__fixtures__/story.json';

describe('normalizeReelsMediaItems', () => {
  const [reel] =
    Schema.decodeUnknownSync(ReelsMediaResponseSchema)(storyFixture).data
      .xdt_api__v1__feed__reels_media.reels_media;

  it('reads each Story by its media pk, original size, and expiry', () => {
    const [image, video] = normalizeReelsMediaItems([reel!], 'story');
    expect(image).toMatchObject({
      mediaId: 'SANITIZED_MEDIA_46_ID',
      type: 'image',
      url: 'https://sanitized.invalid/media/46/image',
      width: 963,
      height: 1712,
      filenameHint: 'SANITIZED_MEDIA_45_ID_SANITIZED_MEDIA_46_ID',
      expiresAt: new Date(1_793_535_900_000).toJSON(),
    });
    expect(video).toMatchObject({
      type: 'video',
      url: 'https://sanitized.invalid/media/47/video',
      previewUrl: 'https://sanitized.invalid/media/47/image',
    });
  });

  it('omits expiry on Highlights even when their Story payload has a timestamp', () => {
    expect(normalizeReelsMediaItems([reel!], 'highlight')[0]).not.toHaveProperty('expiresAt');
  });
});

const instantPhoto = (username: string, id = '1_25025320', takenAt = 1_788_256_237) => ({
  __typename: 'XDTMediaDict' as const,
  id,
  taken_at: takenAt,
  source_type: 4,
  audience: 'besties',
  caption: null,
  user: {
    id: '25025320',
    username,
    full_name: 'A Friend',
    profile_pic_url: 'https://cdn.instagram.com/profile.jpg',
  },
  quick_snap_info: {},
  prompt_info: null,
  wearable_attribution_info: null,
  media_type: 1 as const,
  image_versions2: {
    candidates: [{ width: 1080, height: 1920, url: 'https://cdn.instagram.com/instant.jpg' }],
  },
  video_versions: null,
  video_dash_manifest: null,
  video_duration: null,
});

describe('normalizeInstantItems', () => {
  it('keeps creator usernames from producing hidden download filenames', async () => {
    const media = await Effect.runPromise(normalizeInstantItems([instantPhoto('._instagram_')]));

    expect(media[0]?.filenameHint).toBe('instagram_instant_1788256237_1_25025320');
  });

  it('starts every creator name and download filename with a letter or digit', () => {
    const username = fc
      .array(fc.constantFrom(...'._-@ aZ09é'.split('')), { maxLength: 40 })
      .map(characters => characters.join(''));
    fc.assert(
      fc.property(username, name => {
        const [media] = Effect.runSync(normalizeInstantItems([instantPhoto(name)]));
        expect(media?.creatorUsername).toMatch(/^[a-z0-9][a-z0-9._]{0,29}$/u);
        expect(media?.filenameHint).toMatch(/^[a-z0-9]/u);
      })
    );
  });
});

describe('Instants order', () => {
  const feed = [
    instantPhoto('instagram', '3_25025320', 1_788_256_300),
    instantPhoto('instagram', '1_25025320', 1_788_256_100),
    instantPhoto('instagram', '2_25025320', 1_788_256_200),
    instantPhoto('instagram', '4_25025320', 1_788_256_200),
  ];

  it('numbers Instants newest first, however the feed orders them', () => {
    fc.assert(
      fc.property(fc.shuffledSubarray(feed, { minLength: feed.length }), shuffled => {
        const media = Effect.runSync(normalizeInstantItems(shuffled));
        expect(media.map(item => [item.itemIndex, item.mediaId])).toEqual([
          [0, '3_25025320'],
          [1, '2_25025320'],
          [2, '4_25025320'],
          [3, '1_25025320'],
        ]);
      })
    );
  });
});

describe('normalizeProfilePicture', () => {
  it('names each Avatar by its picture, so a receipt matches only the picture it saved', () => {
    const pictureId = fc.stringMatching(/^[0-9A-Za-z_:-]{1,24}$/u);
    fc.assert(
      fc.property(pictureId, pictureId, (saved, current) => {
        const avatar = (id: string) =>
          normalizeProfilePicture(
            { pictureId: id, hdPictureUrl: 'https://cdn.instagram.com/avatar.jpg' },
            'instagram'
          ).mediaId;
        expect(avatar(saved) === avatar(current)).toBe(saved === current);
      })
    );
  });
});
