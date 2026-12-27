import { distanceM, type LatLng } from '../geo';
import type { Place } from '../places';
import { key, sideless, sound, tidy } from './key';
import { KINDS, kindNumber } from './kinds';
import { GROUP, pairs } from './pairs';
import { blocksIn, chainGroups, kindGroups, loadBlock, loadCatalog, placeOf, project, wordGroups, type Catalog, type Shop } from './shops';

/**
 * 全国の店・施設・駅・観光地・市区町村を、公開しているデータだけで探す。検索のサービスには何も送らないので、打つたびに呼んでよい。
 *
 * 「スタバ」「鎌倉 カフェ」「江ノ島水族館」のような言葉を、チェーン・種類・地名・名前に読み分けて、
 * それぞれの候補を、名前の一致・有名さ・近さの点数で並べる。
 */
export interface Hit {
  place: Place;
  score: number;
  /** 名前や種類が、言葉とどれくらい合っているか。1 = 同じ */
  match: number;
  /** kinds.ts の種類か、下の gate・city・town・pref */
  kind: string;
}

/** 遠いほど下げる点数。2km で 0.1、20km で 0.36、200km で 0.7 */
export const farness = (meters: number): number => 0.35 * Math.log10(1 + meters / 2_000);

/* ---------- 駅・観光地・IC・市区町村（端末に全部読んでおく） ---------- */

interface Spot extends LatLng {
  name: string;
  /** 比べるための名前と、よく使われる呼び名 */
  keys: string[];
  /** 「駅」や「市」、「(上り)」を取った名前 */
  short: string;
  /** 読み */
  sounds: string[];
  kind: string;
  category: string;
  address?: string;
  /** 0〜3。近くの店や施設の名前に、何度も出てくるほど大きい */
  fame: number;
  /** 同じ名前の店より、どれだけ先に出すか */
  lead: number;
}
interface Atlas {
  spots: Spot[];
  byKey: Map<string, Spot[]>;
  /** サービスエリア・パーキングエリア・道の駅 */
  rests: Spot[];
}

const LEAD: Record<string, number> = {
  sapa: 0.35, onsen: 0.3, church: 0.1, station: 0.35, airport: 0.4, sight: 0.35, temple: 0.35, shrine: 0.35, park: 0.3, museum: 0.3, mall: 0.3, sports: 0.3, roadstop: 0.3,
  amusement: 0.35, zoo: 0.35, ski: 0.25, gate: 0.2, nature: 0.2, dam: 0.15, port: 0.15, golf: 0.1, camp: 0.05, viewpoint: 0.05,
}; // prettier-ignore

const RESTS = new Set(['sapa', 'roadstop']);

type Row = [lat: number, lng: number, name: string, called: string, city: number, fame: number];

async function json<T>(name: string): Promise<T> {
  const response = await fetch(`./lights/${name}`);
  if (!response.ok) throw new Error(`場所のデータ ${response.status}`);
  return response.json() as Promise<T>;
}
/** 1度だけ読む。読めなかったら、次にまた読みにいく。 */
function once<T>(load: () => Promise<T>): () => Promise<T> {
  let loading: Promise<T> | null = null;
  return () => {
    loading ??= load();
    loading.catch(() => (loading = null));
    return loading;
  };
}
const pause = () => new Promise((resolve) => setTimeout(resolve));

/** 県庁のある市や、区のある市 */
const MAIN = { lead: 0.45, fame: 2 };
const gateLabel = (name: string): string =>
  name.endsWith('IC') ? 'インターチェンジ' : name.endsWith('JCT') ? 'ジャンクション' : name.endsWith('SA') ? 'サービスエリア' : name.endsWith('PA') ? 'パーキングエリア' : '高速の出入口';

