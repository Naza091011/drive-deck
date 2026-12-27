import { createStore, storage, useStore } from './store';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Fix extends LatLng {
  accuracy: number;
  /** 進行方向（度）。止まっているときは null。 */
  heading: number | null;
  /** 速さ（m/秒）。わからないときは 0。 */
  speed: number;
  at: number;
}

/** off = まだ許可を求めていない */
export type GeoStatus = 'off' | 'searching' | 'ok' | 'denied' | 'unavailable';

export interface GeoState {
  status: GeoStatus;
  fix: Fix | null;
}

const LAST_KEY = 'drive-deck.lastPosition';
/**
 * 起動と同時に測り始めてよいか。
 * true: 前に許可された。
 * false: 許可されていても、起動時の要求だけは断られた（ボタンを押したときしか受け付けない iPhone がある）。
 */
const AUTO_KEY = 'drive-deck.locationAuto';
/** 確認も返事も来ないまま待つ時間 */
const SILENCE_MS = 30_000;

const auto = storage.read<boolean>(AUTO_KEY) === true;
const store = createStore<GeoState>({ status: auto ? 'searching' : 'off', fix: null });

export const getGeo = store.get;
export const useGeo = () => useStore(store);
export const onGeo = store.subscribe;

/** 前回終了時の場所。GPS が届くまでの地図の初期表示にだけ使う。 */
export const lastKnownPosition = (): LatLng | null => storage.read<LatLng>(LAST_KEY);

let watchId: number | null = null;
let savedAt = 0;
let silence: ReturnType<typeof setTimeout> | undefined;

/** 一度断られたページは、開き直すまで WebKit が二度と確認しない */
let refused = false;

/** 前に許可されていれば、起動と同時に測り始める。 */
export function resumeGeo(): void {
  if (auto) watch(true);
}

/** ボタンを押した流れの中で呼ぶ。許可を求めて測り始め、断られたら `onDenied` を呼ぶ。 */
export function startGeo(onDenied: () => void): void {
  if (refused) location.reload();
  else watch(false, onDenied);
}

function watch(atLaunch: boolean, onDenied?: () => void): void {
  if (!('geolocation' in navigator)) {
    store.set({ status: 'unavailable', fix: null });
    return;
  }
  const giveUp = () => {
    refused = true;
    if (atLaunch) storage.write(AUTO_KEY, false);
    else storage.remove(AUTO_KEY);
    store.set({ status: atLaunch ? 'off' : 'denied', fix: null });
  };
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  store.set({ status: 'searching', fix: null });
  clearTimeout(silence);
  silence = setTimeout(giveUp, SILENCE_MS);

  watchId = navigator.geolocation.watchPosition(
    ({ coords, timestamp }) => {
      clearTimeout(silence);
      refused = false;
      const speed = Math.max(0, coords.speed ?? 0);
      // 歩くより遅い間は、向きが定まらない
      const heading = coords.heading !== null && Number.isFinite(coords.heading) && speed > 1 ? coords.heading : null;
      const fix: Fix = {
        lat: coords.latitude,
        lng: coords.longitude,
        accuracy: coords.accuracy,
        heading,
        speed,
        at: timestamp,
      };
      if (store.get().status !== 'ok' && (atLaunch || storage.read(AUTO_KEY) === null)) storage.write(AUTO_KEY, true);
      store.set({ status: 'ok', fix });
      if (Date.now() - savedAt > 30_000) {
        savedAt = Date.now();
        storage.write(LAST_KEY, { lat: fix.lat, lng: fix.lng });
      }
    },
    (error) => {
      clearTimeout(silence);
      if (error.code === error.PERMISSION_DENIED) {
        giveUp();
        onDenied?.();
      } else {
        // トンネルなどの一時的な失敗。最後の位置は残す。
        store.set((s) => ({ ...s, status: s.fix ? 'searching' : 'unavailable' }));
      }
    },
    { enableHighAccuracy: true, maximumAge: 2_000, timeout: 20_000 },
  );
}

const EARTH_M = 6_371_000;
const rad = (deg: number) => (deg * Math.PI) / 180;

/** 道のりがあとどれだけ残っているか（1 = 出発点、0 = 到着）。いちばん近い所まで進んだとみなす。 */
export function shareLeft(path: LatLng[], at: LatLng): number {
  const shrink = Math.cos(rad(at.lat)); // 経度1度は、緯度が高いほど短い
  let passed = 0;
  let nearest = { away: Infinity, passed: 0 };
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!];
    const [dx, dy] = [(b.lng - a.lng) * shrink, b.lat - a.lat];
    const [px, py] = [(at.lng - a.lng) * shrink, at.lat - a.lat];
    const along = Math.min(1, Math.max(0, (px * dx + py * dy) / (dx * dx + dy * dy || 1)));
    const away = Math.hypot(px - along * dx, py - along * dy);
    const length = distanceM(a, b);
    if (away < nearest.away) nearest = { away, passed: passed + along * length };
    passed += length;
  }
  return passed > 0 ? 1 - nearest.passed / passed : 0;
}

/** 2点間の直線距離（m）。 */
export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}
