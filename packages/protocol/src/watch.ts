import { Schema } from 'effect';
import { FailureCodeSchema } from './failures.ts';
import { ExportRecovery, ExportSettings } from './export-modes.ts';

const NonEmptyString = Schema.String.pipe(Schema.nonEmptyString());
const EpochMillis = Schema.Number.pipe(Schema.int(), Schema.nonNegative());
const Count = Schema.Number.pipe(Schema.int(), Schema.nonNegative());

/** Display order. Checks run Stories, Instants, Avatar, then Posts. */
export const WATCH_KINDS = ['posts', 'stories', 'instants', 'avatar'] as const;
export const WatchKind = Schema.Literal(...WATCH_KINDS);
export type WatchKind = Schema.Schema.Type<typeof WatchKind>;

export const WATCH_ACTIONS = ['notify', 'download', 'collect'] as const;
export const WatchAction = Schema.Literal(...WATCH_ACTIONS);
export type WatchAction = Schema.Schema.Type<typeof WatchAction>;

/** A numeric Instagram account ID, kept as its exact decimal string. */
export const AccountId = Schema.String.pipe(Schema.pattern(/^[1-9]\d{0,24}$/));
export const InstagramUsername = Schema.String.pipe(Schema.pattern(/^[A-Za-z0-9._]{1,30}$/));

const uniqueNonEmpty = <A extends string, I extends string>(item: Schema.Schema<A, I>) =>
  Schema.Array(item).pipe(
    Schema.minItems(1),
    Schema.filter(items => new Set(items).size === items.length, {
      message: () => 'must not repeat a value',
    })
  );

export const WatchKinds = uniqueNonEmpty(WatchKind);
export const WatchActions = uniqueNonEmpty(WatchAction);

export class AccountIdSelector extends Schema.TaggedClass<AccountIdSelector>()(
  'AccountIdSelector',
  { accountId: AccountId }
) {}

export class UsernameSelector extends Schema.TaggedClass<UsernameSelector>()('UsernameSelector', {
  username: InstagramUsername,
}) {}

/** Names one stored Watch by its ID, whichever login owns it. */
export class WatchIdSelector extends Schema.TaggedClass<WatchIdSelector>()('WatchIdSelector', {
  watchId: Schema.UUID,
}) {}

/**
 * Picks a Watch. An account ID or username picks among the verified login's Watches. A Watch ID
 * picks that Watch whichever login owns it, for the commands that change or move a Watch.
 */
export const WatchSelector = Schema.Union(AccountIdSelector, UsernameSelector, WatchIdSelector);
export type WatchSelector = Schema.Schema.Type<typeof WatchSelector>;

export class WatchList extends Schema.TaggedClass<WatchList>()('WatchList', {}) {}

export class WatchNeeds extends Schema.TaggedClass<WatchNeeds>()('WatchNeeds', {}) {}

export const AttentionOperation = Schema.Literal('retry', 'dismiss', 'confirm');
export type AttentionOperation = Schema.Schema.Type<typeof AttentionOperation>;

export class WatchAttentionRecover extends Schema.TaggedClass<WatchAttentionRecover>()(
  'WatchAttentionRecover',
  {
    operation: AttentionOperation,
    attentionIds: Schema.Array(NonEmptyString).pipe(Schema.minItems(1)),
  }
) {}

export class WatchShow extends Schema.TaggedClass<WatchShow>()('WatchShow', {
  watch: WatchSelector,
}) {}

export class WatchAdd extends Schema.TaggedClass<WatchAdd>()('WatchAdd', {
  target: NonEmptyString,
  kinds: WatchKinds,
  actions: WatchActions,
  acceptUnattended: Schema.Boolean,
}) {}

export class WatchSet extends Schema.TaggedClass<WatchSet>()('WatchSet', {
  watch: WatchSelector,
  kinds: Schema.optional(WatchKinds),
  actions: Schema.optional(WatchActions),
}) {}

