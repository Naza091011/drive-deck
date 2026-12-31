import { distanceM, getGeo, type LatLng } from './geo';
import { follows, isCustom, isPaid, isTapped, marksOf, withCustom } from './osm/choices';
import { measure } from './osm/route';
import { orNull } from './osm/valhalla';
import { computeFreeRoad, computeRoads, computeRoute, forgetRoutes, placeKey, usesGoogle, type Place, type RouteInfo } from './places';
import { getSettings, updateSettings, type Engine } from './settings';
import { createStore, storage, useStore } from './store';
import { showToast } from './toast';

export interface Destination extends Place {
  /** Claude が勧める理由 */
  reason?: string;
  /** 案内に使う道。undefined = まだ計算していない / null = 計算できなかった */
  route?: RouteInfo | null;
  /** 選べる道。route も、この中にある。 */
  roads?: RouteInfo[];
  /** どれも有料の道のときに、有料を使わない道を探しているか、探し終わったか */
  freeSearch?: 'asking' | 'done';
  /** 前に選んだ道。開き直したときに、同じ道を選ぶために保存しておく。 */
  chosen?: Chosen;
}

/** どの道を選んだか。道を計算し直しても、同じ道を選べるようにする。 */
type Chosen = Pick<RouteInfo, 'via' | 'free'>;

export interface Trip {
  /** Claude が挙げた候補（地図に番号つきで出る） */
  candidates: Destination[];
  selected: Destination | null;
  /** ナビを始めた時刻。走っている間は、道のり全体ではなく車を映し続ける。 */
  drivingSince: number | null;
}

interface Saved {
  at: number;
  /** どちらの地図で選んだ場所か。Google の場所を他社の地図に出すことは規約で禁じられている。 */
  engine: Engine;
  trip: Trip;
}

const KEY = 'drive-deck.trip';
const ROUTE_KEY = 'drive-deck.route';
const KEEP_MS = 12 * 60 * 60_000;
const EMPTY: Trip = { candidates: [], selected: null, drivingSince: null };

const chosenIn = ({ route, chosen = {} }: Destination): Chosen => (route ? { via: route.via, free: route.free } : chosen);

/** 道は大きいので保存せず、どの道を選んだかだけを残す。 */
function withoutRoute({ route, roads: _roads, freeSearch: _search, chosen, ...rest }: Destination): Destination {
  const { via, free } = chosenIn({ ...rest, route, chosen });
  return via?.length || free !== undefined ? { ...rest, chosen: { via, free } } : rest;
}

/** ほかのアプリを開いている間に iOS がこのアプリを終了させても、戻ったときに続きから案内できるようにする。 */
function restore(): Trip {
  const saved = storage.read<Saved>(KEY);
  if (!saved || Date.now() - saved.at > KEEP_MS || saved.engine !== getSettings().engine) return EMPTY;
  const { candidates, selected, drivingSince } = saved.trip;
  const route = drivingSince ? storage.read<RouteInfo & { to: string }>(ROUTE_KEY) : null;
  if (selected && route?.guide && route.to === placeKey(selected)) {
    const guide = { ...route.guide, along: measure(route.path) };
    return { candidates, selected: { ...selected, route: { ...route, guide } }, drivingSince };
  }
  return { candidates, selected, drivingSince };
}

const store = createStore<Trip>(restore());
export const getTrip = store.get;
export const useTrip = () => useStore(store);
export const onTrip = store.subscribe;

let savedRoute: RouteInfo | null | undefined;

store.subscribe(() => {
  const { candidates, selected, drivingSince } = store.get();
  const trip: Trip = { candidates: candidates.map(withoutRoute), selected: selected && withoutRoute(selected), drivingSince };
  storage.write(KEY, { at: Date.now(), engine: getSettings().engine, trip } satisfies Saved);

  // 走っている道も残しておき、電波のない所で開き直しても案内を続ける。Google のルートは保存しない決まり。
  const route = drivingSince && selected?.route?.guide ? selected.route : null;
  if (route === savedRoute) return;
  savedRoute = route;
  if (route) storage.write(ROUTE_KEY, { ...route, to: placeKey(selected!), guide: { ...route.guide, along: [] } });
  else storage.remove(ROUTE_KEY);
});