export const loadAtlas = once(async (): Promise<Atlas> => {
  const [{ cities }, data] = await Promise.all([loadCatalog(), json<{ cities: string[]; spots: Record<string, Row[]> }>('spots.json')]);
  const spots: Spot[] = [];

  for (const [kind, rows] of Object.entries(data.spots)) {
    const category = KINDS[kindNumber.get(kind) ?? -1]?.label ?? '';
    for (const [i, [lat, lng, name, called, city, fame]] of rows.entries()) {
      if (i % 3_000 === 2_999) await pause(); // 画面が固まらないように、少しずつ
      const own = key(name);
      const plain = sideless(name);
      const others = called.split(' ').filter(Boolean);
      const heard = others.filter((word) => /^[ぁ-ゖー]+$/.test(word));
      spots.push({
        lat, lng, name, kind, fame,
        keys: [own, ...others.filter((word) => !heard.includes(word)).map(key)],
        short: kind === 'station' ? own.replace(/駅$/, '') : plain === name ? '' : key(plain),
        sounds: heard.map((word) => sound(key(word))),
        category: kind === 'gate' || kind === 'sapa' ? gateLabel(plain) : category,
        address: data.cities[city] || undefined,
        lead: LEAD[kind] ?? 0,
      }); // prettier-ignore
    }
  }

  /* 市区町村と都道府県。区のある市と都道府県は、店のいちばん多い所を真ん中とみなす。 */
  const biggest = new Map<string, number>();
  for (const { pref, size } of cities) biggest.set(pref, Math.max(size, biggest.get(pref) ?? 0));
  const wide = new Map<string, Spot & { size: number }>();
  const area = { fame: 1, category: '市区町村', kind: 'city' };
  for (const { pref, name, kana, lat, lng, size } of cities) {
    if (!size) continue;
    const [, parent = '', own = name] = /^(.+?市|.+?郡)(.+[区町村])$/.exec(name) ?? [];
    const ward = parent.endsWith('市');
    // 「長野」なら、長野県より長野市。「山梨」なら、山梨市より山梨県
    const capital = own.slice(0, -1) === pref.replace(/[都府県]$/, '') && size > biggest.get(pref)! / 2;
    const keys = [own, ...(parent ? [name] : [])].map(key);
    const at = { lat, lng, address: [pref, parent].filter(Boolean).join(' ') };
    spots.push({ ...area, ...at, name: own, keys, short: own.length > 2 ? key(own.slice(0, -1)) : '', sounds: parent ? [] : [sound(key(kana))], lead: ward ? 0.25 : 0.35, ...(capital && MAIN) });
    for (const [whole, more] of [
      [ward ? parent : '', { address: pref, ...MAIN }],
      [pref, { kind: 'pref', category: '都道府県', lead: 0.4, fame: 2 }],
    ] as const) {
      if (!whole || (wide.get(whole)?.size ?? 0) >= size) continue;
      wide.set(whole, { ...area, lat, lng, name: whole, keys: [key(whole)], short: key(whole.replace(/[都府県市]$/, '')), sounds: [], ...more, size });
    }
  }
  spots.push(...wide.values());

  const byKey = new Map<string, Spot[]>();
  for (const spot of spots) for (const own of spot.keys) byKey.set(own, [...(byKey.get(own) ?? []), spot]);
  return { spots, byKey, rests: spots.filter((spot) => RESTS.has(spot.kind)) };
});

/** 言葉が名前のどこに、どれだけの割合で入っているか。1 = 同じ、0 = 入っていない */
function overlap(own: string, words: string[], text: string): number {
  if (own === text) return 1;
  const share = text.length / own.length;
  if (own.startsWith(text)) return 0.7 + 0.2 * share;
  return text.length > 1 && words.every((w) => own.includes(w)) ? 0.45 + 0.35 * share : 0;
}
function likeness(spot: Spot, words: string[], text: string, heard: string, strict = false): number {
  if (spot.short === text) return 0.93;
  let best = 0;
  for (const own of spot.keys) if (!strict || own.startsWith(text)) best = Math.max(best, overlap(own, words, text));
  if (heard.length > 1) {
    for (const own of spot.sounds) {
      if (own === heard) best = Math.max(best, 0.95);
      else if (own.startsWith(heard)) best = Math.max(best, 0.65 + (0.2 * heard.length) / own.length);
    }
  }
  return best;
}
/** ひらがなだけなら、読みとして比べる形 */
const heardAs = (text: string) => (/^[ぁ-ゖ]+$/.test(text) ? sound(text) : '');
/** 遠さをどれだけ数えるか。有名な所と、長い名前がまるごと同じ所（偶然ではない）は、遠くてもあまり下げない。 */
const strictness = (fame: number, match: number, text: string): number => (1 - 0.2 * fame) * (match === 1 ? Math.max(0.4, 1 - 0.12 * Math.max(0, text.length - 3)) : 1);

/** 名前の一致に、有名さと近さを合わせた点数 */
const graded = (spot: Spot, match: number, near: LatLng | null, text: string): number =>
  match + (spot.lead + 0.08 * spot.fame) * (match > 0.9 ? 1 : match) - (near ? farness(distanceM(near, spot)) * strictness(spot.fame, match, text) : 0);

