import { useEffect, useState, type CSSProperties } from 'react';
import { colorsFromArtwork, DEFAULT_COLORS } from '../lib/artwork';
import { useNow } from '../lib/device';
import { formatTrackTime } from '../lib/format';
import { useSettings } from '../lib/settings';
import { nextTrack, player, previousTrack, progressNow, togglePlay, type Playback } from '../lib/spotify';
import { spotifyTokens, startSpotifyLogin } from '../lib/spotify-auth';
import { useStore } from '../lib/store';
import { NextIcon, OpenIcon, PauseIcon, PlayIcon, PrevIcon } from './Icons';

const SPOTIFY_APP = 'spotify://';

export function SpotifyCard({ onSetup }: { onSetup(): void }) {
  const { spotifyClientId } = useSettings();
  const tokens = useStore(spotifyTokens);
  const { kind, playback, notice } = useStore(player);
  const linked = tokens !== null && tokens.clientId === spotifyClientId;
  const track = linked ? (playback?.track ?? null) : null;
  const colors = useArtworkColors(track?.artUrl ?? null);
  const style = { '--from': colors.from, '--to': colors.to } as CSSProperties;

  if (!linked) {
    return (
      <section className="card music music--empty" style={style} aria-label="Spotify">
        <div className="music-text">
          <small>SPOTIFY</small>
          <strong>Spotifyとつなぐ</strong>
          <span>再生中の曲がここに出て、操作もできます</span>
        </div>
        <button type="button" className="primary" onClick={() => (spotifyClientId ? void startSpotifyLogin() : onSetup())}>
          {spotifyClientId ? 'つなぐ' : '設定する'}
        </button>
      </section>
    );
  }

  const isPlaying = kind === 'active' && !!playback?.isPlaying;
  const title = playback?.isAd ? '広告' : (track?.title ?? (kind === 'loading' ? '読み込み中…' : '再生していません'));
  const idle = kind === 'inactive' && !track ? '再生を押すか、右上からSpotifyで曲を選んでください' : null;
  const message = notice ?? idle;

  return (
    <section className="card music" style={style} aria-label="Spotify">
      <div className="music-info">
        {track?.artUrl ? <img className="art" src={track.artUrl} alt="" /> : <div className="art art--none" />}
        <div className="music-text">
          <small>SPOTIFY</small>
          <strong>{title}</strong>
          <span className={message ? 'music-notice' : undefined}>{message ?? track?.artist}</span>
        </div>
        <a className="music-open" href={track?.uri ?? SPOTIFY_APP} aria-label="Spotifyを開く">
          <OpenIcon />
        </a>
      </div>

      <div className="music-controls">
        <button type="button" onClick={() => void previousTrack()} aria-label="前の曲">
          <PrevIcon />
        </button>
        <button type="button" className="music-main" onClick={() => void togglePlay()} aria-label={isPlaying ? '一時停止' : '再生'}>
          {isPlaying ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button type="button" onClick={() => void nextTrack()} aria-label="次の曲">
          <NextIcon />
        </button>
      </div>

      <Progress playback={playback} active={isPlaying} />
    </section>
  );
}

function Progress({ playback, active }: { playback: Playback | null; active: boolean }) {
  const now = useNow(1_000, active);
  const duration = playback?.track?.durationMs ?? 0;
  const position = playback ? progressNow(playback, Math.max(now, playback.at)) : 0;
  return (
    <div className="progress">
      <time>{duration ? formatTrackTime(position) : '-:--'}</time>
      <div className="progress-line">
        <i style={{ transform: `scaleX(${duration ? position / duration : 0})` }} />
      </div>
      <time>{duration ? formatTrackTime(duration) : '-:--'}</time>
    </div>
  );
}

function useArtworkColors(url: string | null) {
  const [colors, setColors] = useState(DEFAULT_COLORS);
  useEffect(() => {
    if (!url) {
      setColors(DEFAULT_COLORS);
      return;
    }
    let current = true;
    void colorsFromArtwork(url).then((c) => current && setColors(c));
    return () => {
      current = false;
    };
  }, [url]);
  return colors;
}
