import { FastCheck as fc, Struct } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import {
  canonicalizeInstagramUrl,
  isInstagramSource,
  sanitizeSnapshot,
  decodeWorkspaceSnapshot,
  type InstagramTarget,
  type WorkspaceSnapshot,
} from './contracts';

const snapshot: WorkspaceSnapshot = {
  version: 4,
  acquisition: { kind: 'source' },
  createdAt: 1,
  expiresAt: Date.now() + 60_000,
  url: 'https://www.instagram.com/p/example/',
  fetchedUrl: 'https://www.instagram.com/p/example/',
  status: 'done',
  message: 'Ready',
  mediaItems: [
    {
      index: 0,
      type: 'image',
      url: 'https://cdn.example/image.jpg',
      filenameHint: 'image',
      selected: true,
      previewUrl: 'data:image/png;base64,preview',
      width: 1080,
      height: 1920,
    },
  ],
  frameExportSettings: {},
  removeAudioIndexes: [],
};

describe('workspace contracts', () => {
  it('accepts only Instagram HTTP sources', () => {
    expect(isInstagramSource('https://www.instagram.com/p/example/')).toBe(true);
    expect(isInstagramSource('https://instagram.com/p/example/')).toBe(true);
    expect(isInstagramSource('https://notinstagram.com/p/example/')).toBe(false);
    expect(isInstagramSource('not a URL')).toBe(false);
  });

  it('strictly canonicalizes supported targets', () => {
    expect(
      canonicalizeInstagramUrl('http://instagram.com/p/example/?img_index=2&utm=x#comments')
    ).toMatchObject({
      url: 'https://www.instagram.com/p/example/?img_index=2',
      target: { type: 'post', shortcode: 'example', carouselIndex: 1 },
    });
    expect(canonicalizeInstagramUrl('https://www.instagram.com/stories/name/12345/')).toMatchObject(
      { url: 'https://www.instagram.com/stories/name/', target: { type: 'story' } }
    );
    expect(canonicalizeInstagramUrl('https://www.instagram.com/explore/')).toBeNull();
    expect(canonicalizeInstagramUrl('https://evilinstagram.com/p/example/')).toBeNull();
    expect(canonicalizeInstagramUrl('ftp://www.instagram.com/p/example/')).toBeNull();
    expect(canonicalizeInstagramUrl('https://www.instagram.com/p/example/extra/')).toBeNull();
  });

  it('canonicalizes username-prefixed permanent media URLs', () => {
    expect(
      canonicalizeInstagramUrl('https://www.instagram.com/nihaasclipss/reel/DdasFegNWZ7/')
    ).toEqual({
      url: 'https://www.instagram.com/reel/DdasFegNWZ7/',
      target: { type: 'reel', shortcode: 'DdasFegNWZ7' },
    });
    expect(canonicalizeInstagramUrl('https://www.instagram.com/creator/p/example/')).toEqual({
      url: 'https://www.instagram.com/p/example/',
      target: { type: 'post', shortcode: 'example', carouselIndex: undefined },
    });
  });

  it('canonicalizes singular and plural reel URLs to the same source', () => {
    const expected = {
      url: 'https://www.instagram.com/reel/DdqbmumzPYZ/',
      target: { type: 'reel' as const, shortcode: 'DdqbmumzPYZ' },
    };

    expect(canonicalizeInstagramUrl('https://www.instagram.com/reel/DdqbmumzPYZ/')).toEqual(
      expected
    );
    expect(canonicalizeInstagramUrl('https://www.instagram.com/reels/DdqbmumzPYZ/')).toEqual(
      expected
    );
    expect(canonicalizeInstagramUrl('https://www.instagram.com/reels/')).toBeNull();
  });

  it('removes transient data URL previews from transfers', () => {
    const item = sanitizeSnapshot(snapshot).mediaItems[0];
    expect(item?.previewUrl).toBeUndefined();
    expect(item).toMatchObject({ width: 1080, height: 1920 });
  });

  it('keeps Story expiry and Instant share time when transferring results to the workspace', () => {
    const expiresAt = '2026-10-08T12:00:00.000Z';
    const sharedAt = '2026-10-07T12:00:00.000Z';
    const transferred = sanitizeSnapshot({
      ...snapshot,
      mediaItems: [{ ...snapshot.mediaItems[0]!, expiresAt, sharedAt }],
    });
    expect(transferred.mediaItems[0]).toMatchObject({ expiresAt, sharedAt });
  });

  it('keeps older geometry-free snapshots valid', () => {
    const olderSnapshot = sanitizeSnapshot({
      ...snapshot,
      mediaItems: [{ ...snapshot.mediaItems[0]!, width: undefined, height: undefined }],
    });
    expect(olderSnapshot.mediaItems[0]).not.toHaveProperty('width');
    expect(olderSnapshot.mediaItems[0]).not.toHaveProperty('height');
  });

  it('rejects a version 4 snapshot without an explicit acquisition origin', () => {
    expect(decodeWorkspaceSnapshot(Struct.omit(snapshot, 'acquisition'))).toBeUndefined();
  });

  it('decodes what the writer transfers', () => {
    const transferred = sanitizeSnapshot(snapshot);
    expect(decodeWorkspaceSnapshot(transferred)).toEqual(transferred);
  });

  it('rejects an expired snapshot', () => {
    expect(decodeWorkspaceSnapshot({ ...snapshot, expiresAt: Date.now() - 1 })).toBeUndefined();
  });

  it.each([
    { width: 0, height: 1920 },
    { width: 1080, height: -1 },
    { width: Number.NaN, height: 1920 },
    { width: 1080, height: Number.POSITIVE_INFINITY },
    { width: 1080, height: undefined },
  ])('removes invalid or incomplete geometry from transfers: %o', dimensions => {
    const sanitized = sanitizeSnapshot({
      ...snapshot,
      mediaItems: [{ ...snapshot.mediaItems[0]!, ...dimensions }],
    });

    expect(sanitized.mediaItems[0]).not.toHaveProperty('width');
    expect(sanitized.mediaItems[0]).not.toHaveProperty('height');
  });
});

