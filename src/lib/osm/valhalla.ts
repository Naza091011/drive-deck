import { getSettings } from '../settings';
import type { LatLng } from '../geo';
import type { Place, RouteInfo } from '../places';
import type { Detour } from './detour';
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

/** 走っている向きを伝えて、すぐ U ターンさせるルートを避ける。 */
const facing = (bearing: number) => ({ heading: Math.round(bearing) % 360, heading_tolerance: 60 });

export function routeRequest(origin: LatLng, to: LatLng, heading: number | null, tolls: boolean, { through, avoid = [] }: Partial<Detour> = {}) {
  return {
    locations: [
      { lat: origin.lat, lon: origin.lng, ...(heading === null ? {} : facing(heading)) },
      ...(through ? [{ lat: through.lat, lon: through.lng, type: 'through', ...facing(through.bearing) }] : []),
      { lat: to.lat, lon: to.lng },
    ],
    ...(avoid.length > 0 ? { exclude_locations: avoid.map(({ lat, lng }) => ({ lat, lon: lng })) } : {}),
    costing: 'auto',
    costing_options: { auto: { ...COSTING, ...(tolls ? {} : NO_TOLLS) } },
    language: 'ja-JP',
    format: 'osrm',
    shape_format: 'polyline6',
    turn_lanes: true,
  };
}

/** 通信はできたが、頼んだとおりに行ける道がない */
export class NoRoute extends Error {}

export async function requestRoute(origin: LatLng, to: Place, heading: number | null, detour?: Partial<Detour>): Promise<RouteInfo> {
  const body = routeRequest(origin, to, heading, getSettings().tolls, detour);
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
  if (!route) {
    const message = `車で行けるルートが見つかりませんでした（${data?.code ?? response.status}）`;
    throw data?.code === 'NoRoute' || data?.code === 'NoSegment' ? new NoRoute(message) : new Error(message);
  }
  return {
    durationMs: route.duration * 1000,
    distanceM: route.distance,
    ...readRoute(route),
    origin: { lat: origin.lat, lng: origin.lng },
    at: Date.now(),
    ...(detour?.avoid?.length ? { avoid: detour.avoid } : {}),
  };
}
