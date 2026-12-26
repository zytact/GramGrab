import { Effect, Schema } from 'effect';
import {
  WatchKind,
  KindCheckOutcome,
  type DeferredReason,
  type FailureCode,
  type InstagramLogin,
} from '@gramgrab/protocol';
import { browser } from '../lib/browser.ts';
import { WatchRequests, ledgerOf, loginOf } from '../instagram/requests.ts';
import { HOURLY_REQUEST_CAP } from '../instagram/request-state.ts';
import { linkedLoginSupported, readLinkedLogin } from '../instagram/linked-login.ts';
import type { Watch } from './contracts.ts';
import {
  SCHEDULER_KEY,
  SUSPENDED_KEYS,
  SchedulerState,
  decodeSchedulerState,
  manualChecks,
  watchSchedule,
  type LoginSchedule,
} from './schedule-state.ts';
import { refreshBadge } from './attention.ts';
import { checkWatch, checkNeedsLogin, type CheckScope } from './check.ts';
import { notifyCheck, resumeNotifications, notificationsNeedWork } from './notify.ts';
import { runActions, actionsNeedWork } from './auto-download.ts';
import { refreshAvatarImage } from './avatar-image.ts';
import { fetchViewer, verifiedViewerId } from './identity.ts';
import { readStore } from './store.ts';
import { initialized } from './summary.ts';

const liveManual = new Set<string>();

export const ALARM_NAME = 'watch-pump';
const SESSION_KEY = 'watch-browser-session';
const PROBE_KEY = 'watch-storage-probe';
const PROBE = 'x'.repeat(1024);
const HOUR_MS = 60 * 60_000;
const ROUND_MS = 12 * HOUR_MS;
const ROUND_JITTER = 0.1;
const STARTUP_HOLD_MS = 2 * 60_000;
const EARLY_RETRY_MS = HOUR_MS;
const RETRY_SPENT = Number.MAX_SAFE_INTEGER;
const FIRST_CHECK_REQUEST_LIMIT = HOURLY_REQUEST_CAP / 2;
/** One alarm wakes the worker; it then works this long at most before the next wake. */
const PUMP_BUDGET_MS = 4 * 60_000;

/** Kind failures a newer GramGrab may read correctly: the answer did not fit what this one knows. */
const ANSWER_FAILURES: ReadonlySet<FailureCode> = new Set([
  'IG_RESPONSE_SHAPE_UNKNOWN',
  'WATCH_CHECK_INCOMPLETE',
]);

/** Kind failures worth one early retry: the request or answer broke, not the session. */
const RETRYABLE: ReadonlySet<FailureCode> = new Set([
  'SOURCE_NETWORK_FAILED',
  'SOURCE_SERVER_FAILED',
  ...ANSWER_FAILURES,
]);

const encodeSchedulerState = Schema.encodeSync(SchedulerState);

async function loadState(required = false): Promise<SchedulerState> {
  const stored = await browser.storage
    .get(SCHEDULER_KEY)
    .catch((cause): Record<string, unknown> => {
      if (required) throw cause;
      return {};
    });
  return decodeSchedulerState(stored[SCHEDULER_KEY]);
}

let writes: Promise<unknown> = Promise.resolve();

/** Applies `change` to the latest scheduler state, one change at a time. */
function updateState(
  change: (state: SchedulerState) => SchedulerState,
  required = false
): Promise<SchedulerState> {
  const run = async () => {
    const next = change(await loadState(required));
    await browser.storage.set({ [SCHEDULER_KEY]: encodeSchedulerState(next) }).catch(cause => {
      if (required) throw cause;
    });
    return next;
  };
  const result = writes.then(run, run);
  writes = result.catch(() => undefined);
  return result;
}

/** Whether Watches of `viewerId` run as `login`: the linked login owns only the linked account's. */
const runsAs = (login: InstagramLogin, viewerId: string, linkedId: string | undefined) =>
  (viewerId === linkedId) === (login === 'linked');

/** Stops `login`'s Watch work until the person verifies that login again. */
const suspend = (login: InstagramLogin) =>
  updateState(state => ({ ...state, [SUSPENDED_KEYS[login]]: true }));

/** The next round starts 12 hours after this one, give or take 10%. */
const nextRoundFrom = (start: number) =>
  Math.round(start + ROUND_MS * (1 - ROUND_JITTER + Math.random() * 2 * ROUND_JITTER));

