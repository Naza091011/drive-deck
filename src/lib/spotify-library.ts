import { pickImage, type ApiImage } from './spotify';
import { spotifyRequest } from './spotify-api';

/** 自分のプレイリスト・お気に入りの曲・検索。取ってきたものは画面に出すだけで、Claude には渡さない（規約）。 */

/** 曲の集まり。まとめて流せる。 */
export interface Collection {
  kind: 'liked' | 'playlist' | 'album' | 'artist';
  id: string;
  /** お気に入りの曲にはない */
  uri: string | null;
  title: string;
  detail: string;
  artUrl: string | null;
}

export interface Song {
  uri: string;
  title: string;
  artist: string;
  artUrl: string | null;
  /** もとの並びで何番目か */
  position: number;
}

interface ApiTrack {
  uri: string;
  name: string;
  type?: string;
  is_local?: boolean;
  is_playable?: boolean;
  artists?: { name: string }[];
  show?: { name: string };
  album?: { images?: ApiImage[] | null };
}
interface ApiList {
  id: string;
  uri: string;
  name: string;
  images?: ApiImage[] | null;
  owner?: { display_name?: string | null };
  items?: { total: number };
  artists?: { name: string }[];
}
interface Page<T> {
  items: (T | null)[];
  total: number;
  next: string | null;
}

const get = async <T>(path: string): Promise<T> => (await spotifyRequest('GET', path)).json() as Promise<T>;
const present = <T>(list: (T | null | undefined)[] | undefined): T[] => (list ?? []).filter((x): x is T => !!x);

export const LIKED: Collection = { kind: 'liked', id: 'liked', uri: null, title: 'お気に入りの曲', detail: 'ハートを付けた曲', artUrl: null };

const toPlaylist = (p: ApiList): Collection => ({
  kind: 'playlist',
  id: p.id,
  uri: p.uri,
  title: p.name || '名前のないプレイリスト',
  detail: [p.items && `${p.items.total}曲`, p.owner?.display_name].filter(Boolean).join(' ・ '),
  artUrl: pickImage(p.images),
});

const toSong = (t: ApiTrack, position: number): Song => ({
  uri: t.uri,
  title: t.name,
  artist: t.artists?.map((a) => a.name).join('、') || t.show?.name || '',
  artUrl: pickImage(t.album?.images),
  position,
});

const KEEP_MS = 5 * 60_000;
const MAX_PAGES = 6;
let playlists: { at: number; list: Promise<Collection[]> } | null = null;

/** 自分のプレイリストを、Spotify で並べた順に全部 */
export function loadPlaylists(): Promise<Collection[]> {
  if (playlists && Date.now() - playlists.at < KEEP_MS) return playlists.list;
  const list = (async () => {
    const all: Collection[] = [];
    for (let page = 0; page < MAX_PAGES; page++) {
      const { items, next } = await get<Page<ApiList>>(`/me/playlists?limit=50&offset=${page * 50}`);
      all.push(...present(items).map(toPlaylist));
      if (!next) break;
    }
    return all;
  })();
  playlists = { at: Date.now(), list };
  list.catch(() => (playlists = null));
  return list;
}

const SONGS = 50;

/** 曲の一覧を50曲ずつ */
export async function loadSongs(of: Collection, offset = 0): Promise<{ songs: Song[]; more: boolean }> {
  const range = `limit=${SONGS}&offset=${offset}`;
  let tracks: (ApiTrack | null | undefined)[];
  let next: string | null;
  if (of.kind === 'liked') {
    const page = await get<Page<{ track: ApiTrack | null }>>(`/me/tracks?${range}`);
    [tracks, next] = [page.items.map((i) => i?.track), page.next];
  } else if (of.kind === 'album') {
    const page = await get<Page<ApiTrack>>(`/albums/${of.id}/tracks?${range}`);
    [tracks, next] = [page.items, page.next];
  } else {
    const page = await get<Page<{ item: ApiTrack | null }>>(`/playlists/${of.id}/items?${range}&additional_types=track,episode`);
    [tracks, next] = [page.items.map((i) => i?.item), page.next];
  }
  const songs = tracks
    .map((t, i) => (t && !t.is_local ? toSong(t, offset + i) : null)) // パソコンから入れた曲は、ここからは流せない
    .filter((s): s is Song => s !== null);
  return { songs, more: next !== null };
}

export interface Found {
  songs: Song[];
  lists: Collection[];
}

export async function searchMusic(query: string): Promise<Found> {
  const params = new URLSearchParams({ q: query, type: 'track,artist,album,playlist', limit: '8' });
  const found = await get<{
    tracks?: Page<ApiTrack>;
    artists?: Page<ApiList>;
    albums?: Page<ApiList>;
    playlists?: Page<ApiList>;
  }>(`/search?${params}`);
  const artists = present(found.artists?.items).map(
    (a): Collection => ({ kind: 'artist', id: a.id, uri: a.uri, title: a.name, detail: 'アーティスト', artUrl: pickImage(a.images) }),
  );
  const albums = present(found.albums?.items).map(
    (a): Collection => ({
      kind: 'album',
      id: a.id,
      uri: a.uri,
      title: a.name,
      detail: ['アルバム', a.artists?.map((x) => x.name).join('、')].filter(Boolean).join(' ・ '),
      artUrl: pickImage(a.images),
    }),
  );
  const lists = present(found.playlists?.items).map((p) => ({ ...toPlaylist(p), detail: 'プレイリスト' }));
  return {
    songs: present(found.tracks?.items).map(toSong),
    lists: [...artists.slice(0, 2), ...lists.slice(0, 4), ...albums.slice(0, 4)],
  };
}