/** 「アクアワールド大洗」→「アクアワールド茨城県大洗水族館」のように、途中を飛ばした名前のよく知られた場所 */
function skipping({ spots }: Atlas, text: string, near: LatLng | null): Hit[] {
  if (text.length < 5) return [];
  const wanted = [...pairs(text)].filter((pair) => INNER.test(pair));
  return spots.flatMap((spot) => {
    const own = spot.keys[0]!;
    if (!own.includes(text.slice(0, 2))) return [];
    const share = wanted.filter((pair) => own.includes(pair)).length / wanted.length;
    return share >= 0.75 ? hitOf(spot, 0.7 * share, graded(spot, 0.7 * share, near, text)) : [];
  });
}

/** 名前の終わり方で見分ける、自然や城 */
const SCENERY = new Map(
  Object.entries({
    山: /[山岳峰嶽]$/, 海: /(?:海岸|浜|ビーチ|海水浴場)$/, 海岸: /(?:海岸|浜|ビーチ)$/, ビーチ: /(?:ビーチ|海水浴場)$/, 海水浴場: /(?:海水浴場|ビーチ)$/,
    滝: /滝$/, 湖: /[湖沼]$/, 峠: /峠$/, 岬: /[岬崎鼻]$/, 島: /島$/, 城: /城$/, 城跡: /城[跡址]$/,
  }).map(([word, pattern]) => [key(word), pattern]),
); // prettier-ignore

/* ---------- 店と施設（要る所だけ読む） ---------- */

const [START, END] = ['^', '$'];
const INNER = /^[^^].*[^$]$/;

/** 両方の一覧にある組 */
function both(a: Uint32Array, b: Uint32Array): Uint32Array {
  const [few, many] = a.length < b.length ? [a, b] : [b, a];
  const found = new Uint32Array(few.length);
  let [n, j] = [0, 0];
  for (const id of few) {
    // 片方がずっと長いときは、飛ばしながら進む
    for (let step = 1; j < many.length && many[j]! < id; step *= 2) {
      if (many[Math.min(many.length - 1, j + step)]! < id) j = Math.min(many.length, j + step + 1);
      else {
        while (many[j]! < id) j++;
        break;
      }
    }
    if (many[j] === id) found[n++] = id;
  }
  return found.subarray(0, n);
}
const all = (lists: Uint32Array[]) => lists.sort((a, b) => a.length - b.length).reduce(both);

interface Ask {
  /** 候補のある組 */
  groups: Uint32Array;
  /** その組で期待できる、いちばん高い一致 */
  hope?: (group: number) => number;
  /** どれくらい合っているか。0 なら外す。 */
  judge: (shop: Shop) => number;
  /** 近さを測る所 */
  center: LatLng;
  /** 遠さを点数に入れるか */
  measured: boolean;
  /** 名前で探しているときの、言葉。有名な所や、名前がまるごと同じ所は、遠くてもあまり下げない。 */
  text?: string;
  want: number;
  /** 読む区画の数の上限 */
  budget: number;
}
const TOGETHER = 6;
/** 「足立美術館」のように、地名と種類にも読める名前が多い種類。まるごと同じなら、足立区の美術館よりも先に出す。 */
const WHOLE: Record<string, number> = { museum: 0.2, zoo: 0.2, amusement: 0.2, sight: 0.2, park: 0.2, temple: 0.2, shrine: 0.2, nature: 0.2, port: 0.2, sports: 0.2, hall: 0.2, onsen: 0.1 };
const SPA = kindNumber.get('onsen')!;

