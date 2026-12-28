import { useEffect, useState } from 'react';
import { ClaudePanel } from './components/ClaudePanel';
import { LabelSheet, type LabelTarget } from './components/LabelSheet';
import { LocationHelp } from './components/Location';
import { MapCard } from './components/MapCard';
import { Deck, MusicPanel, type MusicTab } from './components/Music';
import { NavPanel } from './components/NavPanel';
import { SearchSheet } from './components/SearchSheet';
import { SettingsSheet, type SettingsSection } from './components/SettingsSheet';
import { ToastView } from './components/ToastView';
import { chat } from './lib/chat';
import { useIslandSide, useVisibleHeight, useWakeLock } from './lib/device';
import { startDrive } from './lib/drive';
import { resumeGeo } from './lib/geo';
import { startPlayer } from './lib/spotify';
import { useStore } from './lib/store';
import { useThemeSwitch } from './lib/theme';
import { useTrip } from './lib/trip';

type Overlay = { name: 'search' } | { name: 'location' } | { name: 'settings'; section: SettingsSection | null } | null;
/** 地図を残したまま、下（横向きでは右）に開く画面 */
type Panel = { name: 'claude' } | { name: 'music'; tab: MusicTab } | null;

export function App() {
  const [panel, setPanel] = useState<Panel>(null);
  const [overlay, setOverlay] = useState<Overlay>(null);
  /** ラベルを付けている場所。設定の上にも重ねて開く。 */
  const [naming, setNaming] = useState<LabelTarget | null>(null);
  const keyboard = useVisibleHeight();
  const { busy } = useStore(chat);
  useWakeLock();
  useThemeSwitch();
  useIslandSide();

  useEffect(startPlayer, []);
  useEffect(resumeGeo, []);
  useEffect(startDrive, []);

  const { drivingSince } = useTrip();
  useEffect(() => void (drivingSince && setPanel(null)), [drivingSince]); // 走り始めたら地図を大きくする

  const close = () => setOverlay(null);
  const closePanel = () => setPanel(null);
  const search = () => setOverlay({ name: 'search' });
  const settings = (section: SettingsSection | null = null) => setOverlay({ name: 'settings', section });
  const locationHelp = () => setOverlay({ name: 'location' });

  return (
    <main className={['app', panel && 'app--panel', keyboard && 'app--keyboard'].filter(Boolean).join(' ')}>
      <NavPanel compact={panel !== null} onSearch={search} onSettings={() => settings()} onLabel={setNaming} />
      <MapCard compact={panel !== null} onSearch={search} onSettings={() => settings('map')} onLocationHelp={locationHelp} />
      {panel === null ? (
        <Deck
          busy={busy}
          onMusic={(tab) => setPanel({ name: 'music', tab })}
          onClaude={() => setPanel({ name: 'claude' })}
          onSetup={() => settings('spotify')}
        />
      ) : panel.name === 'claude' ? (
        <ClaudePanel onClose={closePanel} onSetup={() => settings('claude')} onLocationHelp={locationHelp} />
      ) : (
        <MusicPanel tab={panel.tab} onClose={closePanel} onSetup={() => settings('spotify')} />
      )}
      {overlay?.name === 'search' && <SearchSheet onClose={close} onLabel={setNaming} onImport={() => settings('labels')} />}
      {overlay?.name === 'location' && <LocationHelp onClose={close} />}
      {overlay?.name === 'settings' && <SettingsSheet section={overlay.section} onClose={close} onLabel={setNaming} />}
      {naming && <LabelSheet place={naming} onClose={() => setNaming(null)} />}
      <ToastView />
    </main>
  );
}
