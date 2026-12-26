import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useSettings } from '../lib/settings';
import { nextTrack, player, playThis, previousTrack, togglePlay, type PlayTarget } from '../lib/spotify';
import { SpotifyError } from '../lib/spotify-api';
import { canBrowseLibrary, spotifyTokens, startSpotifyLogin } from '../lib/spotify-auth';
import { LIKED, loadPlaylists, loadSongs, searchMusic, type Collection, type Found, type Song } from '../lib/spotify-library';
import { useStore } from '../lib/store';
import { showToast } from '../lib/toast';
import { BackIcon, ChevronDownIcon, DotStar, HeartIcon, ListIcon, NextIcon, NoteIcon, OpenIcon, PauseIcon, PlayIcon, PrevIcon, SearchIcon, ShuffleIcon } from './Icons';

const SPOTIFY_APP = 'spotify://';

export type MusicTab = 'playlists' | 'search';

function useSpotify() {
  const { spotifyClientId } = useSettings();
  const tokens = useStore(spotifyTokens);
  const linked = tokens !== null && tokens.clientId === spotifyClientId;
  return { linked, configured: spotifyClientId !== '', canBrowse: linked && canBrowseLibrary(tokens) };
}

/** 流し始める。再生できる機器がなければ、Spotify を開くよう案内する。 */
async function start(target: PlayTarget, done: () => void): Promise<void> {
  done();
  if (await playThis(target)) return;
  showToast(
    { message: 'Spotifyが起きていません。一度開いて再生すると、ここから選べます。', action: { label: '開く', href: target.contextUri ?? SPOTIFY_APP } },
    15_000,
  );
}

/* ---------- いつも出ている部分 ---------- */

/** 再生中の曲と操作のボタン。曲名を押すとプレイリストが開く。 */
export function PlayerRow({ onOpen, onSetup }: { onOpen?(): void; onSetup(): void }) {
  const { linked, configured } = useSpotify();
  const { kind, playback, notice } = useStore(player);
  if (!linked) {
    return (
      <section className="player player--empty" aria-label="Spotify">
        <p className="player-text">
          <strong>Spotifyとつなぐ</strong>
          <span>曲を選んだり、操作したりできます</span>
        </p>
        <button type="button" className="primary" onClick={() => (configured ? void startSpotifyLogin() : onSetup())}>
          {configured ? 'つなぐ' : '設定する'}
        </button>
      </section>
    );
  }
  const track = playback?.track ?? null;
  const isPlaying = kind === 'active' && !!playback?.isPlaying;
  const title = playback?.isAd ? '広告' : (track?.title ?? (kind === 'loading' ? '読み込み中…' : '再生していません'));
  const info = (
    <>
      {track?.artUrl ? <img className="art" src={track.artUrl} alt="" /> : <span className="art art--none"><NoteIcon /></span>}
      <span className="player-text">
        <strong>{title}</strong>
        <span className={notice ? 'player-notice' : undefined}>
          {notice ?? track?.artist ?? 'プレイリストから選べます'}
          {!notice && track && <span className="player-from">・Spotify</span>}
        </span>
      </span>
    </>
  );
  return (
    <section className="player" aria-label="Spotify">
      {onOpen ? (
        <button type="button" className="player-info" onClick={onOpen} aria-label={`${title}。プレイリストを開く`}>
          {info}
        </button>
      ) : (
        <div className="player-info">{info}</div>
      )}
      <div className="player-controls">
        <button type="button" onClick={() => void previousTrack()} aria-label="前の曲">
          <PrevIcon />
        </button>
        <button type="button" className="player-main" onClick={() => void togglePlay()} aria-label={isPlaying ? '一時停止' : '再生'}>
          {isPlaying ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button type="button" onClick={() => void nextTrack()} aria-label="次の曲">
          <NextIcon />
        </button>
      </div>
    </section>
  );
}

/** 画面の下（横向きでは右下）にいつもある操作の列 */
export function Deck({ busy, onMusic, onClaude, onSetup }: { busy: boolean; onMusic(tab: MusicTab): void; onClaude(): void; onSetup(): void }) {
  return (
    <div className="deck">
      <PlayerRow onOpen={() => onMusic('playlists')} onSetup={onSetup} />
      <div className="deck-buttons">
        <button type="button" onClick={() => onMusic('playlists')}>
          <ListIcon />
          プレイリスト
        </button>
        <button type="button" onClick={() => onMusic('search')}>
          <SearchIcon />
          曲を検索
        </button>
        <button type="button" onClick={onClaude} aria-label="Claudeに聞く">
          <DotStar className={busy ? 'is-thinking' : undefined} />
          Claude
        </button>
      </div>
    </div>
  );
}

/* ---------- 曲を選ぶ画面 ---------- */

type Loaded<T> = { kind: 'loading' } | { kind: 'done'; data: T } | { kind: 'failed'; error: unknown };

/** `work` の結果を画面に出す。key が変わるたびにやり直す。 */
function useLoad<T>(key: string, work: () => Promise<T>): [Loaded<T>, () => void] {
  const [state, setState] = useState<Loaded<T>>({ kind: 'loading' });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let current = true;
    setState({ kind: 'loading' });
    work().then(
      (data) => current && setState({ kind: 'done', data }),
      (error: unknown) => {
        console.warn('Spotify から読み込めませんでした', error);
        if (current) setState({ kind: 'failed', error });
      },
    );
    return () => {
      current = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- key が同じなら、結果も同じ
  }, [key, attempt]);
  return [state, () => setAttempt((n) => n + 1)];
}

