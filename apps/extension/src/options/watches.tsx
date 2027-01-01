import { Option } from 'effect';
import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import {
  CommandFailure,
  InstagramLogin,
  OperationFailure,
  StoredWatchCount,
  UNATTENDED_DISCLOSURE,
  WATCH_ACTIONS,
  WATCH_KINDS,
  WatchAdd,
  WatchLifecycle,
  WatchList,
  WatchIdSelector,
  WatchSet,
  type WatchAction,
  type WatchCommand,
  type WatchKind,
  type WatchListResult,
  type WatchSchedule,
  type FailureCode,
  type HeldWatch,
  type WatchSummary,
  WatchViewer,
  linkedLoginEnded,
} from '@gramgrab/protocol';
import { sendMessage } from '../messaging/send.ts';
import type {
  LinkedLoginState,
  WatchCommandResponse,
  WatchAvatarsResponse,
  WatchFailure,
  WatchPreviewResponse,
} from '../messaging/contracts.ts';
import { linkedLoginState } from '../instagram/linked-login.ts';
import { LoginPicker, useLoginChoice, useLogins, type Logins } from '../popup/login-picker.tsx';
import { failureMessage, FAILURE_PRESENTATION } from '../errors/presentation.ts';
import { watchFailure } from '../errors/contracts.ts';
import { browser, type StorageChanges } from '../lib/browser.ts';
import { useNow } from '../lib/use-now.ts';
import { decodeLedger, LEDGER_KEYS, type LedgerView } from '../instagram/request-state.ts';
import { STORE_KEY, VIEWER_KEYS, decodeCachedViewer } from '../watch/contracts.ts';
import {
  SCHEDULER_KEY,
  decodeSchedulerState,
  watchSchedule,
  type SchedulerState,
} from '../watch/schedule-state.ts';
import {
  ACTION_LABEL,
  ACTION_NOTE,
  KIND_LABEL,
  KIND_NOTE,
  relativeUntil,
  WATCH_AVATAR_NOTE,
} from './copy.ts';
import { relativeTime } from '../lib/relative-time.ts';
import {
  InboxActionBar,
  InboxExportContext,
  InboxExportControls,
  useInboxConsole,
} from './inbox-export.tsx';
import { RecoveryActions } from './recovery-actions.tsx';
import {
  AllInbox,
  WatchDetail,
  WatchHeading,
  healthText,
  runCommand,
  runRead,
} from './watch-detail.tsx';
import { Avatar } from './avatar.tsx';
import { InboxPeek } from './inbox-peek.tsx';
import { Icon } from '../ui/icon.tsx';
import { Ring } from '../ui/ring.tsx';
import { storyRemaining, watchRings } from '../watch/rings.ts';
import { DiagnosticsPreview } from './diagnostics-preview.tsx';
import { WatchTransfer } from './watch-transfer.tsx';
import { MoveWatch } from './move-watch.tsx';
import { askToNotify } from './notify-permission.ts';
import { LinkedLoginEnded, LoginsMenu, LoginsPanel } from './logins.tsx';
import {
  OWNER_LABEL,
  OwnerTag,
  OwnerTagContext,
  pageWatches,
  type LoginList,
  type PageWatch,
} from './owners.tsx';

type View = 'attention' | 'inbox' | 'new' | 'transfer' | { readonly watchId: string };

/** A notification opens `#watch=<id>`. */
const linkedView = (): View | undefined => {
  const watchId = new URLSearchParams(location.hash.slice(1)).get('watch');
  return watchId ? { watchId } : undefined;
};

/** Both logins' verified lists. The main login's comes first and holds the held Watches. */
interface Lists {
  readonly main: WatchListResult;
  readonly linked: WatchListResult | undefined;
  /** Why the linked login's list could not be read while it is linked. */
  readonly linkedFailure: WatchFailure | undefined;
  readonly linkedState: LinkedLoginState;
}

type Loaded =
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly lists: Lists }
  | { readonly kind: 'failed'; readonly failure: WatchFailure };

/** Runs a command as the login that owns what it changes. */
type Run = (command: WatchCommand, login: InstagramLogin) => Promise<WatchFailure | undefined>;

const toggled = <T,>(values: readonly T[], value: T): T[] =>
  values.includes(value) ? values.filter(item => item !== value) : [...values, value];

const ordered = <T extends string>(all: readonly T[], chosen: readonly T[]) =>
  all.filter(value => chosen.includes(value));

function FailureNotice({ failure, label }: { failure: WatchFailure; label?: string }) {
  const named = label ? `${label}: ` : '';
  if (failure._tag === 'ValidationFailure')
    return (
      <p className="opt-banner opt-banner-error">
        {named}
        {failure.message}
      </p>
    );
  const copy = FAILURE_PRESENTATION[failure.failure.code];
  return (
    <p className="opt-banner opt-banner-error">
      <strong>
        {named}
        {copy.title}.
      </strong>{' '}
      {copy.explanation}
    </p>
  );
}

const storedCount = (failure: WatchFailure) =>
  failure._tag === 'CommandFailure' && failure.detail?._tag === 'StoredWatchCount'
    ? failure.detail.count
    : 0;

/** The page shown when GramGrab cannot confirm who is signed in. Nothing owner-bound appears. */
function LoginGate({ failure }: { failure: WatchFailure }) {
  const stored = storedCount(failure);
  const signedOut =
    failure._tag === 'CommandFailure' && failure.failure.code === 'IG_NOT_AUTHENTICATED';
  const logins = useLogins();
  return (
    <div className="opt-gate">
      <Title />
      <h1 className="opt-h1">{signedOut ? 'Sign in to Instagram' : 'Watches are unavailable'}</h1>
      {signedOut ? (
        <p className="opt-note">
          GramGrab could not confirm which Instagram account this browser is signed in to, so all
          Watch checks are paused. Your Watches are kept and come back when the login that created
          them is signed in again.
        </p>
      ) : (
        <FailureNotice failure={failure} />
      )}
      <p className="opt-meta">
        {stored} {stored === 1 ? 'Watch' : 'Watches'} stored in this browser.
      </p>
      {signedOut && (
        <a className="opt-btn opt-primary" href="https://www.instagram.com/" target="_blank">
          Open instagram.com
        </a>
      )}
      <LoginsPanel logins={logins} onChange={logins.reload} />
    </div>
  );
}

function Title() {
  return (
    <div className="opt-title">
      <div className="ext-logo">
        Gram<em>Grab</em>
      </div>
      <span className="opt-beta">Watches Beta</span>
    </div>
  );
}

const storageUnreadable = (storage: WatchListResult['storage']) =>
  storage.status === 'unreadable' || storage.status === 'unsupported';

const storagePercent = (storage: WatchListResult['storage']) =>
  Math.min(100, (storage.usedBytes / storage.budgetBytes) * 100);

