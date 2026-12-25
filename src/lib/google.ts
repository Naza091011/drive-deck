import { importLibrary, setOptions } from '@googlemaps/js-api-loader';
import { distanceM, type LatLng } from './geo';
import { getSettings } from './settings';
import { createStore } from './store';

export interface Place extends LatLng {
  /** Google の場所ID。地図を直接タップした地点にはない。 */
  placeId?: string;
  name: string;
  address?: string;
  category?: string;
  rating?: number;
  ratingCount?: number;
  /** 今日の営業時間（分かる場合だけ） */
  hoursToday?: string;
}

export interface RouteInfo {
  durationMs: number;
  distanceM: number;
  path: LatLng[];
  origin: LatLng;
  at: number;
}

export type MapsStatus = 'idle' | 'loading' | 'ready' | 'bad-key' | 'offline';
export const mapsStatus = createStore<MapsStatus>('idle');

declare global {
  interface Window {
    gm_authFailure?: () => void;
  }
}

let loading: Promise<void> | null = null;
let configured = false;

/** Google マップ本体を読み込む。キーを変えたときはページごと読み直すこと。 */
export function loadMaps(): Promise<void> {
  if (loading) return loading;
  mapsStatus.set((s) => (s === 'offline' ? s : 'loading')); // 読み直しのたびにお知らせが点滅しないようにする
  window.gm_authFailure = () => mapsStatus.set('bad-key');
  if (!configured) {
    setOptions({ key: getSettings().googleKey, v: 'weekly', language: 'ja', region: 'JP' });
    configured = true;
  }
  loading = importLibrary('maps').then(
    () => mapsStatus.set((s) => (s === 'bad-key' ? s : 'ready')),
    (error) => {
      loading = null;
      mapsStatus.set('offline');
      throw error;
    },
  );
  return loading;
}

