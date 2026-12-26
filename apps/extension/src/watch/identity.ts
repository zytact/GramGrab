import { noteViewerPicture } from './viewer-avatar.ts';
import { Data, Effect, Option, Schema } from 'effect';
import { AccountId, InstagramUsername, type InstagramLogin } from '@gramgrab/protocol';
import { protocolConfig } from '../instagram-protocol/config.ts';
import { postWebQuery, readHomePage } from '../instagram/dtsg.ts';
import { InstagramRequests, sessionCookie } from '../instagram/requests.ts';
import { browser } from '../lib/browser.ts';
import { markLinkedEnded } from '../instagram/linked-login.ts';
import { CachedViewer, VIEWER_KEYS, decodeCachedViewer } from './contracts.ts';
import { ResponseShapeUnknown } from '../effect/errors.ts';

/** Instagram's home page named no signed-in viewer. */
class ViewerMissing extends Data.TaggedError('ViewerMissing') {}

/** An ID-keyed profile response that cannot confirm the stored target's current username. */
export class UsernameUnconfirmed extends Data.TaggedError('UsernameUnconfirmed') {}

export interface Account {
  readonly accountId: string;
  readonly username: string;
}

/** The signed-in login, with its Avatar URL for transient use. */
interface Viewer extends Account {
  readonly pictureUrl?: string;
}

/** A confirmed account, with its Avatar URLs for transient use. */
export interface Profile extends Account {
  readonly pictureUrl?: string;
  readonly hdPictureUrl?: string;
}

/** An account ID as Instagram sends it: a decimal string, or a number only while it is exact. */
export const WireAccountId = Schema.Union(
  AccountId,
  Schema.transform(
    Schema.Number.pipe(Schema.int(), Schema.positive(), Schema.filter(Number.isSafeInteger)),
    AccountId,
    { strict: true, decode: String, encode: Number }
  )
);

const PolarisViewer = Schema.parseJson(
  Schema.Struct({
    data: Schema.NullOr(
      Schema.Struct({
        id: WireAccountId,
        username: InstagramUsername,
        profile_pic_url: Schema.optional(Schema.NullOr(Schema.String)),
      })
    ),
  })
);
const decodePolarisViewer = Schema.decodeUnknown(PolarisViewer);
const VIEWER_MARKER = '"PolarisViewer",[],';

/** A JSON string, consumed whole so its braces never count, or a brace. */
const JSON_BRACE = /"(?:[^"\\]|\\.)*"|[{}]/g;

/** The JSON object that opens at `start`, found by matching its braces. */
function objectAt(text: string, start: number) {
  if (text[start] !== '{') return undefined;
  let depth = 0;
  for (const match of text.slice(start).matchAll(JSON_BRACE)) {
    if (match[0] === '{') depth++;
    else if (match[0] === '}' && --depth === 0) return text.slice(start, start + match.index + 1);
  }
  return undefined;
}

/** The home page's `PolarisViewer` block, which Instagram Web renders for the signed-in viewer. */
const viewerBlock = (page: string) => {
  const marker = page.indexOf(VIEWER_MARKER);
  return marker < 0 ? undefined : objectAt(page, marker + VIEWER_MARKER.length);
};

const ProfileUser = Schema.Struct({
  id: Schema.optional(WireAccountId),
  pk: Schema.optional(WireAccountId),
  username: InstagramUsername,
  profile_pic_url: Schema.optional(Schema.NullOr(Schema.String)),
  hd_profile_pic_url_info: Schema.optional(Schema.NullOr(Schema.Struct({ url: Schema.String }))),
});
type ProfileUser = Schema.Schema.Type<typeof ProfileUser>;

const ProfileResponse = Schema.Union(
  Schema.Struct({
    data: Schema.Struct({ user: Schema.NullOr(ProfileUser) }),
    errors: Schema.optional(Schema.Array(Schema.Unknown)),
  }),
  Schema.Struct({
    data: Schema.optional(Schema.Never),
    errors: Schema.NonEmptyArray(Schema.Struct({ path: Schema.Tuple(Schema.Literal('user')) })),
  })
);
const decodeProfileResponse = Schema.decodeUnknown(ProfileResponse);

export async function cachedViewer(login: InstagramLogin): Promise<Account | undefined> {
  const key = VIEWER_KEYS[login];
  const stored = await browser.sessionStorage.get(key).catch((): Record<string, unknown> => ({}));
  return Option.getOrUndefined(decodeCachedViewer(stored[key]));
}

export const verifiedViewerId = async (login: InstagramLogin) =>
  (await cachedViewer(login))?.accountId;

/** How long one read answers person-initiated work while the session cookie is unchanged. */
const REUSE_MS = 5 * 60_000;

type RecentReads<T> = Partial<
  Record<InstagramLogin, { readonly value: T; readonly session: string; readonly at: number }>
>;

/** Each login's last viewer read and the session it was read with, kept in worker memory only. */
const recentViewers: RecentReads<Viewer> = {};
const previewedAccounts: RecentReads<Account> = {};