export function MusicPanel({ tab: first, onClose, onSetup }: { tab: MusicTab; onClose(): void; onSetup(): void }) {
  const { linked, configured, canBrowse } = useSpotify();
  const [tab, setTab] = useState(first);
  const [opened, setOpened] = useState<Collection | null>(null);
  const [found, setFound] = useState<{ query: string; result: Loaded<Found> } | null>(null);
  const { playback } = useStore(player);

  const search = async (query: string) => {
    setFound({ query, result: { kind: 'loading' } });
    const result = await searchMusic(query).then(
      (data): Loaded<Found> => ({ kind: 'done', data }),
      (error: unknown): Loaded<Found> => ({ kind: 'failed', error }),
    );
    setFound((f) => (f?.query === query ? { query, result } : f));
  };
  const choose = (next: MusicTab) => {
    setTab(next);
    setOpened(null);
  };

  return (
    <section className="panel music" aria-label="音楽">
      <header className="panel-head">
        <button type="button" className="panel-close" onClick={onClose} aria-label="閉じる">
          <ChevronDownIcon />
        </button>
        <div className="tabs" role="tablist">
          <button type="button" role="tab" aria-selected={tab === 'playlists'} onClick={() => choose('playlists')}>
            プレイリスト
          </button>
          <button type="button" role="tab" aria-selected={tab === 'search'} onClick={() => choose('search')}>
            検索
          </button>
        </div>
        <a className="panel-link" href={playback?.track?.uri ?? SPOTIFY_APP} aria-label="Spotifyを開く">
          Spotify
          <OpenIcon />
        </a>
      </header>

      {!linked ? (
        <div className="panel-body panel-note">
          <strong>Spotifyとつなぐと、ここで曲を選べます</strong>
          <button type="button" className="primary" onClick={() => (configured ? void startSpotifyLogin() : onSetup())}>
            {configured ? 'つなぐ' : '設定する'}
          </button>
        </div>
      ) : opened ? (
        <Songs of={opened} onBack={() => setOpened(null)} onDone={onClose} />
      ) : tab === 'playlists' ? (
        canBrowse ? (
          <Playlists onOpen={setOpened} onDone={onClose} />
        ) : (
          <Reconnect />
        )
      ) : (
        <Search found={found} onSearch={(q) => void search(q)} onOpen={setOpened} onDone={onClose} />
      )}
      {linked && <PlayerRow onSetup={onSetup} />}
    </section>
  );
}

/** プレイリストを見る許可をもらう前につないだ人に、つなぎ直してもらう。 */
function Reconnect() {
  return (
    <div className="panel-body panel-note">
      <strong>Spotifyをつなぎ直してください</strong>
      <p>プレイリストを開くには、Spotifyの許可が新しく必要です。ボタンを押して「同意する」を選ぶと、ここに並びます。</p>
      <button type="button" className="primary" onClick={() => void startSpotifyLogin()}>
        つなぎ直す
      </button>
    </div>
  );
}