/** 点数の高くなりそうな区画から順に読み、もう上回るものが出てこなくなったらやめる。 */
async function gather(book: Catalog, { groups, hope = () => 1, judge, center, measured, text, want, budget }: Ask): Promise<Hit[]> {
  const blocks = new Map<number, { hope: number; groups: number[] }>();
  let n = 0;
  for (const group of groups) {
    while (book.first[n + 1]! <= group) n++;
    const known = blocks.get(n);
    if (known) {
      known.groups.push(group);
      known.hope = Math.max(known.hope, hope(group));
    } else blocks.set(n, { hope: hope(group), groups: [group] });
  }
  const [cx, cy] = project(center);
  const meters = 40_075_017 * Math.cos((center.lat * Math.PI) / 180);
  const queue = [...blocks]
    .map(([n, block]) => {
      const size = 2 ** -book.z[n]!;
      const dx = Math.max(book.x[n]! * size - cx, 0, cx - (book.x[n]! + 1) * size);
      const dy = Math.max(book.y[n]! * size - cy, 0, cy - (book.y[n]! + 1) * size);
      return { n, groups: block.groups, best: block.hope - farness(Math.hypot(dx, dy) * meters) * (text ? strictness(0, 1, text) : 1) };
    })
    .sort((a, b) => b.best - a.best)
    .slice(0, budget);

  const hits: Hit[] = [];
  for (let at = 0; at < queue.length; at += TOGETHER) {
    const batch = queue.slice(at, at + TOGETHER);
    if (hits.length >= want && hits.sort((a, b) => b.score - a.score)[want - 1]!.score >= batch[0]!.best) break;
    const read = await Promise.all(batch.map((b) => loadBlock(b.n)));
    batch.forEach(({ n, groups }, i) => {
      for (const group of groups) {
        const start = (group - book.first[n]!) * GROUP;
        for (const shop of read[i]!.slice(start, start + GROUP)) {
          const match = judge(shop);
          if (match <= 0) continue;
          const kind = KINDS[shop.kind]!.id;
          const away = measured ? farness(distanceM(center, shop)) * (text ? strictness(shop.fame, match, text) : 1) : 0;
          const lead = text && text.length > 3 && match === 1 ? (WHOLE[kind] ?? 0) : 0;
          hits.push({ place: placeOf(book, shop), kind, match, score: match + lead + shop.fame * 0.08 - shop.doubt * 0.05 - away });
        }
      }
    });
  }
  return hits;
}

/** 名前だけで探したときに、後ろに回す種類 */
const DULL = new Set(['office', 'other', 'realestate', 'factory', 'care', 'parking', 'cram'].map((id) => kindNumber.get(id)!));

/** 言葉に入っている、名前の途中の2文字の並び。長い言葉は、間引いても十分に絞れる。 */
function innerPairs(words: string[]): string[] {
  const list = [...new Set(words.flatMap((w) => [...pairs(w)].filter((pair) => INNER.test(pair))))];
  return list.length <= 8 ? list : list.filter((_, i) => Math.floor((i * 8) / list.length) !== Math.floor(((i - 1) * 8) / list.length));
}

const dice = (a: Set<string>, b: Set<string>) => (2 * [...a].filter((x) => b.has(x)).length) / (a.size + b.size);

export interface Options {
  near: LatLng | null;
  limit: number;
  /** 決定を押した後は、打っている間より遠くまで探す */
  thorough?: boolean;
}

/** 名前に言葉が入っている店を探す。 */
async function byName(book: Catalog, words: string[], { near, limit, thorough }: Options, narrow = false): Promise<Hit[]> {
  const text = words.join('');
  const inner = innerPairs(words);
  if (inner.length === 0) return [];
  const lists = await Promise.all(inner.map(wordGroups));
  const common = { center: near ?? HOME, measured: near !== null, text, want: limit, budget: thorough ? 30 : 12 };
  const ownKey = (shop: Shop) => key(shop.name);
  const dull = (shop: Shop) => (DULL.has(shop.kind) ? 0.2 : 0);

  const groups = all([...lists]);
  if (groups.length > 0) {
    // 短い言葉は当てはまる店が多いので、名前の始まりや全体が合う所から先に見る
    const short = words.length === 1 && text.length <= 4 && !narrow;
    const [heads, tails] = short ? await Promise.all([wordGroups(START + text[0]), wordGroups(text.at(-1) + END)]) : [new Uint32Array(), new Uint32Array()];
    const starts = new Set(both(groups, heads));
    const exact = new Set(both(Uint32Array.from(starts), tails));
    const hits = await gather(book, {
      ...common,
      groups,
      hope: (group) => (!short || exact.has(group) ? 1 : starts.has(group) ? 0.9 : 0.7),
      judge: (shop) => {
        const match = overlap(ownKey(shop), words, text);
        return match && (narrow ? 1 : match - dull(shop));
      },
    });
    if (hits.length > 0) return hits;
  }

  // 1文字も違わずに入っている店がなければ、似た名前を探す
  if (text.length < 4) return [];
  const counts = new Uint8Array(book.first[book.count]!);
  for (const list of lists) for (const group of list) counts[group]!++;
  const enough = Math.max(2, Math.ceil(inner.length * 0.55));
  const similar = Uint32Array.from(counts.keys()).filter((group) => counts[group]! >= enough);
  const wanted = pairs(text);
  return gather(book, {
    ...common,
    groups: similar,
    hope: (group) => (0.6 * counts[group]!) / inner.length,
    judge: (shop) => {
      const share = dice(wanted, pairs(ownKey(shop)));
      return share >= 0.6 ? 0.6 * share - dull(shop) : 0;
    },
  });
}

