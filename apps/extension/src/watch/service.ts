import { Data, Effect, Either, Match, Schema, Struct } from 'effect';
import {
  AccountId,
  CommandFailure,
  LinkedLoginAttention,
  ExistingWatch,
  HeldWatch,
  OperationFailure,
  StoredWatchCount,
  UNATTENDED_DISCLOSURE,
  UnattendedDisclosure,
  WatchAddResult,
  linkedLoginEnded,
  WatchCheckOutcome,
  WatchCheckProgress,
  WATCH_KINDS,
  KindCheckSkipped,
  WatchCheckResult,
  WatchInboxExportResult,
  WatchInboxListResult,
  type InboxExportOutcome,
  WatchInboxRemoveResult,
  WatchRecoverResult,
  WatchLifecycleResult,
  WatchMoveResult,
  WatchesExportResult,
  WatchesImportResult,
  WatchListResult,
  WatchNeedsResult,
  WatchAttentionRecoverResult,
  PauseAttention,
  StorageAttention,
  WatchRecover,
  RecoveryOutcome,
  type WatchAttention,
  type AttentionOperation,
  WatchSetResult,
  WatchShowResult,
  WatchStorage,
  WatchViewer,
  type FailureCode,
  type InstagramLogin,
  type WatchCommand,
  type WatchDefinition,
  type WatchFailureDetail,
  type WatchResult,
  type WatchSelector,
} from '@gramgrab/protocol';
import { canonicalizeInstagramUrl } from '../workspace/contracts.ts';
import { resolveUsernameToId } from '../instagram/acquisition.ts';
import { InstagramRequests, PersonRequests, ledgerOf } from '../instagram/requests.ts';
import { requireLogin } from '../instagram/linked-login.ts';
import { normalizeSourceFailure } from '../errors/normalize.ts';
import type {
  WatchCommandResponse,
  WatchPreviewResponse,
  WatchRead,
  WatchInboxPreviewResponse,
  MessageResponse,
} from '../messaging/contracts.ts';
import { STORE_BUDGET_BYTES, childMediaId, type Watch, type WatchStore } from './contracts.ts';
import { definitionOf, newWatch } from './definition.ts';
import {
  LINKED_ATTENTION_ID,
  checkedAccounts,
  refreshBadge,
  watchAttentionItems,
} from './attention.ts';
import { MANUAL_CHECK_INTERVAL_MS, lastCheckAt } from './check.ts';
import { attentionEntries, discoveries, inbox, initialized, summarize } from './summary.ts';
import { retryNotify } from './notify.ts';
import { actionOutcomes, inInbox, inboxDiscoveries } from './discoveries.ts';
import { finishActions } from './auto-download.ts';
import { recoverable, applyRecovery, recoveryOutcome } from './recovery.ts';
import { reacquire, exportAuthorization, learnedAvailability, type Learned } from './export.ts';
import { exportPlannedEntry } from './manual-export-run.ts';
import { InboxExportExecution } from './manual-export.ts';
import {
  resumeAfterPerson,
  runCheck,
  scheduleOf,
  queueManual,
  checkpointManual,
  finishManual,
  deferManual,
  pacingReason,
} from './scheduler.ts';
import {
  confirmProfile,
  previewedAccount,
  recentViewer,
  rememberPreviewed,
  verifiedViewerId,
  type Account,
} from './identity.ts';
import {
  mutateStore,
  readStore,
  storeBytes,
  storeHealth,
  type StoreFailureCode,
  type StoreRead,
} from './store.ts';

/** A Watch command the background refuses, with the context that makes it actionable. */
class WatchRejection extends Data.TaggedError('WatchRejection')<{
  readonly code: FailureCode;
  readonly detail?: WatchFailureDetail;
}> {}

const reject = (code: FailureCode, detail?: WatchFailureDetail) =>
  Effect.fail(new WatchRejection({ code, ...(detail ? { detail } : {}) }));

const decodeUuid = Schema.decodeUnknownSync(Schema.UUID);
const isAccountId = Schema.is(AccountId);

const load = Effect.promise(readStore);

const loadOrReject = Effect.flatMap(load, read =>
  read.kind === 'ok' ? Effect.succeed(read.store) : reject(read.code)
);

const commit = <T>(change: (store: WatchStore) => { store: WatchStore; value: T }) =>
  Effect.flatMap(
    Effect.promise(() => mutateStore(change)),
    write => (write.kind === 'ok' ? Effect.succeed(write) : reject(write.code))
  );

const save = <T>(change: (store: WatchStore) => { store: WatchStore; value: T }) =>
  Effect.map(commit(change), write => write.value);

/**
 * Verifies the signed-in viewer before any owner-bound work. Without a verified viewer, the only
 * Watch state anyone sees is how many Watches are stored.
 */
const verifyViewer = (store: WatchStore | undefined) =>
  recentViewer.pipe(
    Effect.tap(() =>
      Effect.flatMap(requestLogin, login => Effect.promise(() => resumeAfterPerson(login)))
    ),
    Effect.catchAll(() =>
      reject('IG_NOT_AUTHENTICATED', StoredWatchCount.make({ count: store?.watches.length ?? 0 }))
    )
  );

/** The login the person's requests run as. */
const requestLogin = Effect.map(InstagramRequests, requests => requests.login);

