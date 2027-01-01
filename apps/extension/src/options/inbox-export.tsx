import { createContext, useCallback, useContext, useEffect, useId, useRef, useState } from 'react';
import {
  InstagramLogin,
  WatchInboxExport,
  WatchInboxRemove,
  WatchInboxRetry,
  type DiscoverySummary,
  type InboxExportOutcome,
  type WatchCommand,
  type FailureCode,
  type ExportRecovery,
} from '@gramgrab/protocol';
import { useLatest } from '../lib/use-latest.ts';
import { sendMessage } from '../messaging/send.ts';
import type { WatchCommandResponse } from '../messaging/contracts.ts';
import { FAILURE_PRESENTATION } from '../errors/presentation.ts';
import { InboxMediaPreview, useInboxMedia } from './inbox-media.tsx';
import { useInboxThumbnails } from './inbox-thumbnails.tsx';

/** `items` grouped by the login that owns each, skipping logins that own none. */
const byLogin = <T,>(items: readonly T[], loginOf: (item: T) => InstagramLogin) =>
  InstagramLogin.literals.flatMap(login => {
    const group = items.filter(item => loginOf(item) === login);
    return group.length > 0 ? [[login, group] as const] : [];
  });

/** One command per login that owns some of `items`, so each runs as its owner. */
const perLogin = <T,>(
  items: readonly T[],
  loginOf: (item: T) => InstagramLogin,
  make: (group: readonly T[]) => WatchCommand
) => byLogin(items, loginOf).map(([login, group]) => [login, make(group)] as const);

function canRecover(code: FailureCode) {
  const policy = FAILURE_PRESENTATION[code];
  return (
    policy.retry !== 'never' ||
    policy.actions.includes('download-original') ||
    policy.actions.includes('try-reencode')
  );
}
function applicable(outcome: InboxExportOutcome, recovery?: ExportRecovery) {
  if (recovery && outcome.skipped?.length) return true;
  return outcome.failures.some(failure => {
    const policy = FAILURE_PRESENTATION[failure.code];
    return recovery === 'original'
      ? policy.actions.includes('download-original')
      : recovery === 'reencode'
        ? policy.actions.includes('try-reencode')
        : policy.retry !== 'never';
  });
}

/** What one inbox action's per-login commands did together. */
function combined(responses: readonly WatchCommandResponse[]) {
  const results = responses.flatMap(response => (response.result ? [response.result] : []));
  const exports = results.flatMap(result =>
    result._tag === 'WatchInboxExportResult' ? [result] : []
  );
  const removals = results.flatMap(result =>
    result._tag === 'WatchInboxRemoveResult' ? [result] : []
  );
  return {
    failed: responses
      .flatMap(({ failure }) => (failure?._tag === 'CommandFailure' ? [failure.failure.code] : []))
      .at(-1),
    exported: exports.length > 0 ? exports.flatMap(result => result.outcomes) : undefined,
    removed:
      removals.length > 0
        ? new Set(
            removals.flatMap(result => [...result.removedEntryIds, ...result.unknownEntryIds])
          )
        : undefined,
    /** Entries these commands removed themselves, which Undo may put back. */
    tombstoned: new Set(removals.flatMap(result => result.removedEntryIds)),
  };
}

/** A row's own command: running, or refused before any download started. */
export type RowState =
  | { readonly _tag: 'saving' }
  | { readonly _tag: 'failed'; readonly code: FailureCode };

/** How long Undo stays offered after a removal. */
export const UNDO_MS = 5_000;

const withoutIds = <V,>(map: ReadonlyMap<string, V>, ids: ReadonlySet<string>) =>
  new Map([...map].filter(([id]) => !ids.has(id)));

const available = (selection: ReadonlyMap<string, DiscoverySummary>) =>
  [...selection.values()].filter(entry => entry.unavailable === undefined);

/** Files an entry would download: its children still available, or one. */
const fileCount = (entry: DiscoverySummary) =>
  entry.unavailable ? 0 : (entry.childCount ?? 1) - (entry.missingChildren ?? 0);

