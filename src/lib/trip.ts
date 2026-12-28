import { distanceM, getGeo, type LatLng } from './geo';
import { measure } from './osm/route';
import { computeRoute, placeKey, usesGoogle, type Place, type RouteInfo } from './places';
import { getSettings, type Engine } from './settings';
import { createStore, storage, useStore } from './store';

export interface Destination extends Place {
  /** Claude が勧める理由 */
  reason?: string;
  /** undefined = まだ計算していない / null = 計算できなかった */
  route?: RouteInfo | null;
}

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

const withoutRoute = ({ route: _route, ...rest }: Destination): Destination => rest;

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

export function setRoute(target: Destination, route: RouteInfo | null): void {
  // 走行中の計算し直しに失敗しても、出ているルートは消さない
  const patch = (d: Destination) => (isSame(d, target) ? { ...d, route: route ?? d.route ?? null } : d);
  store.set((t) => ({ ...t, candidates: t.candidates.map(patch), selected: t.selected && patch(t.selected) }));
}

export function clearTrip(): void {
  store.set(EMPTY);
}

let attemptedAt = 0;

async function updateRoute(target: Destination, origin: LatLng): Promise<RouteInfo | null> {
  attemptedAt = Date.now();
  const route = await computeRoute(origin, target).catch((error: unknown) => {
    console.warn('ルートを計算できませんでした', error);
    return null;
  });
  setRoute(target, route);
  return route;
}

/** 有料道路を使うかを切り替えたときに、いまの行き先のルートを計算し直す。 */
export async function refreshRoute(): Promise<void> {
  const { selected } = store.get();
  const { fix } = getGeo();
  if (selected && fix) await updateRoute(selected, fix);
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
  const patch = (d: Destination) => (isSame(d, place) ? { ...d, name } : d);
  const { candidates, selected } = store.get();
  if (![...candidates, selected].some((d) => isSame(d, place))) return;
  store.set((t) => ({ ...t, candidates: candidates.map(patch), selected: selected && patch(selected) }));
}

/** ナビを始めた。この画面の地図が車を追う。 */
export function startDriving(destination: Destination): void {
  select(destination);
  store.set((t) => ({ ...t, drivingSince: Date.now() }));
}

/** 案内をやめて、行き先は残す。 */
export function stopDriving(): void {
  store.set((t) => ({ ...t, drivingSince: null }));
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
  const stale =
    !route || (!steady && Date.now() - route.at > REFRESH_MS && distanceM(route.origin, fix) > REFRESH_DISTANCE_M);
  if (route === undefined || (stale && rested)) void updateRoute(selected, fix);
}
