import { createRoot } from 'react-dom/client';
import '@fontsource/dotgothic16/400.css';
import '@fontsource-variable/doto/full.css';
import './styles.css';
import { App } from './App';
import { LoginHandoff } from './components/LoginHandoff';
import { finishSpotifyLogin } from './lib/spotify-auth';
import { showToast } from './lib/toast';

const root = createRoot(document.getElementById('root')!);

async function start(): Promise<void> {
  const returned = await finishSpotifyLogin(new URL(location.href));
  if (returned.kind === 'handoff') {
    root.render(<LoginHandoff code={returned.code} />);
    return;
  }
  if (returned.kind !== 'none') {
    history.replaceState(null, '', location.pathname); // 使い終わったコードをアドレスから消す
    showToast({ message: returned.kind === 'linked' ? 'Spotifyとつながりました' : returned.message });
  }
  root.render(<App />);
}

void start();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  void navigator.serviceWorker.register('./sw.js').catch(() => {});
}