function Failed({ error, onRetry }: { error: unknown; onRetry(): void }) {
  if (error instanceof SpotifyError && error.status === 403) return <Reconnect />;
  const hidden = error instanceof SpotifyError && error.status === 404;
  return (
    <div className="panel-note">
      <p>
        {hidden
          ? 'この曲の一覧は、Spotifyの決まりで表示できません。再生はできます。'
          : error instanceof SpotifyError && error.status === 429
            ? 'Spotifyが混み合っています。少し待ってから、もう一度お試しください。'
            : '読み込めませんでした。電波の良い所で、もう一度お試しください。'}
      </p>
      {!hidden && (
        <button type="button" className="ghost" onClick={onRetry}>
          もう一度
        </button>
      )}
    </div>
  );
}

/** 押すとすぐ流れる1行。右のボタンで曲の一覧を開く。 */
function CollectionRow({ item, onOpen, onDone }: { item: Collection; onOpen(item: Collection): void; onDone(): void }) {
  const play = async () => {
    if (item.uri) return start({ contextUri: item.uri }, onDone);
    try {
      const { songs } = await loadSongs(item);
      if (songs.length > 0) await start({ uris: songs.map((s) => s.uri) }, onDone);
      else showToast({ message: 'まだ曲がありません。' });
    } catch {
      showToast({ message: '読み込めませんでした。もう一度お試しください。' });
    }
  };
  return (
    <li className="row">
      <button type="button" className="row-main" onClick={() => void play()} aria-label={`${item.title}を再生`}>
        {item.artUrl ? (
          <img className={item.kind === 'artist' ? 'art art--round' : 'art'} src={item.artUrl} alt="" loading="lazy" />
        ) : (
          <span className={item.kind === 'liked' ? 'art art--liked' : 'art art--none'}>{item.kind === 'liked' ? <HeartIcon /> : <NoteIcon />}</span>
        )}
        <span className="row-text">
          <strong>{item.title}</strong>
          <span>{item.detail}</span>
        </span>
        <PlayIcon className="row-play" />
      </button>
      {item.kind !== 'artist' && (
        <button type="button" className="row-more" onClick={() => onOpen(item)} aria-label={`${item.title}の曲を見る`}>
          <ListIcon />
        </button>
      )}
    </li>
  );
}

function Playlists({ onOpen, onDone }: { onOpen(item: Collection): void; onDone(): void }) {
  const [state, retry] = useLoad('playlists', loadPlaylists);
  return (
    <div className="panel-body">
      <ul className="rows">
        <CollectionRow item={LIKED} onOpen={onOpen} onDone={onDone} />
        {state.kind === 'done' && state.data.map((p) => <CollectionRow key={p.id} item={p} onOpen={onOpen} onDone={onDone} />)}
      </ul>
      {state.kind === 'loading' && <p className="status">読み込んでいます…</p>}
      {state.kind === 'done' && state.data.length === 0 && <p className="status">プレイリストは、まだありません。</p>}
      {state.kind === 'failed' && <Failed error={state.error} onRetry={retry} />}
    </div>
  );
}

function SongRow({ song, onPlay }: { song: Song; onPlay(): void }) {
  const { playback } = useStore(player);
  const playing = playback?.track?.uri === song.uri;
  return (
    <li className="row">
      <button type="button" className="row-main" onClick={onPlay} aria-label={`${song.title}を再生`} aria-current={playing || undefined}>
        {song.artUrl && <img className="art art--small" src={song.artUrl} alt="" loading="lazy" />}
        <span className="row-text">
          <strong>{song.title}</strong>
          <span>{song.artist}</span>
        </span>
        {playing && <em className="row-now">再生中</em>}
      </button>
    </li>
  );
}