export const LifecycleOperation = Schema.Literal('pause', 'resume', 'delete');
export type LifecycleOperation = Schema.Schema.Type<typeof LifecycleOperation>;

export class WatchLifecycle extends Schema.TaggedClass<WatchLifecycle>()('WatchLifecycle', {
  operation: LifecycleOperation,
  watches: Schema.Array(WatchSelector).pipe(Schema.minItems(1)),
}) {}

/**
 * Moves each named Watch, with its baselines and inbox, to the login the command runs as. A Watch
 * whose account that login already watches stays where it is.
 */
export class WatchMove extends Schema.TaggedClass<WatchMove>()('WatchMove', {
  watches: Schema.Array(WatchIdSelector).pipe(Schema.minItems(1)),
}) {}

/** One Watch as a Watches file carries it: the account and its settings, nothing a check found. */
export const WatchDefinition = Schema.Struct({
  accountId: AccountId,
  username: InstagramUsername,
  enabled: Schema.Boolean,
  kinds: WatchKinds,
  actions: WatchActions,
});
export type WatchDefinition = Schema.Schema.Type<typeof WatchDefinition>;

/**
 * The file a person exports Watches to and imports them from. It names no Instagram login and
 * holds no baseline, discovery, or check state, so an import always starts fresh. Every decode
 * rejects a field it does not name.
 */
export const WatchesFile = Schema.Struct({
  format: Schema.Literal('gramgrab-watches'),
  version: Schema.Literal(1),
  watches: Schema.Array(WatchDefinition).pipe(
    Schema.filter(
      watches => new Set(watches.map(watch => watch.accountId)).size === watches.length,
      { message: () => 'must not repeat an account' }
    )
  ),
}).annotations({ parseOptions: { onExcessProperty: 'error' } });
export type WatchesFile = Schema.Schema.Type<typeof WatchesFile>;

/** Reads the verified login's Watches as a Watches file. */
export class WatchesExport extends Schema.TaggedClass<WatchesExport>()('WatchesExport', {}) {}

/**
 * Adds each Watch in the file to the verified login, skipping accounts it already watches. Each
 * added account is confirmed by its ID first, and the Watch takes the username Instagram gives.
 */
export class WatchesImport extends Schema.TaggedClass<WatchesImport>()('WatchesImport', {
  file: WatchesFile,
  acceptUnattended: Schema.Boolean,
}) {}

/** Checks the selected Watches now, or every enabled Watch of the login when none are given. */
export class WatchCheck extends Schema.TaggedClass<WatchCheck>()('WatchCheck', {
  watches: Schema.optional(Schema.Array(WatchSelector).pipe(Schema.minItems(1))),
}) {}

export class WatchInboxList extends Schema.TaggedClass<WatchInboxList>()('WatchInboxList', {
  watch: Schema.optional(WatchSelector),
}) {}

export class WatchInboxRemove extends Schema.TaggedClass<WatchInboxRemove>()('WatchInboxRemove', {
  entryIds: Schema.Array(NonEmptyString).pipe(Schema.minItems(1)),
}) {}

/** Downloads the exact recorded media of each inbox entry with a frozen Export plan. */
export class WatchInboxExport extends Schema.TaggedClass<WatchInboxExport>()('WatchInboxExport', {
  entryIds: Schema.Array(NonEmptyString).pipe(Schema.minItems(1)),
  settings: Schema.optional(ExportSettings),
  items: Schema.optional(
    Schema.Array(
      Schema.Struct({
        entryId: NonEmptyString,
        child: Schema.Number.pipe(Schema.int(), Schema.nonNegative()),
        settings: ExportSettings,
      })
    ).pipe(Schema.minItems(1))
  ),
}) {}

export class WatchInboxRetry extends Schema.TaggedClass<WatchInboxRetry>()('WatchInboxRetry', {
  plans: Schema.Array(Schema.Struct({ entryId: NonEmptyString, planId: Schema.UUID })).pipe(
    Schema.minItems(1)
  ),
  recovery: Schema.optional(ExportRecovery),
}) {}