/* ---------- 言葉の読み分け ---------- */

const HOME: LatLng = { lat: 35.6812, lng: 139.7671 }; // 現在地がわからないときは、東京駅から順に見る
const NEARBY = /(?:この|現在地の?)?(?:近く|周辺|付近|近所|あたり|辺り)(?:に?ある|で|の|に)?|最寄り?の?/g;
/** 「ごはん」「ランチ」なら、食べる店をまとめて探す */
const EATING = 'restaurant familyres washoku soba ramen sushi yakiniku chinese italian curry fastfood'.split(' ').map((id) => kindNumber.get(id)!);

const kindKeys = KINDS.map(({ words }) => words.map(key));
const narrowKeys = new Map(KINDS.flatMap(({ narrow }, kind) => narrow.map((w) => [key(w), kind] as const)));
const isKind = (text: string): number[] => {
  const found = KINDS.flatMap((_, i) => (kindKeys[i]!.includes(text) ? [i] : []));
  return found.includes(EATING[0]!) ? EATING : found;
};

const chainKeys = new WeakMap<Catalog, string[][]>();
function keysOf(book: Catalog): string[][] {
  const known = chainKeys.get(book) ?? book.chains.map(({ name, called }) => [name, ...called].map(key));
  chainKeys.set(book, known);
  return known;
}
const isChain = (book: Catalog, text: string): number[] => keysOf(book).flatMap((names, i) => (names.includes(text) ? [i] : []));

interface Reading {
  chains: number[];
  kinds: number[];
  /** 残りの言葉。地名か、店舗の名前 */
  rest: string[];
  match: number;
  /** 「鎌倉カフェ」のように、続けて書いてあったか */
  joined?: boolean;
}

/** 言葉を、チェーンや種類と、残りの部分に分ける。 */
export function readings(words: string[], book: Catalog): Reading[] {
  const text = words.join('');
  const whole: Reading = { chains: isChain(book, text), kinds: isKind(text), rest: [], match: 1 };
  if (whole.chains.length > 0 || whole.kinds.length > 0) return [whole];

  const found: Reading[] = [];
  const split = (part: string, rest: string[], joined = false) => {
    const [chains, kinds] = [isChain(book, part), isKind(part)];
    if (chains.length > 0 || kinds.length > 0) found.push({ chains, kinds, rest, match: 1, joined });
    return chains.length > 0 || kinds.length > 0;
  };
  // 「鎌倉 カフェ」「スタバ 鎌倉」
  if (words.length > 1 && words.some((word, i) => split(word, words.filter((_, j) => j !== i)))) return found;
  // 「スタバ鎌倉」「鎌倉カフェ」「渋谷のラーメン」
  for (let end = text.length - 2; end > 1 && !split(text.slice(0, end), [text.slice(end).replace(/^の/, '')], true); end--);
  for (let start = 2; start < text.length - 1 && !split(text.slice(start), [text.slice(0, start).replace(/の$/, '')], true); start++);
  if (found.length > 0 || text.length < 2) return found;

  // 打っている途中
  const chains = keysOf(book).flatMap((names, i) => (names.some((name) => name.startsWith(text)) ? [i] : []));
  const kinds = kindKeys.flatMap((names, i) => (names.some((name) => name.startsWith(text)) ? [i] : []));
  return [...chains.slice(0, 4).map((n) => ({ chains: [n], kinds: [], rest: [], match: 0.85 })), ...kinds.slice(0, 2).map((n) => ({ chains: [], kinds: [n], rest: [], match: 0.7 }))];
}

