import { createStore, storage, useStore } from './store';

export interface LatLng {
  lat: number;
  lng: number;
}

export interface Fix extends LatLng {
  accuracy: number;
  /** 進行方向（度）。止まっているときは null。 */
  heading: number | null;
  at: number;
}

export type GeoStatus = 'searching' | 'ok' | 'denied' | 'unavailable';

export interface GeoState {
  status: GeoStatus;
  fix: Fix | null;
}

const LAST_KEY = 'drive-deck.lastPosition';
const store = createStore<GeoState>({ status: 'searching', fix: null });

export const getGeo = store.get;
export const useGeo = () => useStore(store);

/** 前回終了時の場所。GPS が届くまでの地図の初期表示にだけ使う。 */
export const lastKnownPosition = (): LatLng | null => storage.read<LatLng>(LAST_KEY);

let watchId: number | null = null;
let savedAt = 0;

export function startGeo(): void {
  if (!('geolocation' in navigator)) {
    store.set({ status: 'unavailable', fix: null });
    return;
  }
  if (watchId !== null) navigator.geolocation.clearWatch(watchId);
  store.set((s) => ({ ...s, status: s.fix ? s.status : 'searching' }));

  watchId = navigator.geolocation.watchPosition(
    ({ coords, timestamp }) => {
      const heading =
        coords.heading !== null && Number.isFinite(coords.heading) && (coords.speed ?? 0) > 1.5
          ? coords.heading
          : null;
      const fix: Fix = {
        lat: coords.latitude,
        lng: coords.longitude,
        accuracy: coords.accuracy,
        heading,
        at: timestamp,
      };
      store.set({ status: 'ok', fix });
      if (Date.now() - savedAt > 30_000) {
        savedAt = Date.now();
        storage.write(LAST_KEY, { lat: fix.lat, lng: fix.lng });
      }
    },
    (error) => {
      if (error.code === error.PERMISSION_DENIED) {
        store.set({ status: 'denied', fix: null });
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

/** 2点間の直線距離（m）。 */
export function distanceM(a: LatLng, b: LatLng): number {
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_M * Math.asin(Math.min(1, Math.sqrt(h)));
}