/** Retries or dismisses a failed action of each entry; other entries cannot be recovered so. */
export class WatchRecover extends Schema.TaggedClass<WatchRecover>()('WatchRecover', {
  action: Schema.Literal('notify', 'download', 'collect'),
  operation: Schema.Literal('retry', 'dismiss', 'confirm', 'download-again'),
  entryIds: Schema.Array(NonEmptyString).pipe(Schema.minItems(1)),
  child: Schema.optional(Count),
}) {}

export const WatchCommand = Schema.Union(
  WatchList,
  WatchNeeds,
  WatchAttentionRecover,
  WatchShow,
  WatchAdd,
  WatchSet,
  WatchLifecycle,
  WatchMove,
  WatchesExport,
  WatchesImport,
  WatchCheck,
  WatchInboxList,
  WatchInboxRemove,
  WatchInboxExport,
  WatchInboxRetry,
  WatchRecover
);
export type WatchCommand = Schema.Schema.Type<typeof WatchCommand>;

export class WatchViewer extends Schema.Class<WatchViewer>('WatchViewer')({
  accountId: AccountId,
  username: InstagramUsername,
}) {}

export class KindBaselinePending extends Schema.TaggedClass<KindBaselinePending>()(
  'KindBaselinePending',
  { kind: WatchKind }
) {}

export class KindChecked extends Schema.TaggedClass<KindChecked>()('KindChecked', {
  kind: WatchKind,
  lastSuccessAt: EpochMillis,
  /** A longer Posts check is part way through and continues later this round. */
  catchingUp: Schema.optional(Schema.Literal(true)),
}) {}

/** A kind that is not selected. Its baseline, if it has one, is kept for when it comes back. */
export class KindOff extends Schema.TaggedClass<KindOff>()('KindOff', {
  kind: WatchKind,
  baselineKept: Schema.Boolean,
}) {}

/**
 * Which rule stopped a check as `WATCH_CHECK_INCOMPLETE`. It names the rule only, never the
 * account or media that broke it.
 */
export const CheckIncompleteReason = Schema.Literal(
  'not-json',
  'graphql-errors',
  'foreign-owner',
  'future-timestamp',
  'inexact-identity',
  'inexact-sidecar',
  'inconsistent-page',
  'repeated-traversal'
);
export type CheckIncompleteReason = Schema.Schema.Type<typeof CheckIncompleteReason>;

export class KindProblem extends Schema.TaggedClass<KindProblem>()('KindProblem', {
  kind: WatchKind,
  code: FailureCodeSchema,
  reason: Schema.optional(CheckIncompleteReason),
  since: EpochMillis,
  lastSuccessAt: Schema.optional(EpochMillis),
}) {}

export const KindHealth = Schema.Union(KindBaselinePending, KindChecked, KindOff, KindProblem);
export type KindHealth = Schema.Schema.Type<typeof KindHealth>;

export class KindBaselineRecorded extends Schema.TaggedClass<KindBaselineRecorded>()(
  'KindBaselineRecorded',
  { kind: WatchKind }
) {}

export class KindCheckSucceeded extends Schema.TaggedClass<KindCheckSucceeded>()(
  'KindCheckSucceeded',
  {
    kind: WatchKind,
    newCount: Count,
    /** A longer traversal continues on a later turn of the same round. */
    catchUp: Schema.Boolean,
  }
) {}

export class KindCheckFailed extends Schema.TaggedClass<KindCheckFailed>()('KindCheckFailed', {
  kind: WatchKind,
  code: FailureCodeSchema,
}) {}

export class KindCheckSkipped extends Schema.TaggedClass<KindCheckSkipped>()('KindCheckSkipped', {
  kind: WatchKind,
  reason: Schema.Literal('paused', 'kind-off', 'login-unverified', 'storage', 'deferred'),
}) {}

export const KindCheckOutcome = Schema.Union(
  KindBaselineRecorded,
  KindCheckSucceeded,
  KindCheckFailed,
  KindCheckSkipped
);
export type KindCheckOutcome = Schema.Schema.Type<typeof KindCheckOutcome>;

