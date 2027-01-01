import type { ReactNode } from 'react';
import type { HistoryEntry } from '../history/contracts';
import { useNow } from '../lib/use-now';
import { Icon, type IconName } from '../ui/icon';

type Receipt = Extract<HistoryEntry, { source: unknown }>;
type Download = Exclude<HistoryEntry, Receipt>;

function relativeHistoryTime(downloadedAt: number, now: number): string {
  const minutes = Math.floor((now - downloadedAt) / 60_000);
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 24 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

function HistoryTime({ at }: { at: number }) {
  const now = useNow();
  const date = new Date(at);
  return (
    <time title={date.toLocaleString()} dateTime={date.toISOString()}>
      {relativeHistoryTime(at, now)}
    </time>
  );
}

function HistoryRow({
  icon,
  filename,
  facts,
  actions,
}: {
  icon: IconName;
  filename: string;
  facts: ReactNode;
  actions: ReactNode;
}) {
  return (
    <article className="history-entry">
      <span className="history-kind">
        <Icon name={icon} />
      </span>
      <div className="history-text">
        <span className="history-filename" title={filename}>
          {filename}
        </span>
        <div className="history-facts">{facts}</div>
      </div>
      {actions}
    </article>
  );
}

function RemoveButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button
      type="button"
      className="icon-button history-remove"
      aria-label={label}
      title="Remove from history"
      onClick={onClick}
    >
      <Icon name="close" />
    </button>
  );
}

function ReceiptRow({ entry, onRemove }: { entry: Receipt; onRemove: () => void }) {
  return (
    <HistoryRow
      icon="status"
      filename={entry.savedFilename}
      facts={
        <>
          <span>WhatsApp</span>
          <span>{entry.mediaKind}</span>
          <span>{entry.outcome}</span>
          <HistoryTime at={entry.timestamp} />
        </>
      }
      actions={<RemoveButton label="Remove WhatsApp receipt from history" onClick={onRemove} />}
    />
  );
}

function DownloadRow({
  entry,
  busy,
  onRedownload,
  onRemove,
}: {
  entry: Download;
  busy: boolean;
  onRedownload: () => void;
  onRemove: () => void;
}) {
  const number = entry.itemIndex + 1;
  const label = busy ? 'Starting…' : 'Re-download';
  return (
    <HistoryRow
      icon={entry.mediaType === 'video' ? 'play' : 'image'}
      filename={entry.filenameHint}
      facts={
        <>
          <span>Item {number}</span>
          <HistoryTime at={entry.downloadedAt} />
          {entry.origin.kind === 'source' ? (
            <a
              href={entry.origin.sourceUrl}
              target="_blank"
              rel="noreferrer"
              aria-label={`Open source for item ${number}`}
              title={entry.origin.sourceUrl}
            >
              Open source
            </a>
          ) : (
            <span>Active Instants feed</span>
          )}
        </>
      }
      actions={
        <>
          <button
            type="button"
            className="icon-button history-redownload"
            aria-label={label}
            title={label}
            disabled={busy}
            onClick={onRedownload}
          >
            {busy ? <span className="btn-spinner" aria-hidden="true" /> : <Icon name="download" />}
          </button>
          <RemoveButton label={`Remove item ${number} from history`} onClick={onRemove} />
        </>
      }
    />
  );
}

export function HistoryView({
  entries,
  busyId,
  onRedownload,
  onRemove,
  onClear,
  children,
}: {
  entries: readonly HistoryEntry[];
  busyId: string | null;
  onRedownload: (id: string) => void;
  onRemove: (entry: HistoryEntry) => void;
  onClear: () => void;
  children: ReactNode;
}) {
  return (
    <section className="history-view" aria-label="Download history">
      <header className="screen-header">
        <h1>History</h1>
        {entries.length > 0 && (
          <button type="button" className="link-button history-clear" onClick={onClear}>
            Clear
          </button>
        )}
      </header>
      {children}
      {entries.length === 0 && (
        <p className="media-empty">
          No downloads recorded yet. Only future accepted downloads are recorded.
        </p>
      )}
      {entries.map(entry =>
        'source' in entry ? (
          <ReceiptRow
            key={`whatsapp-${entry.timestamp}-${entry.savedFilename}`}
            entry={entry}
            onRemove={() => onRemove(entry)}
          />
        ) : (
          <DownloadRow
            key={entry.id}
            entry={entry}
            busy={busyId === entry.id}
            onRedownload={() => onRedownload(entry.id)}
            onRemove={() => onRemove(entry)}
          />
        )
      )}
    </section>
  );
}
