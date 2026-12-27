import { distanceM, type LatLng } from '../geo';
import type { Place } from '../places';
import { inTurn } from './turns';

/**
 * 場所の検索。どちらも無料で、キーはいらない。
 * - Nominatim（OpenStreetMap の公式の検索）: 名前・店・「地名 種類」。1秒に1回まで、打つたびの予測検索は禁止。
 *   https://operations.osmfoundation.org/policies/nominatim/
 * - 国土地理院の住所検索: 番地まで入った住所
 */
const NOMINATIM = 'https://nominatim.openstreetmap.org/search';
const GSI = 'https://msearch.gsi.go.jp/address-search/AddressSearch';

const wait = inTurn(1_100);

interface ApiPlace {
  lat: string;
  lon: string;
  category: string;
  type: string;
  importance: number;
  name: string;
  display_name: string;
}
interface GsiPlace {
  geometry: { coordinates: [lng: number, lat: number] };
  properties: { title: string };
}

const LABELS: Record<string, string> = {
  cafe: 'カフェ',
  restaurant: 'レストラン',
  fast_food: 'ファストフード',
  food_court: 'フードコート',
  ice_cream: 'アイス',
  bar: 'バー',
  pub: '居酒屋',
  fuel: 'ガソリンスタンド',
  charging_station: 'EV充電',
  parking: '駐車場',
  toilets: 'トイレ',
  hospital: '病院',
  clinic: '病院',
  pharmacy: '薬局',
  bank: '銀行',
  atm: 'ATM',
  post_office: '郵便局',
  police: '交番',
  place_of_worship: '神社・寺',
  public_bath: '温泉・銭湯',
  ferry_terminal: 'フェリー乗り場',
  theatre: '劇場',
  cinema: '映画館',
  convenience: 'コンビニ',
  supermarket: 'スーパー',
  mall: 'ショッピングモール',
  department_store: 'デパート',
  bakery: 'パン屋',
  hotel: 'ホテル',
  guest_house: '宿',
  ryokan: '旅館',
  camp_site: 'キャンプ場',
  attraction: '観光スポット',
  viewpoint: '展望スポット',
  museum: '博物館',
  gallery: '美術館',
  aquarium: '水族館',
  zoo: '動物園',
  theme_park: 'テーマパーク',
  park: '公園',
  garden: '庭園',
  beach: '海岸',
  peak: '山',
  island: '島',
  islet: '島',
  castle: '城',
  shrine: '神社',
  temple: '寺',
  marina: 'マリーナ',
  golf_course: 'ゴルフ場',
  stadium: 'スタジアム',
  services: 'サービスエリア・道の駅',
  rest_area: 'パーキングエリア',
  station: '駅',
  aerodrome: '空港',
  bus_stop: 'バス停',
};

/** OpenStreetMap の分類名を日本語にする。 */
export const labelOf = (type: string): string | undefined => LABELS[type];

/** 近い順に並べればよい、店や施設の種類 */
const KINDS =
  /^(コンビニ|ガソリンスタンド|駐車場|トイレ|カフェ|喫茶店|ラーメン屋?|レストラン|ファミレス|食堂|寿司|焼肉|居酒屋|パン屋|スーパー|ドラッグストア|薬局|病院|銀行|ATM|郵便局|交番|ホテル|旅館|温泉|銭湯|公園|展望台|キャンプ場|神社|お?寺|城|美術館|博物館|水族館|動物園|遊園地|映画館|図書館|ショッピングモール|charging station)$/i;
/** 数が少ないので、広い範囲から名前で探す種類 */
const SPARSE = /^(道の駅|サービスエリア|パーキングエリア)$/;

/** そのままでは見つからない言い方を、OpenStreetMap に載っている言い方に直す。 */
const WORDINGS: [pattern: RegExp, wording: string][] = [
  [/サービスエリア$/, 'SA'],
  [/パーキングエリア$/, 'PA'],
  [/インター(チェンジ)?$/, 'IC'],
  [/ジャンクション$/, 'JCT'],
  [/^スタバ/, 'スターバックス'],
  [/^セブン(-?イレブン)?(?=$| )/, 'セブン-イレブン'],
  [/^ファミマ/, 'ファミリーマート'],
  [/^(マック|マクド)(?=$| )/, 'マクドナルド'],
  [/^ケンタ(?=$| )/, 'ケンタッキー'],
  [/^(ガソスタ|ガソリン|給油)$/, 'ガソリンスタンド'],
  [/^(EV ?)?充電(器|スポット|スタンド|ステーション)?$/i, 'charging station'],
  [/^ディズニー(ランド|シー)$/, '東京ディズニー$1'],
  [/^(USJ|ユニバ)$/i, 'ユニバーサル・スタジオ・ジャパン'],
];

export function reword(query: string): string {
  if (SPARSE.test(query)) return query; // 「サービスエリア」だけなら、種類として探す
  return WORDINGS.reduce((text, [pattern, wording]) => text.replace(pattern, wording), query);
}

const tidy = (text: string) => text.normalize('NFKC').replace(/\s+/g, ' ').trim();
/** 表記の揺れ（全角と半角・空白・「の」など）をならした、比べるための名前 */
export const key = (text: string) => tidy(text).replace(/[\s・\-ー]/g, '').replace(/ノ|の/g, '').toLowerCase();

/** 目的地にしても役に立たないもの（歩道・線路・バス停など） */
function usefulness({ category, type }: ApiPlace): number {
  if (category === 'highway') return type === 'services' || type === 'rest_area' ? 1 : type === 'bus_stop' ? 0.4 : 0;
  if (category === 'railway') return type === 'station' || type === 'halt' ? 1 : 0;
  if (category === 'waterway' || category === 'route' || category === 'information') return 0;
  if (type === 'bicycle_rental' || type === 'bicycle_parking' || type === 'vending_machine') return 0.4;
  return 1;
}