/**
 * Why a check was held back: the Watch was checked in the last 5 minutes, Watch requests are
 * spaced out, Instagram rate limited a Watch request, or a check of it is already queued.
 */
export const DeferredReason = Schema.Literal('checked-recently', 'paced', 'rate-limited', 'queued');
export type DeferredReason = Schema.Schema.Type<typeof DeferredReason>;

/** A Check now the worker has queued or is running, with each kind it has finished so far. */
export class ManualCheckPending extends Schema.TaggedClass<ManualCheckPending>()(
  'ManualCheckPending',
  {
    remainingKinds: Schema.Array(WatchKind),
    outcomes: Schema.Array(KindCheckOutcome),
    /** Set when pacing held the check back part way: when and why it continues. */
    deferredUntil: Schema.optional(EpochMillis),
    deferredReason: Schema.optional(DeferredReason),
  }
) {}

/** The Watch's last finished Check now and what each kind found. */
export class ManualCheckFinished extends Schema.TaggedClass<ManualCheckFinished>()(
  'ManualCheckFinished',
  { finishedAt: EpochMillis, outcomes: Schema.Array(KindCheckOutcome) }
) {}

export const ManualCheck = Schema.Union(ManualCheckPending, ManualCheckFinished);
export type ManualCheck = Schema.Schema.Type<typeof ManualCheck>;

export class WatchSummary extends Schema.Class<WatchSummary>('WatchSummary')({
  watchId: NonEmptyString,
  accountId: AccountId,
  username: InstagramUsername,
  formerUsername: Schema.optional(InstagramUsername),
  enabled: Schema.Boolean,
  kinds: Schema.Array(KindHealth),
  actions: Schema.Array(WatchAction),
  attentionCount: Count,
  inboxCount: Count,
  createdAt: EpochMillis,
  lastCheckAt: Schema.optional(EpochMillis),
  manualCheck: Schema.optional(ManualCheck),
}) {}

export class WatchStorage extends Schema.Class<WatchStorage>('WatchStorage')({
  usedBytes: Count,
  budgetBytes: Count,
  status: Schema.Literal('ok', 'full', 'write-failed', 'unreadable', 'unsupported'),
}) {}

/** When unattended checks run next for the verified login, and what holds them back. */
export class WatchSchedule extends Schema.Class<WatchSchedule>('WatchSchedule')({
  nextRoundAt: Schema.optional(EpochMillis),
  /** Watches still waiting for their turn in the current round. */
  roundRemaining: Count,
  /** Instagram rate limited a request; no Watch request starts before this time. */
  pausedUntil: Schema.optional(EpochMillis),
  /**
   * The last hour's Instagram requests, the person's included, reached the hourly cap. No Watch
   * request starts before this time, which also counts spacing and any pause, and later requests
   * can push it back.
   */
  cappedUntil: Schema.optional(EpochMillis),
  /** Instagram rejected the session; checks wait until the person acts. */
  suspended: Schema.Boolean,
}) {}

/** Where one selected action stands for a discovery. */
export class ActionOutcome extends Schema.Class<ActionOutcome>('ActionOutcome')({
  state: Schema.Literal('waiting', 'done', 'failed', 'unconfirmed'),
  code: Schema.optional(FailureCodeSchema),
  dismissed: Schema.optional(Schema.Boolean),
}) {}

/**
 * One entry's Export: how many files the browser accepted, and each failure, with the 0-based
 * Sidecar child it concerns when it concerns one.
 */
export class InboxExportOutcome extends Schema.Class<InboxExportOutcome>('InboxExportOutcome')({
  entryId: NonEmptyString,
  planId: Schema.optional(Schema.UUID),
  accepted: Count,
  skipped: Schema.optional(
    Schema.Array(
      Schema.Struct({
        child: Schema.optional(Count),
        code: Schema.Literal('SILENT_REENCODE_DECLINED'),
      })
    )
  ),
  failures: Schema.Array(Schema.Struct({ child: Schema.optional(Count), code: FailureCodeSchema })),
  /** An accepted file's History receipt could not be saved. */
  warning: Schema.optional(Schema.Literal('HISTORY_SAVE_FAILED')),
}) {}

