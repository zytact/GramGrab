import { memo, useEffect, useId, useState, type ReactNode } from 'react';
import {
  AccountIdSelector,
  InstagramLogin,
  WatchCheck,
  WatchInboxList,
  WatchShow,
  type ActionOutcome,
  type DeferredReason,
  type DiscoverySummary,
  type InboxExportOutcome,
  type KindCheckOutcome,
  type KindHealth,
  type ManualCheck,
  type WatchCommand,
  type WatchSummary,
  type WatchViewer,
} from '@gramgrab/protocol';
import { useNow } from '../lib/use-now.ts';
import { sendMessage } from '../messaging/send.ts';
import type {
  WatchAvatarsResponse,
  WatchCommandResponse,
  WatchFailure,
  WatchRead,
} from '../messaging/contracts.ts';
import { failureMessage, FAILURE_PRESENTATION } from '../errors/presentation.ts';
import { StoryExpiry } from '../popup/story-expiry.tsx';
import { KIND_LABEL, WATCH_AVATAR_NOTE } from './copy.ts';
import { relativeTime } from '../lib/relative-time.ts';
import {
  RowRecovery,
  useInboxSelection,
  useRowActions,
  type RowActions,
  type RowState,
} from './inbox-export.tsx';
import { ShowMoreRows, useLoadedRows } from './inbox-rows.tsx';
import { InboxThumbnail, type InboxThumbnails } from './inbox-thumbnails.tsx';
import { Avatar } from './avatar.tsx';
import { Icon } from '../ui/icon.tsx';
import { DiagnosticsPreview } from './diagnostics-preview.tsx';
import { OWNER_LABEL, OwnerTag, type LoginList } from './owners.tsx';

const DAY_MS = 24 * 60 * 60_000;

export const runCommand = (
  command: WatchCommand,
  login: InstagramLogin
): Promise<WatchCommandResponse> => sendMessage({ type: 'WATCH_COMMAND', command, login });

export const runRead = (
  command: WatchRead,
  viewer: WatchViewer,
  login: InstagramLogin
): Promise<WatchCommandResponse> => sendMessage({ type: 'WATCH_READ', command, viewer, login });

export function healthText(health: KindHealth, enabled: boolean): string {
  switch (health._tag) {
    case 'KindOff':
      return health.baselineKept
        ? 'Off. Its baseline is kept, so turning it back on catches up on the last 30 days.'
        : 'Off.';
    case 'KindBaselinePending':
      return enabled
        ? 'First check pending. It records what is already there and acts on nothing.'
        : 'Paused before its first check.';
    case 'KindChecked':
      if (!enabled) return 'Paused';
      return health.catchingUp
        ? `Catching up. Older pages continue later this round. Last full check ${relativeTime(health.lastSuccessAt)}.`
        : `Checked ${relativeTime(health.lastSuccessAt)}`;
    case 'KindProblem': {
      const last = health.lastSuccessAt
        ? `Last success ${relativeTime(health.lastSuccessAt)}.`
        : undefined;
      return failureMessage(health.code, last);
    }
  }
}

const HEALTH_CLASS: Record<KindHealth['_tag'], string> = {
  KindOff: 'opt-health-off',
  KindBaselinePending: 'opt-health-baseline',
  KindChecked: '',
  KindProblem: 'opt-health-problem',
};

function KindHealthList({ watch }: { watch: WatchSummary }) {
  return (
    <div className="opt-health">
      {watch.kinds.map(health => (
        <div key={health.kind} className={`opt-health-row ${HEALTH_CLASS[health._tag]}`}>
          <strong>{KIND_LABEL[health.kind]}</strong>
          <span>{healthText(health, watch.enabled)}</span>
          {health._tag === 'KindProblem' &&
            FAILURE_PRESENTATION[health.code].actions.includes('copy-diagnostics') && (
              <DiagnosticsPreview
                key={`${health.code}:${health.reason}`}
                failure={{
                  code: health.code,
                  phase: 'resolving',
                  scope: 'batch',
                  mediaKind: health.kind,
                  ...(health.reason ? { reason: health.reason } : {}),
                }}
              />
            )}
        </div>
      ))}
    </div>
  );
}