const lastSuccess = (watch: Watch) =>
  Math.min(...watch.kinds.map(kind => watch.tracking[kind]?.lastSuccessAt ?? 0));

/** Watches whose last successful check is oldest go first. */
const roundOrder = (watches: readonly Watch[]) =>
  [...watches].sort((left, right) => lastSuccess(left) - lastSuccess(right)).map(w => w.id);

/** One Watch at a time: a manual check waits for the current turn, then goes before the next. */
let queue: Promise<unknown> = Promise.resolve();
function exclusive<T>(work: () => Promise<T>): Promise<T> {
  const result = queue.then(work, work);
  queue = result.catch(() => undefined);
  return result;
}

/**
 * Runs one Watch's check after the Watch before it, then books or clears its Posts catch-up for
 * this round, whoever asked for the check.
 */
export async function runCheck(
  watchId: string,
  viewerId: string,
  scope: CheckScope,
  only?: readonly WatchKind[]
) {
  const startedAt = Date.now();
  const login = await loginOf(viewerId);
  const checked = await exclusive(() =>
    Effect.runPromise(
      checkWatch(watchId, viewerId, scope, only).pipe(Effect.provide(WatchRequests(login)))
    )
  );
  const run = { ...checked, login };
  if (!run.loginVerified && run.deferredUntil === undefined) await suspend(login);
  await runActions(watchId, viewerId);
  await refreshAvatarImage(watchId, viewerId, run);
  await notifyCheck(watchId, scope.checkId, startedAt);
  const posts = run.kinds.find(outcome => outcome.kind === 'posts');
  if (posts) {
    const catchingUp = posts._tag === 'KindCheckSucceeded' && posts.catchUp;
    await setSchedule(viewerId, current => {
      const schedule = current ?? { nextRoundAt: Date.now(), remaining: [], earlyRetries: [] };
      const others = (schedule.catchUp ?? []).filter(id => id !== watchId);
      return { ...schedule, catchUp: catchingUp ? [...others, watchId] : others };
    });
  }
  return run;
}

type Job =
  | {
      readonly _tag: 'manual';
      readonly watchId: string;
      readonly checkId: string;
      readonly remainingKinds: readonly WatchKind[];
      readonly outcomes?: readonly KindCheckOutcome[];
    }
  | { readonly _tag: 'round'; readonly watchId: string }
  | { readonly _tag: 'first'; readonly watchId: string; readonly kinds: readonly WatchKind[] }
  | { readonly _tag: 'catchUp'; readonly watchId: string }
  | {
      readonly _tag: 'retry';
      readonly watchId: string;
      readonly kind: WatchKind;
      readonly at: number;
    };

type EarlyRetry = LoginSchedule['earlyRetries'][number];

const neverChecked = (watch: Watch, kind: WatchKind) =>
  !initialized(watch, kind) && watch.tracking[kind]?.lastCheckAt === undefined;

const retriesOf =
  (watchId: string, kinds: readonly WatchKind[]) =>
  (retry: EarlyRetry): boolean =>
    retry.watchId === watchId && kinds.includes(retry.kind);

function withoutRetries(
  schedule: LoginSchedule,
  watchId: string,
  kinds: readonly WatchKind[]
): LoginSchedule {
  const removed = retriesOf(watchId, kinds);
  return { ...schedule, earlyRetries: schedule.earlyRetries.filter(retry => !removed(retry)) };
}

function withRetries(
  schedule: LoginSchedule,
  watchId: string,
  kinds: readonly WatchKind[],
  at: number
): LoginSchedule {
  const { earlyRetries } = withoutRetries(schedule, watchId, kinds);
  return {
    ...schedule,
    earlyRetries: [...earlyRetries, ...kinds.map(kind => ({ watchId, kind, at }))],
  };
}

const stillNeeded =
  (watches: readonly Watch[]) =>
  (retry: EarlyRetry): boolean => {
    const watch = watches.find(candidate => candidate.id === retry.watchId);
    return (
      watch !== undefined &&
      watch.kinds.includes(retry.kind) &&
      (retry.at !== RETRY_SPENT || neverChecked(watch, retry.kind))
    );
  };