/**
 * One discovery as the page and CLI show it: no media bytes, media URLs, or captions. Its
 * `instagramUrl` is the Instagram page that shows it, or the profile when it has no page or its
 * Story expired.
 */
export class DiscoverySummary extends Schema.Class<DiscoverySummary>('DiscoverySummary')({
  entryId: NonEmptyString,
  manualExport: Schema.optional(InboxExportOutcome),
  watchId: NonEmptyString,
  accountId: AccountId,
  username: InstagramUsername,
  instagramUrl: Schema.String.pipe(Schema.startsWith('https://www.instagram.com/')),
  kind: WatchKind,
  mediaType: Schema.Literal('image', 'video', 'sidecar', 'avatar'),
  childCount: Schema.optional(Count),
  discoveredAt: EpochMillis,
  expiresAt: Schema.optional(Schema.String),
  /** When the entry leaves the inbox; absent when it was never collected or was removed. */
  inboxUntil: Schema.optional(EpochMillis),
  remainingRetentionMs: Schema.optional(Count),
  unavailable: Schema.optional(FailureCodeSchema),
  missingChildren: Schema.optional(Count),
  notify: Schema.optional(ActionOutcome),
  download: Schema.optional(ActionOutcome),
  downloadChildren: Schema.optional(Schema.Array(ActionOutcome)),
  collect: Schema.optional(ActionOutcome),
}) {}

/**
 * A Watch no signed-in login can check: the linked login's after Instagram ended its session, or
 * one owned by a login that is neither the main nor the linked one. It stays paused until its
 * owner signs in or is linked again.
 */
export class HeldWatch extends Schema.Class<HeldWatch>('HeldWatch')({
  owner: Schema.Literal('linked', 'other'),
  watch: WatchSummary,
}) {}

/** Instagram ended the linked login's session while it still owns Watches: one item needs the person. */
export const linkedLoginEnded = (held: readonly HeldWatch[]) =>
  held.some(({ owner }) => owner === 'linked');

export class WatchListResult extends Schema.TaggedClass<WatchListResult>()('WatchListResult', {
  viewer: WatchViewer,
  schedule: WatchSchedule,
  heldWatches: Schema.Array(HeldWatch),
  storage: WatchStorage,
  /** Every item that needs the person, the ended linked login's included. */
  attentionCount: Count,
  watches: Schema.Array(WatchSummary),
  /** Discoveries with an action that needs the person: failed and not dismissed. */
  attentionEntries: Schema.Array(DiscoverySummary),
}) {}

export class WatchShowResult extends Schema.TaggedClass<WatchShowResult>()('WatchShowResult', {
  watch: WatchSummary,
  discoveries: Schema.Array(DiscoverySummary),
}) {}

export class CheckAttention extends Schema.TaggedClass<CheckAttention>()('CheckAttention', {
  attentionId: NonEmptyString,
  watchId: NonEmptyString,
  kind: WatchKind,
  code: FailureCodeSchema,
  since: EpochMillis,
  lastSuccessAt: Schema.optional(EpochMillis),
}) {}

export class ActionAttention extends Schema.TaggedClass<ActionAttention>()('ActionAttention', {
  attentionId: NonEmptyString,
  entryId: NonEmptyString,
  action: WatchAction,
  child: Schema.optional(Count),
  state: Schema.Literal('failed', 'unconfirmed'),
  code: Schema.optional(FailureCodeSchema),
  operations: Schema.Array(AttentionOperation),
}) {}

export class PauseAttention extends Schema.TaggedClass<PauseAttention>()('PauseAttention', {
  attentionId: NonEmptyString,
  until: EpochMillis,
  code: Schema.Literal('IG_RATE_LIMITED'),
}) {}