async function restoreGroup(
  group: readonly DiscoverySummary[],
  login: InstagramLogin
): Promise<FailureCode | undefined> {
  try {
    const { failure } = await sendMessage({
      type: 'WATCH_INBOX_RESTORE',
      entryIds: group.map(entry => entry.entryId),
      login,
    });
    if (!failure) return undefined;
    return failure._tag === 'CommandFailure' ? failure.failure.code : 'DOWNLOAD_UNEXPECTED_FAILURE';
  } catch {
    return 'DOWNLOAD_UNEXPECTED_FAILURE';
  }
}

async function restoreEntries(
  entries: readonly DiscoverySummary[],
  loginOf: (watchId: string) => InstagramLogin
) {
  const returned = new Set<string>();
  let code: FailureCode | undefined;
  for (const [login, group] of byLogin(entries, entry => loginOf(entry.watchId))) {
    const failed = await restoreGroup(group, login);
    if (failed) code = failed;
    else for (const entry of group) returned.add(entry.entryId);
  }
  return { returned, code };
}

function useRestoredFocus() {
  const [restored, setRestored] = useState<string>();
  const turn = useRef(0);
  const clearRestored = useCallback(() => {
    turn.current++;
    setRestored(undefined);
  }, []);
  const trackRestored = () => {
    const started = turn.current;
    return (entryId: string | undefined) => {
      if (started === turn.current) setRestored(entryId);
    };
  };
  return { restored, clearRestored, trackRestored };
}

interface RemovedEntry {
  readonly entry: DiscoverySummary;
  readonly ticked: boolean;
}

const tickedOnly = (items: readonly RemovedEntry[]) =>
  items.filter(item => item.ticked).map(({ entry }) => [entry.entryId, entry] as const);

function useUndoWindow() {
  const removed = useRef<ReadonlyMap<string, RemovedEntry>>(new Map());
  const withdrawn = useRef<ReadonlySet<string>>(new Set());
  const [size, setSize] = useState(0);
  const [offers, setOffers] = useState(0);
  const clears = useRef(0);
  const update = (next: ReadonlyMap<string, RemovedEntry>) => {
    removed.current = next;
    setSize(next.size);
  };
  return {
    size,
    offers,
    close: () => update(new Map()),
    offer: (added: readonly RemovedEntry[]) => {
      setOffers(current => current + 1);
      const ids = new Set(added.map(({ entry }) => entry.entryId));
      withdrawn.current = new Set([...withdrawn.current].filter(id => !ids.has(id)));
      update(
        new Map([...removed.current, ...added.map(item => [item.entry.entryId, item] as const)])
      );
    },
    withdraw: (ids: ReadonlySet<string>) => {
      withdrawn.current = new Set([...withdrawn.current, ...ids]);
      update(withoutIds(removed.current, ids));
    },
    untick: () => {
      clears.current++;
      update(new Map([...removed.current].map(([id, item]) => [id, { ...item, ticked: false }])));
    },
    trackTicks: () => {
      const started = clears.current;
      return () => started === clears.current;
    },
    take: () => {
      const taken = [...removed.current.values()];
      update(new Map());
      return taken;
    },
    isWithdrawn: (id: string) => withdrawn.current.has(id),
  };
}

/**
 * Inbox selection and its commands, each run as the login `loginOf` names for an entry's Watch.
 * The selection spans Watches and views until it is cleared, downloaded or removed.
 */
