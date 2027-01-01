import { useEffect, useState } from 'react';
import { browser } from '../lib/browser';
import { useNow } from '../lib/use-now';
import { sendMessage } from '../messaging/send';
import { Ring } from '../ui/ring';
import { storyRemaining, watchRings, type WatchRing } from '../watch/rings';

const SHOWN = 4;

interface ShownRings {
  readonly watching: boolean;
  readonly rings: readonly WatchRing[];
  readonly avatars: Readonly<Record<string, string>>;
}

export function useWatchRings(): ShownRings | undefined {
  const [shown, setShown] = useState<ShownRings>();
  useEffect(() => {
    let current = true;
    void (async () => {
      const { watching, rings: all } = await watchRings();
      const rings = all.slice(0, SHOWN);
      if (!current) return;
      setShown({ watching, rings, avatars: {} });
      const [first] = rings;
      if (!first) return;
      const { watches } = await sendMessage({ type: 'WATCH_AVATARS', viewerId: first.viewerId });
      if (current) setShown({ watching, rings, avatars: watches });
    })().catch(() => undefined);
    return () => {
      current = false;
    };
  }, []);
  return shown;
}

function timeLeft(expiresAt: number, now: number): string {
  const minutes = Math.max(1, Math.floor((expiresAt - now) / 60_000));
  return minutes < 60 ? `${minutes}m left` : `${Math.floor(minutes / 60)}h left`;
}

function ringNote({ enabled, expiresAt, inboxCount }: WatchRing, now: number): string {
  if (expiresAt !== undefined && expiresAt > now) return timeLeft(expiresAt, now);
  if (!enabled) return 'Paused';
  return inboxCount > 0 ? 'In your inbox' : 'Nothing new';
}

export function WatchRings({ rings, avatars }: Omit<ShownRings, 'watching'>) {
  const now = useNow();
  return (
    <div className="watch-rings">
      {rings.map(ring => {
        const { watchId, username, enabled, inboxCount, expiresAt } = ring;
        const avatar = avatars[watchId];
        return (
          <button
            key={watchId}
            type="button"
            className="watch-ring"
            onClick={() =>
              void browser.tabs.create({
                url: browser.runtime.getURL(`options.html#watch=${watchId}`),
              })
            }
          >
            <Ring
              remaining={expiresAt === undefined ? 0 : storyRemaining(expiresAt, now)}
              muted={!enabled}
            >
              {avatar ? (
                <img src={avatar} alt="" />
              ) : (
                <span className="ring-initial" aria-hidden="true">
                  {username.charAt(0).toUpperCase()}
                </span>
              )}
              {inboxCount > 0 && (
                <em aria-label={`${inboxCount} in the inbox`}>{Math.min(inboxCount, 99)}</em>
              )}
            </Ring>
            <strong title={`@${username}`}>{username}</strong>
            <small>{ringNote(ring, now)}</small>
          </button>
        );
      })}
    </div>
  );
}