interface Area {
  at: LatLng;
  score: number;
}
/** 地名の真ん中。「草津」（滋賀と群馬）のように離れた所にもあるときは、ほかの候補も3つまで返す。 */
async function areasOf(book: Catalog, { spots }: Atlas, words: string[], near: LatLng | null): Promise<Area[]> {
  const text = words.join('');
  const heard = heardAs(text);
  const found: { spot: Spot; score: number }[] = [];
  for (const spot of spots) {
    const match = likeness(spot, [text], text, heard);
    if (match < 0.93) continue;
    const score = graded(spot, match, near, text) + (spot.kind === 'pref' || spot.lead === MAIN.lead ? 0.6 : 0); // 「神奈川 ラーメン」は、神奈川駅より神奈川県
    if (score > 0) found.push({ spot, score });
  }
  const areas: Area[] = [];
  for (const { spot, score } of found.sort((a, b) => b.score - a.score)) {
    if (areas.length === 3 || score < (areas[0]?.score ?? 0) - 0.8) break;
    if (areas.some((area) => distanceM(area.at, spot) < 20_000)) continue;
    // 自分のいる都道府県なら、真ん中ではなく、いまいる所から探す
    const home = near && spot.kind === 'pref' && book.cities.reduce((a, b) => (b.size && distanceM(near, b) < distanceM(near, a) ? b : a));
    areas.push({ at: home && home.pref === spot.name ? near : spot, score });
  }
  if (areas.length > 0) return areas;

  // 「由比ガ浜」のような町の名前
  const inner = innerPairs([text]);
  if (inner.length === 0) return [];
  const lists = await Promise.all([...inner, text.at(-1) + END].map((pair) => wordGroups(`@${pair}`)));
  const [hit] = await gather(book, {
    groups: all(lists),
    judge: (shop) => (key(shop.town) === text ? 1 : 0),
    center: near ?? HOME,
    measured: true,
    want: 1,
    budget: 6,
  });
  return hit ? [{ at: hit.place, score: 1 }] : [];
}

async function byReading(book: Catalog, atlas: Atlas, whole: string, { chains, kinds, rest, match, joined }: Reading, options: Options): Promise<Hit[]> {
  const { near, limit, thorough } = options;
  const lists = await Promise.all([...chains.map(chainGroups), ...kinds.map((kind) => kindGroups(kind).catch(() => new Uint32Array()))]);
  const groups = Uint32Array.from(new Set(lists.flatMap((list) => [...list]))).sort();
  const wanted = (shop: Shop) => chains.includes(shop.chain) || kinds.includes(shop.kind);
  const names = new Set(kinds.map((kind) => KINDS[kind]!.id));
  const fromAtlas = (center: LatLng | null): Hit[] =>
    atlas.spots.flatMap((spot) => (names.has(spot.kind) ? hitOf(spot, match, match + (center ? -farness(distanceM(center, spot)) : spot.lead + 0.1 * spot.fame - 0.4)) : []));
  const budget = (thorough ? 24 : 12) / (match < 1 ? 2 : 1);

  if (rest.length === 0) {
    const hits = await gather(book, { groups, hope: () => match, judge: (shop) => (wanted(shop) ? match : 0), center: near ?? HOME, measured: near !== null, want: limit, budget });
    return [...hits.filter((hit) => !isKnown(atlas, hit)), ...fromAtlas(near)];
  }
  const text = rest.join('');
  const [areas, inName] = await Promise.all([
    areasOf(book, atlas, rest, near),
    Promise.all(innerPairs(rest).map(wordGroups)).then((found) => (found.length > 0 ? both(groups, all(found)) : new Uint32Array())),
  ]);
  // 「草津温泉」のように続けて書いてあれば、ひとつの名前かもしれない
  const sure = joined && kinds.length > 0 ? 0.85 : 1;
  const fits = (shop: Shop): number => {
    if (!wanted(shop)) return 0;
    if (!joined || shop.kind !== SPA) return sure;
    const own = key(shop.name);
    return own === whole ? 1 : own.endsWith('温泉') && !own.includes(text) ? sure - 0.15 : sure; // 「熱海温泉」で「湯河原温泉」を先に出さない
  };
  const tried = await Promise.all(
    areas.map(async ({ at, score }, i) => {
      const hits = await gather(book, { groups, judge: fits, center: at, measured: true, want: limit, budget: i > 0 ? budget / 2 : budget });
      const inside = [...hits, ...fromAtlas(at)].filter((hit) => distanceM(at, hit.place) < 5_000);
      return { at, hits, score: score + 0.5 * Math.log10(1 + inside.length) + (joined && inside.some((hit) => hit.match === 1) ? 0.5 : 0) };
    }),
  );
  const chosen = tried.reduce<(typeof tried)[number] | null>((a, b) => (a && a.score >= b.score ? a : b), null);
  const area = chosen?.at ?? null;
  const found = await Promise.all([
    chosen?.hits ?? [],
    // 「イオンモール幕張新都心」のように、残りが店舗の名前のとき
    gather(book, {
      groups: inName,
      judge: (shop) => {
        const own = wanted(shop) ? overlap(key(shop.name), rest, text) : 0;
        return own && Math.min(sure, 0.6 + own / 2);
      },
      center: area ?? near ?? HOME,
      measured: true,
      want: limit,
      budget: budget / 2,
    }),
  ]);
  // 「北海道ラーメン」は、北海道にある店とは限らない。続けて書いてあるときは、遠い所を少し下げる。
  const lower = joined && area && near ? 0.4 * farness(distanceM(near, area)) : 0;
  return [...found.flat().filter((hit) => !isKnown(atlas, hit)), ...(area ? fromAtlas(area) : [])].map((hit) => ({ ...hit, score: hit.score - lower }));
}