/** 「スターバックス, 若宮大路, 小町一丁目, 鎌倉市, 神奈川県, 248-0006, 日本」→「神奈川県 鎌倉市 小町一丁目 若宮大路」 */
export function addressOf(displayName: string, name: string): string | undefined {
  const parts = displayName.split(', ').filter((p) => p !== '日本' && p !== name && !/^\d{3}-\d{4}$/.test(p) && !/^\d+$/.test(p));
  const first = (part: string) => part.split(';')[0]; // 名前が2つある道は「A;B」と書かれている
  return parts.reverse().slice(0, 4).map(first).join(' ') || undefined;
}

function toPlace(p: ApiPlace): Place {
  const label = LABELS[p.type];
  const name = tidy(p.name) || label || tidy(p.display_name.split(', ')[0] ?? '') || '名称不明の場所';
  return {
    name: p.category === 'railway' && !name.endsWith('駅') ? `${name}駅` : name,
    address: addressOf(p.display_name, p.name),
    category: label,
    lat: Number(p.lat),
    lng: Number(p.lon),
  };
}

async function ask(query: string, extra: Record<string, string>): Promise<ApiPlace[]> {
  const params = new URLSearchParams({ q: query, format: 'jsonv2', countrycodes: 'jp', 'accept-language': 'ja', ...extra });
  const request = () => wait(() => fetch(`${NOMINATIM}?${params}`, { signal: AbortSignal.timeout(12_000) }));
  let response = await request();
  if (!response.ok) {
    // 混み合っているときは、間を置いて1度だけ聞き直す
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    response = await request();
  }
  if (!response.ok) throw new Error(`検索のサービス ${response.status}`);
  return (await response.json()) as ApiPlace[];
}

const box = ({ lat, lng }: LatLng, size: number) => [lng - size, lat + size, lng + size, lat - size].map((n) => n.toFixed(3)).join(',');
const point = ({ lat, lng }: LatLng) => `${lat.toFixed(4)},${lng.toFixed(4)}`;

/** 名前の一致・有名さ・近さを合わせた点数 */
export function score(place: { name: string; importance: number; useful: number }, query: string, km: number): number {
  const [name, wanted] = [key(place.name), key(query)];
  const match = name === wanted || name === key(`${query}駅`) ? 1 : name.includes(wanted) ? 0.6 : 0.2;
  return match + Math.max(0, place.importance) * 1.5 - 0.35 * Math.log10(1 + km / 2) - (1 - place.useful);
}

const looksLikeAddress = (query: string) => /[都道府県市区町村郡].*\d/.test(query);

async function byAddress(query: string): Promise<Place[]> {
  const response = await fetch(`${GSI}?q=${encodeURIComponent(query)}`, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`住所のサービス ${response.status}`);
  const found = (await response.json()) as GsiPlace[];
  return found.slice(0, 5).map(({ geometry: { coordinates }, properties: { title } }) => ({
    name: tidy(title),
    category: '住所',
    lat: coordinates[1],
    lng: coordinates[0],
  }));
}

/** 同じ場所が、建物と敷地のように2重に載っていることがある。 */
function unique(places: Place[]): Place[] {
  const kept: Place[] = [];
  for (const place of places) {
    if (!kept.some((k) => k.name === place.name && distanceM(k, place) < 300)) kept.push(place);
  }
  return kept;
}

export async function searchPlaces(raw: string, near: LatLng | null, limit: number): Promise<Place[]> {
  const query = reword(tidy(raw));
  if (looksLikeAddress(query)) {
    const found = await byAddress(query).catch(() => []);
    if (found.length > 0) return found.slice(0, limit);
  }

  const byDistance = (list: ApiPlace[]) => {
    const places = list.filter((p) => usefulness(p) === 1).map(toPlace);
    return near ? places.sort((a, b) => distanceM(near, a) - distanceM(near, b)) : places;
  };
  // 検索語に座標を付けると、10km ほどの範囲を近い順に返してくれる
  if (near && KINDS.test(query)) {
    const close = await ask(`${query} ${point(near)}`, { limit: '40' });
    if (close.length > 0) return unique(byDistance(close)).slice(0, limit);
  }
  if (near && (SPARSE.test(query) || KINDS.test(query))) {
    const wide = await ask(query, { limit: '40', viewbox: box(near, 1), bounded: '1' });
    return unique(byDistance(wide)).slice(0, limit);
  }

  // 「東京駅」は駅の中の通路が先に出てくるが、「東京 駅」なら駅そのものが出る
  const name = query.replace(/^(\S{1,8})駅$/, '$1 駅');
  const around = near ? { viewbox: box(near, 1) } : undefined;
  const single = !query.includes(' ') && name === query;
  const [far, close] = await Promise.all([
    ask(name, { limit: '20', ...around }),
    near && single ? ask(`${query} ${point(near)}`, { limit: '20' }).catch(() => []) : [],
  ]);
  const ranked = [...far, ...close]
    .map((p) => ({ p, useful: usefulness(p) }))
    .filter(({ useful }) => useful > 0)
    .map(({ p, useful }) => {
      const place = toPlace(p);
      const km = near ? distanceM(near, place) / 1000 : 0;
      return { place, score: score({ name: p.name, importance: p.importance, useful }, query, km) };
    })
    .sort((a, b) => b.score - a.score);
  return unique(ranked.map((r) => r.place)).slice(0, limit);
}