function firstCheck(schedule: LoginSchedule, watches: readonly Watch[]): Job | undefined {
  for (const watch of watches) {
    if (!watch.enabled) continue;
    const kinds = watch.kinds.filter(
      kind => neverChecked(watch, kind) && !schedule.earlyRetries.some(retriesOf(watch.id, [kind]))
    );
    if (kinds.length > 0) return { _tag: 'first', watchId: watch.id, kinds };
  }
  return undefined;
}

async function hasRoomForFirstCheck(login: InstagramLogin): Promise<boolean> {
  const ledger = ledgerOf(login);
  await ledger.ready();
  return ledger.recentAttempts(Date.now()) < FIRST_CHECK_REQUEST_LIMIT;
}

function waitingJob(
  schedule: LoginSchedule,
  watches: readonly Watch[],
  now: number,
  firstChecksAllowed: boolean
): Job | undefined {
  const enabled = new Set(watches.filter(watch => watch.enabled).map(watch => watch.id));
  const manual = schedule.manual?.[0];
  if (manual) return { _tag: 'manual', ...manual };
  const retry = schedule.earlyRetries.find(item => item.at <= now && enabled.has(item.watchId));
  if (retry) return { _tag: 'retry', ...retry };
  const remaining = schedule.remaining.find(id => enabled.has(id));
  if (remaining) return { _tag: 'round', watchId: remaining };
  const first =
    firstChecksAllowed && schedule.nextRoundAt > now ? firstCheck(schedule, watches) : undefined;
  if (first) return first;
  const catchUp = schedule.catchUp?.find(id => enabled.has(id));
  return catchUp ? { _tag: 'catchUp', watchId: catchUp } : undefined;
}

/** The login's next job, starting a new round when the last one is over and the next is due. */
function nextJob(
  schedule: LoginSchedule | undefined,
  watches: readonly Watch[],
  now: number,
  firstChecksAllowed: boolean
): { readonly job?: Job; readonly schedule: LoginSchedule } {
  const allWatchIds = new Set(watches.map(watch => watch.id));
  const exists = (job: { readonly watchId: string }) => allWatchIds.has(job.watchId);
  const stored = schedule ?? { nextRoundAt: now, remaining: [], earlyRetries: [] };
  const current: LoginSchedule = {
    ...stored,
    earlyRetries: stored.earlyRetries.filter(stillNeeded(watches)),
    manual: schedule?.manual?.filter(exists),
    lastManual: schedule?.lastManual?.filter(exists),
  };
  const job = waitingJob(current, watches, now, firstChecksAllowed);
  if (job) return { job, schedule: current };
  if (current.nextRoundAt > now) return { schedule: current };
  const order = roundOrder(watches.filter(watch => watch.enabled));
  const [watchId] = order;
  if (watchId === undefined) return { schedule: current };
  const started: LoginSchedule = {
    ...current,
    roundId: crypto.randomUUID(),
    nextRoundAt: nextRoundFrom(now),
    remaining: order,
  };
  return { job: { _tag: 'round', watchId }, schedule: started };
}

function bookedBeforeStart(
  schedule: LoginSchedule,
  job: Job,
  watches: readonly Watch[],
  now: number
): LoginSchedule {
  if (job._tag === 'first')
    return withRetries(schedule, job.watchId, job.kinds, now + EARLY_RETRY_MS);
  const retriesFirstCheck =
    job._tag === 'retry' &&
    watches.some(watch => watch.id === job.watchId && neverChecked(watch, job.kind));
  return retriesFirstCheck ? withRetries(schedule, job.watchId, [job.kind], RETRY_SPENT) : schedule;
}

type JobRun = Pick<Awaited<ReturnType<typeof runCheck>>, 'kinds' | 'deferredUntil'>;

function settleRetry(
  schedule: LoginSchedule,
  job: Extract<Job, { _tag: 'retry' }>,
  deferred: boolean
): LoginSchedule {
  const own = retriesOf(job.watchId, [job.kind]);
  const spent = schedule.earlyRetries.some(retry => own(retry) && retry.at === RETRY_SPENT);
  if (deferred) return spent ? withRetries(schedule, job.watchId, [job.kind], job.at) : schedule;
  return spent ? schedule : withoutRetries(schedule, job.watchId, [job.kind]);
}

