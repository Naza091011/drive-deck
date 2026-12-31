import { distanceM, type LatLng } from './geo';
import * as google from './google';
import { isPaid } from './osm/choices';
import { warmUp } from './osm/find';
import type { Guide, Range, Stretch } from './osm/route';
import { searchPlaces as searchOsm, suggestPlaces as suggestOsm } from './osm/search';
import { requestFreeRoad, requestRoads, requestRoute, type Wish } from './osm/valhalla';
import { getSettings } from './settings';

export interface Place extends LatLng {
  /** Google の場所ID。Google マップで選んだ場所にだけある。 */
  placeId?: string;
  name: string;
  address?: string;
  category?: string;
  rating?: number;
  ratingCount?: number;
  /** 今日の営業時間（分かる場合だけ） */
  hoursToday?: string;
}

/** 道を計算するときに、通る所。地図を押して決めた所と、選んだ道の目印がある。 */
export interface Via extends LatLng {
  /** 出発点からの道のり（m）。道が決まると入る。 */
  at?: number;
  /** 地図を押して決めた所の呼び名。目印にはない。 */
  name?: string;
  /** 目印での、道の向き（度） */
  bearing?: number;
  /** 押した所から、これくらいまでの道を通ればよい（m） */
  radius?: number;
  /** 押した道の種類（地図のタイルでの呼び方）。ほかの種類の道を、代わりに通らない。 */
  road?: string;
  /** 押したのが有料の道か */
  toll?: boolean;
}

export interface RouteInfo {
  durationMs: number;
  distanceM: number;
  path: LatLng[];
  origin: LatLng;
  at: number;
  /** 曲がり角ごとの案内。Google のルートにはない（利用規約で、案内を自作することが禁じられている）。 */
  guide?: Guide;
  /** 通る道の名前 */
  names?: Stretch[];
  /** 有料の区間 */
  tolls?: Range[];
  /** フェリーに乗る */
  ferry?: boolean;
  /** 「迂回」で避けている所。道を外れて引き直すときも避ける。 */
  avoid?: LatLng[];
  /** この先で通る所。道を外れて引き直すときも通る。 */
  via?: Via[];
  /** true = 有料を使わない道として選んだ / false = 有料の道を通ると決めた。引き直すときも守る。なければ設定に従う。 */
  free?: boolean;
}

/**
 * 地図は2種類から選べる。Google の規約で、Google の地図・検索・ルートは他社の地図と混ぜられないため、
 * どちらか一方だけを使う。
 */
export const usesGoogle = (): boolean => getSettings().engine === 'google';

/** 場所を探す。`near` は「このあたりを優先」という目安。先に見つかったものがあれば、`onFirst` に渡す。 */
export const searchPlaces = (query: string, near: LatLng | null, limit = 8, onFirst?: (places: Place[]) => void): Promise<Place[]> =>
  usesGoogle() ? google.searchPlaces(query, near, limit) : searchOsm(query, near, limit, onFirst);

/** 打っている間の候補。Google の検索は回数に上限があるので、打つたびには使わない。 */
export const suggestPlaces = (query: string, near: LatLng | null, limit = 8): Promise<Place[]> =>
  usesGoogle() ? Promise.resolve([]) : suggestOsm(query, near, limit);

/** 検索を開いたときに、使うデータを先に読んでおく。 */
export const prepareSearch = (): void => {
  if (!usesGoogle()) warmUp();
};

/** 地図の、名前のない所を押したときの呼び名 */
export const UNNAMED = '地図で選んだ場所';

export const placeKey = (p: Place): string => p.placeId ?? `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;

const ROUTE_TTL_MS = 5 * 60_000;
const ROUTE_ORIGIN_SLACK_M = 500;
const cache = new Map<string, RouteInfo[]>();
const pending = new Map<string, Promise<RouteInfo[]>>();

/** 設定を変えたら、前の条件で計算したルートは、計算の途中のものも使わない。 */
export function forgetRoutes(): void {
  cache.clear();
  pending.clear();
}
/** あとから足した道も、使い回せるように覚えておく。 */
export const rememberRoads = (to: Place, roads: RouteInfo[]): void => void cache.set(placeKey(to), roads);

/** 車での道と所要時間。先頭がいちばん良い道。直前の結果は使い回して、問い合わせの回数を節約する。 */
export function computeRoads(origin: LatLng, to: Place): Promise<RouteInfo[]> {
  const key = placeKey(to);
  const [known] = cache.get(key) ?? [];
  if (known && Date.now() - known.at < ROUTE_TTL_MS && distanceM(known.origin, origin) < ROUTE_ORIGIN_SLACK_M) {
    return Promise.resolve(cache.get(key)!);
  }
  const running = pending.get(key);
  if (running) return running;
  const request: Promise<RouteInfo[]> = (usesGoogle() ? google.requestRoute(origin, to).then((road) => [road]) : requestRoads(origin, to))
    .then((roads) => {
      if (pending.get(key) === request) cache.set(key, roads);
      return roads;
    })
    .finally(() => {
      if (pending.get(key) === request) pending.delete(key);
    });
  pending.set(key, request);
  return request;
}

/** 注文をつけて計算するルート。走りながら引き直すときは、いまの場所と向きから計算する。 */
export const computeRoute = (origin: LatLng, heading: number | null, to: Place, wish?: Wish): Promise<RouteInfo> =>
  requestRoute(origin, to, heading, wish);

/** 有料の道をなるべく使わない道。使わずに行けるなら、必ずその道にする。 */
export async function computeFreeRoad(origin: LatLng, to: Place): Promise<RouteInfo> {
  const road = await requestRoute(origin, to, null, { free: true });
  return isPaid(road) ? ((await requestFreeRoad(origin, to)) ?? road) : road;
}
