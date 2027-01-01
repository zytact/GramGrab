import { useNow } from '../lib/use-now.ts';
import { isUrgent } from '../ui/ring.tsx';
import { storyRemaining } from '../watch/rings.ts';

function formatStoryExpiry(expiresAt: string, now: number): string | undefined {
  const remaining = Date.parse(expiresAt) - now;
  if (!Number.isFinite(remaining)) return undefined;
  if (remaining <= 0) return 'Expired';
  const minutes = Math.floor(remaining / 60_000);
  if (minutes === 0) return 'Expires in <1m';
  return minutes >= 60 ? `Expires in ${Math.floor(minutes / 60)}h` : `Expires in ${minutes}m`;
}

export function StoryExpiry({ expiresAt }: { expiresAt?: string }) {
  return expiresAt === undefined ? null : <ExpiryLabel key={expiresAt} expiresAt={expiresAt} />;
}

function ExpiryLabel({ expiresAt }: { expiresAt: string }) {
  const now = useNow();
  const label = formatStoryExpiry(expiresAt, now);
  const urgent = isUrgent(storyRemaining(Date.parse(expiresAt), now));
  return label ? (
    <time className={`item-expiry${urgent ? ' urgent' : ''}`} dateTime={expiresAt}>
      {label}
    </time>
  ) : null;
}