function StorageMeter({ storage }: { storage: WatchListResult['storage'] }) {
  const unreadable = storageUnreadable(storage);
  const mib = (bytes: number) => (bytes / 1024 / 1024).toFixed(2);
  return (
    <div className="opt-storage">
      <div className="opt-row opt-between opt-meta">
        <span>Watch storage</span>
        <span>
          {unreadable
            ? storage.status
            : `${mib(storage.usedBytes)} of ${mib(storage.budgetBytes)} MiB`}
        </span>
      </div>
      <div className={`opt-bar ${storage.status === 'ok' ? '' : 'opt-bar-error'}`}>
        <div style={{ width: `${storagePercent(storage)}%` }} />
      </div>
    </div>
  );
}

const STORAGE_CODE = {
  full: 'WATCH_STORE_CAPACITY_EXCEEDED',
  'write-failed': 'WATCH_STORE_FAILED',
  unreadable: 'WATCH_STORE_UNREADABLE',
  unsupported: 'WATCH_STORE_VERSION_UNSUPPORTED',
} as const;

function StorageNotice({ storage }: { storage: WatchListResult['storage'] }) {
  if (storage.status === 'ok') return null;
  const code = STORAGE_CODE[storage.status];
  return (
    <div className="opt-banner opt-banner-error">
      <strong>Watches stopped.</strong>{' '}
      {failureMessage(code, 'Saved Watch data was not dropped or reset.')}
      {FAILURE_PRESENTATION[code].actions.includes('copy-diagnostics') && (
        <DiagnosticsPreview failure={watchFailure(code)} />
      )}
    </div>
  );
}

function OptionList<T extends string>({
  all,
  chosen,
  label,
  note,
  disabled = false,
  status,
  onToggle,
}: {
  all: readonly T[];
  chosen: readonly T[];
  label: Record<T, string>;
  note: (value: T) => string;
  disabled?: boolean;
  /** Shown under the option, such as its save progress. */
  status?: (value: T) => ReactNode;
  onToggle: (value: T) => void;
}) {
  return (
    <div className="opt-option-list">
      {all.map(value => {
        const checked = chosen.includes(value);
        return (
          <Fragment key={value}>
            <label className="opt-option">
              <input
                type="checkbox"
                checked={checked}
                disabled={disabled || (checked && chosen.length === 1)}
                onChange={() => onToggle(value)}
              />
              <span>
                {label[value]}
                <span className="opt-meta">{note(value)}</span>
              </span>
            </label>
            {status?.(value)}
          </Fragment>
        );
      })}
    </div>
  );
}

const actionNote = (chosen: readonly WatchAction[]) => (action: WatchAction) =>
  action === 'collect' && !chosen.includes('collect')
    ? 'Off. Existing inbox entries stay until they expire or you remove them.'
    : ACTION_NOTE[action];

function FindAccount({
  login,
  onFound,
}: {
  login: InstagramLogin;
  onFound: (preview: WatchPreviewResponse) => void;
}) {
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<WatchFailure>();
  return (
    <form
      className="opt-add"
      onSubmit={event => {
        event.preventDefault();
        setBusy(true);
        void sendMessage({ type: 'WATCH_PREVIEW', target: input.trim(), login }).then(preview => {
          setBusy(false);
          setFailure(preview.failure);
          if (preview.account) onFound(preview);
        });
      }}
    >
      <input
        className="url-input"
        placeholder="@username or instagram.com profile URL"
        value={input}
        onChange={event => setInput(event.target.value)}
      />
      {failure && <FailureNotice failure={failure} />}
      <button className="opt-btn opt-primary" disabled={!input.trim() || busy}>
        {busy ? 'Finding…' : 'Find account'}
      </button>
    </form>
  );
}