const MEDIA_LABEL: Record<DiscoverySummary['mediaType'], string> = {
  image: 'Photo',
  video: 'Video',
  sidecar: 'Carousel',
  avatar: 'New picture',
};

const OUTCOME_LABEL = { notify: 'Notified', download: 'Downloaded', collect: 'Collected' } as const;
const STATE_LABEL: Record<ActionOutcome['state'], string> = {
  waiting: 'waiting',
  done: 'done',
  failed: 'failed',
  unconfirmed: 'unconfirmed',
};

/** Only failed or unconfirmed outcomes earn a chip; a done action says nothing more. */
const needsAttention = (outcome: ActionOutcome | undefined) =>
  outcome?.state === 'failed' || outcome?.state === 'unconfirmed';

function OutcomeChips({ entry }: { entry: DiscoverySummary }) {
  const children = entry.downloadChildren ?? [];
  return (
    <span className="opt-chips">
      {(['notify', 'download', 'collect'] as const).flatMap(action => {
        const outcome = entry[action];
        return outcome && needsAttention(outcome)
          ? [
              <span key={action} className={`opt-chip opt-${outcome.state}`}>
                {OUTCOME_LABEL[action]}: {STATE_LABEL[outcome.state]}
              </span>,
            ]
          : [];
      })}
      {children.length > 1 &&
        children.flatMap((outcome, child) =>
          needsAttention(outcome)
            ? [
                <span key={`download-${child}`} className={`opt-chip opt-${outcome.state}`}>
                  Download item {child + 1}: {STATE_LABEL[outcome.state]}
                  {outcome.code && ` (${FAILURE_PRESENTATION[outcome.code].title})`}
                </span>,
              ]
            : []
        )}
    </span>
  );
}

function EntryMeta({ entry }: { entry: DiscoverySummary }) {
  const now = useNow();
  const days = entry.inboxUntil ? Math.ceil((entry.inboxUntil - now) / DAY_MS) : undefined;
  return (
    <span className="opt-meta">
      {KIND_LABEL[entry.kind]} · found {relativeTime(entry.discoveredAt, now)}
      {days !== undefined && ` · leaves the inbox in ${days} ${days === 1 ? 'day' : 'days'}`}
      {entry.unavailable && (
        <span className="opt-error"> · {FAILURE_PRESENTATION[entry.unavailable].title}</span>
      )}
      {entry.missingChildren ? (
        <span className="opt-error">
          {' '}
          · {entry.missingChildren} of {entry.childCount} no longer available
        </span>
      ) : null}
    </span>
  );
}

/** What the last download of one entry did. */
function ExportResult({
  entry,
  outcome,
}: {
  entry: DiscoverySummary;
  outcome: InboxExportOutcome;
}) {
  const accepted = outcome.accepted === 1 ? '1 download' : `${outcome.accepted} downloads`;
  return (
    <span className="opt-meta">
      {outcome.accepted > 0 && `${accepted} started. `}
      {outcome.failures.map(({ child, code }) => (
        <span key={`${child}-${code}`} className="opt-error">
          {child !== undefined && `Item ${child + 1}: `}
          {FAILURE_PRESENTATION[code].title}.{' '}
          {code === 'WATCH_MEDIA_UNAVAILABLE' && (
            <a
              href={`https://www.instagram.com/${entry.username}/`}
              target="_blank"
              rel="noreferrer"
            >
              Open in Instagram
            </a>
          )}{' '}
        </span>
      ))}
      {outcome.skipped?.map(({ child }) => (
        <span key={child ?? 'item'} className="opt-error">
          {child !== undefined && `Item ${child + 1}: `}Re-encoding needs your approval.{' '}
        </span>
      ))}
      {outcome.warning && 'It could not be added to History.'}
    </span>
  );
}

