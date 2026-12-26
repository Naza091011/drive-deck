import { getSettings } from './settings';
import { createStore, storage } from './store';

/**
 * Spotify へのログイン（Authorization Code + PKCE）。
 * 秘密鍵は使わない方式なので、アプリのどこにも秘密の値は入らない。
 */
const AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const TOKEN_URL = 'https://accounts.spotify.com/api/token';
const SCOPES = [
  'user-read-playback-state',
  'user-modify-playback-state',
  'playlist-read-private',
  'playlist-read-collaborative',
  'user-library-read',
];

const TOKEN_KEY = 'drive-deck.spotify.tokens';
const PENDING_KEY = 'drive-deck.spotify.pending';

interface Tokens {
  accessToken: string;
  refreshToken: string;
  expiresAt: number;
  /** どの Client ID で取ったものか。ID を変えたら使えない。 */
  clientId: string;
  /** 許可された範囲。プレイリストを開けるようにする前の連動には、入っていない。 */
  scope?: string;
}

interface Pending {
  verifier: string;
  state: string;
  clientId: string;
  redirectUri: string;
}

const tokens = createStore<Tokens | null>(storage.read<Tokens>(TOKEN_KEY));
export const spotifyTokens = tokens;

function saveTokens(next: Tokens | null): void {
  tokens.set(next);
  if (next) storage.write(TOKEN_KEY, next);
  else storage.remove(TOKEN_KEY);
}

export const isSpotifyLinked = (): boolean => tokens.get()?.clientId === getSettings().spotifyClientId;
export const unlinkSpotify = (): void => saveTokens(null);
/** プレイリストとお気に入りの曲を見てよいか。前からの連動は、1度つなぎ直してもらう。 */
export const canBrowseLibrary = (current: Tokens | null): boolean =>
  !!current?.scope && ['playlist-read-private', 'user-library-read'].every((s) => current.scope!.split(' ').includes(s));

/** Spotify の管理画面に登録する戻り先。1文字でも違うと拒否される。 */
export function redirectUri(): string {
  return new URL('.', location.href.split(/[?#]/)[0]).href;
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

const randomString = (bytes: number) => base64url(crypto.getRandomValues(new Uint8Array(bytes)));

export async function challengeFor(verifier: string): Promise<string> {
  return base64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
}

/** ログイン画面へ移動する。 */
export async function startSpotifyLogin(): Promise<void> {
  const pending: Pending = {
    verifier: randomString(64),
    state: randomString(16),
    clientId: getSettings().spotifyClientId,
    redirectUri: redirectUri(),
  };
  storage.write(PENDING_KEY, pending);
  const params = new URLSearchParams({
    client_id: pending.clientId,
    response_type: 'code',
    redirect_uri: pending.redirectUri,
    scope: SCOPES.join(' '),
    state: pending.state,
    code_challenge_method: 'S256',
    code_challenge: await challengeFor(pending.verifier),
  });
  location.assign(`${AUTHORIZE_URL}?${params}`);
}

export type LoginReturn =
  | { kind: 'none' }
  | { kind: 'linked' }
  | { kind: 'failed'; message: string }
  /** Safari 側に戻ってきてしまった場合。ホーム画面のアプリに貼るためのコードを見せる。 */
  | { kind: 'handoff'; code: string };

interface TokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
  scope?: string;
}

async function requestTokens(body: Record<string, string>): Promise<Response> {
  return fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams(body),
  });
}

function storeResponse(data: TokenResponse, clientId: string, previous?: Tokens): void {
  saveTokens({
    accessToken: data.access_token,
    refreshToken: data.refresh_token ?? previous?.refreshToken ?? '',
    expiresAt: Date.now() + data.expires_in * 1000,
    clientId,
    scope: data.scope ?? (previous ? previous.scope : SCOPES.join(' ')), // 省かれていたら、頼んだとおりに許可されている
  });
}

const HANDOFF_SEPARATOR = '~';

async function exchange(code: string, pending: Pending): Promise<LoginReturn> {
  let response: Response;
  try {
    response = await requestTokens({
      grant_type: 'authorization_code',
      client_id: pending.clientId,
      code,
      redirect_uri: pending.redirectUri,
      code_verifier: pending.verifier,
    });
  } catch {
    return { kind: 'failed', message: '通信できませんでした。電波の良い所でもう一度お試しください。' };
  }
  storage.remove(PENDING_KEY);
  if (!response.ok) {
    return { kind: 'failed', message: 'Spotifyとの連携に失敗しました。もう一度「つなぐ」を押してください。' };
  }
  storeResponse((await response.json()) as TokenResponse, pending.clientId);
  return { kind: 'linked' };
}

/** Spotify から戻ってきたときの URL（?code=…）を処理する。 */
export async function finishSpotifyLogin(url: URL): Promise<LoginReturn> {
  const state = url.searchParams.get('state');
  const code = url.searchParams.get('code');
  const error = url.searchParams.get('error');
  if (!state || (!code && !error)) return { kind: 'none' };

  if (error) {
    storage.remove(PENDING_KEY);
    return {
      kind: 'failed',
      message: error === 'access_denied' ? 'Spotifyの連携をキャンセルしました。' : `Spotifyのエラー: ${error}`,
    };
  }
  const pending = storage.read<Pending>(PENDING_KEY);
  if (!pending || pending.state !== state) {
    return { kind: 'handoff', code: `${code}${HANDOFF_SEPARATOR}${state}` };
  }
  return exchange(code!, pending);
}

/** Safari 側に表示されたコードを、ホーム画面のアプリに貼り付けて連携を完了する。 */
export async function finishWithPastedCode(pasted: string): Promise<LoginReturn> {
  const pending = storage.read<Pending>(PENDING_KEY);
  const [code, state] = pasted.trim().split(HANDOFF_SEPARATOR);
  if (!pending || !code || state !== pending.state) {
    return { kind: 'failed', message: 'コードが違うか、期限切れです。「つなぐ」からやり直してください。' };
  }
  return exchange(code, pending);
}

export const hasPendingLogin = (): boolean => storage.read<Pending>(PENDING_KEY) !== null;

export class SpotifyLoginRequired extends Error {}

let refreshing: Promise<string> | null = null;

async function refresh(current: Tokens): Promise<string> {
  const response = await requestTokens({
    grant_type: 'refresh_token',
    client_id: current.clientId,
    refresh_token: current.refreshToken,
  });
  if (response.status === 400 || response.status === 401) {
    // 認証は最長6か月で切れる。再試行せず、つなぎ直してもらう。
    saveTokens(null);
    throw new SpotifyLoginRequired();
  }
  if (!response.ok) throw new Error(`token ${response.status}`);
  const data = (await response.json()) as TokenResponse;
  storeResponse(data, current.clientId, current);
  return data.access_token;
}

/** 有効なアクセストークンを返す。更新が重なっても通信は1回にまとめる。 */
export async function accessToken(force = false): Promise<string> {
  const current = tokens.get();
  if (!current || current.clientId !== getSettings().spotifyClientId) throw new SpotifyLoginRequired();
  if (!force && Date.now() < current.expiresAt - 60_000) return current.accessToken;
  refreshing ??= refresh(current).finally(() => {
    refreshing = null;
  });
  return refreshing;
}