export const isSame = (a: Place | null, b: Place | null): boolean => !!a && !!b && placeKey(a) === placeKey(b);

/** 同じ場所を指すもの（候補の一覧と、選んでいる行き先）を、まとめて直す。 */
export function amend(target: Place, change: (d: Destination) => Destination): void {
  const patch = (d: Destination) => (isSame(d, target) ? change(d) : d);
  store.set((t) => ({ ...t, candidates: t.candidates.map(patch), selected: t.selected && patch(t.selected) }));
}

/** いまの状態の行き先 */
export function current(target: Place): Destination | undefined {
  const { candidates, selected } = store.get();
  return [...(selected ? [selected] : []), ...candidates].find((d) => isSame(d, target));
}

export function setRoute(target: Place, route: RouteInfo | null): void {
  amend(target, (d) => {
    if (!route) return { ...d, route: d.route ?? null }; // 走行中の計算し直しに失敗しても、出ているルートは消さない
    // 信号の位置などを足しただけなら、選べる道のほうも同じものにする
    return { ...d, route, ...(d.roads ? { roads: d.roads.map((road) => (road.path === route.path ? route : road)) } : {}) };
  });
}

/** 選べる道を入れ替えて、その1つを選ぶ。`free` は、その道を引き直すときに有料を避けるか（RouteInfo.free）。 */
export function setRoads(
  target: Place,
  list: RouteInfo[],
  choice: RouteInfo,
  { free = choice.free, freeSearch }: Pick<RouteInfo, 'free'> & Pick<Destination, 'freeSearch'> = {},
): void {
  // ふつうに計算するといちばん良い道ではないものを選んだなら、引き直しても同じ道を通るように、目印を付ける
  const isBest = !choice.free && choice === list.find((road) => !isCustom(road));
  const via = choice.via?.length || isBest ? choice.via : marksOf(choice, list);
  const route: RouteInfo = { ...choice, via, free };
  amend(target, (d) => ({ ...d, roads: list.map((road) => (road === choice ? route : road)), route, freeSearch }));
}

export function clearTrip(): void {
  store.set(EMPTY);
}

/** 選べる道を計算して、その中から、前に選んだ道や、地図で押した所を通る道を選ぶ。 */
async function plan(origin: LatLng, target: Place, { via = [], free }: Chosen): Promise<{ roads: RouteInfo[]; choice: RouteInfo }> {
  const stops = via.filter(isTapped);
  const roads = await computeRoads(origin, target);
  const best = roads[0]!;
  if (stops.length > 0) {
    const custom = await computeRoute(origin, null, target, { via: stops, free }).catch(orNull);
    return custom ? { roads: withCustom(custom, roads), choice: custom } : { roads, choice: best };
  }
  if (!free) return { roads, choice: roads.find((road) => follows(road, via)) ?? best };
  // 有料を使わない道を選んでいた
  const unpaid = roads.filter((road) => !isPaid(road));
  const known = unpaid.find((road) => follows(road, via)) ?? unpaid[0];
  if (known) return { roads, choice: known };
  const other = await computeFreeRoad(origin, target).catch(orNull);
  return other ? { roads: [...roads.slice(0, 2), other], choice: other } : { roads, choice: best };
}

let attemptedAt = 0;
/** 行き先ごとの、いちばん新しい計算。前の計算の答えがあとから届いても、使わない。 */
const newest = new Map<string, symbol>();

/** 道を計算し直す。 */
async function updateRoute(target: Destination, origin: LatLng): Promise<RouteInfo | null> {
  attemptedAt = Date.now();
  const [key, turn] = [placeKey(target), Symbol()];
  newest.set(key, turn);
  const isNewest = () => newest.get(key) === turn;
  const wanted = () => chosenIn(current(target) ?? target);
  try {
    for (;;) {
      const { via, free } = wanted();
      const { roads, choice } = await plan(origin, target, { via, free });
      if (!isNewest()) return choice;
      const now = wanted();
      if (now.via !== via || now.free !== free) continue; // 待っている間に選び直したので、そちらに合わせる
      setRoads(target, roads, choice, { free: choice.free ?? (free && !isPaid(choice) ? true : undefined) });
      return choice;
    }
  } catch (error) {
    console.warn('ルートを計算できませんでした', error);
    if (isNewest()) setRoute(target, null);
    return null;
  }
}

