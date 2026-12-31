import { distanceM, getGeo, type LatLng } from './geo';
import { isCustom, isPaid, isTapped, keepTwo, sharedShare, tollM, withCustom } from './osm/choices';
import { NoRoute } from './osm/valhalla';
import { computeFreeRoad, computeRoute, rememberRoads, usesGoogle, type RouteInfo, type Via } from './places';
import { getSettings } from './settings';
import { showToast } from './toast';
import { amend, current, getTrip, isSame, refreshRoute, setRoads, type Destination } from './trip';

/** 出発する前に、通る道を選ぶ。 */

/** どれも有料の道なので、有料を使わない道も1本見せたいか */
const wantsFree = ({ roads = [], freeSearch }: Destination): boolean =>
  !usesGoogle() &&
  getSettings().tolls &&
  freeSearch !== 'done' &&
  roads.length > 0 &&
  roads.every((road) => isPaid(road) && !road.free && !isCustom(road));

/** 画面に並べる道。`waiting` なら、有料を使わない道をまだ探している（その場所を空けておく）。 */
export function roadsToShow(destination: Destination): { roads: RouteInfo[]; waiting: boolean } {
  const { route, roads = route ? [route] : [] } = destination;
  return wantsFree(destination) ? { roads: keepTwo(roads, route), waiting: true } : { roads, waiting: false };
}

/** 並んでいる道から選ぶ。 */
export function chooseRoad({ path }: RouteInfo): void {
  const { selected } = getTrip();
  const { roads = [], freeSearch } = selected ?? {};
  const road = roads.find((r) => r.path === path);
  if (!selected || !road) return;
  // 有料の道と見比べて、有料でない道を選んだなら、道を外れて引き直すときも有料を使わない
  const free = road.free ?? (!isPaid(road) && roads.some(isPaid) ? true : undefined);
  setRoads(selected, roads, road, { free, freeSearch });
}

/** どれも有料の道なら、有料を使わない道を1本探して足す。出発前の画面を出している間に呼ぶ。 */
export async function addFreeRoad(): Promise<void> {
  const { selected, drivingSince } = getTrip();
  if (!selected || drivingSince || selected.freeSearch || !wantsFree(selected)) return;
  amend(selected, (d) => ({ ...d, freeSearch: 'asking' }));
  const road = await computeFreeRoad(getGeo().fix ?? selected.roads![0]!.origin, selected).catch((error: unknown) => {
    console.warn('有料を使わない道を計算できませんでした', error);
    return null;
  });
  const now = current(selected);
  if (now?.freeSearch !== 'asking' || !now.roads) return; // 待っている間に、計算し直した

  const known = now.roads;
  const cheaper = !!road && (!isPaid(road) || known.every((r) => tollM(r) - tollM(road) > 1_000) || (!road.ferry && known.every((r) => r.ferry)));
  if (!cheaper || known.some((r) => sharedShare(road, r) > 0.9)) {
    amend(selected, (d) => ({ ...d, freeSearch: 'done' })); // 橋や海底トンネルなど、ほかに行き方がない
    return;
  }
  const roads = [...keepTwo(known, now.route), road];
  rememberRoads(selected, roads);
  amend(selected, (d) => ({ ...d, roads, freeSearch: 'done' }));
}

/* ---------- 地図で押した所を通る ---------- */

const MAX_STOPS = 5;

/** いちばん遠回りにならない順番に入れる。 */
function insert(stops: Via[], stop: Via, from: LatLng, to: LatLng): Via[] {
  const points = [from, ...stops, to];
  const extra = points.slice(1).map((next, i) => distanceM(points[i]!, stop) + distanceM(stop, next) - distanceM(points[i]!, next));
  const at = extra.indexOf(Math.min(...extra));
  return [...stops.slice(0, at), stop, ...stops.slice(at)];
}

/** `stops` をすべて通る道を計算して、選ぶ。 */
async function goThrough(target: Destination, stops: Via[]): Promise<void> {
  const { fix } = getGeo();
  if (!fix) return;
  // 有料の道を押したのなら、設定や前の選び方に関わらず、有料の道を通る
  const free = stops.some(({ toll }) => toll) ? false : target.route?.free || undefined;
  const { tolls } = getSettings();
  let road: RouteInfo;
  try {
    road = await computeRoute(fix, null, target, { via: stops, free });
  } catch (error) {
    console.warn('そこを通る道を計算できませんでした', error);
    showToast({ message: error instanceof NoRoute ? 'そこを通る道は見つかりませんでした' : 'つながりにくいため、道を計算できませんでした' });
    return;
  }
  const { selected, drivingSince } = getTrip();
  if (!selected || !isSame(selected, target) || drivingSince) return;
  setRoads(target, withCustom(road, selected.roads ?? [], selected.route), road, { freeSearch: 'done' });
  if (getSettings().tolls !== tolls) await refreshRoute(); // 計算している間に、有料道路を使うかを切り替えた
}

const stopsOf = ({ route }: Destination): Via[] => route?.via?.filter(isTapped) ?? [];
const samePoint = (a: LatLng, b: LatLng) => a.lat === b.lat && a.lng === b.lng;

/** 地図で押した所を通る。 */
export async function addStop(stop: Via): Promise<void> {
  const { selected } = getTrip();
  const { fix } = getGeo();
  if (!selected || !fix) return;
  const stops = stopsOf(selected);
  if (stops.length >= MAX_STOPS) {
    showToast({ message: `通る所は${MAX_STOPS}つまでです。\n地図の白い丸を押すと、減らせます` });
    return;
  }
  await goThrough(selected, insert(stops, stop, fix, selected));
}

/** 通るのをやめる。 */
export async function dropStop(stop: Via): Promise<void> {
  const { selected } = getTrip();
  if (!selected) return;
  const stops = stopsOf(selected).filter((s) => !samePoint(s, stop));
  if (stops.length > 0) return goThrough(selected, stops);
  // 並んでいるほかの道に戻してから、もとの2〜3本に戻す。計算したばかりなら、覚えている道をそのまま使う
  const others = selected.roads?.filter((road) => !isCustom(road)) ?? [];
  if (others[0]) setRoads(selected, others, others[0], { freeSearch: 'done' });
  else if (selected.route) amend(selected, (d) => ({ ...d, route: { ...d.route!, via: undefined } }));
  await refreshRoute();
}
