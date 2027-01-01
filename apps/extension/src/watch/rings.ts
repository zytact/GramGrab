import { checkedAccounts } from './attention.ts';
import type { Watch } from './contracts.ts';
import { inboxDiscoveries } from './discoveries.ts';
import { readStore } from './store.ts';

const STORY_LIFETIME_MS = 24 * 60 * 60_000;

export interface WatchRing {
  readonly watchId: string;
  readonly viewerId: string;
  readonly username: string;
  readonly enabled: boolean;
  readonly inboxCount: number;
  readonly expiresAt: number | undefined;
}

export const storyRemaining = (expiresAt: number, now: number) =>
  Math.min(1, Math.max(0, (expiresAt - now) / STORY_LIFETIME_MS));

function ringOf(watch: Watch, now: number): WatchRing {
  const collected = inboxDiscoveries(watch, now);
  const expiries = collected.flatMap(({ ref }) =>
    ref._tag === 'Story' && ref.expiresAt * 1000 > now ? [ref.expiresAt * 1000] : []
  );
  return {
    watchId: watch.id,
    viewerId: watch.viewerId,
    username: watch.username,
    enabled: watch.enabled,
    inboxCount: collected.length,
    expiresAt: expiries.length > 0 ? Math.min(...expiries) : undefined,
  };
}

const mostUrgentFirst = (left: WatchRing, right: WatchRing) =>
  (left.expiresAt ?? Infinity) - (right.expiresAt ?? Infinity) ||
  right.inboxCount - left.inboxCount ||
  Number(right.enabled) - Number(left.enabled);

export async function watchRings(
  now = Date.now()
): Promise<{ watching: boolean; rings: WatchRing[] }> {
  const read = await readStore();
  if (read.kind === 'failed') return { watching: true, rings: [] };
  const { checking } = await checkedAccounts();
  const rings = read.store.watches
    .filter(watch => checking.has(watch.viewerId))
    .map(watch => ringOf(watch, now))
    .toSorted(
      (left, right) => mostUrgentFirst(left, right) || left.username.localeCompare(right.username)
    );
  return { watching: read.store.watches.length > 0, rings };
}