function useInboxExport(
  onChanged: () => Promise<void>,
  loginOf: (watchId: string | undefined) => InstagramLogin,
  isWatched: (watchId: string) => boolean
) {
  const [picked, setPicked] = useState<ReadonlyMap<string, DiscoverySummary>>(new Map());
  /** A deleted Watch's entries leave the selection with it. */
  const selected = new Map([...picked].filter(([, entry]) => isWatched(entry.watchId)));
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, InboxExportOutcome>>(new Map());
  const [rows, setRows] = useState<ReadonlyMap<string, RowState>>(new Map());
  /** Entries removed or being removed, hidden until Undo brings them back. */
  const [removing, setRemoving] = useState<ReadonlySet<string>>(new Set());
  const pending = useUndoWindow();
  const { restored, clearRestored, trackRestored } = useRestoredFocus();
  /** Settles once every removal sent so far has, so Undo never overtakes one. */
  const removals = useRef<Promise<unknown>>(Promise.resolve());
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const thumbnails = useInboxThumbnails(loginOf);
  const media = useInboxMedia(loginOf, () => {
    setPicked(new Map());
    setOutcomes(new Map());
    setEditing(false);
    void onChanged().catch(() => {});
  });
  const [failure, setFailure] = useState<string>();
  const [cropConsent, setCropConsent] = useState(false);
  const entries = available(selected);
  /** Records fresh outcomes, which clear an earlier row failure but keep a running row download. */
  const mergeOutcomes = (exported: readonly InboxExportOutcome[]) => {
    const ids = new Set(exported.map(outcome => outcome.entryId));
    setOutcomes(
      current =>
        new Map([...current, ...exported.map(outcome => [outcome.entryId, outcome] as const)])
    );
    setRows(
      current => new Map([...current].filter(([id, row]) => row._tag === 'saving' || !ids.has(id)))
    );
  };
  const setRowsOf = (ids: ReadonlySet<string>, state: RowState | undefined) =>
    setRows(current => {
      const next = withoutIds(current, ids);
      if (state) for (const id of ids) next.set(id, state);
      return next;
    });

  /** Runs `commands` in order and reports the entries they removed. */
  const execute = async (commands: readonly (readonly [InstagramLogin, WatchCommand])[]) => {
    setBusy(true);
    setFailure(undefined);
    try {
      const responses = [];
      for (const [login, command] of commands)
        responses.push(await sendMessage({ type: 'WATCH_COMMAND', command, login }));
      const { failed, exported, removed, tombstoned } = combined(responses);
      if (failed) setFailure(FAILURE_PRESENTATION[failed].title);
      if (exported) {
        mergeOutcomes(exported);
        setPicked(new Map());
        setEditing(false);
        media.clearPreview();
      }
      if (removed) {
        setPicked(current => withoutIds(current, removed));
        setOutcomes(current => withoutIds(current, removed));
      }
      return { removed, tombstoned };
    } catch {
      setFailure(FAILURE_PRESENTATION.DOWNLOAD_UNEXPECTED_FAILURE.title);
    } finally {
      await onChanged().catch(() => {});
      setBusy(false);
    }
  };
  /** Downloads the edited selection, first asking before a cropped video re-encodes. */
  const download = (approved = false) => {
    const items = media.selections;
    if (!media.canDownload) return;
    setCropConsent(!approved && media.cropsVideo);
    if (!approved && media.cropsVideo) return;
    void execute(
      perLogin(
        items,
        item => loginOf(item.watchId),
        group =>
          WatchInboxExport.make({
            entryIds: [...new Set(group.map(item => item.entryId))],
            items: group.map(({ watchId: _, ...item }) => item),
          })
      )
    );
  };
  /** Runs one login's command on its entries' rows, leaving the inspector alone. */
  const runOnRows = async (
    group: readonly DiscoverySummary[],
    login: InstagramLogin,
    command: WatchCommand
  ) => {
    const ids = new Set(group.map(entry => entry.entryId));
    setRowsOf(ids, { _tag: 'saving' });
    try {
      const response = await sendMessage({ type: 'WATCH_COMMAND', command, login });
      const { failed, exported } = combined([response]);
      setRowsOf(ids, failed ? { _tag: 'failed', code: failed } : undefined);
      if (exported) mergeOutcomes(exported);
    } catch {
      setRowsOf(ids, { _tag: 'failed', code: 'DOWNLOAD_UNEXPECTED_FAILURE' });
    } finally {
      void onChanged().catch(() => {});
    }
  };
  /** Downloads entries as Original with default modifiers, showing progress on their rows. */
  const downloadOriginal = (targets: readonly DiscoverySummary[]) => {
    const idle = targets.filter(entry => rows.get(entry.entryId)?._tag !== 'saving');
    for (const [login, group] of byLogin(idle, entry => loginOf(entry.watchId)))
      void runOnRows(
        group,
        login,
        WatchInboxExport.make({ entryIds: group.map(entry => entry.entryId) })
      );
  };
  /** Sets the selection; an open editor previews the new one. */
  const select = (next: ReadonlyMap<string, DiscoverySummary>) => {
    setPicked(next);
    const previewable = available(next);
    if (previewable.length === 0) {
      media.clear();
      setEditing(false);
    } else if (editing) void media.sync(previewable);
    else media.keepOnly(new Set(previewable.map(entry => entry.entryId)));
  };
  /** Puts the entries of the pending Undo back, once every removal sent so far has settled. */
  const undoRemove = async () => {
    const taken = pending.take();
    if (taken.length === 0) return;
    const focusRestored = trackRestored();
    const keepsTicks = pending.trackTicks();
    await removals.current;
    const back = taken.filter(({ entry }) => !pending.isWithdrawn(entry.entryId));
    const entries = back.map(({ entry }) => entry);
    const { returned, code } = await restoreEntries(entries, loginOf);
    const restoredItems = back.filter(({ entry }) => returned.has(entry.entryId));
    if (code) setFailure(FAILURE_PRESENTATION[code].title);
    await onChanged().catch(() => {});
    const ids = new Set(entries.map(entry => entry.entryId));
    setRemoving(current => new Set([...current].filter(id => !ids.has(id))));
    if (keepsTicks()) setPicked(current => new Map([...current, ...tickedOnly(restoredItems)]));
    focusRestored(restoredItems[0]?.entry.entryId);
  };
  return {
    selected,
    outcomes,
    busy: busy || media.loading,
    media,
    failure,
    cropConsent,
    setCropConsent,
    entries,
    rows,
    removing,
    /** How many removals Undo would bring back. */
    undoable: pending.size,
    undoOffers: pending.offers,
    editing,
    edited: entries.some(entry => media.editedEntries.has(entry.entryId)),
    thumbnails,
    download,
    downloadEntry: (entry: DiscoverySummary) => downloadOriginal([entry]),
    /** Downloads every selected entry as Original and clears the selection. */
    downloadSelected: () => {
      downloadOriginal(entries);
      select(new Map());
    },
    /** Retries one entry's failed plan, optionally through a recovery. */
    retryEntry: (entry: DiscoverySummary, planId: string, recovery?: ExportRecovery) =>
      void runOnRows(
        [entry],
        loginOf(entry.watchId),
        WatchInboxRetry.make({
          plans: [{ entryId: entry.entryId, planId }],
          ...(recovery ? { recovery } : {}),
        })
      ),
    /** Removes entries at once and offers Undo for `UNDO_MS`, which joins earlier removals. */
    remove: (targets: readonly DiscoverySummary[]) => {
      const ids = new Set(targets.map(entry => entry.entryId));
      select(withoutIds(selected, ids));
      setRemoving(current => new Set([...current, ...ids]));
      pending.offer(targets.map(entry => ({ entry, ticked: selected.has(entry.entryId) })));
      const removal = execute(
        perLogin(
          targets,
          entry => loginOf(entry.watchId),
          group => WatchInboxRemove.make({ entryIds: group.map(entry => entry.entryId) })
        )
      ).then(outcome => {
        const failed = new Set([...ids].filter(id => !outcome?.removed?.has(id)));
        const kept = new Set([...ids].filter(id => !outcome?.tombstoned.has(id)));
        pending.withdraw(kept);
        setRemoving(current => new Set([...current].filter(id => !failed.has(id))));
      });
      removals.current = Promise.all([removals.current, removal]);
    },
    undoRemove: () => void undoRemove(),
    expireUndo: pending.close,
    restored,
    clearRestored,
    selectAll: (targets: readonly DiscoverySummary[]) =>
      select(new Map([...selected, ...targets.map(entry => [entry.entryId, entry] as const)])),
    /** Opens the editor, which loads the selection's previews. */
    edit: () => {
      setEditing(true);
      void media.sync(entries);
    },
    closeEditor: () => {
      media.suspend();
      setCropConsent(false);
      setEditing(false);
    },
    clear: () => {
      media.clear();
      setCropConsent(false);
      setEditing(false);
      setPicked(new Map());
      setFailure(undefined);
      pending.untick();
      clearRestored();
    },
    toggle: (entry: DiscoverySummary) => {
      const next = new Map(selected);
      if (!next.delete(entry.entryId)) next.set(entry.entryId, entry);
      select(next);
    },
  };
}

