import { accessToken } from './spotify-auth';

const API = 'https://api.spotify.com/v1';

export class SpotifyError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string,
    readonly retryAfterMs: number,
  ) {
    super(`spotify ${status} ${reason}`);
  }
}

/** Spotify に1回問い合わせる。期限切れなら、鍵を新しくして1度だけやり直す。 */
export async function spotifyRequest(method: string, path: string, body?: unknown, retried = false): Promise<Response> {
  const token = await accessToken(retried);
  const response = await fetch(API + path, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (response.ok) return response;
  if (response.status === 401 && !retried) return spotifyRequest(method, path, body, true);

  let reason = '';
  try {
    const data = await response.json();
    reason = data?.error?.reason ?? data?.reason ?? data?.error?.message ?? '';
  } catch {
    /* 本文が空のこともある */
  }
  const retryAfter = Number(response.headers.get('Retry-After'));
  throw new SpotifyError(response.status, String(reason), retryAfter > 0 ? retryAfter * 1000 : 0);
}