const viewerFrom = (store: WatchStore | undefined, known: WatchViewer | undefined) =>
  known
    ? Effect.flatMap(requestLogin, login =>
        Effect.flatMap(
          Effect.promise(() => verifiedViewerId(login)),
          viewerId =>
            viewerId === known.accountId ? Effect.succeed<Account>(known) : verifyViewer(store)
        )
      )
    : verifyViewer(store);

const owned = (store: WatchStore, viewer: Account) =>
  store.watches.filter(watch => watch.viewerId === viewer.accountId);

const matches = (watch: Watch, selector: WatchSelector) =>
  Match.valueTags(selector, {
    AccountIdSelector: ({ accountId }) => watch.targetId === accountId,
    UsernameSelector: ({ username }) => watch.username.toLowerCase() === username.toLowerCase(),
    WatchIdSelector: ({ watchId }) => watch.id === watchId,
  });

const selectorText = (selector: WatchSelector) =>
  Match.valueTags(selector, {
    AccountIdSelector: ({ accountId }) => accountId,
    UsernameSelector: ({ username }) => username,
    WatchIdSelector: ({ watchId }) => watchId,
  });

/**
 * The Watch a command that changes Watches selects. A Watch ID names any stored Watch, whichever
 * login owns it. An account ID or username picks among the viewer's own Watches.
 */
const findManaged = (store: WatchStore, viewer: Account, selector: WatchSelector) =>
  (selector._tag === 'WatchIdSelector' ? store.watches : owned(store, viewer)).find(watch =>
    matches(watch, selector)
  );

const STORAGE_STATUS = {
  WATCH_STORE_CAPACITY_EXCEEDED: 'full',
  WATCH_STORE_FAILED: 'write-failed',
  WATCH_STORE_UNREADABLE: 'unreadable',
  WATCH_STORE_VERSION_UNSUPPORTED: 'unsupported',
} as const satisfies Record<StoreFailureCode, WatchStorage['status']>;

/** How full the store is, and the problem that stopped Watches if one did. */
async function storageState(read: StoreRead): Promise<WatchStorage> {
  if (read.kind === 'failed')
    return WatchStorage.make({
      usedBytes: 0,
      budgetBytes: STORE_BUDGET_BYTES,
      status: STORAGE_STATUS[read.code],
    });
  const health = await storeHealth();
  return WatchStorage.make({
    usedBytes: storeBytes(read.store),
    budgetBytes: STORE_BUDGET_BYTES,
    status: health ? STORAGE_STATUS[health.code] : 'ok',
  });
}

/** The stored Watches no signed-in login checks: an ended linked login's, or another login's. */
async function heldWatches(store: WatchStore | undefined, viewerId: string): Promise<HeldWatch[]> {
  const { linked, checking } = await checkedAccounts(viewerId);
  return (store?.watches ?? []).flatMap(watch =>
    checking.has(watch.viewerId)
      ? []
      : [
          HeldWatch.make({
            owner: watch.viewerId === linked?.accountId ? 'linked' : 'other',
            watch: summarize(watch),
          }),
        ]
  );
}

const listWithStore = Effect.fn(function* (known?: WatchViewer) {
  const read = yield* load;
  const store = read.kind === 'ok' ? read.store : undefined;
  const viewer = yield* viewerFrom(store, known);
  const storage = yield* Effect.promise(() => storageState(read));
  const schedule = yield* Effect.promise(() => scheduleOf(viewer.accountId));
  const mine = store ? owned(store, viewer) : [];
  const watches = mine.map(watch => summarize(watch, schedule.manualChecks.get(watch.id)));
  const held = yield* Effect.promise(() => heldWatches(store, viewer.accountId));
  const ownedAttention =
    watches.length > 0
      ? watches.reduce(
          (sum, watch) => sum + watch.attentionCount,
          schedule.schedule.pausedUntil ? 1 : 0
        )
      : 0;
  const result = WatchListResult.make({
    viewer: WatchViewer.make({ accountId: viewer.accountId, username: viewer.username }),
    schedule: schedule.schedule,
    heldWatches: held,
    storage,
    attentionCount:
      ownedAttention + Number(linkedLoginEnded(held)) + (storage.status === 'ok' ? 0 : 1),
    watches,
    attentionEntries: mine.flatMap(watch => attentionEntries(watch)),
  });
  return { result, store, mine };
});

const list = (known?: WatchViewer) => Effect.map(listWithStore(known), listed => listed.result);

const findOwned = (store: WatchStore, viewer: Account, selector: WatchSelector) =>
  Effect.fromNullable(owned(store, viewer).find(watch => matches(watch, selector))).pipe(
    Effect.orElse(() => reject('WATCH_NOT_FOUND'))
  );

/** Reads the username a person typed or the one in a profile URL. */
function targetUsername(target: string): string | undefined {
  const trimmed = target.trim().replace(/^@/, '');
  if (/^[A-Za-z0-9._]{1,30}$/.test(trimmed)) return trimmed;
  const parsed = canonicalizeInstagramUrl(trimmed)?.target;
  return parsed?.type === 'profile' ? parsed.username : undefined;
}

/** The account `accountId` names with its current username, or the rejection that says why not. */
const confirmTarget = (accountId: string) =>
  confirmProfile(accountId).pipe(
    Effect.map(({ username }): Account => ({ accountId, username })),
    Effect.catchAll(error => {
      if (error._tag === 'UsernameUnconfirmed') return reject('WATCH_USERNAME_UNCONFIRMED');
      if (error._tag === 'WatchRequestDeferred') return reject('SOURCE_UNEXPECTED_FAILURE');
      return reject(normalizeSourceFailure(error).code);
    })
  );