/** 写真のような黒基調の地図。 */
export const MAP_STYLES: google.maps.MapTypeStyle[] = [
  { elementType: 'geometry', stylers: [{ color: '#0c0c0e' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#a3a3a8' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0c0c0e' }] },
  { elementType: 'labels.icon', stylers: [{ saturation: -100 }, { lightness: -20 }] },
  { featureType: 'administrative', elementType: 'geometry', stylers: [{ color: '#2b2b30' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#e6e6ea' }] },
  { featureType: 'landscape.man_made', elementType: 'geometry', stylers: [{ color: '#111114' }] },
  { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#0e0f10' }] },
  { featureType: 'poi', elementType: 'geometry', stylers: [{ color: '#131316' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#121614' }] },
  { featureType: 'poi.business', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry.fill', stylers: [{ color: '#34343a' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#0c0c0e' }] },
  { featureType: 'road.local', elementType: 'geometry.fill', stylers: [{ color: '#242428' }] },
  { featureType: 'road.arterial', elementType: 'geometry.fill', stylers: [{ color: '#45454c' }] },
  { featureType: 'road.highway', elementType: 'geometry.fill', stylers: [{ color: '#6c6c75' }] },
  { featureType: 'transit.line', elementType: 'geometry', stylers: [{ color: '#2c2c31' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#1a1c21' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#6d7078' }] },
];

/** 電波の弱い所で、返事を待ったまま画面が止まらないようにする。 */
function withTimeout<T>(work: Promise<T>, ms = 12_000): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const limit = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('Googleから返事がありません。電波が弱いようです。')), ms);
  });
  return Promise.race([work, limit]).finally(() => clearTimeout(timer));
}

const BASIC_FIELDS = ['id', 'displayName', 'formattedAddress', 'location', 'primaryTypeDisplayName'];
const EXTRA_FIELDS = ['rating', 'userRatingCount', 'regularOpeningHours'];

/** キーの種類によっては評価や営業時間を取れない。一度断られたら以後は頼まない。 */
let extraFieldsAllowed = true;

/** 「金曜日: 10時00分～18時00分」のような行から、今日の分を選ぶ（並び順は言語で変わるため曜日名で探す）。 */
export function pickToday(lines: readonly string[] | undefined, now = new Date()): string | undefined {
  const today = `${'日月火水木金土'[now.getDay()]}曜日`;
  return lines?.find((line) => line.startsWith(today));
}

function toPlace(p: google.maps.places.Place): Place | null {
  const { location } = p;
  if (!location) return null;
  return {
    placeId: p.id,
    name: p.displayName || p.formattedAddress || '名称不明の場所',
    address: p.formattedAddress?.replace(/^日本、\s*/, '').replace(/^〒\d{3}-\d{4}\s*/, '') || undefined,
    category: p.primaryTypeDisplayName ?? undefined,
    rating: p.rating ?? undefined,
    ratingCount: p.userRatingCount ?? undefined,
    hoursToday: pickToday(p.regularOpeningHours?.weekdayDescriptions),
    lat: location.lat(),
    lng: location.lng(),
  };
}

/** Google マップで場所を探す。`near` は「このあたりを優先」という目安。 */
export const searchPlaces = (query: string, near: LatLng | null, limit = 8): Promise<Place[]> =>
  withTimeout(requestPlaces(query, near, limit));

async function requestPlaces(query: string, near: LatLng | null, limit: number): Promise<Place[]> {
  await loadMaps();
  const { Place: PlaceClass } = (await importLibrary('places')) as google.maps.PlacesLibrary;
  const request = (fields: string[]) =>
    PlaceClass.searchByText({
      textQuery: query,
      fields,
      language: 'ja',
      region: 'jp',
      maxResultCount: limit,
      ...(near ? { locationBias: { center: { lat: near.lat, lng: near.lng }, radius: 50_000 } } : {}),
    });

  let places: google.maps.places.Place[];
  if (extraFieldsAllowed) {
    try {
      ({ places } = await request([...BASIC_FIELDS, ...EXTRA_FIELDS]));
    } catch (error) {
      ({ places } = await request(BASIC_FIELDS)); // これも失敗なら、項目のせいではないのでそのまま投げる
      extraFieldsAllowed = false;
      console.warn('評価・営業時間なしで検索します', error);
    }
  } else {
    ({ places } = await request(BASIC_FIELDS));
  }
  return places.map(toPlace).filter((p): p is Place => p !== null);
}

/** 地図上の施設アイコンをタップしたときに名前を引く。 */
export async function lookupPlace(placeId: string, fallback: LatLng): Promise<Place> {
  const unnamed: Place = { ...fallback, name: '地図で選んだ場所' };
  try {
    const { Place: PlaceClass } = (await importLibrary('places')) as google.maps.PlacesLibrary;
    const place = new PlaceClass({ id: placeId, requestedLanguage: 'ja' });
    await withTimeout(place.fetchFields({ fields: ['displayName', 'formattedAddress', 'location'] }));
    return toPlace(place) ?? unnamed;
  } catch {
    return unnamed;
  }
}

const ROUTE_TTL_MS = 5 * 60_000;
const ROUTE_ORIGIN_SLACK_M = 500;
const routeCache = new Map<string, RouteInfo>();
const routePending = new Map<string, Promise<RouteInfo>>();
const routeKey = (p: Place) => p.placeId ?? `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;

async function requestRoute(origin: LatLng, to: Place): Promise<RouteInfo> {
  await loadMaps();
  const { Route } = (await importLibrary('routes')) as google.maps.RoutesLibrary;
  const { routes } = await Route.computeRoutes({
    origin: { lat: origin.lat, lng: origin.lng },
    destination: { lat: to.lat, lng: to.lng },
    travelMode: 'DRIVING',
    routingPreference: 'TRAFFIC_AWARE',
    fields: ['durationMillis', 'distanceMeters', 'path'],
    language: 'ja',
    region: 'jp',
  });
  const route = routes?.[0];
  if (!route || route.durationMillis == null || route.distanceMeters == null) {
    throw new Error('車で行けるルートが見つかりませんでした');
  }
  return {
    durationMs: route.durationMillis,
    distanceM: route.distanceMeters,
    path: (route.path ?? []).map((p) => ({ lat: p.lat, lng: p.lng })),
    origin: { lat: origin.lat, lng: origin.lng },
    at: Date.now(),
  };
}

/** 車でのルートと、渋滞込みの所要時間。直前の結果は使い回して、Google への問い合わせ回数を節約する。 */
export function computeRoute(origin: LatLng, to: Place): Promise<RouteInfo> {
  const key = routeKey(to);
  const cached = routeCache.get(key);
  if (cached && Date.now() - cached.at < ROUTE_TTL_MS && distanceM(cached.origin, origin) < ROUTE_ORIGIN_SLACK_M) {
    return Promise.resolve(cached);
  }
  const running = routePending.get(key);
  if (running) return running;

  const request = withTimeout(requestRoute(origin, to))
    .then((info) => {
      routeCache.set(key, info);
      return info;
    })
    .finally(() => routePending.delete(key));
  routePending.set(key, request);
  return request;
}
