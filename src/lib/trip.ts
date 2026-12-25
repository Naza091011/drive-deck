import { distanceM, getGeo, type LatLng } from './geo';
import { computeRoute, type Place, type RouteInfo } from './google';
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

const KEY = 'drive-deck.trip';
const KEEP_MS = 12 * 60 * 60_000;
const EMPTY: Trip = { candidates: [], selected: null, drivingSince: null };

/** Google マップで案内中に iOS がこのアプリを終了させても、戻ったときに候補が残るようにする。 */
function restore(): Trip {
  const saved = storage.read<{ at: number; trip: Trip }>(KEY);
  if (!saved || Date.now() - saved.at > KEEP_MS) return EMPTY;
  const stale = ({ route: _route, ...rest }: Destination): Destination => rest;
  return {
    candidates: saved.trip.candidates.map(stale),
    selected: saved.trip.selected && stale(saved.trip.selected),
    drivingSince: saved.trip.drivingSince ?? null,
  };
}

const store = createStore<Trip>(restore());
export const getTrip = store.get;
export const useTrip = () => useStore(store);

store.subscribe(() => storage.write(KEY, { at: Date.now(), trip: store.get() }));

export const destinationId = (d: Place): string => d.placeId ?? `${d.lat.toFixed(5)},${d.lng.toFixed(5)}`;
export const isSame = (a: Place | null, b: Place | null): boolean =>
  !!a && !!b && destinationId(a) === destinationId(b);

function setRoute(target: Destination, route: RouteInfo | null): void {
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

/** 候補を地図に出し、それぞれの所要時間を計算して返す。現在地がわからなければ時間なしで返す。 */
export async function showCandidates(candidates: Destination[]): Promise<Destination[]> {
  store.set({ candidates, selected: candidates[0] ?? null, drivingSince: null });
  const { fix } = getGeo();
  if (!fix) return candidates;
  return Promise.all(candidates.map(async (c) => ({ ...c, route: await updateRoute(c, fix) })));
}

export function select(destination: Destination): void {
  store.set((t) => {
    const known = t.candidates.some((c) => isSame(c, destination));
    return {
      candidates: known ? t.candidates : [],
      selected: destination,
      drivingSince: isSame(t.selected, destination) ? t.drivingSince : null,
    };
  });
  keepRouteFresh();
}

/** ナビを始めた。Google マップから戻ってきたとき、この画面の地図が車を追う。 */
export function startDriving(destination: Destination): void {
  select(destination);
  store.set((t) => ({ ...t, drivingSince: Date.now() }));
}

const REFRESH_MS = 5 * 60_000;
const REFRESH_DISTANCE_M = 200; // 渋滞でも更新し、駐車中は問い合わせない
const RETRY_MS = 60_000;

/** 走っている間も到着予想がずれないように、ときどき計算し直す。位置が届くたびに呼ぶ。 */
export function keepRouteFresh(): void {
  const { selected } = store.get();
  const { fix } = getGeo();
  if (!selected || !fix || document.visibilityState !== 'visible') return;
  const { route } = selected;
  const stale = !route || (Date.now() - route.at > REFRESH_MS && distanceM(route.origin, fix) > REFRESH_DISTANCE_M);
  const rested = Date.now() - attemptedAt > RETRY_MS;
  if (route === undefined || (stale && rested)) void updateRoute(selected, fix);
}