/** Resolves a typed target to the account it names, confirmed through its stable ID. */
const resolveTarget = (target: string) =>
  Effect.gen(function* () {
    const username = targetUsername(target);
    if (!username) return yield* reject('INPUT_INVALID_SOURCE_URL');
    const accountId = yield* resolveUsernameToId(username).pipe(
      Effect.catchAll(error =>
        error._tag === 'WatchRequestDeferred'
          ? reject('SOURCE_UNEXPECTED_FAILURE')
          : reject(normalizeSourceFailure(error).code)
      )
    );
    if (!accountId || !isAccountId(accountId)) return yield* reject('SOURCE_USERNAME_UNRESOLVED');
    return yield* confirmTarget(accountId);
  });

const previewedOrResolved = (target: string) =>
  Effect.gen(function* () {
    const username = targetUsername(target);
    const previewed = username ? yield* previewedAccount(username) : undefined;
    return previewed ?? (yield* resolveTarget(target));
  });

const sameSet = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every(value => right.includes(value));

/** Refuses to create Watches until the person has acknowledged the unattended disclosure. */
const requireDisclosure = (accepted: boolean) =>
  accepted
    ? Effect.void
    : reject(
        'WATCH_UNATTENDED_NOT_ACCEPTED',
        UnattendedDisclosure.make({ text: UNATTENDED_DISCLOSURE })
      );

const add = (command: Extract<WatchCommand, { _tag: 'WatchAdd' }>) =>
  Effect.gen(function* () {
    yield* requireDisclosure(command.acceptUnattended);
    const viewer = yield* verifyViewer(yield* loadOrReject);
    const target = yield* previewedOrResolved(command.target);
    return yield* save<{
      readonly _tag: 'created' | 'existing' | 'conflict';
      readonly watch: Watch;
    }>(store => {
      const existing = owned(store, viewer).find(watch => watch.targetId === target.accountId);
      if (existing)
        return {
          store,
          value:
            sameSet(existing.kinds, command.kinds) && sameSet(existing.actions, command.actions)
              ? { _tag: 'existing', watch: existing }
              : { _tag: 'conflict', watch: existing },
        };
      const watch = newWatch(viewer.accountId, {
        ...target,
        enabled: true,
        kinds: command.kinds,
        actions: command.actions,
      });
      return {
        store: { ...store, watches: [...store.watches, watch] },
        value: { _tag: 'created', watch },
      };
    }).pipe(
      Effect.flatMap(outcome =>
        outcome._tag === 'conflict'
          ? reject(
              'WATCH_CONFIG_CONFLICT',
              ExistingWatch.make({
                accountId: outcome.watch.targetId,
                username: outcome.watch.username,
              })
            )
          : Effect.succeed(
              WatchAddResult.make({
                created: outcome._tag === 'created',
                watch: summarize(outcome.watch),
              })
            )
      )
    );
  });

const exportWatches = Effect.gen(function* () {
  const store = yield* loadOrReject;
  const viewer = yield* verifyViewer(store);
  return WatchesExportResult.make({
    file: {
      format: 'gramgrab-watches',
      version: 1,
      watches: owned(store, viewer).map(definitionOf),
    },
  });
});

const importWatches = (command: Extract<WatchCommand, { _tag: 'WatchesImport' }>) =>
  Effect.gen(function* () {
    yield* requireDisclosure(command.acceptUnattended);
    const store = yield* loadOrReject;
    const viewer = yield* verifyViewer(store);
    const watchedTargets = (current: WatchStore) =>
      new Set(owned(current, viewer).map(watch => watch.targetId));
    const watchedBefore = watchedTargets(store);
    const candidates = command.file.watches.filter(
      definition => !watchedBefore.has(definition.accountId)
    );
    const confirmed: WatchDefinition[] = [];
    const unconfirmed: string[] = [];
    let stopped: WatchesImportResult['stopped'];
    for (const [index, definition] of candidates.entries()) {
      const account = yield* Effect.either(confirmTarget(definition.accountId));
      if (Either.isRight(account)) confirmed.push({ ...definition, ...account.right });
      else if (account.left.code === 'WATCH_USERNAME_UNCONFIRMED')
        unconfirmed.push(definition.accountId);
      else {
        stopped = { code: account.left.code, remaining: candidates.length - index };
        break;
      }
    }
    return yield* save(current => {
      const watched = watchedTargets(current);
      const added = confirmed
        .filter(definition => !watched.has(definition.accountId))
        .map(definition => newWatch(viewer.accountId, definition));
      return {
        store:
          added.length === 0 ? current : { ...current, watches: [...current.watches, ...added] },
        value: WatchesImportResult.make({
          added: added.map(watch => summarize(watch)),
          unconfirmed,
          ...(stopped ? { stopped } : {}),
        }),
      };
    });
  });

/** Replaces one selected Watch through `change`, failing if it disappeared meanwhile. */
const updateWatch = <T>(
  viewer: Account,
  selector: WatchSelector,
  change: (watch: Watch) => { watch: Watch; value: T }
) =>
  save(store => {
    const current = findManaged(store, viewer, selector);
    if (!current) return { store, value: undefined };
    const next = change(current);
    return {
      store: {
        ...store,
        watches: store.watches.map(watch => (watch.id === current.id ? next.watch : watch)),
      },
      value: next,
    };
  }).pipe(Effect.flatMap(result => (result ? Effect.succeed(result) : reject('WATCH_NOT_FOUND'))));

