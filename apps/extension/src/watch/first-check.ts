import type { WatchKind } from '@gramgrab/protocol';
import { HOUR_MS } from '../instagram/request-state.ts';
import type { Watch } from './contracts.ts';
import type { LoginSchedule, SchedulerState } from './schedule-state.ts';
import { initialized } from './summary.ts';

export const EARLY_RETRY_MS = HOUR_MS;
const RETRY_SPENT = Number.MAX_SAFE_INTEGER;

type EarlyRetry = LoginSchedule['earlyRetries'][number];

export interface FirstCheck {
  readonly viewerId: string;
  readonly watchId: string;
  readonly kinds: readonly WatchKind[];
}

const neverChecked = (watch: Watch, kind: WatchKind) =>
  !initialized(watch, kind) && watch.tracking[kind]?.lastCheckAt === undefined;

export const retriesFirstCheck = (watches: readonly Watch[], retry: EarlyRetry) =>
  watches.some(watch => watch.id === retry.watchId && neverChecked(watch, retry.kind));

const retryOf = (schedule: LoginSchedule, watchId: string, kind: WatchKind) =>
  schedule.earlyRetries.find(retry => retry.watchId === watchId && retry.kind === kind);

const withoutRetries = (
  schedule: LoginSchedule,
  watchId: string,
  kinds: readonly WatchKind[]
): readonly EarlyRetry[] =>
  schedule.earlyRetries.filter(retry => retry.watchId !== watchId || !kinds.includes(retry.kind));

export function nextFirstCheck(
  state: SchedulerState,
  watches: readonly Watch[],
  now: number
): FirstCheck | undefined {
  for (const watch of watches) {
    const schedule = state.logins[watch.viewerId];
    if (!watch.enabled || !schedule) continue;
    const kinds = watch.kinds.filter(
      kind => neverChecked(watch, kind) && (retryOf(schedule, watch.id, kind)?.at ?? now) <= now
    );
    if (kinds.length > 0) return { viewerId: watch.viewerId, watchId: watch.id, kinds };
  }
  return undefined;
}

export function bookFirstCheck(
  schedule: LoginSchedule,
  { watchId, kinds }: FirstCheck,
  now: number
): LoginSchedule {
  const booked = kinds.map(kind => ({
    watchId,
    kind,
    at: retryOf(schedule, watchId, kind) ? RETRY_SPENT : now + EARLY_RETRY_MS,
  }));
  return { ...schedule, earlyRetries: [...withoutRetries(schedule, watchId, kinds), ...booked] };
}

export function releaseFirstCheck(
  schedule: LoginSchedule,
  { watchId, kinds }: FirstCheck,
  now: number
): LoginSchedule {
  const reopened = kinds
    .filter(kind => retryOf(schedule, watchId, kind)?.at === RETRY_SPENT)
    .map(kind => ({ watchId, kind, at: now }));
  return { ...schedule, earlyRetries: [...withoutRetries(schedule, watchId, kinds), ...reopened] };
}

export const clearFirstCheck = (
  schedule: LoginSchedule,
  { watchId, kinds }: FirstCheck,
  recorded: readonly WatchKind[]
): LoginSchedule => ({
  ...schedule,
  earlyRetries: withoutRetries(
    schedule,
    watchId,
    kinds.filter(kind => recorded.includes(kind))
  ),
});

export function settleNeverChecked(
  schedule: LoginSchedule,
  watch: Watch | undefined,
  only: readonly WatchKind[] | undefined,
  recorded: readonly WatchKind[],
  now: number
): LoginSchedule {
  if (!watch) return schedule;
  const kinds = (only ?? watch.kinds).filter(kind => neverChecked(watch, kind));
  const first = { viewerId: watch.viewerId, watchId: watch.id, kinds };
  const cleared = clearFirstCheck(schedule, first, recorded);
  const unrecorded = kinds.filter(
    kind => !recorded.includes(kind) && (retryOf(schedule, watch.id, kind)?.at ?? now) <= now
  );
  return bookFirstCheck(cleared, { ...first, kinds: unrecorded }, now);
}
