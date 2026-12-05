/**
 * Fixture-based schema tests.
 *
 * Each test decodes a real Instagram API response captured by
 * scripts/capture-ig-fixtures.mjs. They verify that our schemas can parse
 * the actual shapes IG serves today. If any test fails after a schema change,
 * it means the real API shape diverged. See src/effect/__fixtures__/README.md
 * for the refresh workflow.
 */
import { Effect, Schema } from 'effect';
import { assert, describe, it, expect } from 'vite-plus/test';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  HighlightsTrayResponseSchema,
  InstantPhotoSchema,
  InstantVideoSchema,
  InstantsFeedResponseSchema,
  ReelsMediaResponseSchema,
  ShortcodeMediaResponseSchema,
} from './schemas.ts';
import { PostsResponse } from '../watch/posts.ts';
import type { ShortcodeImage, ShortcodeSidecar, ShortcodeVideo } from './schemas.ts';

function loadFixture(name: string): unknown {
  const raw = readFileSync(join(import.meta.dirname, '__fixtures__', name), 'utf-8');
  return JSON.parse(raw);
}

describe.each(['highlights.json', 'story.json'])('fixtures: %s', name => {
  it('decodes every item as a known image or video Story', async () => {
    const result = await Effect.runPromise(
      Schema.decodeUnknown(ReelsMediaResponseSchema)(loadFixture(name))
    );
    const items = result.data.xdt_api__v1__feed__reels_media.reels_media.flatMap(
      reel => reel.items
    );
    const types = items.map(item => ('pk' in item ? item.media_type : item.__typename));
    expect(new Set(types)).toEqual(new Set([1, 2]));
  });
});

describe('fixtures: active Instants', () => {
  it.each([
    'instants-photo.json',
    'instants-video.json',
    'instants-empty.json',
    'instants-unknown.json',
  ])('decodes %s', async name => {
    await expect(
      Effect.runPromise(Schema.decodeUnknown(InstantsFeedResponseSchema)(loadFixture(name)))
    ).resolves.toBeDefined();
  });

  it('rejects a changed known typename shape', async () => {
    await expect(
      Effect.runPromise(
        Schema.decodeUnknown(InstantsFeedResponseSchema)(loadFixture('instants-invalid-known.json'))
      )
    ).rejects.toBeDefined();
  });

  it('keeps ordered items and sample items separate', async () => {
    const decoded = await Effect.runPromise(
      Schema.decodeUnknown(InstantsFeedResponseSchema)(loadFixture('instants-photo.json'))
    );
    expect(decoded.data.xdt_get_quick_snaps.items_ordered_by_time).toHaveLength(3);
    expect(decoded.data.xdt_get_quick_snaps.sample_items).toEqual([]);
  });

  it('decodes live caption, prompt, and filter metadata', async () => {
    const decoded = await Effect.runPromise(
      Schema.decodeUnknown(InstantsFeedResponseSchema)(loadFixture('instants-photo.json'))
    );
    const item = decoded.data.xdt_get_quick_snaps.items_ordered_by_time[1];
    assert(Schema.is(InstantPhotoSchema)(item));
    expect(item.caption?.__typename).toBe('XDTCommentDict');
    expect(typeof item.caption?.text).toBe('string');
    expect(typeof item.prompt_info?.id).toBe('string');
    expect(typeof item.prompt_info?.text).toBe('string');
    expect(typeof item.quick_snap_info.filter_key).toBe('string');
  });

  it('decodes live progressive video version identifiers', async () => {
    const decoded = await Effect.runPromise(
      Schema.decodeUnknown(InstantsFeedResponseSchema)(loadFixture('instants-video.json'))
    );
    const item = decoded.data.xdt_get_quick_snaps.items_ordered_by_time[0];
    assert(Schema.is(InstantVideoSchema)(item));
    expect(typeof item.video_versions?.[0]?.id).toBe('string');
  });
});

describe('fixtures: highlights-tray.json', () => {
  it('decodes a tray whose first item has an id and cover_media', async () => {
    const result = await Effect.runPromise(
      Schema.decodeUnknown(HighlightsTrayResponseSchema)(loadFixture('highlights-tray.json'))
    );
    const first = result.tray[0];
    assert(first);
    expect(typeof first.id === 'string' || typeof first.id === 'number').toBe(true);
    expect(first.cover_media).toBeDefined();
  });
});

async function decodeShortcodeNode(name: string) {
  const result = await Effect.runPromise(
    Schema.decodeUnknown(ShortcodeMediaResponseSchema)(loadFixture(name))
  );
  return result.data?.xdt_shortcode_media ?? result.data?.shortcode_media;
}

describe('fixtures: shortcode media', () => {
  it('decodes shortcode-image.json as an image with display_resources', async () => {
    const node = await decodeShortcodeNode('shortcode-image.json');
    expect(node?.__typename).toMatch(/Image/);
    const image = node as ShortcodeImage;
    expect((image.display_resources ?? []).length).toBeGreaterThan(0);
  });

  it('decodes shortcode-video.json as a video with a playable URL', async () => {
    const node = await decodeShortcodeNode('shortcode-video.json');
    expect(node?.__typename).toMatch(/Video|ClipsShareVideo/);
    const video = node as ShortcodeVideo;
    const hasResources = (video.video_resources ?? []).length > 0;
    const hasUrl = typeof video.video_url === 'string' && video.video_url.length > 0;
    expect(hasResources || hasUrl).toBe(true);
  });

  it('decodes shortcode-sidecar.json as a sidecar with at least one video child', async () => {
    const node = await decodeShortcodeNode('shortcode-sidecar.json');
    expect(node?.__typename).toMatch(/Sidecar|Album/);
    const sidecar = node as ShortcodeSidecar;
    const edges = sidecar.edge_sidecar_to_children?.edges ?? [];
    expect(edges.some(e => e.node.is_video === true)).toBe(true);
  });
});

describe('fixtures: Watch Posts page', () => {
  it('decodes profile-posts.json with every Sidecar holding its declared children', async () => {
    const decoded = await Effect.runPromise(
      Schema.decodeUnknown(PostsResponse)(loadFixture('profile-posts.json'))
    );
    const { edges, page_info } = decoded.data.xdt_api__v1__feed__user_timeline_graphql_connection;
    const sidecars = edges.filter(edge => edge.node.media_type === 8);
    expect(new Set(edges.map(edge => edge.node.media_type))).toEqual(new Set([1, 2, 8]));
    expect(
      sidecars.every(({ node }) => node.carousel_media?.length === node.carousel_media_count)
    ).toBe(true);
    expect(page_info.has_next_page).toBe(true);
  });
});