const set = (command: Extract<WatchCommand, { _tag: 'WatchSet' }>) =>
  Effect.gen(function* () {
    const viewer = yield* verifyViewer(yield* loadOrReject);
    const { watch, value: baselineKinds } = yield* updateWatch(viewer, command.watch, watch => {
      const kinds = command.kinds ?? watch.kinds;
      return {
        watch: { ...watch, kinds, actions: command.actions ?? watch.actions },
        value: kinds.filter(kind => !watch.kinds.includes(kind) && !initialized(watch, kind)),
      };
    });
    return WatchSetResult.make({ watch: summarize(watch), baselineKinds });
  });

const lifecycle = (command: Extract<WatchCommand, { _tag: 'WatchLifecycle' }>) =>
  Effect.gen(function* () {
    const viewer = yield* verifyViewer(yield* loadOrReject);
    return yield* save(store => {
      const selected = new Map<string, Watch>();
      const unknownWatches: string[] = [];
      for (const selector of command.watches) {
        const watch = findManaged(store, viewer, selector);
        if (watch) selected.set(watch.id, watch);
        else unknownWatches.push(selectorText(selector));
      }
      const changed = [...selected.values()].map(watch =>
        command.operation === 'delete'
          ? watch
          : { ...watch, enabled: command.operation === 'resume' }
      );
      const changedById = new Map(changed.map(watch => [watch.id, watch]));
      const watches =
        command.operation === 'delete'
          ? store.watches.filter(watch => !selected.has(watch.id))
          : store.watches.map(watch => changedById.get(watch.id) ?? watch);
      return {
        store: selected.size === 0 ? store : { ...store, watches },
        value: WatchLifecycleResult.make({
          operation: command.operation,
          watches: changed.map(watch => summarize(watch)),
          unknownWatches,
        }),
      };
    });
  });

/** Moves the named Watches to the viewer, unless the viewer already watches the same account. */
const move = (command: Extract<WatchCommand, { _tag: 'WatchMove' }>) =>
  Effect.gen(function* () {
    const viewer = yield* verifyViewer(yield* loadOrReject);
    return yield* save(store => {
      const byId = new Map(store.watches.map(watch => [watch.id, watch]));
      const ownedTargets = new Set(owned(store, viewer).map(watch => watch.targetId));
      const updated = new Map<string, Watch>();
      const moved: Watch[] = [];
      const alreadyWatched: Watch[] = [];
      const unknownWatches: string[] = [];
      for (const watchId of new Set(command.watches.map(selector => selector.watchId))) {
        const watch = byId.get(watchId);
        if (!watch) unknownWatches.push(watchId);
        else if (watch.viewerId === viewer.accountId) moved.push(watch);
        else if (ownedTargets.has(watch.targetId)) alreadyWatched.push(watch);
        else {
          const next = { ...watch, viewerId: viewer.accountId };
          ownedTargets.add(next.targetId);
          updated.set(watchId, next);
          moved.push(next);
        }
      }
      return {
        store:
          updated.size === 0
            ? store
            : {
                ...store,
                watches: store.watches.map(watch => updated.get(watch.id) ?? watch),
              },
        value: WatchMoveResult.make({
          moved: moved.map(watch => summarize(watch)),
          alreadyWatched: alreadyWatched.map(watch => summarize(watch)),
          unknownWatches,
        }),
      };
    });
  });

/** When and why a Check now of `watch` must wait, or undefined when it may run now. */
function deferral(watch: Watch, login: InstagramLogin, now: number) {
  const last = lastCheckAt(watch);
  const manual = last === undefined ? now : last + MANUAL_CHECK_INTERVAL_MS;
  const paced = ledgerOf(login).nextWatchAllowedAt(now);
  if (manual <= now && paced <= now + 25_000) return undefined;
  return {
    deferredUntil: Math.max(manual, paced),
    deferredReason: manual >= paced ? ('checked-recently' as const) : pacingReason(login, now),
  };
}

const checkOne = Effect.fn(function* (
  watch: Watch,
  viewer: Account,
  checkId: string,
  onProgress: (progress: WatchCheckProgress) => void
) {
  const publish = (outcome: import('@gramgrab/protocol').KindCheckOutcome) =>
    onProgress(WatchCheckProgress.make({ watchId: watch.id, kind: outcome.kind, outcome }));
  const off = WATCH_KINDS.filter(kind => !watch.kinds.includes(kind)).map(kind =>
    KindCheckSkipped.make({ kind, reason: 'kind-off' })
  );
  for (const outcome of off) publish(outcome);
  const run = yield* Effect.tryPromise({
    try: () =>
      runCheck(watch.id, viewer.accountId, {
        checkId,
        feedScope: checkId,
        onKind: async outcome => {
          await checkpointManual(viewer.accountId, watch.id, checkId, outcome);
          publish(outcome);
        },
      }),
    catch: () => new WatchRejection({ code: 'WATCH_STORE_FAILED' }),
  });
  const until = run.deferredUntil;
  yield* Effect.tryPromise({
    try: () =>
      until === undefined
        ? finishManual(run.login, viewer.accountId, watch.id, checkId, run.kinds)
        : deferManual(run.login, viewer.accountId, watch.id, checkId, until),
    catch: () => new WatchRejection({ code: 'WATCH_STORE_FAILED' }),
  });
  return WatchCheckOutcome.make({
    watchId: watch.id,
    accountId: watch.targetId,
    username: watch.username,
    kinds: [...off, ...run.kinds],
    ...(until === undefined
      ? {}
      : { deferredUntil: until, deferredReason: pacingReason(run.login, Date.now()) }),
  });
});

