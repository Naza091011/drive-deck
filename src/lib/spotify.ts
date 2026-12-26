import { SpotifyError, spotifyRequest } from './spotify-api';
import { isSpotifyLinked, SpotifyLoginRequired, spotifyTokens } from './spotify-auth';
import { createStore } from './store';

export interface Track {
  id: string;
  title: string;
  artist: string;
  artUrl: string | null;
  durationMs: number;
  /** Spotify のアプリでこの曲を開くためのアドレス */
  uri: string | null;
}

export interface Playback {
  track: Track | null;
  isAd: boolean;
  isPlaying: boolean;
  /** `at` の時点での再生位置 */
  progressMs: number;
  at: number;
  device: string | null;
}

export interface PlayerState {
  kind: 'loading' | 'inactive' | 'active';
  playback: Playback | null;
  /** 画面に出す短いお知らせ（エラーなど） */
  notice: string | null;
}

const INITIAL: PlayerState = { kind: 'loading', playback: null, notice: null };
export const player = createStore<PlayerState>(INITIAL);

/* ---------- 受け取ったデータの読み取り ---------- */

export interface ApiImage {
  url: string;
  width: number | null;
}
interface ApiItem {
  id: string | null;
  name: string;
  type: 'track' | 'episode';
  duration_ms: number;
  uri?: string;
  artists?: { name: string }[];
  album?: { images: ApiImage[] };
  show?: { name: string; images?: ApiImage[] };
  images?: ApiImage[];
}
export interface ApiPlayback {
  is_playing: boolean;
  progress_ms: number | null;
  currently_playing_type?: string;
  item: ApiItem | null;
  device?: { name: string } | null;
}

/** カードの表示に十分で、いちばん小さい画像を選ぶ。 */
export function pickImage(images: ApiImage[] | null | undefined): string | null {
  if (!images?.length) return null;
  const sorted = [...images].sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  return (sorted.find((i) => (i.width ?? 0) >= 250) ?? sorted[sorted.length - 1]).url;
}

export function parsePlayback(data: ApiPlayback, at = Date.now()): Playback {
  const { item } = data;
  return {
    track: item && {
      id: item.id ?? item.name,
      title: item.name,
      artist: item.artists?.map((a) => a.name).join('、') || item.show?.name || '',
      artUrl: pickImage(item.album?.images ?? item.images ?? item.show?.images),
      durationMs: item.duration_ms,
      uri: item.uri ?? null,
    },
    isAd: data.currently_playing_type === 'ad',
    isPlaying: data.is_playing,
    progressMs: data.progress_ms ?? 0,
    at,
    device: data.device?.name ?? null,
  };
}

/** 受け取った時点からの経過を足した、いまの再生位置。 */
export function progressNow(p: Playback, now = Date.now()): number {
  const raw = p.progressMs + (p.isPlaying ? now - p.at : 0);
  return Math.max(0, p.track ? Math.min(raw, p.track.durationMs) : raw);
}

/* ---------- 通信 ---------- */

const call = (method: 'GET' | 'PUT' | 'POST', path = '', body?: unknown) => spotifyRequest(method, `/me/player${path}`, body);

/* ---------- 定期的な確認 ---------- */

let timer: ReturnType<typeof setTimeout> | undefined;
let running = false;
let failures = 0;
let pollSeq = 0;
/** 操作した直後は Spotify 側の反映が遅れるので、少しの間は画面側の状態を優先する。 */
let expected: { isPlaying: boolean; until: number } | null = null;

const schedule = (ms: number) => {
  clearTimeout(timer);
  if (running && document.visibilityState === 'visible') timer = setTimeout(poll, ms);
};

/** 次に確認するまでの時間。回数制限があるため、曲の終わりに合わせて控えめに聞く。 */
export function nextDelay(state: PlayerState, now = Date.now()): number {
  const p = state.playback;
  if (state.kind !== 'active' || !p) return 20_000;
  if (!p.isPlaying) return 20_000;
  if (!p.track) return 5_000;
  const remaining = p.track.durationMs - progressNow(p, now);
  return Math.min(8_000, Math.max(1_000, remaining + 700));
}

function noticeFor(error: unknown): string {
  if (error instanceof SpotifyError) {
    if (error.status === 429) {
      return /quota/i.test(error.reason)
        ? 'Spotifyの利用回数の上限に達しました。しばらくすると戻ります。'
        : 'Spotify側が混み合っています。少しお待ちください。';
    }
    if (error.status === 403) return '操作には Spotify Premium が必要です。';
    return `Spotifyのエラー（${error.status}）`;
  }
  return '通信できません。電波が戻ると自動でつながります。';
}

async function poll(): Promise<void> {
  if (!running) return;
  if (!isSpotifyLinked()) {
    player.set(INITIAL);
    return;
  }
  const seq = ++pollSeq;
  try {
    const response = await call('GET', '?additional_types=track,episode');
    if (seq !== pollSeq) return; // 後から始めた確認のほうが新しい
    failures = 0;
    if (response.status === 204) {
      player.set((s) => ({ kind: 'inactive', playback: s.playback && { ...s.playback, isPlaying: false }, notice: null }));
    } else {
      const playback = parsePlayback((await response.json()) as ApiPlayback);
      if (expected && Date.now() < expected.until && playback.isPlaying !== expected.isPlaying) {
        playback.isPlaying = expected.isPlaying;
      }
      player.set({ kind: 'active', playback, notice: null });
    }
    schedule(nextDelay(player.get()));
  } catch (error) {
    if (seq !== pollSeq) return;
    if (error instanceof SpotifyLoginRequired) {
      player.set(INITIAL);
      return;
    }
    failures += 1;
    player.set((s) => ({ ...s, kind: s.kind === 'loading' ? 'inactive' : s.kind, notice: noticeFor(error) }));
    const wait = Math.min(300_000, 5_000 * 2 ** failures);
    schedule(error instanceof SpotifyError ? Math.max(wait, error.retryAfterMs) : Math.min(wait, 30_000));
  }
}

