import { useEffect, useState } from 'react';
import { ClaudeBar, ClaudePanel } from './components/ClaudePanel';
import { MapCard } from './components/MapCard';
import { SearchSheet } from './components/SearchSheet';
import { SettingsSheet, type SettingsSection } from './components/SettingsSheet';
import { SpotifyCard } from './components/SpotifyCard';
import { ToastView } from './components/ToastView';
import { useVisibleHeight, useWakeLock } from './lib/device';
import { startGeo } from './lib/geo';
import { useSettings } from './lib/settings';
import { startPlayer } from './lib/spotify';

type Overlay = { name: 'search' } | { name: 'settings'; section: SettingsSection | null } | null;

export function App() {
  const [asking, setAsking] = useState(false);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const keyboard = useVisibleHeight();
  useWakeLock();

  useEffect(startPlayer, []);

  // 開いた瞬間ではなく、使う場面になってから位置情報の許可を求める
  const needsLocation = useSettings().googleKey !== '' || asking;
  useEffect(() => {
    if (needsLocation) startGeo();
  }, [needsLocation]);

  const close = () => setOverlay(null);
  const settings = (section: SettingsSection | null = null) => setOverlay({ name: 'settings', section });

  return (
    <main className={['app', asking && 'app--asking', keyboard && 'app--keyboard'].filter(Boolean).join(' ')}>
      <MapCard compact={asking} onSearch={() => setOverlay({ name: 'search' })} onSettings={() => settings()} />
      {asking ? (
        <ClaudePanel onClose={() => setAsking(false)} onSetup={() => settings('claude')} />
      ) : (
        <div className="deck">
          <SpotifyCard onSetup={() => settings('spotify')} />
          <ClaudeBar onOpen={() => setAsking(true)} />
        </div>
      )}
      {overlay?.name === 'search' && <SearchSheet onClose={close} />}
      {overlay?.name === 'settings' && <SettingsSheet section={overlay.section} onClose={close} />}
      <ToastView />
    </main>
  );
}