const check = (
  command: Extract<WatchCommand, { _tag: 'WatchCheck' }>,
  onProgress: (progress: WatchCheckProgress) => void
) =>
  Effect.gen(function* () {
    const store = yield* loadOrReject;
    const viewer = yield* verifyViewer(store);
    const mine = owned(store, viewer);
    const selected = command.watches
      ? command.watches.map(selector => ({
          selector,
          watch: mine.find(watch => matches(watch, selector)),
        }))
      : mine.filter(watch => watch.enabled).map(watch => ({ selector: undefined, watch }));
    const unique = [
      ...new Map(
        selected.flatMap(({ watch }) => (watch ? [[watch.id, watch] as const] : []))
      ).values(),
    ];
    const login = yield* requestLogin;
    const holds = new Map(unique.map(watch => [watch.id, deferral(watch, login, Date.now())]));
    const admitted = unique.filter(watch => holds.get(watch.id) === undefined);
    const checkId = decodeUuid(crypto.randomUUID());
    const queued = yield* Effect.tryPromise({
      try: () => queueManual(viewer.accountId, checkId, admitted),
      catch: () => new WatchRejection({ code: 'WATCH_STORE_FAILED' }),
    }).pipe(Effect.either);
    const outcomes = yield* Effect.forEach(unique, watch => {
      const held =
        holds.get(watch.id) ??
        (Either.isRight(queued) && !queued.right.watchIds.has(watch.id)
          ? {
              deferredUntil: Math.max(
                ledgerOf(login).nextWatchAllowedAt(Date.now()),
                Date.now() + 1_000
              ),
              deferredReason: 'queued' as const,
            }
          : undefined);
      return held === undefined
        ? Either.isRight(queued)
          ? checkOne(watch, viewer, checkId, onProgress)
          : Effect.succeed(
              WatchCheckOutcome.make({
                watchId: watch.id,
                accountId: watch.targetId,
                username: watch.username,
                kinds: watch.kinds.map(kind => KindCheckSkipped.make({ kind, reason: 'storage' })),
              })
            )
        : Effect.succeed(
            WatchCheckOutcome.make({
              watchId: watch.id,
              accountId: watch.targetId,
              username: watch.username,
              kinds: [],
              ...held,
            })
          );
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          if (Either.isRight(queued)) queued.right.release();
        })
      )
    );
    return WatchCheckResult.make({
      outcomes,
      unknownWatches: selected.flatMap(({ selector, watch }) =>
        !watch && selector ? [selectorText(selector)] : []
      ),
    });
  });

const inboxList = (
  command: Extract<WatchCommand, { _tag: 'WatchInboxList' }>,
  known?: WatchViewer
) =>
  Effect.gen(function* () {
    const store = yield* loadOrReject;
    const viewer = yield* viewerFrom(store, known);
    const watches = command.watch
      ? [yield* findOwned(store, viewer, command.watch)]
      : owned(store, viewer);
    return WatchInboxListResult.make({
      entries: watches
        .flatMap(watch => inbox(watch))
        .sort((left, right) => right.discoveredAt - left.discoveredAt),
    });
  });

/** Takes entries out of the inbox. The discovery stays, so its media is never found again. */
const inboxRemove = (command: Extract<WatchCommand, { _tag: 'WatchInboxRemove' }>) =>
  Effect.gen(function* () {
    const viewer = yield* verifyViewer(yield* loadOrReject);
    return yield* save(store => {
      const now = Date.now();
      const removable = new Set(
        owned(store, viewer).flatMap(watch =>
          inboxDiscoveries(watch, now).map(discovery => discovery.id)
        )
      );
      const removedEntryIds = command.entryIds.filter(id => removable.has(id));
      const removed = new Set(removedEntryIds);
      const watches = store.watches.map(watch => ({
        ...watch,
        discoveries: watch.discoveries.map(discovery =>
          discovery.collect && !('status' in discovery.collect) && removed.has(discovery.id)
            ? { ...discovery, collect: { ...discovery.collect, removedAt: now } }
            : discovery
        ),
      }));
      return {
        store: removedEntryIds.length > 0 ? { ...store, watches } : store,
        value: WatchInboxRemoveResult.make({
          removedEntryIds,
          unknownEntryIds: command.entryIds.filter(id => !removable.has(id)),
        }),
      };
    });
  });

const rememberAvailability = (learned: ReadonlyMap<string, Learned>) =>
  Effect.promise(() =>
    mutateStore(current => ({
      store: {
        ...current,
        watches: current.watches.map(watch => ({
          ...watch,
          discoveries: watch.discoveries.map(discovery => ({
            ...discovery,
            ...learned.get(discovery.id),
          })),
        })),
      },
      value: undefined,
    }))
  );

/**
 * Exports each selected inbox entry's exact media with its frozen settings, in the order given. One entry's
 * failure never stops the others, and every entry stays in the inbox. What an Export shows to be
 * gone is kept, so the entry cannot be selected again.
 */