/** Records a finished job: drops it, and books one early retry for a kind that broke. */
function settleJob(schedule: LoginSchedule, job: Job, run: JobRun, now: number): LoginSchedule {
  const deferred = run.deferredUntil !== undefined;
  if (job._tag === 'retry') return settleRetry(schedule, job, deferred);
  if (deferred && job._tag !== 'first') return schedule;
  const recorded = run.kinds.flatMap(outcome =>
    outcome._tag === 'KindCheckSkipped' ? [] : [outcome.kind]
  );
  const settled =
    job._tag === 'first'
      ? withoutRetries(schedule, job.watchId, deferred ? job.kinds : recorded)
      : { ...schedule, remaining: schedule.remaining.filter(id => id !== job.watchId) };
  const booked = run.kinds.flatMap(outcome =>
    outcome._tag === 'KindCheckFailed' && RETRYABLE.has(outcome.code)
      ? [{ watchId: job.watchId, kind: outcome.kind, at: now + EARLY_RETRY_MS }]
      : []
  );
  return { ...settled, earlyRetries: [...settled.earlyRetries, ...booked] };
}

const verifyViewer = (login: InstagramLogin) =>
  Effect.runPromise(fetchViewer.pipe(Effect.either, Effect.provide(WatchRequests(login))));

const canSaveMore = (area: 'storage' | 'sessionStorage') =>
  browser[area]
    .set({ [PROBE_KEY]: PROBE })
    .then(() => browser[area].remove(PROBE_KEY))
    .then(
      () => true,
      () => false
    );

const isDue = (
  watch: Watch,
  schedule: LoginSchedule | undefined,
  firstChecksAllowed: boolean
): boolean => nextJob(schedule, [watch], Date.now(), firstChecksAllowed).job !== undefined;

function hasOrdinaryWork(state: SchedulerState, watch: Watch): boolean {
  const schedule = state.logins[watch.viewerId];
  const kinds = watch.kinds.filter(kind => neverChecked(watch, kind));
  return (
    isDue(watch, schedule && withoutRetries(schedule, watch.id, kinds), false) ||
    actionsNeedWork(watch) ||
    notificationsNeedWork(watch)
  );
}

async function hasFirstCheckWork(
  login: InstagramLogin,
  state: SchedulerState,
  watches: readonly Watch[]
): Promise<boolean> {
  const lastViewerId = await verifiedViewerId(login);
  const hasRoom = await hasRoomForFirstCheck(login);
  const due = watches.some(
    watch =>
      (lastViewerId === undefined || lastViewerId === watch.viewerId) &&
      isDue(watch, state.logins[watch.viewerId], hasRoom)
  );
  return due && (await canSaveMore('sessionStorage'));
}

const hasDueWork = async (
  login: InstagramLogin,
  state: SchedulerState,
  watches: readonly Watch[]
) =>
  watches.some(watch => hasOrdinaryWork(state, watch)) ||
  (await hasFirstCheckWork(login, state, watches));

/**
 * The verified account of `login` when its Watch work may run now. The linked login runs only
 * while it is linked and its session has not ended, and only as the linked account.
 */
async function readyViewer(
  login: InstagramLogin,
  state: SchedulerState,
  watches: readonly Watch[],
  linkedId: string | undefined
): Promise<string | undefined> {
  if (state[SUSPENDED_KEYS[login]]) return undefined;
  const owned = watches.filter(watch => runsAs(login, watch.viewerId, linkedId));
  if (!(await hasDueWork(login, state, owned)) || !(await canSaveMore('storage'))) return undefined;
  const viewer = await verifyViewer(login);
  if (viewer._tag === 'Left') {
    await viewerRefused(login, viewer.left._tag, linkedId);
    return undefined;
  }
  return runsAs(login, viewer.right.accountId, linkedId) ? viewer.right.accountId : undefined;
}

/**
 * Pacing defers `login`'s pending manual checks. Any other refusal suspends its Watches, except a
 * linked session Instagram ended, which the viewer read already recorded.
 */
async function viewerRefused(login: InstagramLogin, reason: string, linkedId: string | undefined) {
  if (reason === 'WatchRequestDeferred' || reason === 'RateLimited')
    await holdPendingManual(login, linkedId, Date.now());
  else if (reason !== 'ViewerMissing' || login === 'main') await suspend(login);
}