function Songs({ of, onBack, onDone }: { of: Collection; onBack(): void; onDone(): void }) {
  const [state, retry] = useLoad(`${of.kind}:${of.id}`, () => loadSongs(of));
  const [rest, setRest] = useState<{ songs: Song[]; more: boolean } | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const songs = state.kind === 'done' ? [...state.data.songs, ...(rest?.songs ?? [])] : [];
  const more = rest ? rest.more : state.kind === 'done' && state.data.more;

  const target = (from: number): PlayTarget =>
    of.uri ? { contextUri: of.uri, from } : { uris: songs.map((s) => s.uri), from: songs.findIndex((s) => s.position === from) };
  const shuffled = (): PlayTarget => {
    const pick = songs[Math.floor(Math.random() * songs.length)];
    return { ...(pick ? target(pick.position) : { contextUri: of.uri ?? undefined }), shuffle: true };
  };
  const loadMore = async () => {
    setLoadingMore(true);
    try {
      const next = await loadSongs(of, (songs.at(-1)?.position ?? -1) + 1);
      setRest((r) => ({ songs: [...(r?.songs ?? []), ...next.songs], more: next.more }));
    } catch {
      showToast({ message: '続きを読み込めませんでした。' });
    }
    setLoadingMore(false);
  };

  return (
    <div className="panel-body">
      <div className="songs-head">
        <button type="button" className="panel-close" onClick={onBack} aria-label="一覧に戻る">
          <BackIcon />
        </button>
        <strong>{of.title}</strong>
      </div>
      <div className="songs-actions">
        <button type="button" className="primary" disabled={!of.uri && songs.length === 0} onClick={() => void start(of.uri ? { contextUri: of.uri } : target(songs[0]!.position), onDone)}>
          <PlayIcon />
          再生
        </button>
        <button type="button" className="ghost" disabled={!of.uri && songs.length === 0} onClick={() => void start(shuffled(), onDone)}>
          <ShuffleIcon />
          シャッフル
        </button>
      </div>
      {state.kind === 'loading' && <p className="status">読み込んでいます…</p>}
      {state.kind === 'failed' && <Failed error={state.error} onRetry={retry} />}
      {state.kind === 'done' && songs.length === 0 && <p className="status">曲がありません。</p>}
      <ul className="rows">
        {songs.map((song) => (
          <SongRow key={song.position} song={song} onPlay={() => void start(target(song.position), onDone)} />
        ))}
      </ul>
      {more && (
        <button type="button" className="ghost rows-more" disabled={loadingMore} onClick={() => void loadMore()}>
          {loadingMore ? '読み込んでいます…' : 'もっと見る'}
        </button>
      )}
    </div>
  );
}

interface SearchProps {
  found: { query: string; result: Loaded<Found> } | null;
  onSearch(query: string): void;
  onOpen(item: Collection): void;
  onDone(): void;
}

function Search({ found, onSearch, onOpen, onDone }: SearchProps) {
  const [text, setText] = useState(found?.query ?? '');
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!found) input.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- 開いた瞬間だけ
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!text.trim()) return;
    input.current?.blur();
    onSearch(text.trim());
  };
  const result = found?.result;

  return (
    <div className="panel-body">
      <form className="music-search" role="search" onSubmit={submit}>
        <SearchIcon />
        <input
          ref={input}
          type="search"
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder="曲・アーティスト・プレイリスト"
          enterKeyHint="search"
          autoCorrect="off"
          aria-label="曲を検索"
        />
      </form>
      {result?.kind === 'loading' && <p className="status">探しています…</p>}
      {result?.kind === 'failed' && <Failed error={result.error} onRetry={() => onSearch(found!.query)} />}
      {result?.kind === 'done' && (
        <>
          {result.data.songs.length + result.data.lists.length === 0 && <p className="status">見つかりませんでした。別の言葉で試してください。</p>}
          <ul className="rows">
            {result.data.lists.slice(0, 1).map((item) => (
              <CollectionRow key={item.uri} item={item} onOpen={onOpen} onDone={onDone} />
            ))}
            {result.data.songs.map((song) => (
              // 1曲だけだと終わったあとに止まるので、検索に出た続きの曲も並べる
              <SongRow
                key={song.uri}
                song={song}
                onPlay={() => void start({ uris: result.data.songs.map((s) => s.uri), from: song.position }, onDone)}
              />
            ))}
            {result.data.lists.slice(1).map((item) => (
              <CollectionRow key={item.uri} item={item} onOpen={onOpen} onDone={onDone} />
            ))}
          </ul>
        </>
      )}
    </div>
  );
}