const inboxExport = (
  command: Extract<WatchCommand, { _tag: 'WatchInboxExport' | 'WatchInboxRetry' }>
) =>
  Effect.gen(function* () {
    const store = yield* loadOrReject;
    const viewer = yield* verifyViewer(store);
    const now = Date.now();
    const entries = new Map(
      owned(store, viewer).flatMap(watch =>
        inboxDiscoveries(watch, now).map(discovery => [discovery.id, { watch, discovery }] as const)
      )
    );
    const selected = [
      ...new Set(
        command._tag === 'WatchInboxExport'
          ? command.entryIds
          : command.plans.map(plan => plan.entryId)
      ),
    ];
    const outcomes: InboxExportOutcome[] = [];
    const learned = new Map<string, Learned>();
    for (const id of selected) {
      const entry = entries.get(id);
      if (!entry) continue;
      const result = yield* exportPlannedEntry(entry.watch, entry.discovery, command);
      outcomes.push(result.outcome);
      if (result.learned) learned.set(id, result.learned);
    }
    if (learned.size > 0) yield* rememberAvailability(learned);
    return WatchInboxExportResult.make({
      outcomes,
      unknownEntryIds: selected.filter(id => !entries.has(id)),
    });
  });

type RecoverCommand = Extract<WatchCommand, { _tag: 'WatchRecover' }>;

function recoverInStore(store: WatchStore, viewer: Account, command: RecoverCommand) {
  const entries = new Map(
    owned(store, viewer).flatMap(watch =>
      watch.discoveries.map(discovery => [discovery.id, { watch, discovery }] as const)
    )
  );
  const known = command.entryIds.flatMap(id => entries.get(id) ?? []);
  const recovered = known.filter(
    ({ watch, discovery }) => watch.enabled && recoverable(discovery, command)
  );
  const recoveredIds = recovered.map(({ discovery }) => discovery.id);
  const recoveredSet = new Set(recoveredIds);
  const watches = store.watches.map(watch => ({
    ...watch,
    discoveries: watch.discoveries.map(discovery =>
      recoveredSet.has(discovery.id) ? applyRecovery(discovery, command) : discovery
    ),
  }));
  return {
    store: recovered.length > 0 ? { ...store, watches } : store,
    value: {
      before: recovered.map(({ discovery }) => discovery),
      retried: recovered.map(({ watch, discovery }) => ({
        watchId: watch.id,
        entryId: discovery.id,
      })),
      result: WatchRecoverResult.make({
        recoveredEntryIds: recoveredIds,
        refused: known
          .filter(({ discovery }) => !recoveredSet.has(discovery.id))
          .map(({ discovery }) => ({
            entryId: discovery.id,
            code: 'WATCH_RECOVERY_NOT_APPLICABLE' as const,
          })),
        unknownEntryIds: command.entryIds.filter(id => !entries.has(id)),
      }),
    },
  };
}

type RecoveryChange = ReturnType<typeof recoverInStore>['value'];

const retryRecovered = (
  command: RecoverCommand,
  retried: RecoveryChange['retried'],
  store: WatchStore,
  viewer: Account
) =>
  Effect.gen(function* () {
    if (command.action === 'notify') {
      if (command.operation !== 'retry') return false;
      yield* Effect.promise(() => retryNotify(retried));
      return true;
    }
    if (command.operation !== 'retry' && command.operation !== 'download-again') return false;
    const ids = new Set(retried.map(entry => entry.watchId));
    for (const watch of owned(store, viewer)) if (ids.has(watch.id)) yield* finishActions(watch);
    return true;
  });

function recoveredResult(
  after: WatchStore,
  viewer: Account,
  command: RecoverCommand,
  change: RecoveryChange
) {
  const entries = new Map(
    owned(after, viewer).flatMap(watch =>
      watch.discoveries.map(discovery => [discovery.id, actionOutcomes(discovery)] as const)
    )
  );
  const outcomes = change.before.map(before =>
    recoveryOutcome(before, entries.get(before.id), command)
  );
  return WatchRecoverResult.make({
    refused: change.result.refused,
    unknownEntryIds: change.result.unknownEntryIds,
    recoveredEntryIds: outcomes
      .filter(outcome => outcome.state === 'recovered')
      .map(outcome => outcome.entryId),
    outcomes,
  });
}

/**
 * Recovers only the selected failed action or uncertain children, preserving accepted work.
 */
const recover = (command: RecoverCommand) =>
  Effect.gen(function* () {
    const viewer = yield* verifyViewer(yield* loadOrReject);
    const saved = yield* commit(store => recoverInStore(store, viewer, command));
    const reload = yield* retryRecovered(command, saved.value.retried, saved.store, viewer);
    const after = reload ? yield* loadOrReject : saved.store;
    yield* Effect.promise(() => refreshBadge(after));
    return recoveredResult(after, viewer, command, saved.value);
  });

const NEEDS_STORAGE_CODE = {
  full: 'WATCH_STORE_CAPACITY_EXCEEDED',
  'write-failed': 'WATCH_STORE_FAILED',
  unreadable: 'WATCH_STORE_UNREADABLE',
  unsupported: 'WATCH_STORE_VERSION_UNSUPPORTED',
} as const;

const needs = Effect.gen(function* () {
  const { result: snapshot, mine } = yield* listWithStore();
  const items = mine.flatMap(watchAttentionItems);
  if (linkedLoginEnded(snapshot.heldWatches))
    items.unshift(
      LinkedLoginAttention.make({
        attentionId: LINKED_ATTENTION_ID,
        code: 'IG_LINKED_LOGIN_ENDED',
      })
    );
  if (snapshot.schedule.pausedUntil && snapshot.watches.length)
    items.unshift(
      PauseAttention.make({
        attentionId: `pause.${snapshot.viewer.accountId}`,
        until: snapshot.schedule.pausedUntil,
        code: 'IG_RATE_LIMITED',
      })
    );
  if (snapshot.storage.status !== 'ok')
    items.unshift(
      StorageAttention.make({
        attentionId: 'storage',
        code: NEEDS_STORAGE_CODE[snapshot.storage.status],
      })
    );
  return WatchNeedsResult.make({
    items,
    watches: snapshot.watches,
    entries: snapshot.attentionEntries,
  });
});

