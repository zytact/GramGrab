import {
  ActionAttention,
  CheckAttention,
  type WatchAttention,
  type FailureCode,
  AttentionOperation,
} from '@gramgrab/protocol';
import { canRecover } from './recovery.ts';
import { browser } from '../lib/browser.ts';
import { ledgerOf, loginOf } from '../instagram/requests.ts';
import { readLinkedLogin } from '../instagram/linked-login.ts';
import type { ChildDownload, Discovery, Watch, WatchStore } from './contracts.ts';
import { readStore, storeHealth, type StoreRead } from './store.ts';
import { verifiedViewerId } from './identity.ts';

/**
 * What needs the person for one Watch, each item under a stable ID. A check problem is
 * `check.<watchId>.<kind>` and clears only when that kind checks successfully again; it is held
 * back while the Watch is paused. A failed action is `action.<action>.<entryId>` with a child index for downloads until it is retried or
 * dismissed.
 */
export function watchAttentionItems(watch: Watch): WatchAttention[] {
  const items: WatchAttention[] = watch.enabled ? checkAttention(watch) : [];
  for (const entry of watch.discoveries) items.push(...actionAttention(watch, entry));
  return items;
}

function checkAttention(watch: Watch): CheckAttention[] {
  const items: CheckAttention[] = [];
  for (const kind of watch.kinds) {
    const tracking = watch.tracking[kind];
    const problem = tracking?.problem;
    if (!problem) continue;
    items.push(
      CheckAttention.make(
        {
          attentionId: `check.${watch.id}.${kind}`,
          watchId: watch.id,
          kind,
          code: problem.code,
          since: problem.at,
          ...(tracking.lastSuccessAt === undefined
            ? {}
            : { lastSuccessAt: tracking.lastSuccessAt }),
        },
        { disableValidation: true }
      )
    );
  }
  return items;
}

type Unresolved =
  | { readonly status: 'failed'; readonly code: FailureCode }
  | { readonly status: 'uncertain' };

const failedAction = (
  record: Discovery['notify'] | Discovery['collect'] | ChildDownload
): Unresolved | undefined =>
  record && 'status' in record && record.status === 'failed' && !record.dismissed
    ? record
    : undefined;

const unresolvedChild = (child: ChildDownload): Unresolved | undefined =>
  child.status === 'uncertain' ? child : failedAction(child);

const NO_CHILDREN: readonly ChildDownload[] = [];

const liveChildren = (entry: Discovery): readonly ChildDownload[] =>
  entry.download && !entry.download.dismissed ? entry.download.children : NO_CHILDREN;

const attentionId = (
  entryId: string,
  action: ActionAttention['action'],
  unresolved: Unresolved,
  child: number | undefined
) =>
  unresolved.status === 'uncertain'
    ? `uncertain.${entryId}.${child}`
    : `action.${action}.${entryId}${child === undefined ? '' : `.${child}`}`;

function attentionOf(
  watch: Watch,
  entry: Discovery,
  action: ActionAttention['action'],
  unresolved: Unresolved,
  child?: number
): ActionAttention {
  return ActionAttention.make(
    {
      attentionId: attentionId(entry.id, action, unresolved, child),
      entryId: entry.id,
      action,
      state: unresolved.status === 'uncertain' ? 'unconfirmed' : 'failed',
      operations: watch.enabled
        ? AttentionOperation.literals.filter(operation =>
            canRecover(entry, action, operation, child)
          )
        : [],
      ...(unresolved.status === 'failed' ? { code: unresolved.code } : {}),
      ...(child === undefined ? {} : { child }),
    },
    { disableValidation: true }
  );
}

function actionAttention(watch: Watch, entry: Discovery): ActionAttention[] {
  const items: ActionAttention[] = [];
  const notify = failedAction(entry.notify);
  if (notify) items.push(attentionOf(watch, entry, 'notify', notify));
  const collect = failedAction(entry.collect);
  if (collect) items.push(attentionOf(watch, entry, 'collect', collect));
  liveChildren(entry).forEach((child, index) => {
    const unresolved = unresolvedChild(child);
    if (unresolved) items.push(attentionOf(watch, entry, 'download', unresolved, index));
  });
  return items;
}

function discoveryAttentionCount(entry: Discovery): number {
  let count = Number(failedAction(entry.notify) !== undefined);
  count += Number(failedAction(entry.collect) !== undefined);
  for (const child of liveChildren(entry)) if (unresolvedChild(child)) count++;
  return count;
}

export function watchAttentionCount(watch: Watch): number {
  let count = 0;
  if (watch.enabled) for (const kind of watch.kinds) if (watch.tracking[kind]?.problem) count++;
  for (const entry of watch.discoveries) count += discoveryAttentionCount(entry);
  return count;
}

/**
 * How many things need the given login, across its Watches. A rate-limit pause is one item,
 * `pause.<viewerId>`, however many Watches it holds back.
 */
async function loginAttentionCount(store: WatchStore, viewerId: string): Promise<number> {
  const watches = store.watches.filter(watch => watch.viewerId === viewerId);
  if (watches.length === 0) return 0;
  const ledger = ledgerOf(await loginOf(viewerId));
  await ledger.ready();
  const paused = Number(Boolean(ledger.pausedUntil(Date.now())));
  return watches.reduce((sum, watch) => sum + watchAttentionCount(watch), paused);
}

export const LINKED_ATTENTION_ID = 'linked-login';

/**
 * The linked login, and the accounts whose Watches a signed-in login checks: `viewerId`, the linked
 * login unless Instagram ended its session, and the verified main login. Any other owner's Watches
 * are held.
 */
export async function checkedAccounts(viewerId?: string) {
  const linked = await readLinkedLogin();
  const checking = new Set([
    viewerId,
    linked?.ended ? undefined : linked?.accountId,
    await verifiedViewerId('main'),
  ]);
  return { linked, checking };
}

/** `linked-login` while the linked login, signed out by Instagram, owns held Watches. */
async function linkedAttention(store: WatchStore): Promise<string[]> {
  const { linked, checking } = await checkedAccounts();
  return linked?.ended &&
    !checking.has(linked.accountId) &&
    store.watches.some(watch => watch.viewerId === linked.accountId)
    ? [LINKED_ATTENTION_ID]
    : [];
}

/**
 * How many things need the last verified logins, as the toolbar badge and the popup show it. A
 * store that cannot be read or saved counts as one more, and so does a signed-out linked login.
 */
export async function attentionCount(preloaded?: WatchStore): Promise<number> {
  const read: StoreRead = preloaded ? { kind: 'ok', store: preloaded } : await readStore();
  if (read.kind === 'failed') return 1;
  const linked = await readLinkedLogin();
  const linkedViewer = await verifiedViewerId('linked');
  const viewerIds = new Set(
    [
      await verifiedViewerId('main'),
      linked && !linked.ended && linked.accountId === linkedViewer ? linkedViewer : undefined,
    ].filter((viewerId): viewerId is string => viewerId !== undefined)
  );
  const store = (await storeHealth()) ? 1 : 0;
  let count = store + (await linkedAttention(read.store)).length;
  for (const viewerId of viewerIds) count += await loginAttentionCount(read.store, viewerId);
  return count;
}

export async function refreshBadge(preloaded?: WatchStore): Promise<void> {
  const count = await attentionCount(preloaded);
  await browser.action
    .setBadgeText({ text: count > 0 ? String(count) : '' })
    .catch(() => undefined);
  await browser.action.setBadgeBackgroundColor({ color: '#c0392b' }).catch(() => undefined);
}
