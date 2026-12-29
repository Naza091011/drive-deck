import { distanceM, type LatLng } from './geo';
import * as google from './google';
import type { Detour } from './osm/detour';
import { warmUp } from './osm/find';
import type { Guide } from './osm/route';
import { searchPlaces as searchOsm, suggestPlaces as suggestOsm } from './osm/search';
import { requestRoute as requestOsmRoute } from './osm/valhalla';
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

export interface RouteInfo {
  durationMs: number;
  distanceM: number;
  path: LatLng[];
  origin: LatLng;
  at: number;
  /** 曲がり角ごとの案内。Google のルートにはない（利用規約で、案内を自作することが禁じられている）。 */
  guide?: Guide;
  /** 「迂回」で避けている所。道を外れて引き直すときも避ける。 */
  avoid?: LatLng[];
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
const cache = new Map<string, RouteInfo>();
const pending = new Map<string, Promise<RouteInfo>>();

/** 設定を変えたら、前の条件で計算したルートは使わない。 */
export const forgetRoutes = (): void => cache.clear();

/** 車でのルートと所要時間。直前の結果は使い回して、問い合わせの回数を節約する。 */
export function computeRoute(origin: LatLng, to: Place): Promise<RouteInfo> {
  const key = placeKey(to);
  const known = cache.get(key);
  if (known && Date.now() - known.at < ROUTE_TTL_MS && distanceM(known.origin, origin) < ROUTE_ORIGIN_SLACK_M) {
    return Promise.resolve(known);
  }
  const running = pending.get(key);
  if (running) return running;
  const request = (usesGoogle() ? google.requestRoute(origin, to) : requestOsmRoute(origin, to, null))
    .then((info) => {
      cache.set(key, info);
      return info;
    })
    .finally(() => pending.delete(key));
  pending.set(key, request);
  return request;
}

/** 走りながら引き直すルート。いまの場所と向きから計算する。 */
export const recomputeRoute = (origin: LatLng, heading: number | null, to: Place, detour?: Partial<Detour>): Promise<RouteInfo> =>
  requestOsmRoute(origin, to, heading, detour);