const hitOf = ({ name, category, address, lat, lng, kind }: Spot, match: number, score: number): Hit => ({ place: { name, category, address, lat, lng }, kind, match, score });

/** 「御成町」「鎌倉 小町」のような町の名前。町のまとまりごとに、店の真ん中あたりを行き先にする。 */
async function byTown(book: Catalog, words: string[], { near }: Options): Promise<Hit[]> {
  const inner = innerPairs(words);
  if (inner.length === 0) return [];
  const text = words.join('');
  const last = words.at(-1)!;
  const shops = await gather(book, {
    groups: all(await Promise.all(inner.map((pair) => wordGroups(`@${pair}`)))),
    judge: ({ city, town }) => {
      const [own, whole] = [key(town), key(book.cities[city]!.name + town)];
      if (!own || !words.every((w) => whole.includes(w))) return 0;
      return own === last || (whole.endsWith(text) && text.length > own.length) ? 0.95 : own.startsWith(last) ? 0.75 : 0;
    },
    center: near ?? HOME,
    measured: near !== null,
    want: Infinity,
    budget: 6,
  });
  const towns = new Map<string, Hit[]>();
  for (const hit of shops) towns.set(hit.place.address!, [...(towns.get(hit.place.address!) ?? []), hit]);
  return [...towns].map(([address, hits]) => {
    const middle = (axis: 'lat' | 'lng') => hits.map((h) => h.place[axis]).sort((a, b) => a - b)[hits.length >> 1]!;
    const place = { lat: middle('lat'), lng: middle('lng') };
    const parts = address.split(' ');
    const { match } = hits[0]!;
    return { place: { ...place, name: parts.at(-1)!, category: '町名', address: parts.slice(0, -1).join(' ') }, kind: 'town', match, score: match + 0.1 - (near ? farness(distanceM(near, place)) : 0) };
  });
}

/** 名前のない、トイレと充電器 */
const loadNeeds = once(() => json<Record<string, [lat: number, lng: number][]>>('needs.json'));

/* ---------- まとめ ---------- */

/** 同じ名前なら1つしかないはずの種類。離れた所にもあれば、片方は位置の間違い。 */
const ONLY = new Set(['zoo', 'amusement', 'sight', 'mall', 'airport']);

function isSame(a: Hit, b: Hit): boolean {
  const away = distanceM(a.place, b.place);
  if (away > 50_000) return false;
  const [x, y] = [key(a.place.name), key(b.place.name)];
  if (x === y) {
    if (ONLY.has(a.kind) && ONLY.has(b.kind) && x.length > 4) return true;
    return away < (a.kind === 'nature' ? 5_000 : a.kind === b.kind ? 300 : 1_000);
  }
  return away < 60 && (x.includes(y) || y.includes(x));
}

/** 点数の高い順に並べて、同じ場所を1つにする。 */
export function ranked(hits: Hit[], limit: number): Hit[] {
  const kept: Hit[] = [];
  for (const hit of hits.sort((a, b) => b.score - a.score)) {
    if (kept.length >= limit) break;
    if (!kept.some((k) => isSame(k, hit))) kept.push(hit);
  }
  return kept;
}

/** よく知られた場所が、店のデータにも入っているもの。位置の間違いが多いので、確かなほうだけを出す。 */
const isKnown = ({ byKey, rests }: Atlas, { place, kind }: Hit): boolean =>
  RESTS.has(kind)
    ? rests.some((spot) => distanceM(spot, place) < 2_000)
    : ONLY.has(kind) &&
      (byKey.get(key(place.name)) ?? []).some((spot) => ONLY.has(spot.kind) && (spot.fame > 1 || key(place.name).length > 4 || distanceM(spot, place) < 100_000));

