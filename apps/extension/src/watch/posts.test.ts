import { Effect, Either, FastCheck as fc } from 'effect';
import { describe, expect, it } from 'vite-plus/test';
import { postsPage, TARGET, type FakePost } from '../test/watch-instagram.ts';
import { readPostsPage } from './posts.ts';

const NOW_SECONDS = 1_800_000_000;
const OTHER_ACCOUNT = '3003';

const authorship = fc.constantFrom(
  { owner: TARGET.id },
  { owner: OTHER_ACCOUNT, coauthors: [TARGET.id] },
  { owner: TARGET.id, coauthors: [OTHER_ACCOUNT] }
);

const targetPosts = fc
  .uniqueArray(fc.integer({ min: 1, max: 1_000_000 }), { minLength: 1, maxLength: 12 })
  .chain(ids =>
    fc.tuple(
      ...ids.map(id =>
        fc
          .record({
            takenAt: fc.integer({ min: NOW_SECONDS - 400 * 86_400, max: NOW_SECONDS }),
            video: fc.boolean(),
            author: authorship,
          })
          .map(
            ({ takenAt, video, author }): FakePost => ({
              id: String(id),
              takenAt,
              video,
              ...author,
            })
          )
      )
    )
  );

const read = (posts: readonly FakePost[]) =>
  Effect.runSync(Effect.either(readPostsPage(postsPage(posts), TARGET.id, NOW_SECONDS)));

describe('Posts page reading', () => {
  it('reads every Post the target owns or co-authors, in grid order whatever their dates', () => {
    fc.assert(
      fc.property(targetPosts, posts => {
        const page = read(posts);
        expect(Either.isRight(page)).toBe(true);
        if (Either.isRight(page))
          expect(page.right.refs.map(ref => ref.mediaId)).toEqual(posts.map(post => post.id));
      })
    );
  });

  it('calls a page holding a Post of another account incomplete, never an unknown format', () => {
    fc.assert(
      fc.property(targetPosts, fc.nat(), (posts, at) => {
        const index = at % posts.length;
        const foreign = posts.map((post, position) =>
          position === index ? { ...post, owner: OTHER_ACCOUNT, coauthors: [] } : post
        );
        const page = read(foreign);
        expect(Either.isLeft(page) && page.left).toMatchObject({
          _tag: 'AnswerUntrusted',
          reason: 'foreign-owner',
        });
      })
    );
  });
});