/** The logins that may run Watch work: the linked one only while linked and not ended. */
async function activeLogins() {
  const linked = linkedLoginSupported() ? await readLinkedLogin() : undefined;
  const logins: InstagramLogin[] = linked && !linked.ended ? ['main', 'linked'] : ['main'];
  return { logins, linkedId: linked?.accountId };
}

/** Every login whose Watch work may run now, with its verified account. */
async function readyLogins(): Promise<{ login: InstagramLogin; viewerId: string }[]> {
  const state = await loadState();
  const read = await readStore();
  if ((state.startupHoldUntil ?? 0) > Date.now() || read.kind === 'failed') return [];
  const { logins, linkedId } = await activeLogins();
  const ready: { login: InstagramLogin; viewerId: string }[] = [];
  for (const login of logins) {
    const viewerId = await readyViewer(login, state, read.store.watches, linkedId);
    if (viewerId) ready.push({ login, viewerId });
  }
  return ready;
}

/**
 * Pacing held `login`'s pump back before any job ran: its pending manual checks wait for the same
 * hold. The linked login's schedule is the linked account's; the main login's is any other.
 */
async function holdPendingManual(login: InstagramLogin, linkedId: string | undefined, now: number) {
  const until = ledgerOf(login).nextWatchAllowedAt(now);
  const ownsSchedule = (viewerId: string) => runsAs(login, viewerId, linkedId);
  const state = await loadState();
  if (
    until <= now ||
    !Object.entries(state.logins).some(
      ([viewerId, schedule]) => ownsSchedule(viewerId) && schedule.manual?.length
    )
  )
    return;
  const deferredReason = pacingReason(login, now);
  await updateState(current => ({
    ...current,
    logins: Object.fromEntries(
      Object.entries(current.logins).map(([viewerId, schedule]) => [
        viewerId,
        ownsSchedule(viewerId)
          ? {
              ...schedule,
              manual: schedule.manual?.map(job => ({
                ...job,
                deferredUntil: until,
                deferredReason,
              })),
            }
          : schedule,
      ])
    ),
  }));
}

const setSchedule = (
  viewerId: string,
  schedule: (current: LoginSchedule | undefined) => LoginSchedule,
  required = false
) =>
  updateState(
    state => ({
      ...state,
      logins: { ...state.logins, [viewerId]: schedule(state.logins[viewerId]) },
    }),
    required
  );

async function recoverManualJob(viewerId: string, job: Extract<Job, { _tag: 'manual' }>) {
  if (liveManual.has(job.checkId)) return false;
  const run = await runCheck(
    job.watchId,
    viewerId,
    {
      checkId: job.checkId,
      feedScope: job.checkId,
      onKind: outcome => checkpointManual(viewerId, job.watchId, job.checkId, outcome),
    },
    job.remainingKinds
  );
  if (run.deferredUntil === undefined)
    await finishManual(run.login, viewerId, job.watchId, job.checkId, [
      ...(job.outcomes ?? []),
      ...run.kinds,
    ]);
  else await deferManual(run.login, viewerId, job.watchId, job.checkId, run.deferredUntil);
  await refreshBadge();
  return run.loginVerified && run.deferredUntil === undefined;
}

function jobKinds(job: Exclude<Job, { _tag: 'manual' }>): readonly WatchKind[] | undefined {
  if (job._tag === 'retry') return [job.kind];
  if (job._tag === 'catchUp') return ['posts'];
  if (job._tag === 'first') return job.kinds;
  return undefined;
}

async function startNextJob(viewerId: string) {
  const read = await readStore();
  if (read.kind === 'failed') return undefined;
  const watches = read.store.watches.filter(watch => watch.viewerId === viewerId);
  const hasRoom = await hasRoomForFirstCheck(await loginOf(viewerId));
  const chosen: { job?: Job } = {};
  const saved = await setSchedule(
    viewerId,
    current => {
      const now = Date.now();
      const { job, schedule } = nextJob(current, watches, now, hasRoom);
      if (!job) return schedule;
      chosen.job = job;
      return bookedBeforeStart(schedule, job, watches, now);
    },
    true
  ).catch(() => undefined);
  const schedule = saved?.logins[viewerId];
  return schedule && chosen.job ? { job: chosen.job, schedule } : undefined;
}