/** An inbox row's running download, then its result and recovery. */
function InboxRowStatus({
  entry,
  row,
  outcome,
  disabled,
  onRetry,
}: {
  entry: DiscoverySummary;
  row: RowState | undefined;
  outcome: InboxExportOutcome | undefined;
  disabled: boolean;
  onRetry: RowActions['retry'];
}) {
  if (row?._tag === 'saving') return <span className="opt-meta">Saving…</span>;
  return (
    <>
      {outcome && <ExportResult entry={entry} outcome={outcome} />}
      {row && <span className="opt-meta opt-error">{FAILURE_PRESENTATION[row.code].title}</span>}
      {outcome && (
        <RowRecovery entry={entry} outcome={outcome} disabled={disabled} onRetry={onRetry} />
      )}
    </>
  );
}

type Avatars = WatchAvatarsResponse['watches'];

interface EntryAccount {
  readonly showAccount: boolean;
  readonly avatar: string | undefined;
}

/** The entry's media link, after its account and Avatar when `showAccount` is set. */
function EntryHeading({ entry, showAccount, avatar }: { entry: DiscoverySummary } & EntryAccount) {
  const link = (
    <a className="opt-entry-link" href={entry.instagramUrl} target="_blank" rel="noreferrer">
      {MEDIA_LABEL[entry.mediaType]}
      {entry.childCount ? ` of ${entry.childCount}` : ''}
    </a>
  );
  if (!showAccount) return <div>{link}</div>;
  return (
    <div className="opt-row opt-entry-head">
      <Avatar
        src={avatar}
        username={entry.username}
        size="sm"
        placeholderHint={WATCH_AVATAR_NOTE}
      />
      <span>
        <OwnerTag watchId={entry.watchId} />@{entry.username} · {link}
      </span>
    </div>
  );
}

/** What every discovery row shows about its entry. */
function EntrySummary({
  entry,
  labelId,
  ...account
}: { entry: DiscoverySummary; labelId?: string } & EntryAccount) {
  return (
    <>
      <div id={labelId} className="opt-entry-label">
        <EntryHeading entry={entry} {...account} />
        <EntryMeta entry={entry} />
      </div>
      <StoryExpiry expiresAt={entry.expiresAt} />
      <OutcomeChips entry={entry} />
    </>
  );
}

const isRowControl = (target: EventTarget) =>
  target instanceof Element && target.closest('button:not(.opt-peek), a, input') !== null;

function focusNeighbour(control: HTMLElement) {
  const row = control.closest('li');
  const neighbour = row?.nextElementSibling ?? row?.previousElementSibling;
  neighbour?.querySelector<HTMLElement>('.opt-peek')?.focus({ preventScroll: true });
}

/** One collected entry with its thumbnail, selection, download and removal. */
const InboxRow = memo(function InboxRow({
  entry,
  position,
  total,
  selected,
  peeked,
  busy,
  row,
  outcome,
  thumbnails,
  actions,
  ...account
}: {
  entry: DiscoverySummary;
  position: number;
  total: number;
  selected: boolean;
  peeked: boolean;
  busy: boolean;
  row: RowState | undefined;
  outcome: InboxExportOutcome | undefined;
  thumbnails: InboxThumbnails;
  actions: RowActions;
} & EntryAccount) {
  const disabled = busy || row?._tag === 'saving';
  const id = useId();
  const named = (control: string) => ({
    id: `${id}-${control}`,
    'aria-labelledby': `${id}-${control} ${id}`,
  });
  return (
    <li
      data-entry={entry.entryId}
      className={`opt-line opt-entry${peeked ? ' peeked' : ''}`}
      aria-setsize={total}
      aria-posinset={position}
      onClick={event => {
        if (!isRowControl(event.target)) actions.peek(entry);
      }}
    >
      <input
        type="checkbox"
        className="round-checkbox"
        {...named('select')}
        aria-label="Select inbox item"
        checked={selected}
        disabled={disabled}
        onChange={() => actions.toggle(entry)}
      />
      <button type="button" className="opt-peek" {...named('preview')} aria-label="Preview">
        <InboxThumbnail entry={entry} thumbnails={thumbnails} />
      </button>
      <div className="opt-grow">
        <EntrySummary entry={entry} labelId={id} {...account} />
        <InboxRowStatus
          entry={entry}
          row={row}
          outcome={outcome}
          disabled={disabled}
          onRetry={actions.retry}
        />
      </div>
      <button
        className="icon-button"
        title="Download"
        {...named('download')}
        disabled={disabled || entry.unavailable !== undefined}
        onClick={() => actions.download(entry)}
      >
        <Icon name="download" />
        <span className="visually-hidden">Download</span>
      </button>
      {entry.inboxUntil !== undefined && (
        <button
          className="icon-button"
          title="Remove"
          {...named('remove')}
          disabled={disabled}
          onClick={event => {
            focusNeighbour(event.currentTarget);
            actions.remove(entry);
          }}
        >
          <Icon name="close" />
          <span className="visually-hidden">Remove</span>
        </button>
      )}
    </li>
  );
});

