import { useState } from 'react';
import type { InstagramLogin } from '@gramgrab/protocol';
import type { LinkRefusalReason } from '../messaging/contracts.ts';
import { sendMessage } from '../messaging/send.ts';
import { hasLinked, type Logins } from '../popup/login-picker.tsx';
import { Avatar } from './avatar.tsx';
import { OWNER_LABEL } from './owners.tsx';

const REFUSAL: Record<LinkRefusalReason, string> = {
  'main-unverified':
    'GramGrab could not confirm your main login, so it cannot tell the two apart. Sign in to Instagram in this window, then link again.',
  'incognito-not-allowed':
    "Allow GramGrab in Incognito on the browser's extensions page, then link again.",
  'no-incognito-window':
    'No Incognito window is open. Open one, sign in to the other account on instagram.com there, then link again.',
  'not-signed-in':
    'Your Incognito window is not signed in to Instagram. Open instagram.com there, sign in to the other account, then link again.',
  'not-verified':
    'Instagram did not confirm that login. Sign in again in the Incognito window, then link again.',
  'same-login':
    'That Incognito window is signed in to your main login. Sign in to a different account there.',
};

/** The linked login's state has loaded, and this browser can link one. */
const canLink = ({ state }: Logins) => state !== undefined && state !== 'unsupported';

const loginName = (login: InstagramLogin, { state, names }: Logins) => {
  if (login === 'linked' && state === 'ended') return 'Signed out';
  const name = names[login];
  return name ? `@${name}` : OWNER_LABEL[login];
};

/**
 * A login's Avatar, hidden from assistive tech since the username beside it names the login. Only
 * the main login's picture is cached, and an ended login's is greyed.
 */
function LoginAvatar({
  login,
  logins,
  mainAvatar,
}: {
  login: InstagramLogin;
  logins: Logins;
  mainAvatar?: string;
}) {
  const avatar = (
    <Avatar
      src={login === 'main' ? mainAvatar : undefined}
      username={logins.names[login] ?? OWNER_LABEL[login]}
      size="sm"
    />
  );
  const ended = login === 'linked' && logins.state === 'ended';
  return (
    <span
      className={ended ? 'opt-login-avatar opt-login-ended' : 'opt-login-avatar'}
      aria-hidden="true"
    >
      {avatar}
    </span>
  );
}

const ENDED_STEPS =
  'Its Watches are paused. Sign in to it in an Incognito window, then link this login again.';

/**
 * Link and Unlink for the second login, one at a time. `notice` names the login a link added or says
 * why it could not, and `onChange` runs after either with that notice.
 */
function useLoginActions(onChange: (notice?: string) => void) {
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string>();
  const link = async () => {
    setBusy(true);
    const response = await sendMessage({ type: 'LINK_LOGIN' });
    setBusy(false);
    if (response._tag === 'refused') return setNotice(REFUSAL[response.reason]);
    const linked = `Linked @${response.username}. You can close the Incognito window, but do not log out of it.`;
    setNotice(linked);
    onChange(linked);
  };
  const unlink = async () => {
    setBusy(true);
    await sendMessage({ type: 'UNLINK_LOGIN' });
    setBusy(false);
    setNotice(undefined);
    onChange();
  };
  return { busy, notice, link, unlink };
}

/**
 * The Needs you item for a linked login Instagram signed out while it still owns Watches. A link
 * removes the item, so `onChange` gets the notice to show elsewhere.
 */
export function LinkedLoginEnded({ onChange }: { onChange: (notice?: string) => void }) {
  const { busy, notice, link } = useLoginActions(onChange);
  return (
    <div className="opt-line opt-row opt-top">
      <div className="opt-grow">
        <strong>Your linked login was signed out.</strong>
        <span className="opt-meta">{ENDED_STEPS}</span>
        {notice && <span className="opt-meta">{notice}</span>}
      </div>
      <button className="opt-btn" disabled={busy} onClick={() => void link()}>
        Link this login again
      </button>
    </div>
  );
}

/**
 * Each login's full username, then Link or Unlink for the second one (Beta). `onChange` runs after
 * a link or unlink. Hidden where the browser cannot link a login.
 */
export function LoginsPanel({
  logins,
  mainAvatar,
  onChange,
}: {
  logins: Logins;
  mainAvatar?: string;
  onChange: () => void;
}) {
  const { state, names } = logins;
  const { busy, notice, link, unlink } = useLoginActions(onChange);
  const shown: readonly InstagramLogin[] = hasLinked(logins)
    ? ['main', 'linked']
    : names.main
      ? ['main']
      : [];
  if (!canLink(logins)) return null;

  return (
    <div className="opt-logins">
      <span className="opt-label">
        Logins <span className="opt-beta">Beta</span>
      </span>
      {shown.length > 0 && (
        <ul className="opt-login-names">
          {shown.map(login => (
            <li key={login}>
              <LoginAvatar login={login} logins={logins} mainAvatar={mainAvatar} />
              <span className="opt-grow">
                <span className="opt-meta">{OWNER_LABEL[login]} login</span>
                {loginName(login, logins)}
              </span>
            </li>
          ))}
        </ul>
      )}
      {state === 'ended' && (
        <p className="opt-banner opt-banner-error">
          <strong>Your linked login was signed out.</strong> {ENDED_STEPS}
        </p>
      )}
      {state === 'unlinked' && (
        <p className="opt-meta">
          To fetch and watch accounts only another Instagram login can see, sign in to it in an
          Incognito window, then link it here.
        </p>
      )}
      <div className="opt-login-actions">
        {state !== 'linked' && (
          <button className="opt-btn" disabled={busy} onClick={() => void link()}>
            {state === 'ended' ? 'Link this login again' : 'Link a second login'}
          </button>
        )}
        {state !== 'unlinked' && (
          <button className="opt-btn opt-danger" disabled={busy} onClick={() => void unlink()}>
            Unlink
          </button>
        )}
      </div>
      {notice && <p className="opt-meta">{notice}</p>}
    </div>
  );
}

/**
 * The sidebar's Logins control. Closed, it names both logins; open, it shows `LoginsPanel`. Where
 * the browser cannot link a login, it only names the main one.
 */
export function LoginsMenu({
  logins,
  mainAvatar,
  onChange,
}: {
  logins: Logins;
  mainAvatar?: string;
  onChange: () => void;
}) {
  const { state } = logins;
  const linked = hasLinked(logins);
  const mainName = loginName('main', logins);
  const linkedName = loginName('linked', logins);
  const named = (
    <>
      <span className="opt-avatar-stack">
        <LoginAvatar login="main" logins={logins} mainAvatar={mainAvatar} />
        {linked && <LoginAvatar login="linked" logins={logins} mainAvatar={mainAvatar} />}
      </span>
      <span className="opt-grow">
        <span className="opt-name" title={mainName}>
          {mainName}
        </span>
        {linked && (
          <span className="opt-meta opt-name" title={linkedName}>
            {state === 'ended' ? '+ signed out' : `+ ${linkedName}`}
          </span>
        )}
      </span>
      {state === 'ended' && <span className="opt-dot" />}
    </>
  );
  if (!canLink(logins)) return <div className="opt-logins-menu opt-logins-summary">{named}</div>;
  return (
    <details className="opt-logins-menu">
      <summary className="opt-logins-summary">
        {named}
        <span className="opt-caret" aria-hidden="true">
          ▾
        </span>
      </summary>
      <LoginsPanel logins={logins} mainAvatar={mainAvatar} onChange={onChange} />
    </details>
  );
}
