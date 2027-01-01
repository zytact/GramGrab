import type { ReactNode } from 'react';
import type { InstagramLogin } from '@gramgrab/protocol';
import { browser } from '../lib/browser';
import { Icon } from '../ui/icon';
import { LinkLoginEntry, LoginPicker, type Logins } from './login-picker';
import { useWatchRings, WatchRings } from './watch-rings';

type FetchTarget = 'source' | 'instants';

const Spinner = () => <span className="btn-spinner" aria-hidden="true" />;

function SourceField({
  url,
  detected,
  busy,
  fetching,
  onUrlChange,
  onUrlSettled,
  onFetch,
}: {
  url: string;
  detected: boolean;
  busy: boolean;
  fetching: boolean;
  onUrlChange: (url: string) => void;
  onUrlSettled: () => void;
  onFetch: () => void;
}) {
  const ready = !busy && url.trim() !== '';
  return (
    <>
      <div className={`fetch-row${detected ? ' detected' : ''}`}>
        <input
          id="source-url"
          className="url-input"
          type="url"
          aria-label="Instagram source URL"
          placeholder="Paste an Instagram URL…"
          value={url}
          disabled={busy}
          onChange={event => onUrlChange(event.currentTarget.value)}
          onBlur={onUrlSettled}
          onKeyDown={event => event.key === 'Enter' && ready && onFetch()}
        />
        <button type="button" onClick={onFetch} disabled={!ready} aria-busy={fetching}>
          {fetching ? <Spinner /> : <Icon name="next" />}
          <span className="visually-hidden">{fetching ? 'Fetching…' : 'Fetch Media'}</span>
        </button>
      </div>
      {detected && (
        <p className="detected-hint">Instagram URL detected. Press the arrow to fetch.</p>
      )}
    </>
  );
}

function InstantsAction({
  busy,
  loading,
  onLoad,
}: {
  busy: boolean;
  loading: boolean;
  onLoad: () => void;
}) {
  return (
    <button
      type="button"
      className="home-action instants-btn"
      aria-label={loading ? 'Loading Instants…' : 'Load Instants'}
      aria-describedby="instants-note"
      aria-busy={loading}
      onClick={onLoad}
      disabled={busy}
    >
      {loading ? <Spinner /> : <Icon name="instants" />}
      <span>
        {loading ? 'Loading Instants…' : 'Load Instants'}
        <small id="instants-note">Photos and videos from friends, gone within 24 hours</small>
      </span>
    </button>
  );
}

function WatchAction() {
  return (
    <button
      type="button"
      className="home-action"
      onClick={() => void browser.runtime.openOptionsPage()}
    >
      <Icon name="plus" />
      <span>
        Watch an account
        <small>New Posts and Stories collect in an inbox</small>
      </span>
    </button>
  );
}

export function ReturnToResults({
  count,
  busy,
  onReturn,
}: {
  count: number;
  busy: boolean;
  onReturn: () => void;
}) {
  return (
    <div className="home-actions">
      <button type="button" className="home-action" onClick={onReturn} disabled={busy}>
        <Icon name="image" />
        <span>
          Back to {count === 1 ? 'your item' : `your ${count} items`}
          <small>Your edits stay until you fetch something else</small>
        </span>
      </button>
    </div>
  );
}

export function HomeScreen({
  url,
  detected,
  busy,
  fetching,
  logins,
  login,
  onLogin,
  onUrlChange,
  onUrlSettled,
  onFetch,
  headerAction,
  children,
}: {
  url: string;
  detected: boolean;
  busy: boolean;
  fetching: FetchTarget | undefined;
  logins: Logins;
  login: InstagramLogin;
  onLogin: (login: InstagramLogin) => void;
  onUrlChange: (url: string) => void;
  onUrlSettled: () => void;
  onFetch: (target: FetchTarget) => void;
  headerAction: ReactNode;
  children: ReactNode;
}) {
  const shown = useWatchRings();
  const hasRings = shown !== undefined && shown.rings.length > 0;
  return (
    <div className="home-screen">
      <header className="screen-header">
        <h1>{hasRings ? 'From your Watches' : 'Save from Instagram'}</h1>
        {headerAction}
      </header>
      {hasRings && <WatchRings rings={shown.rings} avatars={shown.avatars} />}
      <SourceField
        url={url}
        detected={detected}
        busy={busy}
        fetching={fetching === 'source'}
        onUrlChange={onUrlChange}
        onUrlSettled={onUrlSettled}
        onFetch={() => onFetch('source')}
      />
      {children}
      <div className="home-actions">
        <InstantsAction
          busy={busy}
          loading={fetching === 'instants'}
          onLoad={() => onFetch('instants')}
        />
        {shown && !shown.watching && <WatchAction />}
      </div>
      <div className="home-login">
        <LinkLoginEntry logins={logins} />
        <LoginPicker logins={logins} login={login} disabled={busy} onChange={onLogin} />
      </div>
    </div>
  );
}