export class StorageAttention extends Schema.TaggedClass<StorageAttention>()('StorageAttention', {
  attentionId: NonEmptyString,
  code: Schema.Literal(
    'WATCH_STORE_CAPACITY_EXCEEDED',
    'WATCH_STORE_FAILED',
    'WATCH_STORE_UNREADABLE',
    'WATCH_STORE_VERSION_UNSUPPORTED'
  ),
}) {}

/** Instagram signed the linked login out, so its Watches wait until it is linked again. */
export class LinkedLoginAttention extends Schema.TaggedClass<LinkedLoginAttention>()(
  'LinkedLoginAttention',
  { attentionId: NonEmptyString, code: Schema.Literal('IG_LINKED_LOGIN_ENDED') }
) {}

export const WatchAttention = Schema.Union(
  CheckAttention,
  ActionAttention,
  PauseAttention,
  StorageAttention,
  LinkedLoginAttention
);
export type WatchAttention = Schema.Schema.Type<typeof WatchAttention>;

export class WatchNeedsResult extends Schema.TaggedClass<WatchNeedsResult>()('WatchNeedsResult', {
  items: Schema.Array(WatchAttention),
  watches: Schema.Array(WatchSummary),
  entries: Schema.Array(DiscoverySummary),
}) {}

export class RecoveryOutcome extends Schema.Class<RecoveryOutcome>('RecoveryOutcome')({
  entryId: NonEmptyString,
  state: Schema.Literal('recovered', 'failed', 'waiting', 'unconfirmed'),
  code: Schema.optional(FailureCodeSchema),
}) {}

export class WatchAttentionRecoverResult extends Schema.TaggedClass<WatchAttentionRecoverResult>()(
  'WatchAttentionRecoverResult',
  {
    recoveredAttentionIds: Schema.Array(NonEmptyString),
    refused: Schema.Array(
      Schema.Struct({
        attentionId: NonEmptyString,
        code: Schema.Literal('WATCH_RECOVERY_NOT_APPLICABLE'),
      })
    ),
    failures: Schema.Array(
      Schema.Struct({ attentionId: NonEmptyString, outcome: RecoveryOutcome })
    ),
    unknownAttentionIds: Schema.Array(NonEmptyString),
  }
) {}

export class WatchCheckProgress extends Schema.Class<WatchCheckProgress>('WatchCheckProgress')({
  watchId: Schema.UUID,
  kind: WatchKind,
  outcome: KindCheckOutcome,
}) {}

export class WatchCheckOutcome extends Schema.Class<WatchCheckOutcome>('WatchCheckOutcome')({
  watchId: NonEmptyString,
  accountId: AccountId,
  username: InstagramUsername,
  kinds: Schema.Array(KindCheckOutcome),
  /** Set when pacing held the check back: the earliest time it can run. */
  deferredUntil: Schema.optional(EpochMillis),
  deferredReason: Schema.optional(DeferredReason),
}) {}

export class WatchCheckResult extends Schema.TaggedClass<WatchCheckResult>()('WatchCheckResult', {
  outcomes: Schema.Array(WatchCheckOutcome),
  unknownWatches: Schema.Array(NonEmptyString),
}) {}

export class WatchInboxListResult extends Schema.TaggedClass<WatchInboxListResult>()(
  'WatchInboxListResult',
  { entries: Schema.Array(DiscoverySummary) }
) {}

export class WatchInboxRemoveResult extends Schema.TaggedClass<WatchInboxRemoveResult>()(
  'WatchInboxRemoveResult',
  {
    removedEntryIds: Schema.Array(NonEmptyString),
    unknownEntryIds: Schema.Array(NonEmptyString),
  }
) {}

export class WatchAddResult extends Schema.TaggedClass<WatchAddResult>()('WatchAddResult', {
  created: Schema.Boolean,
  watch: WatchSummary,
}) {}

export class WatchSetResult extends Schema.TaggedClass<WatchSetResult>()('WatchSetResult', {
  watch: WatchSummary,
  /** Newly selected kinds; each one's first check only records a baseline. */
  baselineKinds: Schema.Array(WatchKind),
}) {}

