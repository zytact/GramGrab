import { useEffect, useState } from 'react';
import { browser } from '../lib/browser';
import { Icon, type IconName } from '../ui/icon';
import { attentionCount } from '../watch/attention';

export type PopupScreen = 'home' | 'whatsapp' | 'history';

function NavigationButton({
  icon,
  label,
  current,
  badge = 0,
  onClick,
}: {
  icon: IconName;
  label: string;
  current: boolean;
  badge?: number;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={current ? 'page' : undefined}
      aria-label={badge > 0 ? `${label}, ${badge} need you` : undefined}
      onClick={onClick}
    >
      <Icon name={icon} />
      {label}
      {badge > 0 && <em>{badge}</em>}
    </button>
  );
}

export function AppNavigation({
  screen,
  showWhatsApp,
  onChange,
}: {
  screen: PopupScreen;
  showWhatsApp: boolean;
  onChange: (screen: PopupScreen) => void;
}) {
  const [attention, setAttention] = useState(0);
  useEffect(() => {
    void attentionCount().then(setAttention);
  }, []);
  return (
    <nav className="app-navigation" aria-label="GramGrab">
      <NavigationButton
        icon="home"
        label="Home"
        current={screen === 'home'}
        onClick={() => onChange('home')}
      />
      {showWhatsApp && (
        <NavigationButton
          icon="status"
          label="WhatsApp"
          current={screen === 'whatsapp'}
          onClick={() => onChange('whatsapp')}
        />
      )}
      <NavigationButton
        icon="watches"
        label="Watches"
        current={false}
        badge={attention}
        onClick={() => void browser.runtime.openOptionsPage()}
      />
      <NavigationButton
        icon="history"
        label="History"
        current={screen === 'history'}
        onClick={() => onChange('history')}
      />
    </nav>
  );
}