export function useInboxConsole(loginKey: string, ...options: Parameters<typeof useInboxExport>) {
  const exporter = useInboxExport(...options);
  const forgetEdits = useLatest(() => {
    exporter.media.clear();
    exporter.closeEditor();
  });
  useEffect(() => forgetEdits.current(), [loginKey, forgetEdits]);
  const [entry, peek] = useState<DiscoverySummary>();
  const [hidden, setHidden] = useState(0);
  const peeked = entry && !exporter.removing.has(entry.entryId) ? entry : undefined;
  return { ...exporter, peeked, peek, hidden, setHidden };
}

type ExportState = ReturnType<typeof useInboxConsole>;

export function useRowActions(exporter: ExportState) {
  const latest = useLatest(exporter);
  const [actions] = useState(() => ({
    toggle: (entry: DiscoverySummary) => latest.current.toggle(entry),
    peek: (entry: DiscoverySummary) => latest.current.peek(entry),
    download: (entry: DiscoverySummary) => latest.current.downloadEntry(entry),
    remove: (entry: DiscoverySummary) => latest.current.remove([entry]),
    retry: (entry: DiscoverySummary, planId: string, recovery?: ExportRecovery) =>
      latest.current.retryEntry(entry, planId, recovery),
  }));
  return actions;
}
export type RowActions = ReturnType<typeof useRowActions>;
export const InboxExportContext = createContext<ExportState | undefined>(undefined);