export class WatchLifecycleResult extends Schema.TaggedClass<WatchLifecycleResult>()(
  'WatchLifecycleResult',
  {
    operation: LifecycleOperation,
    watches: Schema.Array(WatchSummary),
    unknownWatches: Schema.Array(NonEmptyString),
  }
) {}

export class WatchMoveResult extends Schema.TaggedClass<WatchMoveResult>()('WatchMoveResult', {
  moved: Schema.Array(WatchSummary),
  /** Watches left with their owner, since the login already watches the same account. */
  alreadyWatched: Schema.Array(WatchSummary),
  unknownWatches: Schema.Array(NonEmptyString),
}) {}

export class WatchesExportResult extends Schema.TaggedClass<WatchesExportResult>()(
  'WatchesExportResult',
  { file: WatchesFile }
) {}

export class WatchesImportResult extends Schema.TaggedClass<WatchesImportResult>()(
  'WatchesImportResult',
  {
    added: Schema.Array(WatchSummary),
    /** Accounts Instagram did not confirm. They were left out. */
    unconfirmed: Schema.Array(AccountId),
    /** A failed request ended the import early, with this many accounts not yet tried. */
    stopped: Schema.optional(Schema.Struct({ code: FailureCodeSchema, remaining: Count })),
  }
) {}

export class WatchInboxExportResult extends Schema.TaggedClass<WatchInboxExportResult>()(
  'WatchInboxExportResult',
  {
    outcomes: Schema.Array(InboxExportOutcome),
    unknownEntryIds: Schema.Array(NonEmptyString),
  }
) {}

export class WatchRecoverResult extends Schema.TaggedClass<WatchRecoverResult>()(
  'WatchRecoverResult',
  {
    recoveredEntryIds: Schema.Array(NonEmptyString),
    outcomes: Schema.optional(Schema.Array(RecoveryOutcome)),
    refused: Schema.Array(
      Schema.Struct({
        entryId: NonEmptyString,
        code: Schema.Literal('WATCH_RECOVERY_NOT_APPLICABLE'),
      })
    ),
    unknownEntryIds: Schema.Array(NonEmptyString),
  }
) {}

export const WatchResult = Schema.Union(
  WatchListResult,
  WatchNeedsResult,
  WatchAttentionRecoverResult,
  WatchShowResult,
  WatchAddResult,
  WatchSetResult,
  WatchLifecycleResult,
  WatchMoveResult,
  WatchesExportResult,
  WatchesImportResult,
  WatchCheckResult,
  WatchInboxListResult,
  WatchInboxRemoveResult,
  WatchInboxExportResult,
  WatchRecoverResult
);
export type WatchResult = Schema.Schema.Type<typeof WatchResult>;

/** Context that makes a Watch rejection actionable without exposing owner-bound state. */
export class StoredWatchCount extends Schema.TaggedClass<StoredWatchCount>()('StoredWatchCount', {
  count: Count,
}) {}

export class UnattendedDisclosure extends Schema.TaggedClass<UnattendedDisclosure>()(
  'UnattendedDisclosure',
  { text: NonEmptyString }
) {}

export class ExistingWatch extends Schema.TaggedClass<ExistingWatch>()('ExistingWatch', {
  accountId: AccountId,
  username: InstagramUsername,
}) {}

export const WatchFailureDetail = Schema.Union(
  StoredWatchCount,
  UnattendedDisclosure,
  ExistingWatch
);
export type WatchFailureDetail = Schema.Schema.Type<typeof WatchFailureDetail>;

/** The settled disclosure a person acknowledges every time they add a Watch. */
export const UNATTENDED_DISCLOSURE =
  'Watches check Instagram for you about twice a day while your browser is open, using the session of the Instagram login that adds them, even when you are not using GramGrab. Instagram may treat this automated activity as unusual and could limit or flag your account. GramGrab stores only the account and media IDs and check results it needs, on this device, never media files or media links. You can pause or delete a Watch at any time.';
