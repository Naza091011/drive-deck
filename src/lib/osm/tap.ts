import type { Map as MapLibre, MapGeoJSONFeature } from 'maplibre-gl';
import type { LatLng } from '../geo';
import type { Place, Via } from '../places';
import { callRoad } from './roads';
import { JAPANESE, tidy } from './route';

/** 地図で押した所を、「そこを通る」ための頼み方に直したもの */
export type Stop = Via & { name: string };

/** 店や施設は、道から少し離れている。前の道を通ればよい。 */
const NEARBY_M = 40;
/** 指のずれとして見込む広さ */
const FINGER_PX = 16;
const LINE_PX = 14;
const SLACK_PX = 5;
/** サーバーが受け付ける、いちばん広い範囲 */
const MAX_RADIUS_M = 200;
/** 大きな道ほど、少し離れた所を押しても選ばれるようにする（px） */
const PULL: Record<string, number> = { motorway: 10, trunk: 8, primary: 8, secondary: 5, tertiary: 3 };

/** 細い道は、大きく映しているときだけ選べる。小さく映していると、描かれていなかったり、指で狙えなかったりする。 */
const NARROW = ['minor', 'service', 'track'];
const NARROW_ZOOM = 13.5;

type Pixel = { x: number; y: number };
const box = ({ x, y }: Pixel, px: number): [[number, number], [number, number]] => [[x - px, y - px], [x + px, y + px]];

/** 線の上で、押した所にいちばん近い点 */
function closest(map: MapLibre, { geometry }: Pick<MapGeoJSONFeature, 'geometry'>, tap: Pixel): { away: number; at: Pixel } | null {
  const lines = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates : [];
  let best: { away: number; at: Pixel } | null = null;
  for (const line of lines) {
    let a: Pixel | null = null;
    for (const [lng, lat] of line) {
      const b = map.project([lng!, lat!]);
      if (a) {
        const [dx, dy] = [b.x - a.x, b.y - a.y];
        const share = Math.min(1, Math.max(0, ((tap.x - a.x) * dx + (tap.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
        const at = { x: a.x + share * dx, y: a.y + share * dy };
        const away = Math.hypot(tap.x - at.x, tap.y - at.y);
        if (!best || away < best.away) best = { away, at };
      }
      a = b;
    }
  }
  return best;
}

/** 押したのが、選べるほかの道の線なら、その道の番号（線の `n`）。赤い線のほうが近ければ、選んでいる道を押したとみなす。 */
export function otherRoadAt(map: MapLibre, tap: Pixel): number | null {
  const features = map.queryRenderedFeatures(box(tap, LINE_PX), { layers: ['others', 'route-far'] });
  let best: { away: number; n: number | null } = { away: LINE_PX, n: null };
  for (const feature of features) {
    const n = feature.layer.id === 'others' ? (feature.properties.n as number) : null;
    const away = (closest(map, feature, tap)?.away ?? Infinity) - (n === null ? 1 : 0); // 重なる所は、上に出ている赤い線
    if (away < best.away) best = { away, n };
  }
  return best.n;
}

/** 小さく映しているときなど、名前がわからない道の呼び名。通ると決めたら、計算した道からわかる名前に替える。 */
export const THIS_ROAD = 'この道';

/** 押した道の名前。名前だけを集めた別の層から、同じ所を通るものを探す。 */
function nameOf(map: MapLibre, road: string, at: Pixel, spot: LatLng): string {
  let best: { away: number; name: string } | null = null;
  for (const feature of map.querySourceFeatures('tiles', { sourceLayer: 'transportation_name', filter: ['==', ['get', 'class'], road] })) {
    const { name, ref, 'name:ja': ja } = feature.properties as Record<string, string | undefined>;
    const japanese = [ja, name].find((n) => n && JAPANESE.test(n));
    const called = callRoad(japanese && tidy(japanese), ref?.split(';').join('; '), spot);
    const near = called ? closest(map, feature, at) : null;
    if (near && near.away < SLACK_PX && (!best || near.away < best.away)) best = { away: near.away, name: called };
  }
  return best?.name ?? THIS_ROAD;
}

/** 押した所の道。近くに道がなければ null。 */
export function roadAt(map: MapLibre, tap: Pixel): Stop | null {
  let best: { score: number; at: Pixel; feature: MapGeoJSONFeature } | null = null;
  for (const feature of map.queryRenderedFeatures(box(tap, FINGER_PX), { layers: ['tunnel-road', 'ground-road', 'bridge-road'] })) {
    const { class: road, ramp } = feature.properties as { class: string; ramp?: number };
    if (NARROW.includes(road) && map.getZoom() < NARROW_ZOOM) continue;
    const near = closest(map, feature, tap);
    if (!near || near.away > FINGER_PX * 1.5) continue;
    const score = near.away - (ramp ? 0 : (PULL[road] ?? 0));
    if (!best || score < best.score) best = { score, at: near.at, feature };
  }
  if (!best) return null;
  const { class: road, ramp, toll } = best.feature.properties as { class: string; ramp?: number; toll?: number };
  const { lat, lng } = map.unproject([best.at.x, best.at.y]);
  const metersPerPixel = (78_271.5 * Math.cos((lat * Math.PI) / 180)) / 2 ** map.getZoom();
  return {
    lat,
    lng,
    name: nameOf(map, road, best.at, { lat, lng }),
    radius: Math.min(MAX_RADIUS_M, Math.max(NEARBY_M, metersPerPixel * SLACK_PX)),
    ...(ramp ? {} : { road }),
    ...(toll === 1 ? { toll: true } : {}),
  };
}

/** 店や施設の前を通る。 */
export const passBy = ({ lat, lng, name }: Place): Stop => ({ lat, lng, name, radius: NEARBY_M });
