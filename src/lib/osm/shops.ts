import type { LatLng } from '../geo';
import type { Place } from '../places';
import { KINDS } from './kinds';
import { GROUP, SHARDS, tokenOf } from './pairs';
import release from './shops.json';

/**
 * 全国の店と施設（scripts/places.mjs が作ったファイル）を読む。
 * 全部で60MBほどあるので、見ている所と、探している言葉のところだけを読む。
 */
const BASE = `./places/${release.version}/`;

export interface Shop extends LatLng {
  /** kinds.ts の番号 */
  kind: number;
  /** チェーン店の番号。チェーン店でなければ -1 */
  chain: number;
  /** 店の名前。チェーン店なら「鎌倉店」のような、後ろの部分だけ */
  name: string;
  city: number;
  town: string;
  /** 1 = 道からよく見える目印 … 6 */
  rank: number;
  /** 地図に出しはじめるズーム。0〜4 = 14〜18 */
  level: number;
  /** 0〜3。近くのほかの場所の名前に、何度も出てくるほど大きい */
  fame: number;
  /** 0 = 確か … 2 = 情報が古いかもしれない */
  doubt: number;
}
export interface Chain {
  name: string;
  kind: number;
  /** 呼び名・読み・別の書き方 */
  called: string[];
}
export interface City extends LatLng {
  pref: string;
  name: string;
  kana: string;
  /** 店と施設の数 */
  size: number;
}
/** 区画の一覧。混んでいる所ほど細かく区切ってある。 */
export interface Catalog {
  count: number;
  /** 前からこの数までは地図に出すもの、残りは検索だけに使うもの */
  shown: number;
  x: Uint32Array;
  y: Uint32Array;
  z: Uint8Array;
  /** 区画ごとの、最初の組の番号。最後に全部の数が付く。 */
  first: Uint32Array;
  chains: Chain[];
  cities: City[];
}

async function read(name: string): Promise<ArrayBuffer> {
  const response = await fetch(BASE + name);
  if (!response.ok) throw new Error(`店のデータ ${response.status}`);
  return new Response(response.body!.pipeThrough(new DecompressionStream('deflate-raw'))).arrayBuffer();
}

/** 読んだものを、最近使った順に `limit` 個まで取っておく。読めなかったものは、次にまた読みにいく。 */
function keep<T>(limit: number, load: (n: number) => Promise<T>): (n: number) => Promise<T> {
  const known = new Map<number, Promise<T>>();
  return (n) => {
    const one = known.get(n) ?? load(n);
    known.delete(n);
    known.set(n, one);
    one.catch(() => known.delete(n));
    if (known.size > limit) known.delete(known.keys().next().value!);
    return one;
  };
}

const catalog = keep(1, async (): Promise<Catalog> => {
  const buffer = await read('list.bin');
  const [count, shown] = new Uint32Array(buffer, 0, 2) as unknown as [number, number];
  const sizes = new Uint16Array(buffer, 8 + 8 * count, count);
  const first = new Uint32Array(count + 1);
  sizes.forEach((size, i) => (first[i + 1] = first[i]! + Math.ceil(size / GROUP)));
  const text = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 8 + 11 * count))) as {
    chains: [name: string, kind: number, ...called: string[]][];
    cities: [pref: string, name: string, kana: string, lat: number, lng: number, size: number][];
  };
  return {
    count,
    shown,
    x: new Uint32Array(buffer, 8, count),
    y: new Uint32Array(buffer, 8 + 4 * count, count),
    z: new Uint8Array(buffer, 8 + 10 * count, count),
    first,
    chains: text.chains.map(([name, kind, ...called]) => ({ name, kind, called })),
    cities: text.cities.map(([pref, name, kana, lat, lng, size]) => ({ pref, name, kana, lat, lng, size })),
  };
});
export const loadCatalog = (): Promise<Catalog> => catalog(0);

