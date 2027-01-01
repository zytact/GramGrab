import { useEffect, useState } from 'react';
import type { DiscoverySummary } from '@gramgrab/protocol';
import { useNow } from '../lib/use-now.ts';
import { StoryExpiry } from '../popup/story-expiry.tsx';
import { KIND_LABEL, relativeTime } from './copy.ts';
import type { InboxThumbnails } from './inbox-thumbnails.tsx';

function PeekImage({
  entry,
  thumbnails,
}: {
  entry: DiscoverySummary;
  thumbnails: InboxThumbnails;
}) {
  const [src, setSrc] = useState<string>();
  useEffect(() => thumbnails.view(entry, setSrc), [entry, thumbnails]);
  return src ? <img src={src} alt="" onError={() => setSrc(undefined)} /> : null;
}

export function InboxPeek({
  entry,
  thumbnails,
}: {
  entry: DiscoverySummary;
  thumbnails: InboxThumbnails;
}) {
  const now = useNow();
  return (
    <section className="inbox-peek" aria-label={`Preview of @${entry.username}`}>
      <div className="peek-media">
        <PeekImage key={entry.entryId} entry={entry} thumbnails={thumbnails} />
      </div>
      <strong>@{entry.username}</strong>
      <p className="opt-meta">
        {KIND_LABEL[entry.kind]}, found {relativeTime(entry.discoveredAt, now)}
      </p>
      <StoryExpiry expiresAt={entry.expiresAt} />
      <a className="opt-entry-link" href={entry.instagramUrl} target="_blank" rel="noreferrer">
        Open in Instagram
      </a>
    </section>
  );
}