export function useInboxSelection() {
  const value = useContext(InboxExportContext);
  if (!value) throw new Error('Inbox selection requires the Watches console.');
  return value;
}

function ReencodeConsent({
  reason,
  decline,
  approve,
  onDecline,
  onApprove,
}: {
  reason: string;
  decline: string;
  approve: string;
  onDecline: () => void;
  onApprove: () => void;
}) {
  const title = useId();
  return (
    <section role="alertdialog" aria-modal="true" aria-labelledby={title} className="opt-card">
      <h3 id={title}>Some videos require re-encoding</h3>
      <p>{reason} Re-encoding may change video quality.</p>
      <button className="opt-btn opt-ghost" onClick={onDecline}>
        {decline}
      </button>
      <button className="opt-btn opt-primary" onClick={onApprove}>
        {approve}
      </button>
    </section>
  );
}

/** Retry, Download Original instead and re-encoding for one entry's failed plan. */
export function RowRecovery({
  entry,
  outcome,
  disabled,
  onRetry,
}: {
  entry: DiscoverySummary;
  outcome: InboxExportOutcome;
  disabled: boolean;
  onRetry: RowActions['retry'];
}) {
  const [consent, setConsent] = useState(false);
  const { planId } = outcome;
  if (
    !planId ||
    !(outcome.failures.some(failure => canRecover(failure.code)) || outcome.skipped?.length)
  )
    return null;
  const retry = (recovery?: ExportRecovery) => {
    setConsent(false);
    onRetry(entry, planId, recovery);
  };
  return (
    <span className="opt-row">
      {applicable(outcome) && (
        <button className="opt-btn" disabled={disabled} onClick={() => retry()}>
          Retry
        </button>
      )}
      {applicable(outcome, 'original') && (
        <button className="opt-btn opt-ghost" disabled={disabled} onClick={() => retry('original')}>
          Download Original instead
        </button>
      )}
      {applicable(outcome, 'reencode') && (
        <button className="opt-btn" disabled={disabled} onClick={() => setConsent(true)}>
          Review re-encoding
        </button>
      )}
      {consent && (
        <ReencodeConsent
          reason="Lossless packet copying is unavailable."
          decline="Skip affected videos"
          approve="Re-encode affected videos"
          onDecline={() => setConsent(false)}
          onApprove={() => retry('reencode')}
        />
      )}
    </span>
  );
}