const refreshSoon = () => {
  schedule(500);
};

/** 画面が見えている間だけ Spotify の状態を追いかける。戻り値で停止。 */
export function startPlayer(): () => void {
  running = true;
  const wake = () => {
    if (document.visibilityState === 'visible') void poll();
    else clearTimeout(timer);
  };
  document.addEventListener('visibilitychange', wake);
  window.addEventListener('online', wake);
  const unsubscribe = spotifyTokens.subscribe(() => {
    if (isSpotifyLinked() && player.get().kind === 'loading') void poll();
  });
  void poll();
  return () => {
    running = false;
    clearTimeout(timer);
    document.removeEventListener('visibilitychange', wake);
    window.removeEventListener('online', wake);
    unsubscribe();
  };
}

/* ---------- 操作 ---------- */

const patchPlayback = (patch: Partial<Playback>) =>
  player.set((s) => (s.playback ? { ...s, playback: { ...s.playback, ...patch } } : s));

const isRedundant = (e: unknown) => e instanceof SpotifyError && e.status === 403 && !/premium/i.test(e.reason);

/** 操作を1つ行う。再生できる機器がないときだけ false を返す。 */
async function command(run: () => Promise<unknown>): Promise<boolean> {
  pollSeq += 1; // 操作前に始まった確認の結果は古いので捨てる
  clearTimeout(timer);
  try {
    await run();
    player.set((s) => ({ ...s, notice: null }));
  } catch (error) {
    expected = null;
    // 「すでに止まっている」などの行き違いは、確認し直せば直る。
    if (!isRedundant(error) && !(error instanceof SpotifyLoginRequired)) {
      const noDevice = error instanceof SpotifyError && error.status === 404;
      player.set((s) => ({
        ...s,
        kind: noDevice ? 'inactive' : s.kind,
        notice: noDevice ? 'Spotifyを一度開いて再生すると、ここから操作できます。' : noticeFor(error),
      }));
      schedule(noDevice ? 10_000 : 3_000);
      return !noDevice;
    }
  }
  refreshSoon();
  return true;
}

interface ApiDevice {
  id: string | null;
  type: string;
  is_active: boolean;
  is_restricted: boolean;
}

/** 再生先が見つからないとき、起きているスマホなどを探す。 */
async function findDevice(original: unknown): Promise<string> {
  if (!(original instanceof SpotifyError && original.status === 404)) throw original;
  const { devices } = (await (await call('GET', '/devices')).json()) as { devices: ApiDevice[] };
  const usable = devices.filter((d) => d.id && !d.is_restricted);
  const target = usable.find((d) => d.is_active) ?? usable.find((d) => d.type === 'Smartphone') ?? usable[0];
  if (!target) throw original;
  return target.id!;
}

export function togglePlay(): Promise<boolean> {
  const { playback, kind } = player.get();
  const isPlaying = !(kind === 'active' && playback?.isPlaying);
  if (playback) patchPlayback({ isPlaying, progressMs: progressNow(playback), at: Date.now() });
  expected = { isPlaying, until: Date.now() + 2_500 };
  return command(async () => {
    if (!isPlaying) {
      await call('PUT', '/pause');
      return;
    }
    try {
      await call('PUT', '/play');
    } catch (error) {
      await call('PUT', '', { device_ids: [await findDevice(error)], play: true });
    }
  });
}

/** 再生するもの。プレイリストやアルバムは contextUri、曲を並べて流すときは uris。 */
export interface PlayTarget {
  contextUri?: string;
  uris?: string[];
  /** 何番目の曲から始めるか */
  from?: number;
  /** 順番を変えて流す。指定しなければ、いまの設定のまま。 */
  shuffle?: boolean;
}

export function playThis({ contextUri, uris, from, shuffle }: PlayTarget): Promise<boolean> {
  expected = { isPlaying: true, until: Date.now() + 2_500 };
  const body = {
    ...(contextUri ? { context_uri: contextUri } : { uris }),
    ...(from === undefined ? {} : { offset: { position: from } }),
  };
  return command(async () => {
    let device = '';
    try {
      await call('PUT', '/play', body);
    } catch (error) {
      device = `device_id=${encodeURIComponent(await findDevice(error))}`;
      await call('PUT', `/play?${device}`, body);
    }
    if (shuffle !== undefined) await call('PUT', `/shuffle?state=${shuffle}${device && `&${device}`}`);
  });
}

export function nextTrack(): Promise<boolean> {
  expected = null;
  return command(() => call('POST', '/next'));
}

/** 曲の途中なら頭出し、始まってすぐなら前の曲へ（音楽アプリの標準的な動き）。 */
export function previousTrack(): Promise<boolean> {
  expected = null;
  const { playback } = player.get();
  if (playback && progressNow(playback) > 4_000) {
    patchPlayback({ progressMs: 0, at: Date.now() });
    return command(() => call('PUT', '/seek?position_ms=0'));
  }
  return command(() => call('POST', '/previous'));
}