/**
 * Inbox entries a person can select, download or remove. Exporting keeps entries in the inbox.
 */
function InboxList({
  entries,
  avatars,
  view = '',
}: {
  entries: readonly DiscoverySummary[];
  avatars?: Avatars;
  view?: string;
}) {
  const exporter = useInboxSelection();
  const shown = entries.filter(entry => !exporter.removing.has(entry.entryId));
  const actions = useRowActions(exporter);
  const { list, loaded, showMore } = useLoadedRows(shown, view);
  const { restored, clearRestored } = exporter;
  useEffect(() => {
    const preview = list.current?.querySelector<HTMLElement>(
      `[data-entry="${restored}"] .opt-peek`
    );
    if (!preview) return;
    preview.focus({ preventScroll: true });
    clearRestored();
  }, [restored, clearRestored, list, loaded]);
  if (shown.length === 0) return <p className="opt-meta">Nothing here yet.</p>;
  return (
    <>
      <div className="opt-row opt-line" role="group" aria-label="Inbox selection">
        <button
          className="opt-btn"
          disabled={exporter.busy || shown.every(entry => exporter.selected.has(entry.entryId))}
          onClick={() => exporter.selectAll(shown)}
        >
          Select all
        </button>
      </div>
      <ul ref={list} className="opt-entries">
        {loaded.map((entry, index) => (
          <InboxRow
            key={entry.entryId}
            entry={entry}
            position={index + 1}
            total={shown.length}
            showAccount={avatars !== undefined}
            avatar={avatars?.[entry.watchId]}
            selected={exporter.selected.has(entry.entryId)}
            peeked={exporter.peeked?.entryId === entry.entryId}
            busy={exporter.busy}
            row={exporter.rows.get(entry.entryId)}
            outcome={exporter.outcomes.get(entry.entryId) ?? entry.manualExport}
            thumbnails={exporter.thumbnails}
            actions={actions}
          />
        ))}
      </ul>
      {loaded.length < shown.length && (
        <ShowMoreRows
          loaded={loaded.length}
          remaining={shown.length - loaded.length}
          onReach={showMore}
          list={list}
        />
      )}
    </>
  );
}

interface FilterOption {
  readonly key: string;
  readonly label: ReactNode;
  readonly matches: (entry: DiscoverySummary) => boolean;
}

/** A chip row's options; the first is the fallback pick. */
type FilterOptions = readonly [FilterOption, ...FilterOption[]];

const everything = () => true;
const isStory = (entry: DiscoverySummary) => entry.kind === 'stories';

/** Media types without overlap: Stories are their own type, and a new picture counts as a photo. */
const MEDIA_FILTERS: FilterOptions = [
  { key: 'all', label: 'Everything', matches: everything },
  {
    key: 'photos',
    label: 'Photos',
    matches: entry =>
      !isStory(entry) && (entry.mediaType === 'image' || entry.mediaType === 'avatar'),
  },
  {
    key: 'videos',
    label: 'Videos',
    matches: entry => !isStory(entry) && entry.mediaType === 'video',
  },
  { key: 'carousels', label: 'Carousels', matches: entry => entry.mediaType === 'sidecar' },
  { key: 'stories', label: 'Stories', matches: isStory },
];