const recoverAttention = Effect.fn(function* (
  item: WatchAttention | undefined,
  attentionId: string,
  operation: AttentionOperation
) {
  if (!item) return { state: 'unknown' as const, attentionId };
  if (item._tag !== 'ActionAttention' || !item.operations.includes(operation))
    return { state: 'refused' as const, attentionId };
  const result = yield* recover(
    WatchRecover.make({
      operation,
      action: item.action,
      entryIds: [item.entryId],
      ...(item.child === undefined ? {} : { child: item.child }),
    })
  ).pipe(Effect.either);
  if (Either.isLeft(result))
    return {
      state: 'failed' as const,
      attentionId,
      outcome: RecoveryOutcome.make({
        entryId: item.entryId,
        state: 'failed',
        code: result.left.code,
      }),
    };
  return attentionRecoveryResult(result.right, item, attentionId);
});

function attentionRecoveryResult(
  result: WatchRecoverResult,
  item: Extract<WatchAttention, { _tag: 'ActionAttention' }>,
  attentionId: string
) {
  if (result.unknownEntryIds.length) return { state: 'unknown' as const, attentionId };
  if (result.refused.length) return { state: 'refused' as const, attentionId };
  const outcome =
    result.outcomes?.[0] ?? RecoveryOutcome.make({ entryId: item.entryId, state: 'waiting' });
  return outcome.state === 'recovered'
    ? { state: 'recovered' as const, attentionId }
    : { state: 'failed' as const, attentionId, outcome };
}

const attentionRecover = (command: Extract<WatchCommand, { _tag: 'WatchAttentionRecover' }>) =>
  Effect.gen(function* () {
    const snapshot = yield* needs;
    const items = new Map(snapshot.items.map(item => [item.attentionId, item] as const));
    const outcomes = yield* Effect.forEach([...new Set(command.attentionIds)], attentionId =>
      recoverAttention(items.get(attentionId), attentionId, command.operation)
    );
    return WatchAttentionRecoverResult.make({
      recoveredAttentionIds: outcomes.flatMap(outcome =>
        outcome.state === 'recovered' ? [outcome.attentionId] : []
      ),
      unknownAttentionIds: outcomes.flatMap(outcome =>
        outcome.state === 'unknown' ? [outcome.attentionId] : []
      ),
      refused: outcomes.flatMap(outcome =>
        outcome.state === 'refused'
          ? [{ attentionId: outcome.attentionId, code: 'WATCH_RECOVERY_NOT_APPLICABLE' as const }]
          : []
      ),
      failures: outcomes.flatMap(outcome =>
        outcome.state === 'failed'
          ? [{ attentionId: outcome.attentionId, outcome: outcome.outcome }]
          : []
      ),
    });
  });

const show = (command: Extract<WatchCommand, { _tag: 'WatchShow' }>, known?: WatchViewer) =>
  Effect.gen(function* () {
    const store = yield* loadOrReject;
    const viewer = yield* viewerFrom(store, known);
    const watch = yield* findOwned(store, viewer, command.watch);
    const schedule = yield* Effect.promise(() => scheduleOf(viewer.accountId));
    return WatchShowResult.make({
      watch: summarize(watch, schedule.manualChecks.get(watch.id)),
      discoveries: discoveries(watch),
    });
  });

const read = (command: WatchRead, known?: WatchViewer) =>
  Match.valueTags(command, {
    WatchList: () => list(known),
    WatchShow: command => show(command, known),
    WatchInboxList: command => inboxList(command, known),
  });

const program = (
  command: WatchCommand,
  onProgress: (progress: WatchCheckProgress) => void
): Effect.Effect<WatchResult, WatchRejection, InstagramRequests | InboxExportExecution> =>
  Match.valueTags(command, {
    WatchList: () => list(),
    WatchNeeds: () => needs,
    WatchAttentionRecover: attentionRecover,
    WatchShow: command => show(command),
    WatchAdd: add,
    WatchSet: set,
    WatchLifecycle: lifecycle,
    WatchMove: move,
    WatchesExport: () => exportWatches,
    WatchesImport: importWatches,
    WatchCheck: command => check(command, onProgress),
    WatchInboxList: command => inboxList(command),
    WatchInboxRemove: inboxRemove,
    WatchInboxExport: inboxExport,
    WatchInboxRetry: inboxExport,
    WatchRecover: recover,
  });

/** Refuses work for the linked login while it is not linked or its session ended. */
const requireWatchLogin = (login: InstagramLogin) =>
  requireLogin(login).pipe(
    Effect.catchAll(error =>
      reject(error.reason === 'ended' ? 'IG_LINKED_LOGIN_ENDED' : 'IG_LINKED_LOGIN_MISSING')
    )
  );

