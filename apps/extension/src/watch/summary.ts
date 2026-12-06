import {
  KindBaselinePending,
  KindChecked,
  KindOff,
  KindProblem,
  WATCH_KINDS,
  WatchSummary,
  type DiscoverySummary,
  type ManualCheck,
  type WatchKind,
} from '@gramgrab/protocol';
import type { Watch } from './contracts.ts';
import { watchAttention } from './attention.ts';
import { lastCheckAt } from './check.ts';
import { inInbox, needsPerson, summarizeDiscovery, type KindProblemCause } from './discoveries.ts';

/** Whether `kind` has a committed baseline, which pausing or deselecting it keeps. */
export function initialized(watch: Watch, kind: WatchKind): boolean {
  return (
    (kind === 'avatar'
      ? watch.tracking.avatar?.pictureId
      : watch.tracking[kind]?.baselineCutoff) !== undefined
  );
}

const catchingUp = (watch: Watch, kind: WatchKind) =>
  kind === 'posts' && watch.tracking.posts?.catchingUp === true;

const problemHealth = (
  kind: WatchKind,
  problem: KindProblemCause & { readonly at: number },
  lastSuccessAt: number | undefined
) =>
  KindProblem.make({
    kind,
    code: problem.code,
    ...(problem.reason ? { reason: problem.reason } : {}),
    since: problem.at,
    ...(lastSuccessAt === undefined ? {} : { lastSuccessAt }),
  });

function kindHealth(watch: Watch, kind: WatchKind) {
  const tracking = watch.tracking[kind];
  if (!watch.kinds.includes(kind))
    return KindOff.make({ kind, baselineKept: initialized(watch, kind) });
  if (tracking?.problem) return problemHealth(kind, tracking.problem, tracking.lastSuccessAt);
  if (initialized(watch, kind) && tracking?.lastSuccessAt !== undefined)
    return KindChecked.make({
      kind,
      lastSuccessAt: tracking.lastSuccessAt,
      ...(catchingUp(watch, kind) ? { catchingUp: true } : {}),
    });
  return KindBaselinePending.make({ kind });
}

export function summarize(watch: Watch, manualCheck?: ManualCheck, now = Date.now()): WatchSummary {
  const lastCheck = lastCheckAt(watch);
  return WatchSummary.make({
    watchId: watch.id,
    accountId: watch.targetId,
    username: watch.username,
    ...(watch.formerUsername ? { formerUsername: watch.formerUsername } : {}),
    enabled: watch.enabled,
    kinds: WATCH_KINDS.map(kind => kindHealth(watch, kind)),
    actions: watch.actions,
    attentionCount: watchAttention(watch).length,
    inboxCount: inboxDiscoveries(watch, now).length,
    createdAt: watch.createdAt,
    ...(lastCheck === undefined ? {} : { lastCheckAt: lastCheck }),
    ...(manualCheck ? { manualCheck } : {}),
  });
}

export const inboxDiscoveries = (watch: Watch, now: number) =>
  watch.discoveries.filter(discovery => inInbox(discovery, now));

/** The Watch's discoveries still in its inbox, newest first. */
export const inbox = (watch: Watch, now = Date.now()) =>
  newestFirst(
    inboxDiscoveries(watch, now).map(discovery => summarizeDiscovery(watch, discovery, now))
  );

/** The Watch's discoveries with an action that needs the person, newest first. */
export const attentionEntries = (watch: Watch, now = Date.now()) =>
  newestFirst(
    watch.discoveries.filter(needsPerson).map(entry => summarizeDiscovery(watch, entry, now))
  );

/** Everything the Watch has found, newest first. */
export const discoveries = (watch: Watch, now = Date.now()) =>
  newestFirst(watch.discoveries.map(discovery => summarizeDiscovery(watch, discovery, now)));

const newestFirst = (entries: DiscoverySummary[]) =>
  entries.sort((left, right) => right.discoveredAt - left.discoveredAt);