const reusable = <T>(reads: RecentReads<T>) =>
  Effect.gen(function* () {
    const { login } = yield* InstagramRequests;
    const recent = reads[login];
    if (!recent || Date.now() - recent.at >= REUSE_MS) return undefined;
    const session = yield* Effect.promise(() => sessionCookie(login));
    return session === recent.session ? recent.value : undefined;
  });

/**
 * Identifies the viewer of the requests' login from Instagram's home page, never from a cookie, and
 * records it for `cachedViewer` and `recentViewer`. When no viewer is signed in it drops that record,
 * and a linked login is marked ended.
 */
export const fetchViewer = Effect.gen(function* () {
  const requests = yield* InstagramRequests;
  const key = VIEWER_KEYS[requests.login];
  const session = yield* Effect.promise(() => sessionCookie(requests.login));
  delete recentViewers[requests.login];
  const { page } = yield* readHomePage(text => viewerBlock(text) !== undefined);
  return yield* Effect.gen(function* () {
    const { data: user } = yield* decodePolarisViewer(viewerBlock(page)).pipe(
      Effect.mapError(() => new ResponseShapeUnknown({ context: 'watch_viewer' }))
    );
    if (!user) return yield* Effect.fail(new ViewerMissing());
    return {
      accountId: user.id,
      username: user.username,
      ...(user.profile_pic_url ? { pictureUrl: user.profile_pic_url } : {}),
    } satisfies Viewer;
  }).pipe(
    Effect.tap(viewer =>
      Effect.promise(() => {
        if (session) recentViewers[requests.login] = { value: viewer, session, at: Date.now() };
        noteViewerPicture(viewer);
        const cached = CachedViewer.make({
          accountId: viewer.accountId,
          username: viewer.username,
        });
        return browser.sessionStorage.set({ [key]: cached }).catch(() => undefined);
      })
    ),
    Effect.tapError(error =>
      error._tag === 'ViewerMissing'
        ? Effect.promise(async () => {
            await browser.sessionStorage.remove(key).catch(() => undefined);
            if (requests.login === 'linked') await markLinkedEnded().catch(() => undefined);
          })
        : Effect.void
    )
  );
});

/**
 * The viewer for work the person started: the last read from the past few minutes while the login
 * still sends the same session cookie, since signing out or switching accounts replaces it, else a
 * fresh read. Unattended Watch work uses `fetchViewer`, so a session Instagram ends is noticed on
 * its next check.
 */
export const recentViewer = Effect.gen(function* () {
  return (yield* reusable(recentViewers)) ?? (yield* fetchViewer);
});

export const rememberPreviewed = <E, R>(lookup: Effect.Effect<Account, E, R>) =>
  Effect.gen(function* () {
    const { login } = yield* InstagramRequests;
    delete previewedAccounts[login];
    const session = yield* Effect.promise(() => sessionCookie(login));
    const account = yield* lookup;
    if (session) previewedAccounts[login] = { value: account, session, at: Date.now() };
    return account;
  });

export const previewedAccount = (username: string) =>
  Effect.map(reusable(previewedAccounts), account =>
    account?.username === username ? account : undefined
  );

/** Whether every identity field the profile carries is `targetId`, and it carries at least one. */
const isAccount = ({ id, pk }: ProfileUser, targetId: string) => {
  const ids = [id, pk].filter(value => value !== undefined);
  return ids.length > 0 && ids.every(value => value === targetId);
};

/** The profile only when the response is error-free and every identity field is `targetId`. */
function confirmedProfile(
  response: Schema.Schema.Type<typeof ProfileResponse>,
  targetId: string
): Profile | undefined {
  if (!response.data) return undefined;
  const user = response.data.user;
  if (!user || (response.errors?.length ?? 0) > 0 || !isAccount(user, targetId)) return undefined;
  return {
    accountId: targetId,
    username: user.username,
    pictureUrl: user.profile_pic_url ?? undefined,
    hdPictureUrl: user.hd_profile_pic_url_info?.url,
  };
}

/**
 * Reads the current username and Avatar of `targetId` from the ID-keyed profile query. Only a
 * successful, error-free response whose every identity field equals `targetId` confirms it, so an
 * old username taken over by another account can never be followed.
 */
export const confirmProfile = (targetId: string) =>
  Effect.gen(function* () {
    const response = yield* postWebQuery(protocolConfig.operations.profileById, {
      enable_integrity_filters: true,
      id: targetId,
      render_surface: 'PROFILE',
      __relay_internal__pv__PolarisCannesGuardianExperienceEnabledrelayprovider: true,
      __relay_internal__pv__PolarisCASB976ProfileEnabledrelayprovider: false,
      __relay_internal__pv__PolarisWebSchoolsEnabledrelayprovider: false,
      __relay_internal__pv__PolarisRepostsConsumptionEnabledrelayprovider: false,
      __relay_internal__pv__PolarisShortDramaEnabledrelayprovider: false,
    });
    const decoded = yield* decodeProfileResponse(response).pipe(
      Effect.mapError(() => new ResponseShapeUnknown({ context: 'watch_profile' }))
    );
    const profile = confirmedProfile(decoded, targetId);
    if (!profile) return yield* Effect.fail(new UsernameUnconfirmed());
    return profile;
  });