export function InboxExportControls({ value }: { value: ExportState }) {
  return (
    <div className="opt-col">
      <div className="opt-row">
        <h2 className="opt-h2 opt-grow">Edit before download</h2>
        <button
          className="opt-btn opt-ghost"
          disabled={value.busy && !value.media.loading}
          onClick={value.closeEditor}
        >
          Close
        </button>
      </div>
      <p className="opt-note">Downloads the exact recorded media. Entries stay in the inbox.</p>
      <InboxMediaPreview value={value.media} disabled={value.busy} />
      {value.entries.some(entry => entry.mediaType === 'avatar') && (
        <p className="opt-note">Avatar changes offer Original only, with rotate and crop.</p>
      )}
      <button
        className="btn"
        disabled={value.busy || !value.media.canDownload}
        onClick={() => value.download()}
      >
        {value.busy && !value.media.loading
          ? 'Starting downloads…'
          : `Download selected (${value.media.selections.length})`}
      </button>
      {value.cropConsent && value.media.cropsVideo && (
        <ReencodeConsent
          reason="Cropping a video re-encodes it."
          decline="Cancel"
          approve="Re-encode cropped videos"
          onDecline={() => value.setCropConsent(false)}
          onApprove={() => value.download(true)}
        />
      )}
      {value.failure && <p className="opt-meta opt-error">{value.failure}</p>}
    </div>
  );
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

const isTextField = (target: EventTarget | null) =>
  target instanceof Element && target.closest('input:not([type=checkbox]), textarea') !== null;

function UndoToast({
  count,
  offers,
  onUndo,
  onExpire,
}: {
  count: number;
  offers: number;
  onUndo: () => void;
  onExpire: () => void;
}) {
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const undo = useLatest(onUndo);
  const expire = useLatest(onExpire);
  const held = hovered || focused;
  useEffect(() => {
    if (held) return;
    const timer = setTimeout(() => expire.current(), UNDO_MS);
    return () => clearTimeout(timer);
  }, [held, offers, expire]);
  useEffect(() => {
    const listener = (event: KeyboardEvent) => {
      const shortcut = (event.ctrlKey || event.metaKey) && !event.shiftKey && event.key === 'z';
      if (!shortcut || isTextField(event.target)) return;
      event.preventDefault();
      undo.current();
    };
    window.addEventListener('keydown', listener);
    return () => window.removeEventListener('keydown', listener);
  }, [undo]);
  return (
    <div
      className="opt-toast"
      role="status"
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={() => setFocused(false)}
    >
      Removed {plural(count, 'entry', 'entries')}.
      <button
        className="opt-btn"
        title="Undo (Ctrl+Z)"
        aria-keyshortcuts="Control+Z Meta+Z"
        onClick={onUndo}
      >
        Undo
      </button>
    </div>
  );
}

/** The selection's actions pinned under the feed, with Undo for a pending removal. */
export function InboxActionBar() {
  const value = useInboxSelection();
  const chosen = [...value.selected.values()];
  const files = chosen.reduce((total, entry) => total + fileCount(entry), 0);
  const watches = new Set(chosen.map(entry => entry.watchId)).size;
  return (
    <>
      {value.failure && !value.editing && (
        <p className="opt-meta opt-error" role="alert">
          {value.failure}
        </p>
      )}
      <div className="opt-action-dock">
        {value.undoable > 0 && (
          <UndoToast
            count={value.undoable}
            offers={value.undoOffers}
            onUndo={value.undoRemove}
            onExpire={value.expireUndo}
          />
        )}
        {chosen.length > 0 && (
          <div className="opt-selection-bar" role="toolbar" aria-label="Selected inbox entries">
            <span className="opt-grow">
              {chosen.length} selected · {plural(files, 'file', 'files')}
              {watches > 1 && ` across ${watches} Watches`}
              {value.hidden > 0 && ` · ${value.hidden} hidden by filters`}
            </span>
            <button className="opt-btn opt-ghost" disabled={value.busy} onClick={value.clear}>
              Clear
            </button>
            <button
              className="opt-btn opt-danger"
              disabled={value.busy}
              onClick={() => value.remove(chosen)}
            >
              Remove
            </button>
            {!value.editing && (
              <>
                <button
                  className="opt-btn opt-ghost"
                  disabled={value.busy || value.entries.length === 0}
                  onClick={value.edit}
                >
                  {value.edited ? 'Continue editing' : 'Edit before download'}
                </button>
                <button
                  className="opt-btn opt-primary"
                  disabled={value.busy || files === 0}
                  onClick={value.downloadSelected}
                >
                  Download {value.edited ? plural(files, 'original', 'originals') : files}
                </button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  );
}
