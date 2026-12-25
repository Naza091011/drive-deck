import { useEffect, useState } from 'react';
import { ClaudeBar, ClaudePanel } from './components/ClaudePanel';
import { LocationHelp } from './components/Location';
import { MapCard } from './components/MapCard';
import { SearchSheet } from './components/SearchSheet';
import { SettingsSheet, type SettingsSection } from './components/SettingsSheet';
import { SpotifyCard } from './components/SpotifyCard';
import { ToastView } from './components/ToastView';
import { useVisibleHeight, useWakeLock } from './lib/device';
import { resumeGeo } from './lib/geo';
import { startPlayer } from './lib/spotify';
import { useTrip } from './lib/trip';

type Overlay = { name: 'search' } | { name: 'location' } | { name: 'settings'; section: SettingsSection | null } | null;

export function App() {
  const [asking, setAsking] = useState(false);
  const [overlay, setOverlay] = useState<Overlay>(null);
  const keyboard = useVisibleHeight();
  useWakeLock();

  useEffect(startPlayer, []);
  useEffect(resumeGeo, []);

  const { drivingSince } = useTrip();
  useEffect(() => void (drivingSince && setAsking(false)), [drivingSince]); // 走り始めたら地図を大きくする

  const close = () => setOverlay(null);
  const settings = (section: SettingsSection | null = null) => setOverlay({ name: 'settings', section });
  const locationHelp = () => setOverlay({ name: 'location' });

  return (
    <main className={['app', asking && 'app--asking', keyboard && 'app--keyboard'].filter(Boolean).join(' ')}>
      <MapCard
        compact={asking}
        onSearch={() => setOverlay({ name: 'search' })}
        onSettings={() => settings()}
        onLocationHelp={locationHelp}
      />
      {asking ? (
        <ClaudePanel onClose={() => setAsking(false)} onSetup={() => settings('claude')} onLocationHelp={locationHelp} />
      ) : (
        <div className="deck">
          <SpotifyCard onSetup={() => settings('spotify')} />
          <ClaudeBar onOpen={() => setAsking(true)} />
        </div>
      )}
      {overlay?.name === 'search' && <SearchSheet onClose={close} />}
      {overlay?.name === 'location' && <LocationHelp onClose={close} />}
      {overlay?.name === 'settings' && <SettingsSheet section={overlay.section} onClose={close} />}
      <ToastView />
    </main>
  );
}