/** いまの行き先の道を計算し直す。計算できなければ null。 */
export async function refreshRoute(): Promise<RouteInfo | null> {
  const { selected } = store.get();
  const { fix } = getGeo();
  return selected && fix ? updateRoute(selected, fix) : null;
}

/** 有料道路を使うかを切り替えて、道を計算し直す。前に選んだ道が有料かどうかより、いま切り替えたことを優先する。 */
export async function setTolls(tolls: boolean): Promise<void> {
  const { selected } = store.get();
  updateSettings({ tolls });
  forgetRoutes();
  if (selected) {
    amend(selected, ({ route, chosen, ...d }) => ({
      ...d,
      route: route && { ...route, free: undefined },
      chosen: chosen && { ...chosen, free: undefined },
      freeSearch: 'done', // いま並んでいるのは前の条件の道なので、計算し直すまで、有料を使わない道は探さない
    }));
  }
  const road = await refreshRoute();
  if (road || !selected?.route || getSettings().tolls !== tolls) return;
  // 前の条件の道が出たままなので、そのことを伝える。選べる道を空にしておくと、しばらくして計算し直す（keepRouteFresh）
  amend(selected, (d) => ({ ...d, roads: undefined }));
  showToast({ message: 'つながりにくいため、\n道を計算し直せませんでした' });
}

/** 候補を地図に出し、それぞれの所要時間を計算して返す。現在地がわからなければ時間なしで返す。 */
export async function showCandidates(candidates: Destination[]): Promise<Destination[]> {
  store.set({ candidates, selected: candidates[0] ?? null, drivingSince: null });
  const { fix } = getGeo();
  if (!fix) return candidates;
  return Promise.all(candidates.map(async (c) => ({ ...c, route: await updateRoute(c, fix) })));
}

export function select(destination: Destination): void {
  store.set((t) => {
    const known = t.candidates.find((c) => isSame(c, destination));
    return {
      candidates: known ? t.candidates : [],
      selected: known ?? destination,
      drivingSince: isSame(t.selected, destination) ? t.drivingSince : null,
    };
  });
  keepRouteFresh();
}

/** ラベルを付けたり直したりしたら、選んでいる行き先の呼び名も合わせる。 */
export function renameDestination(place: Place, name: string): void {
  if (current(place)) amend(place, (d) => ({ ...d, name }));
}

/** ナビを始めた。この画面の地図が車を追う。 */
export function startDriving(destination: Destination): void {
  select(destination);
  store.set((t) => ({ ...t, drivingSince: Date.now() }));
}

/** 案内をやめて、行き先は残す。走ったあとなら、ここからの道を選び直せるようにする。 */
export function stopDriving(): void {
  const { fix } = getGeo();
  store.set(({ selected, ...t }) => {
    const { route, roads } = selected ?? {};
    const still = route && fix && distanceM(route.origin, fix) < REFRESH_DISTANCE_M && roads?.some(({ path }) => path === route.path);
    return { ...t, selected: selected && { ...selected, roads: still ? roads : undefined }, drivingSince: null };
  });
  keepRouteFresh();
}

const REFRESH_MS = 5 * 60_000;
const REFRESH_DISTANCE_M = 200; // 渋滞でも更新し、駐車中は問い合わせない
const RETRY_MS = 60_000;

/** 走っている間も到着予想がずれないように、ときどき計算し直す。位置が届くたびに呼ぶ。 */
export function keepRouteFresh(): void {
  const { selected, drivingSince } = store.get();
  const { fix } = getGeo();
  if (!selected || !fix || document.visibilityState !== 'visible') return;
  const { route } = selected;
  const rested = Date.now() - attemptedAt > RETRY_MS;
  // OpenStreetMap の案内には渋滞の情報がないので、走行中は道を外れたときだけ引き直す（drive.ts）
  const steady = !usesGoogle() && drivingSince !== null;
  const moved = !!route && Date.now() - route.at > REFRESH_MS && distanceM(route.origin, fix) > REFRESH_DISTANCE_M;
  const stale = !route || (!steady && (moved || !selected.roads));
  if (route === undefined || (stale && rested)) void updateRoute(selected, fix);
}