/**
 * All accounts, then each login while more than one owns an entry, then each Watch with an entry
 * by username and login.
 */
function accountFilters(
  entries: readonly DiscoverySummary[],
  lists: readonly LoginList[]
): FilterOptions {
  const loginOf = new Map(
    lists.flatMap(({ login, list }) => list.watches.map(watch => [watch.watchId, login] as const))
  );
  const logins = InstagramLogin.literals.filter(login =>
    entries.some(entry => loginOf.get(entry.watchId) === login)
  );
  const loginOrder = (watchId: string) =>
    InstagramLogin.literals.indexOf(loginOf.get(watchId) ?? 'main');
  const watches = [...new Map(entries.map(entry => [entry.watchId, entry.username]))].toSorted(
    ([leftId, left], [rightId, right]) =>
      left.localeCompare(right) || loginOrder(leftId) - loginOrder(rightId)
  );
  return [
    { key: 'all', label: 'All accounts', matches: everything },
    ...(logins.length > 1
      ? logins.map(login => ({
          key: `login:${login}`,
          label: OWNER_LABEL[login],
          matches: (entry: DiscoverySummary) => loginOf.get(entry.watchId) === login,
        }))
      : []),
    ...watches.map(([watchId, username]) => ({
      key: watchId,
      label: (
        <>
          <OwnerTag watchId={watchId} />@{username}
        </>
      ),
      matches: (entry: DiscoverySummary) => entry.watchId === watchId,
    })),
  ];
}

/**
 * A row of chips that picks one option. A picked key no
 * longer offered falls back to the first for good, so the view never narrows again unasked.
 */
function useFilter(options: FilterOptions, onPick: () => void) {
  const [key, setKey] = useState(options[0].key);
  const picked = options.find(option => option.key === key) ?? options[0];
  if (picked.key !== key) setKey(picked.key);
  const pick = (option: FilterOption) => {
    setKey(option.key);
    onPick();
  };
  return { options, picked, pick };
}