/** Runs the login's next due job. False when nothing more should run in this wake. */
async function runNextJob(viewerId: string): Promise<boolean> {
  const next = await startNextJob(viewerId);
  if (!next) return false;
  const { job, schedule } = next;
  if (job._tag === 'manual') return await recoverManualJob(viewerId, job);
  const only = jobKinds(job);
  const checkId = crypto.randomUUID();
  const feedScope = job._tag === 'round' ? `round:${schedule.roundId ?? checkId}` : checkId;
  const run = await runCheck(job.watchId, viewerId, { checkId, feedScope }, only);

  await refreshBadge();
  const deferred = run.deferredUntil !== undefined;
  if (deferred || run.loginVerified || job._tag === 'first')
    await setSchedule(viewerId, current => settleJob(current ?? schedule, job, run, Date.now()));
  return run.loginVerified && !deferred;
}

/**
 * Runs whatever Watch work is due for each verified login, checkpointing after every Watch so a
 * suspended worker resumes where it stopped. Throttling ends a login's run until the next wake.
 */
async function pumpOnce(deadline: number): Promise<void> {
  if (
    !(await initializeScheduler().then(
      () => true,
      () => false
    ))
  )
    return;
  for (const { viewerId } of await readyLogins()) {
    const read = await readStore();
    if (read.kind === 'ok') {
      for (const watch of read.store.watches)
        if (watch.viewerId === viewerId && watch.enabled) {
          await runActions(watch.id, viewerId);
          await resumeNotifications(watch.id);
        }
    }
    while (Date.now() < deadline && (await runNextJob(viewerId)));
  }
}

let pumping: Promise<void> | undefined;

/** Starts a pump unless one is already running in this worker. */
export function pump(): Promise<void> {
  pumping ??= pumpOnce(Date.now() + PUMP_BUDGET_MS).finally(() => (pumping = undefined));
  return pumping;
}

let initializing: Promise<void> | undefined;

export function initializeScheduler(): Promise<void> {
  initializing ??= (async () => {
    const session = await browser.sessionStorage.get(SESSION_KEY);
    if (session[SESSION_KEY] !== true) {
      await holdForStartup();
      await browser.sessionStorage.set({ [SESSION_KEY]: true });
    }
    await ensureAlarm();
  })();
  return initializing;
}

/** Creates the single periodic alarm if the browser does not already have it. */
export async function ensureAlarm(): Promise<void> {
  const existing = await browser.alarms.get(ALARM_NAME).catch(() => undefined);
  if (!existing) await browser.alarms.create(ALARM_NAME, { periodInMinutes: 1 });
}

/** Browser start: overdue work waits two minutes, then runs through the same queue. */
export async function holdForStartup(): Promise<void> {
  await updateState(state => ({ ...state, startupHoldUntil: Date.now() + STARTUP_HOLD_MS }), true);
}

/**
 * After an update, books an early retry due now for every kind whose check problem the older
 * version recorded from an answer it could not read, so a successful check clears it.
 */
export async function retryAfterUpdate(): Promise<void> {
  const read = await readStore();
  if (read.kind === 'failed') return;
  const now = Date.now();
  for (const watch of read.store.watches) {
    if (!watch.enabled) continue;
    const kinds = watch.kinds.filter(kind => {
      const code = watch.tracking[kind]?.problem?.code;
      return code !== undefined && ANSWER_FAILURES.has(code);
    });
    if (kinds.length === 0) continue;
    await setSchedule(watch.viewerId, current => {
      const schedule = current ?? { nextRoundAt: now, remaining: [], earlyRetries: [] };
      return withRetries(schedule, watch.id, kinds, now);
    });
  }
}

/** A person verified `login` again, so its suspended Watches may run. */
export async function resumeAfterPerson(login: InstagramLogin): Promise<void> {
  const key = SUSPENDED_KEYS[login];
  const state = await loadState();
  if (state[key]) await updateState(current => ({ ...current, [key]: undefined }));
}

/** The verified login's schedule, and where each of its Watches' manual check stands. */
export async function scheduleOf(viewerId: string) {
  const state = await loadState();
  const login = await loginOf(viewerId);
  const ledger = ledgerOf(login);
  await ledger.ready();
  return {
    schedule: watchSchedule(state, ledger.view, viewerId, Date.now(), login),
    manualChecks: manualChecks(state.logins[viewerId]),
  };
}