function NewWatchForm({
  username,
  onRun,
  onChange,
}: {
  username: string;
  onRun: (command: WatchCommand) => Promise<WatchFailure | undefined>;
  onChange: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [kinds, setKinds] = useState<readonly WatchKind[]>(['posts', 'stories']);
  const [actions, setActions] = useState<readonly WatchAction[]>(['notify', 'collect']);
  const [accepted, setAccepted] = useState(false);
  const [failure, setFailure] = useState<WatchFailure>();
  return (
    <form
      className="opt-add"
      onSubmit={event => {
        event.preventDefault();
        askToNotify(actions);
        setBusy(true);
        void onRun(
          WatchAdd.make({
            target: username,
            kinds: ordered(WATCH_KINDS, kinds),
            actions: ordered(WATCH_ACTIONS, actions),
            acceptUnattended: accepted,
          })
        ).then(next => {
          setBusy(false);
          setFailure(next);
        });
      }}
    >
      <div className="opt-row">
        <div className="opt-account-text">
          <span>@{username}</span>
          <span className="opt-meta">
            Followed by account ID, so a rename keeps this Watch on the same account.
          </span>
        </div>
        <button type="button" className="opt-btn opt-ghost" onClick={onChange}>
          Change
        </button>
      </div>
      <span className="opt-label">Watch for</span>
      <OptionList
        all={WATCH_KINDS}
        chosen={kinds}
        label={KIND_LABEL}
        note={kind => KIND_NOTE[kind]}
        onToggle={kind => setKinds(toggled(kinds, kind))}
      />
      <span className="opt-label">When something new appears</span>
      <OptionList
        all={WATCH_ACTIONS}
        chosen={actions}
        label={ACTION_LABEL}
        note={actionNote(actions)}
        onToggle={action => setActions(toggled(actions, action))}
      />
      <p className="opt-note">
        The first check records what is already there and acts on nothing. Checks run only while
        your browser is open, with a catch-up check when it starts.
      </p>
      <label className="opt-option opt-disclosure">
        <input
          type="checkbox"
          checked={accepted}
          onChange={event => setAccepted(event.target.checked)}
        />
        <span>{UNATTENDED_DISCLOSURE}</span>
      </label>
      {failure && <FailureNotice failure={failure} />}
      <button className="opt-btn opt-primary" disabled={!accepted || busy}>
        Add Watch
      </button>
    </form>
  );
}

/**
 * Picks the owning login when one is linked, resolves an account as that login, then asks for
 * kinds, actions, and the disclosure acknowledgement.
 */
function AddWatchFlow({
  logins,
  onRun,
  onOpen,
}: {
  logins: Logins;
  onRun: Run;
  onOpen: (watchId: string) => void;
}) {
  const [login, setLogin] = useLoginChoice(logins);
  return (
    <>
      <LoginPicker logins={logins} login={login} disabled={false} onChange={setLogin} />
      <AccountStep key={login} login={login} onRun={onRun} onOpen={onOpen} />
    </>
  );
}

/** Finds an account as `login` and adds it as the same login. */
function AccountStep({
  login,
  onRun,
  onOpen,
}: {
  login: InstagramLogin;
  onRun: Run;
  onOpen: (watchId: string) => void;
}) {
  const [preview, setPreview] = useState<WatchPreviewResponse>();
  return preview?.account ? (
    <FoundAccount
      preview={preview}
      onRun={command => onRun(command, login)}
      onChange={() => setPreview(undefined)}
      onOpen={onOpen}
    />
  ) : (
    <FindAccount login={login} onFound={setPreview} />
  );
}

function FoundAccount({
  preview: { account, existing },
  onRun,
  onChange,
  onOpen,
}: {
  preview: Extract<WatchPreviewResponse, { account: object }>;
  onRun: (command: WatchCommand) => Promise<WatchFailure | undefined>;
  onChange: () => void;
  onOpen: (watchId: string) => void;
}) {
  if (!existing)
    return <NewWatchForm username={account.username} onRun={onRun} onChange={onChange} />;
  return (
    <div className="opt-add">
      <strong>@{account.username}</strong>
      <p className="opt-note">
        You already watch this account. Each account has one Watch per login.
      </p>
      <button className="opt-btn opt-primary" onClick={() => onOpen(existing.watchId)}>
        Open its Watch
      </button>
    </div>
  );
}

/** A setting row: a kind, an action, or whether checks run. */
type SettingRow = WatchKind | WatchAction | 'checks';

type SettingSave = {
  readonly row: SettingRow;
  readonly command: WatchSet | WatchLifecycle;
} & (
  | { readonly state: 'saving' }
  | { readonly state: 'saved' }
  | { readonly state: 'failed'; readonly failure: WatchFailure }
);

const SAVED_MS = 2_000;

/** Saves one setting at a time and tracks its progress for the row that changed it. */
function useSettingSave(onSave: (command: WatchCommand) => Promise<WatchFailure | undefined>) {
  const [status, setStatus] = useState<SettingSave>();
  useEffect(() => {
    if (status?.state !== 'saved') return;
    const timer = setTimeout(() => setStatus(undefined), SAVED_MS);
    return () => clearTimeout(timer);
  }, [status]);
  const save = (row: SettingRow, command: SettingSave['command']) => {
    setStatus({ row, command, state: 'saving' });
    void onSave(command).then(
      failure =>
        setStatus(
          failure ? { row, command, state: 'failed', failure } : { row, command, state: 'saved' }
        ),
      (error: unknown) => {
        setStatus(undefined);
        throw error;
      }
    );
  };
  const saving = status?.state === 'saving';
  return {
    save,
    saving,
    /** The change in flight, shown until the saved Watch replaces it. */
    pending: saving && status.command._tag === 'WatchSet' ? status.command : undefined,
    statusOf: (row: SettingRow) =>
      status?.row === row && (
        <SaveStatus status={status} onRetry={() => save(status.row, status.command)} />
      ),
  };
}

function SaveStatus({ status, onRetry }: { status: SettingSave; onRetry: () => void }) {
  if (status.state === 'saving')
    return (
      <span className="opt-save" role="status">
        <span className="btn-spinner" aria-hidden="true" />
        Saving
      </span>
    );
  if (status.state === 'saved')
    return (
      <span className="opt-save opt-saved" role="status">
        ✓ Saved
      </span>
    );
  return (
    <div className="opt-save-failed" role="alert">
      <FailureNotice failure={status.failure} />
      <button className="opt-btn opt-ghost" onClick={onRetry}>
        Try again
      </button>
    </div>
  );
}

function WatchSettings({
  watch,
  onSave,
  onRun,
  onDeleted,
}: {
  watch: WatchSummary;
  /** Saves a setting change. Its outcome shows on the changed row. */
  onSave: (command: WatchCommand) => Promise<WatchFailure | undefined>;
  onRun: (command: WatchCommand) => Promise<WatchFailure | undefined>;
  onDeleted: () => void;
}) {
  const { save, saving, pending, statusOf } = useSettingSave(onSave);
  const selector = WatchIdSelector.make({ watchId: watch.watchId });
  const kinds =
    pending?.kinds ?? watch.kinds.filter(kind => kind._tag !== 'KindOff').map(kind => kind.kind);
  const actions = pending?.actions ?? watch.actions;
  return (
    <>
      <span className="opt-label">Watch for</span>
      <OptionList
        all={WATCH_KINDS}
        chosen={kinds}
        label={KIND_LABEL}
        note={kind => KIND_NOTE[kind]}
        disabled={saving}
        status={statusOf}
        onToggle={kind =>
          save(
            kind,
            WatchSet.make({ watch: selector, kinds: ordered(WATCH_KINDS, toggled(kinds, kind)) })
          )
        }
      />
      <span className="opt-label">When something new appears</span>
      <OptionList
        all={WATCH_ACTIONS}
        chosen={actions}
        label={ACTION_LABEL}
        note={actionNote(actions)}
        disabled={saving}
        status={statusOf}
        onToggle={action => {
          const next = ordered(WATCH_ACTIONS, toggled(actions, action));
          if (!actions.includes('notify')) askToNotify(next);
          save(action, WatchSet.make({ watch: selector, actions: next }));
        }}
      />
      <span className="opt-label">Watch</span>
      <div className="opt-col">
        <div className="opt-row">
          <button
            className="opt-btn"
            disabled={saving}
            onClick={() =>
              save(
                'checks',
                WatchLifecycle.make({
                  operation: watch.enabled ? 'pause' : 'resume',
                  watches: [selector],
                })
              )
            }
          >
            {watch.enabled ? 'Pause checks' : 'Resume checks'}
          </button>
          {statusOf('checks')}
        </div>
        {watch.enabled && (
          <p className="opt-meta">
            Pausing keeps baselines and the inbox. Resuming catches up on the last 30 days.
          </p>
        )}
        <DeleteWatch
          username={watch.username}
          onDelete={() =>
            void onRun(WatchLifecycle.make({ operation: 'delete', watches: [selector] })).then(
              failure => failure || onDeleted()
            )
          }
        />
      </div>
    </>
  );
}

function DeleteWatch({ username, onDelete }: { username: string; onDelete: () => void }) {
  const [step, setStep] = useState<'idle' | 'confirming' | 'kept'>('idle');
  const message = useId();
  const keep = () => setStep('kept');
  if (step !== 'confirming')
    return (
      <button
        className="opt-btn opt-danger"
        autoFocus={step === 'kept'}
        onClick={() => setStep('confirming')}
      >
        Delete Watch
      </button>
    );
  return (
    <div
      className="opt-banner opt-banner-error"
      role="alertdialog"
      aria-label="Delete Watch"
      aria-describedby={message}
      onKeyDown={event => event.key === 'Escape' && keep()}
    >
      <p id={message}>
        Delete the Watch for @{username}? Its settings, seen media, Watch inbox, and pending actions
        go away. Downloaded files and History stay. Adding it again starts a fresh baseline.
      </p>
      <div className="opt-row">
        <button className="opt-btn opt-danger" onClick={onDelete}>
          Delete Watch
        </button>
        <button className="opt-btn opt-ghost" autoFocus onClick={keep}>
          Keep
        </button>
      </div>
    </div>
  );
}

function AttentionView({
  page: { main, lists },
  onOpen,
  onRun,
  onRelinked,
}: {
  page: PageModel;
  onOpen: (watchId: string) => void;
  onRun: Run;
  onRelinked: (notice?: string) => void;
}) {
  const linkedEnded = linkedLoginEnded(main.heldWatches);
  const attentionEntries = lists.flatMap(({ login, list }) =>
    list.attentionEntries.map(entry => ({ login, entry }))
  );
  const problems = lists.flatMap(({ list }) =>
    list.watches.flatMap(watch =>
      watch.kinds.flatMap(health =>
        health._tag === 'KindProblem' && watch.enabled ? [{ watch, health }] : []
      )
    )
  );
  return (
    <>
      <h1 className="opt-h1">Needs you</h1>
      {!linkedEnded && problems.length === 0 && attentionEntries.length === 0 && (
        <p className="opt-note">All clear. Nothing needs you right now.</p>
      )}
      {linkedEnded && <LinkedLoginEnded onChange={onRelinked} />}
      {attentionEntries.length > 0 && <h2 className="opt-h2">Actions that need you</h2>}
      {attentionEntries.map(({ login, entry }) => (
        <RecoveryActions
          key={entry.entryId}
          entry={entry}
          onRun={command => {
            if (
              command._tag === 'WatchRecover' &&
              command.action === 'notify' &&
              command.operation === 'retry'
            )
              askToNotify(['notify']);
            void onRun(command, login);
          }}
        />
      ))}
      {problems.length > 0 && <h2 className="opt-h2">Checks that could not run</h2>}
      {problems.map(({ watch, health }) => (
        <div key={watch.watchId + health.kind} className="opt-line opt-row opt-top">
          <div className="opt-grow">
            <strong>
              <OwnerTag watchId={watch.watchId} />@{watch.username} · {KIND_LABEL[health.kind]}
            </strong>
            <span className="opt-meta">{healthText(health, watch.enabled)}</span>
          </div>
          <button className="opt-btn opt-ghost" onClick={() => onOpen(watch.watchId)}>
            Open Watch
          </button>
        </div>
      ))}
    </>
  );
}

const HELD_NOTE: Record<HeldWatch['owner'], string> = {
  linked: 'Paused · link this login again or move it',
  other: 'Paused · sign in as that login or move it',
};

function rowStatus({ watch, ...owner }: PageWatch): string {
  if (owner.held) return HELD_NOTE[owner.owner];
  if (!watch.enabled) return 'Paused';
  if (watch.attentionCount > 0) return `${watch.attentionCount} need you`;
  return watch.lastCheckAt ? `Checked ${relativeTime(watch.lastCheckAt)}` : 'First check pending';
}

function WatchRow({
  item,
  avatar,
  expiresAt,
  active,
  onOpen,
}: {
  item: PageWatch;
  avatar: string | undefined;
  expiresAt: number | undefined;
  active: boolean;
  onOpen: () => void;
}) {
  const now = useNow();
  const { watch } = item;
  const enabled = watch.enabled && !item.held;
  return (
    <button
      className={`opt-item ${active ? 'active' : ''}`}
      aria-labelledby={`watch-account-${watch.watchId}`}
      onClick={onOpen}
    >
      <Ring
        remaining={expiresAt === undefined ? 0 : storyRemaining(expiresAt, now)}
        muted={!enabled}
      >
        <Avatar
          src={avatar}
          username={watch.username}
          size="md"
          placeholderHint={WATCH_AVATAR_NOTE}
        />
      </Ring>
      <span id={`watch-account-${watch.watchId}`} className="opt-account-text opt-grow">
        <span className="opt-clamp" title={`@${watch.username}`}>
          @{watch.username}
        </span>
        <span className="opt-meta">
          <OwnerTag watchId={watch.watchId} />
          {rowStatus(item)}
        </span>
      </span>
      {watch.attentionCount > 0 && enabled && <span className="opt-dot" />}
    </button>
  );
}

/** One login's schedule, named by its login when both are signed in. */
interface LoginSchedule {
  readonly label: string | undefined;
  readonly schedule: WatchSchedule;
}

/** Each login whose next round is known: when it starts, and where its checks stand now. */
const nextChecks = (schedules: readonly LoginSchedule[], now: number) =>
  schedules.flatMap(({ label, schedule }) => {
    const { nextRoundAt, roundRemaining, suspended, pausedUntil, cappedUntil } = schedule;
    if (nextRoundAt === undefined) return [];
    const held = suspended || pausedUntil !== undefined || cappedUntil !== undefined;
    const running = roundRemaining > 0;
    const text = running
      ? `${held ? 'Waiting' : 'Checking'}, ${roundRemaining} left this round`
      : `Next check ${relativeUntil(nextRoundAt, now)}`;
    return [{ label, at: nextRoundAt, running, text }];
  });

const storageText = (storage: WatchListResult['storage']) =>
  storageUnreadable(storage)
    ? `Storage ${storage.status}`
    : `${storagePercent(storage).toFixed(0)}% storage`;

/** "in 12m", kept current each minute, with the absolute time as its tooltip. */
function Until({ at }: { at: number }) {
  const now = useNow();
  return <span title={new Date(at).toLocaleString()}>{relativeUntil(at, now)}</span>;
}

/**
 * The soonest check and how full the store is on one line. Opening it shows each login's next
 * check while both have one, and the storage meter.
 */
function NavigationFoot({
  storage,
  schedules,
  showAvatarNote,
}: {
  storage: WatchListResult['storage'];
  schedules: readonly LoginSchedule[];
  showAvatarNote: boolean;
}) {
  const now = useNow();
  const checks = nextChecks(schedules, now);
  // A login mid-round checks first, then the earliest next round.
  const [next] = checks.toSorted((a, b) => Number(b.running) - Number(a.running) || a.at - b.at);
  return (
    <details className="opt-list-foot">
      <summary
        className="opt-foot-summary"
        title={next && !next.running ? new Date(next.at).toLocaleString() : undefined}
      >
        {next && `${next.text} · `}
        {storageText(storage)}
      </summary>
      {checks.length > 1 &&
        checks.map(({ label, at, running, text }) => (
          <p
            key={label}
            className="opt-meta"
            title={running ? undefined : new Date(at).toLocaleString()}
          >
            <span className="opt-owner">{label}</span>
            {text}
          </p>
        ))}
      <StorageMeter storage={storage} />
      {showAvatarNote && <p className="opt-meta">{WATCH_AVATAR_NOTE}</p>}
    </details>
  );
}

type Filter = 'all' | InstagramLogin;

const FILTER_LABEL: Record<Filter, string> = { all: 'All', main: 'Main', linked: 'Linked' };

/** Narrows the Watch list to the Watches of one of `logins`. */
function OwnerFilter({
  logins,
  filter,
  onChange,
}: {
  logins: readonly InstagramLogin[];
  filter: Filter;
  onChange: (filter: Filter) => void;
}) {
  return (
    <div className="opt-filter" role="group" aria-label="Show Watches of">
      {(['all', ...logins] as const).map(value => (
        <button key={value} aria-pressed={filter === value} onClick={() => onChange(value)}>
          {FILTER_LABEL[value]}
        </button>
      ))}
    </div>
  );
}

function useStoryExpiries(version: number) {
  const [expiries, setExpiries] = useState<ReadonlyMap<string, number | undefined>>(new Map());
  useEffect(() => {
    let current = true;
    void watchRings().then(({ rings }) => {
      if (current) setExpiries(new Map(rings.map(ring => [ring.watchId, ring.expiresAt])));
    });
    return () => {
      current = false;
    };
  }, [version]);
  return expiries;
}

/** The Watch rows, narrowed by owner while more than one owns a Watch, and by username search. */
function WatchListSection({
  watches,
  manyOwners,
  avatars,
  expiries,
  current,
  activeWatchId,
  onGo,
}: {
  watches: readonly PageWatch[];
  manyOwners: boolean;
  avatars: WatchAvatarsResponse['watches'];
  expiries: ReadonlyMap<string, number | undefined>;
  current: View;
  activeWatchId: string | undefined;
  onGo: (view: View) => void;
}) {
  const owning = InstagramLogin.literals.filter(login =>
    watches.some(item => item.owner === login)
  );
  const [picked, setFilter] = useState<Filter>('all');
  const filter = picked !== 'all' && owning.includes(picked) ? picked : 'all';
  const [query, setQuery] = useState('');
  const needle = query.trim().replace(/^@/, '').toLowerCase();
  const shown = watches.filter(
    item =>
      (filter === 'all' || item.owner === filter) &&
      item.watch.username.toLowerCase().includes(needle)
  );
  return (
    <>
      <div className="opt-list-head">
        <span className="opt-label opt-section">Watches ({shown.length})</span>
        <button
          className={`opt-btn ${current === 'new' ? 'active' : ''}`}
          aria-current={current === 'new' ? 'page' : undefined}
          onClick={() => onGo('new')}
        >
          + Add
        </button>
      </div>
      {watches.length > 0 && (
        <input
          type="search"
          className="opt-search"
          placeholder="Search Watches"
          aria-label="Search Watches"
          value={query}
          onChange={event => setQuery(event.target.value)}
        />
      )}
      {manyOwners && <OwnerFilter logins={owning} filter={filter} onChange={setFilter} />}
      <div className="opt-watch-list">
        {watches.length > 0 && shown.length === 0 && (
          <p className="opt-meta opt-list-empty" role="status">
            No Watch matches
          </p>
        )}
        {shown.map(item => (
          <WatchRow
            key={item.watch.watchId}
            item={item}
            avatar={avatars[item.watch.watchId]}
            expiresAt={expiries.get(item.watch.watchId)}
            active={item.watch.watchId === activeWatchId}
            onOpen={() => onGo({ watchId: item.watch.watchId })}
          />
        ))}
      </div>
    </>
  );
}

/** A sidebar view with its count. An `urgent` count is red, and hidden while it is zero. */
function ViewTab({
  view,
  current,
  count,
  urgent,
  onGo,
  children,
}: {
  view: 'attention' | 'inbox';
  current: View;
  count: number;
  urgent?: boolean;
  onGo: (view: View) => void;
  children: string;
}) {
  return (
    <button
      className={current === view ? 'active' : ''}
      aria-current={current === view ? 'page' : undefined}
      onClick={() => onGo(view)}
    >
      <Icon name={view} />
      {children}
      {(count > 0 || !urgent) && (
        <span className={`opt-count ${urgent ? 'opt-count-error' : ''}`}>{count}</span>
      )}
    </button>
  );
}

function Navigation({
  page: { main, lists, watches, manyOwners, logins, schedules, attention },
  avatars,
  avatarsLoaded,
  version,
  current,
  activeWatchId,
  onGo,
  onLoginsChanged,
}: {
  page: PageModel;
  avatars: WatchAvatarsResponse;
  avatarsLoaded: boolean;
  version: number;
  current: View;
  activeWatchId: string | undefined;
  onGo: (view: View) => void;
  onLoginsChanged: () => void;
}) {
  const expiries = useStoryExpiries(version);
  const inboxCount = lists.reduce(
    (total, { list }) => total + list.watches.reduce((sum, item) => sum + item.inboxCount, 0),
    0
  );
  return (
    <nav className="opt-list">
      <div className="opt-head">
        <Title />
        <LoginsMenu logins={logins} mainAvatar={avatars.login} onChange={onLoginsChanged} />
      </div>
      <div className="opt-views">
        <ViewTab view="inbox" current={current} count={inboxCount} onGo={onGo}>
          Inbox
        </ViewTab>
        <ViewTab view="attention" current={current} count={attention} urgent onGo={onGo}>
          Needs you
        </ViewTab>
      </div>
      <WatchListSection
        watches={watches}
        manyOwners={manyOwners}
        avatars={avatars.watches}
        expiries={expiries}
        current={current}
        activeWatchId={activeWatchId}
        onGo={onGo}
      />
      <NavigationFoot
        storage={main.storage}
        schedules={schedules}
        showAvatarNote={
          avatarsLoaded && watches.some(({ watch }) => !avatars.watches[watch.watchId])
        }
      />
      <button
        className={`opt-foot-link ${current === 'transfer' ? 'active' : ''}`}
        aria-current={current === 'transfer' ? 'page' : undefined}
        onClick={() => onGo('transfer')}
      >
        Export or import Watches
      </button>
    </nav>
  );
}

/** The sign-in gate for a console whose main login the browser session no longer verifies. */
const signedOut = (loaded: Loaded): Loaded =>
  loaded.kind === 'ready'
    ? {
        kind: 'failed',
        failure: CommandFailure.make({
          failure: OperationFailure.make({ code: 'IG_NOT_AUTHENTICATED', scope: 'batch' }),
          detail: StoredWatchCount.make({
            count:
              loaded.lists.main.watches.length +
              loaded.lists.main.heldWatches.length +
              (loaded.lists.linked?.watches.length ?? 0),
          }),
        }),
      }
    : loaded;

/** Linked-login failures the Logins section already explains. */
const LINKED_GONE: ReadonlySet<FailureCode> = new Set([
  'IG_LINKED_LOGIN_MISSING',
  'IG_LINKED_LOGIN_ENDED',
]);

const linkedFailureOf = (response: WatchCommandResponse) =>
  response.failure?._tag === 'CommandFailure' && LINKED_GONE.has(response.failure.failure.code)
    ? undefined
    : response.failure;

/**
 * Wraps `start` so a call settles only after the newest call has, since the newest result replaces
 * older ones. Only a call's own load can reject it.
 */
function useNewestLoad<A extends unknown[]>(start: (...args: A) => Promise<void>) {
  const newest = useRef<Promise<void>>(undefined);
  return useCallback(
    async (...args: A) => {
      let awaited = start(...args);
      newest.current = awaited;
      await awaited;
      while (newest.current && newest.current !== awaited) {
        awaited = newest.current;
        await awaited.catch(() => undefined);
      }
    },
    [start]
  );
}

type Viewers = Partial<Record<InstagramLogin, WatchViewer>>;

/** The viewers this browser session already verified, which `WATCH_READ` accepts as they are. */
async function sessionViewers(): Promise<Viewers> {
  const stored = await browser.sessionStorage
    .get(Object.values(VIEWER_KEYS))
    .catch((): Record<string, unknown> => ({}));
  return Object.fromEntries(
    InstagramLogin.literals.flatMap(login =>
      Option.match(decodeCachedViewer(stored[VIEWER_KEYS[login]]), {
        onNone: () => [],
        onSome: viewer => [[login, WatchViewer.make(viewer)]],
      })
    )
  );
}

function useViewerChanges(
  pending: number,
  viewers: RefObject<Viewers>,
  verify: () => Promise<void>
) {
  const observed = useRef<Partial<Record<InstagramLogin, string | undefined>>>({});
  const [observationTick, setObservationTick] = useState(0);
  useEffect(() => {
    const seen = observed.current;
    if (pending > 0 || Object.keys(seen).length === 0) return;
    observed.current = {};
    const changed = InstagramLogin.literals.some(
      login => login in seen && seen[login] !== viewers.current[login]?.accountId
    );
    if (changed) void verify();
  }, [pending, observationTick, viewers, verify]);
  return useCallback((login: InstagramLogin, accountId: string | undefined) => {
    observed.current = { ...observed.current, [login]: accountId };
    setObservationTick(tick => tick + 1);
  }, []);
}

/**
 * Both logins' verified Watch lists. `verify` asks Instagram who each login is, `refresh` rereads
 * the known logins' Watches, and a viewer change another surface records in the browser session is
 * followed. Until the first load starts, `refresh` can read as the viewers this browser session
 * already verified. The linked list is read first, so a session it finds ended shows among the
 * main list's held Watches.
 */
function useWatchList() {
  const [loaded, setLoaded] = useState<Loaded>({ kind: 'loading' });
  const [version, setVersion] = useState(0);
  const [pending, setPending] = useState(0);
  const latest = useRef(0);
  const viewers = useRef<Viewers>({});
  const linkedFailure = useRef<WatchFailure>(undefined);
  const verification = useRef<Promise<void>>(undefined);
  const reverify = useRef(false);

  const readLists = useCallback(
    async (read: (login: InstagramLogin) => Promise<WatchCommandResponse> | undefined) => {
      const request = ++latest.current;
      setPending(count => count + 1);
      try {
        const linked = await read('linked');
        const main = await read('main');
        const linkedState = await linkedLoginState();
        if (request !== latest.current || !main) return;
        if (main.failure) {
          viewers.current = {};
          setLoaded({ kind: 'failed', failure: main.failure });
        } else if (main.result._tag === 'WatchListResult') {
          const linkedList = linked?.result?._tag === 'WatchListResult' ? linked.result : undefined;
          if (linked) linkedFailure.current = linkedFailureOf(linked);
          viewers.current = {
            main: main.result.viewer,
            ...(linkedList ? { linked: linkedList.viewer } : {}),
          };
          setLoaded({
            kind: 'ready',
            lists: {
              main: main.result,
              linked: linkedList,
              linkedFailure: linkedFailure.current,
              linkedState,
            },
          });
        }
        setVersion(current => current + 1);
      } finally {
        setPending(count => count - 1);
      }
    },
    []
  );
  const load = useNewestLoad(readLists);
  const verify = useCallback(() => {
    reverify.current = true;
    if (verification.current) latest.current += 1;
    verification.current ??= (async () => {
      do {
        reverify.current = false;
        await load(login => runCommand(WatchList.make(), login));
      } while (reverify.current);
    })().finally(() => {
      verification.current = undefined;
    });
    return verification.current;
  }, [load]);
  const refresh = useCallback(
    async (session?: Viewers) => {
      await verification.current;
      const known = session && latest.current === 0 ? session : viewers.current;
      if (!known.main) return;
      await load(login => {
        const viewer = known[login];
        return viewer && runRead(WatchList.make(), viewer, login);
      });
    },
    [load]
  );

  const observe = useViewerChanges(pending, viewers, verify);
  useEffect(() => {
    const listener = (changes: StorageChanges) => {
      for (const login of InstagramLogin.literals) {
        const change = changes[VIEWER_KEYS[login]];
        if (!change) continue;
        const next = Option.getOrUndefined(decodeCachedViewer(change.newValue));
        observe(login, next?.accountId);
        if (login !== 'main' || next || !viewers.current.main) continue;
        latest.current += 1;
        viewers.current = {};
        setLoaded(signedOut);
      }
    };
    browser.sessionStorage.onChanged.addListener(listener);
    return () => {
      browser.sessionStorage.onChanged.removeListener(listener);
      reverify.current = false;
      viewers.current = {};
      latest.current += 1;
    };
  }, [observe]);

  return { loaded, version, verify, refresh };
}

export const STORAGE_SETTLE_MS = 250;

const pauseChanged = (changes: StorageChanges) =>
  InstagramLogin.literals.some(login => {
    const ledger = changes[LEDGER_KEYS[login]];
    return (
      ledger &&
      decodeLedger(ledger.oldValue)?.pause?.until !== decodeLedger(ledger.newValue)?.pause?.until
    );
  });

/** The Watches console: navigation, the selected view, and the selected Watch's settings. */
export function Watches() {
  const { loaded, version, verify, refresh } = useWatchList();

  useEffect(() => {
    void sessionViewers().then(refresh).then(verify);
    let away = document.visibilityState !== 'visible' || !document.hasFocus();
    const leave = () => {
      away = true;
    };
    const enter = () => {
      if (document.visibilityState !== 'visible' || !away) return;
      away = false;
      void verify();
    };
    const visibility = () => {
      if (document.visibilityState === 'visible') enter();
      else leave();
    };
    window.addEventListener('blur', leave);
    window.addEventListener('focus', enter);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      window.removeEventListener('blur', leave);
      window.removeEventListener('focus', enter);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [refresh, verify]);

  const ready = loaded.kind === 'ready';
  useEffect(() => {
    if (!ready) return;
    let settle: ReturnType<typeof setTimeout> | undefined;
    const listener = (changes: StorageChanges) => {
      if (settle || !(STORE_KEY in changes || SCHEDULER_KEY in changes || pauseChanged(changes)))
        return;
      settle = setTimeout(() => {
        settle = undefined;
        void refresh();
      }, STORAGE_SETTLE_MS);
    };
    browser.storage.onChanged.addListener(listener);
    void refresh();
    return () => {
      clearTimeout(settle);
      browser.storage.onChanged.removeListener(listener);
    };
  }, [ready, refresh]);

  if (loaded.kind === 'loading') return <p className="opt-gate opt-meta">Loading Watches…</p>;
  if (loaded.kind === 'failed') return <LoginGate failure={loaded.failure} />;
  return (
    <Console
      key={loaded.lists.main.viewer.accountId}
      lists={loaded.lists}
      version={version}
      refresh={refresh}
      verify={verify}
    />
  );
}

/** The cached Avatars of every Watch and the main login's own, reread when `version` changes. */
function useWatchAvatars(viewerId: string, version: number) {
  const [avatars, setAvatars] = useState<WatchAvatarsResponse>();
  useEffect(() => {
    let current = true;
    void sendMessage({ type: 'WATCH_AVATARS', viewerId }).then(next => {
      if (current) setAvatars(previous => ({ ...next, login: next.login ?? previous?.login }));
    });
    return () => {
      current = false;
    };
  }, [viewerId, version]);
  return { images: avatars ?? { watches: {} }, loaded: avatars !== undefined };
}

/** When `login`'s checks run next and what holds them, followed live from storage. */
function useWatchSchedule(list: WatchListResult | undefined, login: InstagramLogin) {
  const viewerId = list?.viewer.accountId;
  const ledgerKey = LEDGER_KEYS[login];
  const [records, setRecords] = useState<{
    scheduler: SchedulerState;
    ledger: LedgerView | undefined;
    at: number;
  }>();
  useEffect(() => {
    if (!viewerId) return;
    let active = true;
    let latest = 0;
    const read = () => {
      const current = ++latest;
      void browser.storage.get([SCHEDULER_KEY, ledgerKey]).then(stored => {
        if (!active || current !== latest) return;
        setRecords({
          scheduler: decodeSchedulerState(stored[SCHEDULER_KEY]),
          ledger: decodeLedger(stored[ledgerKey]),
          at: Date.now(),
        });
      });
    };
    const listener = (changes: StorageChanges) => {
      if (SCHEDULER_KEY in changes || ledgerKey in changes) read();
    };
    browser.storage.onChanged.addListener(listener);
    read();
    return () => {
      active = false;
      browser.storage.onChanged.removeListener(listener);
    };
  }, [viewerId, ledgerKey]);
  const schedule =
    records && viewerId
      ? watchSchedule(records.scheduler, records.ledger, viewerId, records.at, login)
      : list?.schedule;
  const holdEnd = schedule?.cappedUntil ?? schedule?.pausedUntil;
  useEffect(() => {
    if (holdEnd === undefined) return;
    const timer = setTimeout(
      () => setRecords(current => current && { ...current, at: Date.now() }),
      Math.max(0, holdEnd - Date.now())
    );
    return () => clearTimeout(timer);
  }, [holdEnd]);
  return schedule;
}

/** Why one login's unattended checks are not running right now, if something holds them back. */
function ScheduleNotice({ label, schedule }: LoginSchedule) {
  const named = label ? `${label}: ` : '';
  if (schedule.suspended)
    return (
      <p className="opt-banner opt-banner-error">
        <strong>{named}Watches stopped.</strong> Instagram refused the signed-in session. Sign in to
        Instagram again, then return to this page to resume checks.
      </p>
    );
  if (schedule.pausedUntil)
    return (
      <p className="opt-banner opt-banner-error">
        <strong>{named}Watches paused.</strong> Instagram rate limited a Watch request, so Watch
        checks resume <Until at={schedule.cappedUntil ?? schedule.pausedUntil} />. Your own
        downloads still go first.
      </p>
    );
  if (schedule.cappedUntil)
    return (
      <p className="opt-banner">
        <strong>{named}Watches waiting.</strong> Instagram requests in the last hour, your own
        included, reached the hourly limit. Watch checks resume <Until at={schedule.cappedUntil} />,
        or later if more requests are made.
      </p>
    );
  return null;
}

const HELD_DETAIL: Record<HeldWatch['owner'], string> = {
  linked:
    'Your linked login was signed out, so this Watch is paused. Link that login again to resume it.',
  other:
    'Another Instagram login owns this Watch, so it is paused. Sign in to Instagram as that login to resume it.',
};

/** A Watch whose owner is not signed in. It is shown, never changed. */
function HeldDetail({
  item: { owner, watch },
  avatar,
}: {
  item: Extract<PageWatch, { held: true }>;
  avatar: string | undefined;
}) {
  return (
    <>
      <WatchHeading username={watch.username} avatar={avatar} note={OWNER_LABEL[owner]} />
      <p className="opt-banner">
        {HELD_DETAIL[owner]} Or move it to a signed-in login. Its inbox and baselines are kept.
      </p>
    </>
  );
}

/** The selected Watch: its detail as its owner, or what holds it. */
function SelectedWatch({
  item,
  lists,
  avatar,
  version,
  onChanged,
}: {
  item: PageWatch;
  lists: readonly LoginList[];
  avatar: string | undefined;
  version: number;
  onChanged: () => void;
}) {
  if (item.held) return <HeldDetail item={item} avatar={avatar} />;
  const owner = lists.find(({ login }) => login === item.owner);
  return owner ? (
    <WatchDetail
      key={item.watch.watchId}
      owner={owner}
      watch={item.watch}
      avatar={avatar}
      version={version}
      onChanged={onChanged}
    />
  ) : null;
}

/** What holds Watches back right now: the store, each login's schedule, and the last failure. */
function Notices({
  page,
  actionFailure,
  loginNotice,
}: {
  page: PageModel;
  actionFailure: WatchFailure | undefined;
  loginNotice: string | undefined;
}) {
  return (
    <>
      <StorageNotice storage={page.main.storage} />
      {page.schedules.map(schedule => (
        <ScheduleNotice key={schedule.label ?? 'main'} {...schedule} />
      ))}
      {page.linkedFailure && <FailureNotice label="Linked login" failure={page.linkedFailure} />}
      {actionFailure && <FailureNotice failure={actionFailure} />}
      {loginNotice && page.logins.state === 'linked' && <p className="opt-banner">{loginNotice}</p>}
    </>
  );
}

function Feed({
  page,
  current,
  selected,
  avatars,
  actionFailure,
  loginNotice,
  version,
  onGo,
  onRun,
  onSend,
  onChanged,
  onRelinked,
}: {
  page: PageModel;
  current: View;
  selected: PageWatch | undefined;
  avatars: WatchAvatarsResponse['watches'];
  actionFailure: WatchFailure | undefined;
  loginNotice: string | undefined;
  version: number;
  onGo: (view: View) => void;
  onRun: Run;
  onSend: (command: WatchCommand, login: InstagramLogin) => Promise<WatchCommandResponse>;
  onChanged: () => void;
  onRelinked: (notice?: string) => void;
}) {
  const { lists, logins } = page;
  const open = (watchId: string) => onGo({ watchId });
  return (
    <section key={typeof current === 'object' ? current.watchId : current} className="opt-feed">
      <div className="opt-feed-body">
        <Notices page={page} actionFailure={actionFailure} loginNotice={loginNotice} />
        {current === 'attention' && (
          <AttentionView page={page} onRun={onRun} onOpen={open} onRelinked={onRelinked} />
        )}
        {current === 'inbox' && <AllInbox lists={lists} avatars={avatars} version={version} />}
        {current === 'new' && (
          <>
            <h1 className="opt-h1">Add Watch</h1>
            <AddWatchFlow logins={logins} onRun={onRun} onOpen={open} />
          </>
        )}
        {current === 'transfer' && <WatchTransfer lists={lists} logins={logins} onSend={onSend} />}
        {selected && (
          <SelectedWatch
            item={selected}
            lists={lists}
            avatar={avatars[selected.watch.watchId]}
            version={version}
            onChanged={onChanged}
          />
        )}
      </div>
      <InboxActionBar />
    </section>
  );
}

/**
 * Both logins' lists as the page shows them: every Watch with its owner, each login's schedule,
 * and how many things need the person.
 */
function usePageModel({ main, linked, linkedFailure, linkedState }: Lists) {
  const lists = useMemo<readonly LoginList[]>(
    () => [
      { login: 'main', list: main },
      ...(linked ? [{ login: 'linked', list: linked } satisfies LoginList] : []),
    ],
    [main, linked]
  );
  const watches = useMemo(() => pageWatches(lists, main.heldWatches), [lists, main]);
  const mainSchedule = useWatchSchedule(main, 'main') ?? main.schedule;
  const linkedSchedule = useWatchSchedule(linked, 'linked');
  const ownerOf = (watchId: string | undefined) =>
    watches.find(item => item.watch.watchId === watchId);
  const manyOwners = new Set(watches.map(item => item.owner)).size > 1;
  const ownerTagOf = useCallback(
    (watchId: string) =>
      manyOwners ? watches.find(item => item.watch.watchId === watchId)?.owner : undefined,
    [manyOwners, watches]
  );
  return {
    main,
    lists,
    watches,
    linkedFailure,
    ownerOf,
    loginOf: (watchId: string | undefined): InstagramLogin => {
      const item = ownerOf(watchId);
      return item && !item.held ? item.owner : 'main';
    },
    manyOwners,
    ownerTagOf,
    logins: {
      state: linkedState,
      names: { main: main.viewer.username, ...(linked ? { linked: linked.viewer.username } : {}) },
    } satisfies Logins,
    schedules: [
      { label: linked && OWNER_LABEL.main, schedule: mainSchedule },
      ...(linkedSchedule ? [{ label: OWNER_LABEL.linked, schedule: linkedSchedule }] : []),
    ] satisfies LoginSchedule[],
    // Every list counts the shared store's problem, so the page counts it once, from the main list.
    attention: lists.reduce(
      (total, { list }) => total + list.attentionCount - (list.storage.status === 'ok' ? 0 : 1),
      main.storage.status === 'ok' ? 0 : 1
    ),
  };
}

type PageModel = ReturnType<typeof usePageModel>;

function Inspector({
  exporter,
  page,
  selected,
  onSave,
  onRun,
  onSend,
  onDeleted,
}: {
  exporter: ReturnType<typeof useInboxConsole>;
  page: PageModel;
  selected: PageWatch | undefined;
  onSave: Run;
  onRun: Run;
  onSend: (command: WatchCommand, login: InstagramLogin) => Promise<WatchCommandResponse>;
  onDeleted: () => void;
}) {
  if (exporter.editing) return <InboxExportControls value={exporter} />;
  const peek = exporter.peeked && (
    <InboxPeek entry={exporter.peeked} thumbnails={exporter.thumbnails} />
  );
  if (!selected) return peek ?? <p className="opt-meta">Pick a Watch on the left to change it.</p>;
  const runAs: InstagramLogin = selected.held ? 'main' : selected.owner;
  const destinations = page.lists.flatMap(({ login, list }) =>
    !selected.held && login === selected.owner ? [] : [{ login, username: list.viewer.username }]
  );
  return (
    <Fragment key={selected.watch.watchId}>
      {peek}
      <WatchSettings
        watch={selected.watch}
        onSave={command => onSave(command, runAs)}
        onRun={command => onRun(command, runAs)}
        onDeleted={onDeleted}
      />
      <MoveWatch watch={selected.watch} destinations={destinations} onSend={onSend} />
    </Fragment>
  );
}

function Console({
  lists,
  version,
  refresh,
  verify,
}: {
  lists: Lists;
  version: number;
  refresh: () => Promise<void>;
  verify: () => Promise<void>;
}) {
  const page = usePageModel(lists);
  const { main, ownerOf, ownerTagOf, attention } = page;
  const exporter = useInboxConsole(
    page.lists.map(({ list }) => list.viewer.accountId).join(),
    refresh,
    page.loginOf,
    watchId => !!ownerOf(watchId)
  );
  const { images: avatars, loaded: avatarsLoaded } = useWatchAvatars(
    main.viewer.accountId,
    version
  );
  const [view, setView] = useState<View | undefined>(linkedView);
  const [actionFailure, setActionFailure] = useState<WatchFailure>();
  const [loginNotice, setLoginNotice] = useState<string>();
  const known = typeof view === 'object' && !ownerOf(view.watchId) ? undefined : view;
  const current = known ?? (attention > 0 ? 'attention' : 'inbox');
  const selected = typeof current === 'object' ? ownerOf(current.watchId) : undefined;

  const go = (next: View) => {
    if (exporter.editing) exporter.closeEditor();
    exporter.clearRestored();
    setActionFailure(undefined);
    setLoginNotice(undefined);
    exporter.peek(undefined);
    setView(next);
  };
  const send = async (command: WatchCommand, login: InstagramLogin) => {
    const response = await runCommand(command, login);
    setActionFailure(response.failure);
    await refresh();
    return response;
  };
  /** Saves a Watch setting, whose row shows the outcome instead of the banner. */
  const save: Run = async (command, login) => {
    setActionFailure(undefined);
    const { failure } = await runCommand(command, login);
    await refresh();
    return failure;
  };
  const run: Run = async (command, login) => {
    const response = await send(command, login);
    if (!response.failure && response.result._tag === 'WatchAddResult') {
      exporter.clearRestored();
      setView({ watchId: response.result.watch.watchId });
    }
    return response.failure;
  };

  return (
    <OwnerTagContext.Provider value={ownerTagOf}>
      <InboxExportContext.Provider value={exporter}>
        <div className={`opt-console${exporter.editing ? ' editing' : ''}`}>
          <Navigation
            page={page}
            avatars={avatars}
            avatarsLoaded={avatarsLoaded}
            version={version}
            current={current}
            activeWatchId={selected?.watch.watchId}
            onGo={go}
            onLoginsChanged={() => {
              setLoginNotice(undefined);
              void verify();
            }}
          />

          <Feed
            page={page}
            current={current}
            selected={selected}
            avatars={avatars.watches}
            actionFailure={actionFailure}
            loginNotice={loginNotice}
            version={version}
            onGo={go}
            onRun={run}
            onSend={send}
            onChanged={() => void refresh()}
            onRelinked={notice => {
              setLoginNotice(notice);
              void verify();
            }}
          />

          <section className="opt-inspector">
            <Inspector
              exporter={exporter}
              page={page}
              selected={selected}
              onSave={save}
              onRun={run}
              onSend={send}
              onDeleted={() => go('inbox')}
            />
          </section>
        </div>
      </InboxExportContext.Provider>
    </OwnerTagContext.Provider>
  );
}