/** 名前だけでは区別できないもの（トイレなど）に、近くの店の町名を付ける。 */
async function addressNear(book: Catalog, place: Place): Promise<string | undefined> {
  const [x, y] = project(place);
  const [n] = blocksIn(book, x, y, x, y);
  if (n === undefined) return undefined;
  const shops = await loadBlock(n);
  const nearest = shops.reduce((a, b) => (distanceM(place, b) < distanceM(place, a) ? b : a));
  return distanceM(place, nearest) < 1_500 ? placeOf(book, nearest).address : undefined;
}

/** 名前が同じでも、遠くの知らない店は、探しているものとは限らない。 */
const SURE = 0.4;
/** 手元のデータだけでは足りないことがある種類。OpenStreetMap の検索も合わせて使う。 */
const THIN = new Set(['parking', 'park', 'camp', 'port', 'nature', 'sight', 'farm', 'sports', 'hall'].map((id) => kindNumber.get(id)!));

export interface Found {
  /** 点数の高い順 */
  hits: Hit[];
  /** 先頭が、探しているものにほぼ違いないか */
  sure: boolean;
  /** ほかのサービスに聞くまでもないか */
  enough: boolean;
}

export async function findPlaces(raw: string, options: Options): Promise<Found> {
  const { near, limit } = options;
  const words = (tidy(raw).replace(NEARBY, ' ').trim() || tidy(raw)).split(' ').map(key).filter(Boolean);
  const text = words.join('');
  if (!text) return { hits: [], sure: true, enough: true };
  const [book, atlas] = await Promise.all([loadCatalog(), loadAtlas()]);

  const list = readings(words, book);
  const clear = list.some((r) => r.match === 1 && r.rest.length === 0); // 「スタバ」「ラーメン」のように、まるごと種類やチェーンの名前
  const narrow = narrowKeys.has(text);
  const heard = heardAs(text);
  const scenery = SCENERY.get(text);
  const need = list.flatMap((r) => (r.rest.length === 0 ? r.kinds.map((kind) => KINDS[kind]!) : [])).find(({ id }) => id === 'toilets' || id === 'ev');

  const known = atlas.spots.flatMap((spot) => {
    if (scenery && spot.kind === 'nature' && scenery.test(spot.name)) return hitOf(spot, 1, 1 + (near ? -farness(distanceM(near, spot)) : 0.1 * spot.fame));
    const match = text.length > 1 ? likeness(spot, words, text, heard, clear) : 0;
    return match > 0 ? hitOf(spot, match, graded(spot, match, near, text)) : [];
  });
  const jobs: (Promise<Hit[]> | Hit[])[] = [
    ...list.map((reading) => byReading(book, atlas, text, reading, options)),
    clear ? [] : byName(book, words, options, narrow).then((hits) => hits.filter((hit) => !isKnown(atlas, hit))),
    clear || narrow ? [] : byTown(book, words, options),
    known.length > 0 ? known : skipping(atlas, text, near),
    need && near
      ? loadNeeds().then((needs) =>
          (needs[need.id] ?? []).map(([lat, lng]) => ({ place: { name: need.label, category: need.label, lat, lng }, kind: need.id, match: 1, score: 1 - farness(distanceM(near, { lat, lng })) })),
        )
      : [],
  ];
  const done = await Promise.allSettled(jobs);
  const hits = ranked(done.flatMap((job) => (job.status === 'fulfilled' ? job.value : [])), limit);
  const failed = done.find((job) => job.status === 'rejected');
  if (failed && hits.length === 0) throw failed.reason;

  await Promise.all(
    hits.map(async (hit) => {
      if (!hit.place.address && hit.kind !== 'pref') hit.place.address = await addressNear(book, hit.place).catch(() => undefined);
    }),
  );
  const covered = clear && !failed && !list.some((r) => r.kinds.some((kind) => THIN.has(kind)));
  const [first] = hits;
  return { hits, sure: !!first && first.match > 0.9 && first.score > SURE, enough: covered && hits.length >= Math.min(limit, 6) };
}

/** 検索を開いたときに、先に読んでおく。 */
export const warmUp = (): void => void Promise.all([loadCatalog(), loadAtlas()]).catch(() => {});