/** Runs person-initiated Watch work as `login`, answering a rejection as its protocol failure. */
const runForPerson = <A>(
  effect: Effect.Effect<A, WatchRejection, InstagramRequests>,
  login: InstagramLogin = 'main'
): Promise<A | { readonly failure: CommandFailure }> =>
  Effect.runPromise(
    Effect.zipRight(requireWatchLogin(login), effect).pipe(
      Effect.catchAll(rejection =>
        Effect.succeed({
          failure: CommandFailure.make({
            failure: OperationFailure.make({ code: rejection.code, scope: 'batch' }),
            ...(rejection.detail ? { detail: rejection.detail } : {}),
          }),
        })
      ),
      Effect.provide(PersonRequests(login)),
      Effect.ensuring(Effect.promise(() => refreshBadge()))
    )
  );

/** Runs one Watch command as `login`, as the options page and CLI both do. */
export const runWatchCommand = (
  command: WatchCommand,
  run: InboxExportExecution['Type']['run'],
  onProgress: (progress: WatchCheckProgress) => void = () => {},
  login: InstagramLogin = 'main'
): Promise<WatchCommandResponse> =>
  runForPerson(
    Effect.map(program(command, onProgress), result => ({ result })).pipe(
      Effect.provideService(InboxExportExecution, { run })
    ),
    login
  );

export const runWatchRead = (
  command: WatchRead,
  viewer: WatchViewer,
  login: InstagramLogin = 'main'
): Promise<WatchCommandResponse> =>
  runForPerson(
    Effect.map(read(command, viewer), result => ({ result })),
    login
  );

/** Resolves an add target for the person to inspect before adding it. */
export const previewWatchTarget = (
  target: string,
  login: InstagramLogin = 'main'
): Promise<WatchPreviewResponse> =>
  runForPerson(
    Effect.gen(function* () {
      const store = yield* loadOrReject;
      const viewer = yield* verifyViewer(store);
      const account = yield* rememberPreviewed(resolveTarget(target));
      const existing = owned(store, viewer).find(watch => watch.targetId === account.accountId);
      return { account, ...(existing ? { existing: summarize(existing) } : {}) };
    }),
    login
  );

export const previewInboxEntry = (
  entryId: string,
  login: InstagramLogin = 'main'
): Promise<WatchInboxPreviewResponse> =>
  runForPerson(
    Effect.gen(function* () {
      const store = yield* loadOrReject;
      const viewer = yield* verifyViewer(store);
      const entry = owned(store, viewer).flatMap(watch =>
        watch.discoveries
          .filter(discovery => discovery.id === entryId && inInbox(discovery, Date.now()))
          .map(discovery => ({ watch, discovery }))
      )[0];
      if (!entry) return yield* reject('WATCH_NOT_FOUND');
      const { watch, discovery } = entry;
      if (discovery.unavailable) return yield* reject(discovery.unavailable);
      const slots = yield* reacquire(watch, discovery.ref, Math.floor(Date.now() / 1000)).pipe(
        Effect.catchAll(error => reject(normalizeSourceFailure(error).code))
      );
      const denied = yield* exportAuthorization(watch, discovery);
      if (denied) return yield* reject(denied);
      const ref = discovery.ref;
      const missing = slots.flatMap((slot, child) => {
        const mediaId = childMediaId(ref, child);
        return slot._tag === 'gone' &&
          mediaId !== undefined &&
          !discovery.missingChildren?.includes(mediaId)
          ? [mediaId]
          : [];
      });
      const learned = learnedAvailability(discovery, missing, slots);
      const write = learned
        ? yield* rememberAvailability(new Map([[discovery.id, learned]]))
        : undefined;
      const unavailable: { child: number; code: FailureCode }[] = [];
      const media = slots.flatMap((slot, child) => {
        const mediaId = childMediaId(ref, child);
        const knownMissing = mediaId !== undefined && discovery.missingChildren?.includes(mediaId);
        if (slot._tag === 'gone' || knownMissing) {
          unavailable.push({
            child,
            code: slot._tag === 'gone' ? slot.code : 'WATCH_MEDIA_UNAVAILABLE',
          });
          return [];
        }
        return [{ ...slot.item, itemIndex: child }];
      });
      return {
        media,
        unavailable,
        ...(write?.kind === 'failed'
          ? {
              failure: CommandFailure.make({
                failure: OperationFailure.make({ code: write.code, scope: 'batch' }),
              }),
            }
          : {}),
      };
    }),
    login
  );

/** Puts removed entries back in the inbox. It is the Undo the options page offers after a removal. */
export const restoreInboxEntries = (
  entryIds: readonly string[],
  login: InstagramLogin = 'main'
): Promise<MessageResponse<'WATCH_INBOX_RESTORE'>> =>
  runForPerson(
    Effect.gen(function* () {
      const viewer = yield* verifyViewer(yield* loadOrReject);
      const targetIds = new Set(entryIds);
      return yield* save(store => {
        const restorable = new Set(
          owned(store, viewer).flatMap(watch =>
            watch.discoveries.flatMap(discovery =>
              targetIds.has(discovery.id) &&
              discovery.collect &&
              !('status' in discovery.collect) &&
              discovery.collect.removedAt !== undefined
                ? [discovery.id]
                : []
            )
          )
        );
        const watches = store.watches.map(watch => ({
          ...watch,
          discoveries: watch.discoveries.map(discovery =>
            restorable.has(discovery.id) && discovery.collect && !('status' in discovery.collect)
              ? { ...discovery, collect: Struct.omit(discovery.collect, 'removedAt') }
              : discovery
          ),
        }));
        return { store: restorable.size > 0 ? { ...store, watches } : store, value: {} };
      });
    }),
    login
  );