export async function queueManual(viewerId: string, checkId: string, watches: readonly Watch[]) {
  const watchIds = new Set<string>();
  if (watches.length === 0) return { watchIds, release: () => {} };
  liveManual.add(checkId);
  try {
    await updateState(state => {
      const current = state.logins[viewerId] ?? {
        nextRoundAt: nextRoundFrom(Date.now()),
        remaining: [],
        earlyRetries: [],
      };
      return {
        ...state,
        logins: {
          ...state.logins,
          [viewerId]: {
            ...current,
            manual: [
              ...(current.manual ?? []),
              ...watches
                .filter(watch => !current.manual?.some(job => job.watchId === watch.id))
                .map(watch => {
                  watchIds.add(watch.id);
                  return {
                    watchId: watch.id,
                    checkId,
                    remainingKinds: watch.kinds,
                    outcomes: [],
                  };
                }),
            ],
          },
        },
      };
    }, true);
  } catch (cause) {
    liveManual.delete(checkId);
    throw cause;
  }
  return {
    watchIds,
    release: () => {
      liveManual.delete(checkId);
    },
  };
}

type ManualJob = NonNullable<LoginSchedule['manual']>[number];

/** Replaces one manual job of the login through `change`. */
const updateManual = (
  viewerId: string,
  watchId: string,
  checkId: string,
  change: (job: ManualJob) => ManualJob
) =>
  updateState(state => {
    const current = state.logins[viewerId];
    if (!current) return state;
    return {
      ...state,
      logins: {
        ...state.logins,
        [viewerId]: {
          ...current,
          manual: current.manual?.map(job =>
            job.watchId === watchId && job.checkId === checkId ? change(job) : job
          ),
        },
      },
    };
  }, true);

export async function checkpointManual(
  viewerId: string,
  watchId: string,
  checkId: string,
  outcome: import('@gramgrab/protocol').KindCheckOutcome
) {
  if (outcome._tag === 'KindCheckSkipped' && outcome.reason === 'deferred') return;
  await updateManual(viewerId, watchId, checkId, job => ({
    watchId: job.watchId,
    checkId: job.checkId,
    remainingKinds: job.remainingKinds.filter(kind => kind !== outcome.kind),
    outcomes: [...(job.outcomes ?? []).filter(previous => previous.kind !== outcome.kind), outcome],
  }));
}

/** Why pacing holds `login`'s Watch work back right now: a rate-limit pause, or ordinary spacing. */
export const pacingReason = (login: InstagramLogin, now: number): DeferredReason =>
  ledgerOf(login).pausedUntil(now) === undefined ? 'paced' : 'rate-limited';

/** Records that pacing stopped a manual check part way, and until when. */
export async function deferManual(
  login: InstagramLogin,
  viewerId: string,
  watchId: string,
  checkId: string,
  until: number
) {
  const reason = pacingReason(login, Date.now());
  await updateManual(viewerId, watchId, checkId, job => ({
    ...job,
    deferredUntil: until,
    deferredReason: reason,
  }));
}

/** Records a finished manual check of `login`'s Watch, suspending that login if it was refused. */
export async function finishManual(
  login: InstagramLogin,
  viewerId: string,
  watchId: string,
  checkId: string,
  outcomes: readonly import('@gramgrab/protocol').KindCheckOutcome[] = []
) {
  const completed = new Set(
    outcomes.filter(outcome => outcome._tag !== 'KindCheckSkipped').map(outcome => outcome.kind)
  );
  const failures = outcomes.flatMap(outcome =>
    outcome._tag === 'KindCheckFailed' && RETRYABLE.has(outcome.code)
      ? [{ watchId, kind: outcome.kind, at: Date.now() + EARLY_RETRY_MS }]
      : []
  );
  if (checkNeedsLogin(outcomes)) await suspend(login);
  await setSchedule(viewerId, current => ({
    ...(current ?? { nextRoundAt: Date.now(), remaining: [], earlyRetries: [] }),
    manual: current?.manual?.filter(job => job.watchId !== watchId || job.checkId !== checkId),
    lastManual: [
      ...(current?.lastManual ?? []).filter(last => last.watchId !== watchId),
      { watchId, finishedAt: Date.now(), outcomes },
    ],
    earlyRetries: [
      ...(current?.earlyRetries ?? []).filter(
        retry => retry.watchId !== watchId || !completed.has(retry.kind)
      ),
      ...failures,
    ],
  }));
}