function FilterChips({
  label,
  disabled,
  filter: { options, picked, pick },
}: {
  label: string;
  disabled: boolean;
  filter: ReturnType<typeof useFilter>;
}) {
  return (
    <div className="opt-chip-filter" role="group" aria-label={label}>
      {options.map(option => (
        <button
          key={option.key}
          aria-pressed={option.key === picked.key}
          disabled={disabled}
          onClick={() => pick(option)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}

/**
 * Inbox entries narrowed by account and media type. The selection outlives a chip, and the bar
 * counts what the chips hide.
 */
function FilteredInbox({
  entries,
  lists,
  avatars,
}: {
  entries: readonly DiscoverySummary[];
  lists: readonly LoginList[];
  avatars: Avatars;
}) {
  const exporter = useInboxSelection();
  const account = useFilter(accountFilters(entries, lists), exporter.clearRestored);
  const media = useFilter(MEDIA_FILTERS, exporter.clearRestored);
  const matches = (entry: DiscoverySummary) =>
    account.picked.matches(entry) && media.picked.matches(entry);
  const shown = entries.filter(matches);
  const hidden = [...exporter.selected.values()].filter(entry => !matches(entry)).length;
  const { setHidden } = exporter;
  useEffect(() => {
    setHidden(hidden);
    return () => setHidden(0);
  }, [hidden, setHidden]);
  return (
    <>
      <FilterChips label="Account" disabled={exporter.busy} filter={account} />
      <FilterChips label="Media type" disabled={exporter.busy} filter={media} />
      {shown.length > 0 ? (
        <InboxList
          entries={shown}
          avatars={avatars}
          view={`${account.picked.key} ${media.picked.key}`}
        />
      ) : (
        <p className="opt-meta" role="status">
          Nothing matches these filters.
        </p>
      )}
    </>
  );
}

/** Every collected entry of the signed-in logins, newest first, reloaded when `version` changes. */
export function AllInbox({
  lists,
  avatars,
  version,
}: {
  lists: readonly LoginList[];
  avatars: Avatars;
  version: number;
}) {
  const [entries, setEntries] = useState<readonly DiscoverySummary[]>();
  useEffect(() => {
    let current = true;
    void Promise.all(
      lists.map(({ login, list }) => runRead(WatchInboxList.make({}), list.viewer, login))
    ).then(responses => {
      if (!current) return;
      setEntries(
        responses
          .flatMap(response =>
            response.result?._tag === 'WatchInboxListResult' ? response.result.entries : []
          )
          .sort((left, right) => right.discoveredAt - left.discoveredAt)
      );
    });
    return () => {
      current = false;
    };
  }, [lists, version]);
  return (
    <>
      <h1 className="opt-h1">All inbox</h1>
      <p className="opt-note">
        Everything your Watches collected. Entries stay 30 days from when they were found, but
        Instagram can remove media sooner.
      </p>
      {!entries ? (
        <p className="opt-meta">Loading…</p>
      ) : entries.length === 0 ? (
        <p className="opt-meta">Nothing here yet.</p>
      ) : (
        <FilteredInbox entries={entries} lists={lists} avatars={avatars} />
      )}
    </>
  );
}

function outcomeText(outcome: KindCheckOutcome): string {
  const kind = KIND_LABEL[outcome.kind];
  switch (outcome._tag) {
    case 'KindBaselineRecorded':
      return `${kind}: baseline recorded`;
    case 'KindCheckSucceeded':
      return `${kind}: ${outcome.newCount} new`;
    case 'KindCheckFailed':
      return `${kind}: ${FAILURE_PRESENTATION[outcome.code].title}`;
    case 'KindCheckSkipped':
      return `${kind}: skipped (${outcome.reason})`;
  }
}

const DEFERRED_TEXT: Record<DeferredReason, (at: string) => string> = {
  'checked-recently': at => `Checked in the last 5 minutes. Check again at ${at}.`,
  paced: at => `Watch requests are spaced out. This check can run at ${at}.`,
  'rate-limited': at => `Instagram rate limited a Watch request. Checks wait until ${at}.`,
  queued: () => 'A check of this Watch is already queued.',
};

const deferredText = (reason: DeferredReason, until: number) =>
  DEFERRED_TEXT[reason](new Date(until).toLocaleTimeString());

const CHECK_NOW_LABEL = { idle: 'Check now', checking: 'Checking…', waiting: 'Waiting…' } as const;

/** A queued check is waiting while pacing holds it back, so it never reads as running. */
function checkNowState(sending: boolean, check: ManualCheck | undefined, now: number) {
  if (sending) return 'checking';
  if (check?._tag !== 'ManualCheckPending') return 'idle';
  return (check.deferredUntil ?? 0) > now ? 'waiting' : 'checking';
}

/** Where the Watch's manual check stands, as the worker records it. */
function ManualCheckStatus({ check, now }: { check: ManualCheck; now: number }) {
  const done = check.outcomes.map(outcomeText).join(' · ');
  if (check._tag === 'ManualCheckFinished')
    return (
      <p className="opt-meta">
        Last check {relativeTime(check.finishedAt, now)}: {done || 'nothing to check'}.
      </p>
    );
  const remaining = check.remainingKinds.map(kind => KIND_LABEL[kind]).join(', ');
  const waiting =
    check.deferredUntil !== undefined && check.deferredReason && check.deferredUntil > now
      ? deferredText(check.deferredReason, check.deferredUntil)
      : undefined;
  return (
    <p className="opt-meta">
      {done && `${done}. `}
      {remaining && `Still to check: ${remaining}. `}
      {waiting}
    </p>
  );
}

/**
 * Puts the Watch at the front of the queue; pacing may still hold it back. Whether it is checking
 * comes from the worker's record, so it survives leaving the Watch or reloading the page.
 */
function CheckNow({
  watch,
  login,
  onChecked,
}: {
  watch: WatchSummary;
  login: InstagramLogin;
  onChecked: () => void;
}) {
  const { manualCheck } = watch;
  const [sending, setSending] = useState(false);
  const [notice, setNotice] = useState<string>();
  const [failure, setFailure] = useState<WatchFailure>();
  const now = useNow();
  const state = checkNowState(sending, manualCheck, now);
  const check = async () => {
    setSending(true);
    setNotice(undefined);
    const response = await runCommand(
      WatchCheck.make({ watches: [AccountIdSelector.make({ accountId: watch.accountId })] }),
      login
    );
    setSending(false);
    setFailure(response.failure);
    const outcome =
      response.result?._tag === 'WatchCheckResult' ? response.result.outcomes[0] : undefined;
    if (outcome?.deferredUntil !== undefined)
      setNotice(deferredText(outcome.deferredReason ?? 'paced', outcome.deferredUntil));
    else if (
      outcome?.kinds.some(kind => kind._tag === 'KindCheckSkipped' && kind.reason === 'storage')
    )
      setNotice(outcome.kinds.map(outcomeText).join(' · '));
    onChecked();
  };
  return (
    <div className="opt-check-now">
      <button
        className="opt-btn"
        disabled={state !== 'idle' || !watch.enabled}
        onClick={() => void check()}
      >
        {CHECK_NOW_LABEL[state]}
      </button>
      {manualCheck && <ManualCheckStatus check={manualCheck} now={now} />}
      {notice && <p className="opt-meta">{notice}</p>}
      {failure?._tag === 'CommandFailure' && (
        <p className="opt-meta opt-error">{FAILURE_PRESENTATION[failure.failure.code].title}</p>
      )}
    </div>
  );
}

/** A Watch's Avatar and profile link, with a note under the username and actions beside it. */
export function WatchHeading({
  username,
  avatar,
  note,
  children,
}: {
  username: string;
  avatar: string | undefined;
  note: ReactNode;
  children?: ReactNode;
}) {
  return (
    <div className="opt-row opt-between">
      <Avatar src={avatar} username={username} size="lg" placeholderHint={WATCH_AVATAR_NOTE} />
      <div className="opt-account-text opt-grow">
        <a
          className="opt-h1 opt-profile-link"
          href={`https://www.instagram.com/${username}/`}
          target="_blank"
          rel="noopener noreferrer"
        >
          @{username}
        </a>
        {note && <span className="opt-meta">{note}</span>}
      </div>
      {children}
    </div>
  );
}

/** One Watch's health and inbox, read as its owner and reloaded when `version` changes. */
export function WatchDetail({
  owner: { login, list },
  watch,
  avatar,
  version,
  onChanged,
}: {
  owner: LoginList;
  watch: WatchSummary;
  avatar: string | undefined;
  version: number;
  onChanged: () => void;
}) {
  const [inbox, setInbox] = useState<readonly DiscoverySummary[]>();
  const { accountId } = watch;
  const { viewer } = list;
  useEffect(() => {
    let current = true;
    void runRead(
      WatchShow.make({ watch: AccountIdSelector.make({ accountId }) }),
      viewer,
      login
    ).then(response => {
      if (current && response.result?._tag === 'WatchShowResult')
        setInbox(response.result.discoveries.filter(entry => entry.inboxUntil !== undefined));
    });
    return () => {
      current = false;
    };
  }, [viewer, login, accountId, version]);
  return (
    <>
      <WatchHeading
        username={watch.username}
        avatar={avatar}
        note={watch.formerUsername && `was @${watch.formerUsername}`}
      >
        <CheckNow watch={watch} login={login} onChecked={onChanged} />
      </WatchHeading>
      {!watch.enabled && (
        <p className="opt-banner">
          Paused. The inbox and baselines are kept. Resuming catches up on the last 30 days.
        </p>
      )}
      <KindHealthList watch={watch} />
      <h2 className="opt-h2">Inbox ({inbox?.length ?? 0})</h2>
      {inbox ? <InboxList entries={inbox} /> : <p className="opt-meta">Loading…</p>}
    </>
  );
}