/** 1つの区画の店と施設 */
export const loadBlock = keep(160, async (n): Promise<Shop[]> => {
  const [{ x, y, z }, buffer] = await Promise.all([loadCatalog(), read(`p/${n}.bin`)]);
  const [count, townCount] = new Uint16Array(buffer, 0, 2) as unknown as [number, number];
  const at = new Uint16Array(buffer, 4, count * 2);
  const chains = new Uint16Array(buffer, 4 + 4 * count, count);
  const towns = new Uint16Array(buffer, 4 + 6 * count, count);
  const bytes = new Uint8Array(buffer, 4 + 8 * count);
  const lines = new TextDecoder().decode(bytes.subarray(3 * count)).split('\n');
  const names = lines.slice(0, townCount).map((line) => line.split('\t') as [city: string, town: string]);
  const scale = 2 ** z[n]!;
  return Array.from({ length: count }, (_, i) => {
    const [city, town] = names[towns[i]!]!;
    const marks = bytes[count + i]!;
    return {
      ...unproject([(x[n]! + (at[i]! + 0.5) / 65536) / scale, (y[n]! + (at[count + i]! + 0.5) / 65536) / scale]),
      kind: bytes[i]!,
      chain: chains[i]! - 1,
      name: lines[townCount + i]!,
      city: Number(city),
      town,
      rank: marks & 7,
      fame: (marks >> 4) & 3,
      doubt: marks >> 6,
      level: bytes[2 * count + i]!,
    };
  });
});

/** 行き先にするときの形。チェーン店の名前は「スターバックス 鎌倉御成町店」にする。 */
export function placeOf({ chains, cities }: Catalog, { chain, name, kind, city, town, lat, lng }: Shop): Place {
  const area = cities[city];
  return {
    name: chain < 0 ? name : [chains[chain]!.name, name].filter(Boolean).join(' '),
    category: KINDS[kind]?.label,
    address: area && [area.pref, area.name, town].filter(Boolean).join(' '),
    lat,
    lng,
  };
}

/** 緯度と経度を、世界全体を 0〜1 とした地図の上の位置にする。 */
export function project({ lat, lng }: LatLng): [x: number, y: number] {
  const sin = Math.sin((lat * Math.PI) / 180);
  return [(lng + 180) / 360, 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI)];
}

/** `project` の逆 */
export function unproject([x, y]: readonly [x: number, y: number]): LatLng {
  return { lat: (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI, lng: x * 360 - 180 };
}

/** 四角い範囲（世界全体を 0〜1 とした位置）にかかる、地図に出す区画 */
export function blocksIn({ shown, x, y, z }: Catalog, west: number, north: number, east: number, south: number): number[] {
  const found: number[] = [];
  for (let n = 0; n < shown; n++) {
    const size = 2 ** -z[n]!;
    if (x[n]! * size < east && (x[n]! + 1) * size > west && y[n]! * size < south && (y[n]! + 1) * size > north) found.push(n);
  }
  return found;
}

/* ---------- 索引 ---------- */

/** 間隔を Rice 符号で縮めた、組の番号の一覧。作り方は scripts/places.mjs の rice() */
export function unpack(bits: Uint8Array, start: number, count: number): Uint32Array {
  let at = start;
  const bit = () => (bits[at >> 3]! >> (7 - (at++ & 7))) & 1;
  const number = (width: number) => {
    let value = 0;
    for (let i = 0; i < width; i++) value = value * 2 + bit();
    return value;
  };
  const width = number(5);
  const found = new Uint32Array(count);
  let last = -1;
  for (let i = 0; i < count; i++) {
    let high = 0;
    while (bit()) high++;
    last += high * 2 ** width + number(width) + 1;
    found[i] = last;
  }
  return found;
}

const list = (name: string) => async (n: number) => {
  const buffer = await read(`${name}/${n}.bin`);
  return unpack(new Uint8Array(buffer, 4), 0, new Uint32Array(buffer, 0, 1)[0]!);
};
/** そのチェーンの店が入っている組 */
export const chainGroups = keep(60, list('c'));
/** その種類の店が入っている組 */
export const kindGroups = keep(30, list('k'));

const shard = keep(80, async (n) => {
  const buffer = await read(`w/${n}.bin`);
  const count = new Uint32Array(buffer, 0, 1)[0]!;
  const [tokens, sizes, lengths] = [0, 1, 2].map((i) => new Uint32Array(buffer, 4 + i * 4 * count, count)) as [Uint32Array, Uint32Array, Uint32Array];
  const bits = new Uint8Array(buffer, 4 + 12 * count);
  return (token: number): Uint32Array => {
    const i = tokens.indexOf(token);
    if (i < 0) return new Uint32Array();
    let start = 0;
    for (let j = 0; j < i; j++) start += lengths[j]!;
    return unpack(bits, start, sizes[i]!);
  };
});
/** その言葉（2文字の並び）が出てくる組 */
export async function wordGroups(word: string): Promise<Uint32Array> {
  const token = tokenOf(word);
  return (await shard(token % SHARDS))(token);
}