const RESERVED = ['p', 'reel', 'reels', 'stories', 'explore', 'direct', 'accounts', 'tv'];
const username = fc
  .stringMatching(/^[a-z0-9._]{1,30}$/u)
  .filter(name => !RESERVED.includes(name) && name !== '.' && name !== '..');
const shortcode = fc.stringMatching(/^[A-Za-z0-9_-]{1,16}$/u);
const numericId = fc.stringMatching(/^[0-9]{1,19}$/u);
const prefix = fc.option(
  username.map(name => `/${name}`),
  { nil: '' }
);

interface Spelled {
  readonly path: string;
  readonly url: string;
  readonly target: InstagramTarget;
}

const spelled: fc.Arbitrary<Spelled> = fc.oneof(
  fc.tuple(prefix, shortcode).map(([owner, code]): Spelled => ({
    path: `${owner}/p/${code}`,
    url: `https://www.instagram.com/p/${code}/`,
    target: { type: 'post', shortcode: code },
  })),
  fc
    .tuple(prefix, fc.constantFrom('reel', 'reels'), shortcode)
    .map(([owner, kind, code]): Spelled => ({
      path: `${owner}/${kind}/${code}`,
      url: `https://www.instagram.com/reel/${code}/`,
      target: { type: 'reel', shortcode: code },
    })),
  fc
    .tuple(
      username.filter(name => name !== 'highlights'),
      fc.option(numericId, { nil: '' })
    )
    .map(([name, storyId]): Spelled => ({
      path: `/stories/${name}${storyId && `/${storyId}`}`,
      url: `https://www.instagram.com/stories/${name}/`,
      target: { type: 'story', username: name },
    })),
  numericId.map((id): Spelled => ({
    path: `/stories/highlights/${id}`,
    url: `https://www.instagram.com/stories/highlights/${id}/`,
    target: { type: 'highlight', highlightId: id },
  })),
  username.map((name): Spelled => ({
    path: `/${name}`,
    url: `https://www.instagram.com/${name}/`,
    target: { type: 'profile', username: name },
  }))
);

const spelling = fc.record({
  origin: fc.constantFrom(
    'https://www.instagram.com',
    'http://instagram.com',
    'https://INSTAGRAM.com',
    'http://www.instagram.com:80'
  ),
  slash: fc.constantFrom('', '/'),
  query: fc.constantFrom('', '?igsh=abc', '?utm_source=ig_web_copy_link&img_index=x'),
  hash: fc.constantFrom('', '#comments'),
});

describe('Instagram URL canonicalization properties', () => {
  it('reads every spelling of a link as one target at one canonical URL', () => {
    fc.assert(
      fc.property(spelled, spelling, ({ path, url, target }, { origin, slash, query, hash }) => {
        const canonical = canonicalizeInstagramUrl(`${origin}${path}${slash}${query}${hash}`);
        expect(canonical?.url).toBe(url);
        expect(canonical?.target).toMatchObject(target);
      })
    );
  });

  it('keeps a canonical URL unchanged when read again', () => {
    const imageIndex = fc.option(fc.integer({ min: -2, max: 30 }), { nil: undefined });
    fc.assert(
      fc.property(spelled, imageIndex, ({ path }, index) => {
        const query = index === undefined ? '' : `?img_index=${index}`;
        const canonical = canonicalizeInstagramUrl(`https://instagram.com${path}/${query}`);
        expect(canonical).not.toBeNull();
        expect(canonicalizeInstagramUrl(canonical!.url)).toEqual(canonical);
      })
    );
  });

  it('keeps a positive carousel position and drops any other', () => {
    fc.assert(
      fc.property(shortcode, fc.integer({ min: -5, max: 1_000 }), (code, position) => {
        const { url, target } = canonicalizeInstagramUrl(
          `https://www.instagram.com/p/${code}/?img_index=${position}`
        )!;
        expect(target).toEqual({
          type: 'post',
          shortcode: code,
          carouselIndex: position > 0 ? position - 1 : undefined,
        });
        expect(new URL(url).searchParams.get('img_index')).toBe(
          position > 0 ? String(position) : null
        );
      })
    );
  });
});
