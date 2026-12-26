import { getSettings } from '../settings';
import type { LatLng } from '../geo';
import type { Place, RouteInfo } from '../places';
import { inTurn } from './turns';
import { readRoute, type ApiRoute } from './route';

/**
 * 車のルートを、OpenStreetMap ドイツ支部（FOSSGIS）が無料で動かしている Valhalla に計算してもらう。
 * 約束: 1秒に1回まで。渋滞の情報はない。
 */
const API = 'https://valhalla1.openstreetmap.de/route';
/** 公開するアプリは名乗ってほしいという決まりに合わせた、個人を特定しない名前 */
const CLIENT = 'personal-car-navigation';

const wait = inTurn(1_050);

/** 運転者が迷いやすい、細い道の多いルートを避ける。 */
const COSTING = { maneuver_penalty: 25, use_living_streets: 0, use_tracks: 0, service_penalty: 60 };
const NO_TOLLS = { use_tolls: 0, use_highways: 0.3 };

export function routeRequest(origin: LatLng, to: LatLng, heading: number | null, tolls: boolean) {
  return {
    locations: [
      // 走っている向きを伝えて、すぐ U ターンさせるルートを避ける
      { lat: origin.lat, lon: origin.lng, ...(heading === null ? {} : { heading: Math.round(heading) % 360, heading_tolerance: 60 }) },
      { lat: to.lat, lon: to.lng },
    ],
    costing: 'auto',
    costing_options: { auto: { ...COSTING, ...(tolls ? {} : NO_TOLLS) } },
    language: 'ja-JP',
    format: 'osrm',
    shape_format: 'polyline6',
    turn_lanes: true,
  };
}

export async function requestRoute(origin: LatLng, to: Place, heading: number | null): Promise<RouteInfo> {
  const body = routeRequest(origin, to, heading, getSettings().tolls);
  const response = await wait(() =>
    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    }),
  );
  const data = (await response.json().catch(() => null)) as { routes?: ApiRoute[]; code?: string } | null;
  const route = data?.routes?.[0];
  if (!route) throw new Error(`車で行けるルートが見つかりませんでした（${data?.code ?? response.status}）`);
  return {
    durationMs: route.duration * 1000,
    distanceM: route.distance,
    ...readRoute(route),
    origin: { lat: origin.lat, lng: origin.lng },
    at: Date.now(),
  };
}
