import { importLibrary, setOptions } from '@googlemaps/js-api-loader';
import { formatAddress } from './format';
import type { LatLng } from './geo';
import type { Place, RouteInfo } from './places';
import { getSettings } from './settings';
import { createStore } from './store';
import type { Theme } from './theme';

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

/** 夜の地図。もうひとつの地図（osm/style.ts）の夜の色に合わせる。 */
const NIGHT_STYLES: google.maps.MapTypeStyle[] = [
  { elementType: 'geometry', stylers: [{ color: '#1c1c1c' }] },
  { elementType: 'labels.text.fill', stylers: [{ color: '#d4d4d4' }] },
  { elementType: 'labels.text.stroke', stylers: [{ color: '#0f0f0f' }] },
  { elementType: 'labels.icon', stylers: [{ saturation: -100 }, { lightness: -20 }] },
  { featureType: 'administrative', elementType: 'geometry', stylers: [{ color: '#3d3d3d' }] },
  { featureType: 'administrative.locality', elementType: 'labels.text.fill', stylers: [{ color: '#ffffff' }] },
  { featureType: 'landscape.man_made', elementType: 'geometry', stylers: [{ color: '#212121' }] },
  { featureType: 'landscape.natural', elementType: 'geometry', stylers: [{ color: '#1f1f1f' }] },
  { featureType: 'poi', elementType: 'geometry', stylers: [{ color: '#272727' }] },
  { featureType: 'poi.park', elementType: 'geometry', stylers: [{ color: '#2b2b2b' }] },
  { featureType: 'poi.business', stylers: [{ visibility: 'off' }] },
  { featureType: 'road', elementType: 'geometry.fill', stylers: [{ color: '#666666' }] },
  { featureType: 'road', elementType: 'geometry.stroke', stylers: [{ color: '#0f0f0f' }] },
  { featureType: 'road.arterial', elementType: 'geometry.fill', stylers: [{ color: '#868686' }] },
  { featureType: 'road.highway', elementType: 'geometry.fill', stylers: [{ color: '#b4b4b4' }] },
  { featureType: 'transit.line', elementType: 'geometry', stylers: [{ color: '#5e5e5e' }] },
  { featureType: 'water', elementType: 'geometry', stylers: [{ color: '#050505' }] },
  { featureType: 'water', elementType: 'labels.text.fill', stylers: [{ color: '#a8a8a8' }] },
];

/** どちらも白黒。昼は Google マップの標準の地図から、色だけを抜く。 */
export const mapOptions = (theme: Theme): google.maps.MapOptions =>
  theme === 'day'
    ? { colorScheme: 'LIGHT', styles: [{ stylers: [{ saturation: -100 }] }, { featureType: 'poi.business', stylers: [{ visibility: 'off' }] }], backgroundColor: '#f1f1f1' }
    : { colorScheme: 'DARK', styles: NIGHT_STYLES, backgroundColor: '#1c1c1c' };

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
    address: formatAddress(p.formattedAddress ?? '') || undefined,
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

/** 車でのルートと、渋滞込みの所要時間 */
export const requestRoute = (origin: LatLng, to: Place): Promise<RouteInfo> => withTimeout(askRoute(origin, to));

async function askRoute(origin: LatLng, to: Place): Promise<RouteInfo> {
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
