import type { LatLng } from '../geo';
import type { Place, RouteInfo, Via } from '../places';
import { getSettings } from '../settings';
import { isPaid } from './choices';
import type { Detour } from './detour';
import { readRoute, type ApiRoute } from './route';
import { THIS_ROAD } from './tap';
import { nearest } from './track';
import { inTurn } from './turns';

/**
 * 車のルートを、OpenStreetMap ドイツ支部（FOSSGIS）が無料で動かしている Valhalla に計算してもらう。
 * 約束: 1秒に1回まで。渋滞の情報はない。
 */
const API = 'https://valhalla1.openstreetmap.de/route';
/** 公開するアプリは名乗ってほしいという決まりに合わせた、個人を特定しない名前 */
const CLIENT = 'personal-car-navigation';

const wait = inTurn(1_050);

/**
 * 運転者が迷いやすい、細い道の多いルートを避ける。
 * フェリーは、便を待つ時間が計算に入らないので、1時間くらい早く着くときだけ使う。
 */
const COSTING = { maneuver_penalty: 25, use_living_streets: 0, use_tracks: 0, service_penalty: 60, use_ferry: 0.45 };
/** 有料の道とフェリーを避ける。避けると何倍もかかる橋などは通る（無料の高速やバイパスは、避けない）。 */
const FREE = { use_tolls: 0, use_ferry: 0 };
/** 何倍かかっても、有料の道とフェリーを通らない。ほかに行き方がなければ、NoRoute になる。 */
const NEVER_PAY = { exclude_tolls: true, exclude_ferries: true };

/** 道の計算への注文 */
export interface Wish extends Partial<Detour> {
  /** 通る所。出発点に近い順 */
  via?: Via[];
  /** 有料の道を避けるか。省くと、設定に従う。 */
  free?: boolean;
  /** 何倍かかっても、有料の道とフェリーを通らない */
  strict?: boolean;
}

/** 走っている向きを伝えて、すぐ U ターンさせるルートを避ける。 */
const facing = (bearing: number) => ({ heading: Math.round(bearing) % 360, heading_tolerance: 60 });

/** 地図のタイルでの細い道の呼び方を、Valhalla での範囲に直す。ほかの道は、呼び方が同じ。 */
const NARROW: Record<string, [lowest: string, highest: string]> = {
  minor: ['service_other', 'unclassified'],
  service: ['service_other', 'service_other'],
  track: ['service_other', 'service_other'],
};
/** 首都高の下の国道のように、重なった道を取り違えないように、押した種類の道だけを通らせる。 */
function only(road: string) {
  const [lowest, highest] = NARROW[road] ?? [road, road];
  return { search_filter: { min_road_class: lowest, max_road_class: highest } };
}

/** 通る所。地図で押した所は、指のずれを見込んで、近くの道のうち通りやすいものを選ばせる。 */
const passing = ({ lat, lng, bearing, radius, road }: Via) => ({
  lat,
  lon: lng,
  type: 'through',
  ...(bearing === undefined ? {} : facing(bearing)),
  ...(radius ? { radius: Math.round(radius), rank_candidates: false } : {}),
  ...(road ? only(road) : {}),
});

export function routeRequest(origin: LatLng, to: LatLng, heading: number | null, tolls: boolean, { through, via = [], avoid = [], strict }: Wish = {}) {
  return {
    locations: [
      { lat: origin.lat, lon: origin.lng, ...(heading === null ? {} : facing(heading)) },
      ...(through ? [passing(through)] : []),
      ...via.map(passing),
      { lat: to.lat, lon: to.lng },
    ],
    ...(avoid.length > 0 ? { exclude_locations: avoid.map(({ lat, lng }) => ({ lat, lon: lng })) } : {}),
    costing: 'auto',
    costing_options: { auto: { ...COSTING, ...(tolls ? {} : FREE), ...(strict ? NEVER_PAY : {}) } },
    language: 'ja-JP',
    format: 'osrm',
    shape_format: 'polyline6',
    turn_lanes: true,
  };
}

/** 通信はできたが、頼んだとおりに行ける道がない */
export class NoRoute extends Error {}
/** 道がないだけなら null にする。`.catch(orNull)` として使う。 */
export function orNull(error: unknown): null {
  if (error instanceof NoRoute) return null;
  throw error;
}

async function ask(body: object): Promise<ApiRoute[]> {
  const response = await wait(() =>
    fetch(API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Client-Id': CLIENT },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15_000),
    }),
  );
  const data = (await response.json().catch(() => null)) as { routes?: ApiRoute[]; code?: string } | null;
  if (data?.routes?.length) return data.routes;
  const message = `車で行けるルートが見つかりませんでした（${data?.code ?? response.status}）`;
  throw data?.code === 'NoRoute' || data?.code === 'NoSegment' ? new NoRoute(message) : new Error(message);
}

/** 近くに車の通れる道がないときは、ずっと離れた道を通ってしまう。これ以上離れたら、通れないものとする。 */
const FAR_M = 300;

function toRoute(answer: ApiRoute, origin: LatLng, { avoid, via, free }: Wish): RouteInfo {
  const read = readRoute(answer);
  const line = { path: read.path, along: read.guide.along };
  let from = 0;
  const placed = via?.map((v): Via => {
    const spot = nearest(line, v, from);
    if (!spot || spot.away > Math.max(FAR_M, 2 * (v.radius ?? 0))) throw new NoRoute('そこを通る道は見つかりませんでした');
    from = spot.at;
    const road = read.names.find((stretch) => stretch.from <= from && from <= stretch.to)?.name;
    return { ...v, at: from, ...(v.name === THIS_ROAD && road ? { name: road } : {}) };
  });
  return {
    durationMs: answer.duration * 1000,
    distanceM: answer.distance,
    ...read,
    origin: { lat: origin.lat, lng: origin.lng },
    at: Date.now(),
    ...(avoid?.length ? { avoid } : {}),
    ...(placed?.length ? { via: placed } : {}),
    ...(free === undefined ? {} : { free }),
  };
}

export async function requestRoute(origin: LatLng, to: Place, heading: number | null, wish: Wish = {}): Promise<RouteInfo> {
  const tolls = wish.free === undefined ? getSettings().tolls : !wish.free;
  const [answer] = await ask(routeRequest(origin, to, heading, tolls, wish));
  return toRoute(answer!, origin, wish);
}

/** 何倍かかっても、有料の道もフェリーも通らない道。橋や海底トンネルなど、ほかに行き方がなければ null。 */
export async function requestFreeRoad(origin: LatLng, to: Place): Promise<RouteInfo | null> {
  const road = await requestRoute(origin, to, null, { free: true, strict: true }).catch(orNull);
  return road && !isPaid(road) ? road : null; // 出発点や行き先が有料の道の上なら、そこだけは通っている
}

/** 出発前に選べるように、2〜3本の道を計算してもらう。先頭が、いちばん勧める道。 */
export async function requestRoads(origin: LatLng, to: Place): Promise<RouteInfo[]> {
  const { tolls } = getSettings();
  const answers = await ask({ ...routeRequest(origin, to, null, tolls), alternates: 2 });
  const roads = answers.map((answer) => toRoute(answer, origin, {}));
  if (tolls || !isPaid(roads[0]!)) return roads;
  // 有料道路を使わない設定なのに、湾を渡る橋などを勧められた。何倍かかっても、使わない道があれば、それを先に勧める
  const free = roads.find((road) => !isPaid(road)) ?? (await requestFreeRoad(origin, to).catch(() => null));
  return free ? [{ ...free, free: true }, ...roads.filter((road) => road !== free).slice(0, 2)] : roads;
}
