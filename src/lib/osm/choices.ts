import type { LatLng } from '../geo';
import type { RouteInfo, Via } from '../places';
import type { Range, Stretch } from './route';
import { nearest, pointAt, type Line } from './track';

/** 出発前に選べる2〜3本の道を、見比べられるようにする。どの道も同じサーバーの答えなので、重なる所は点までぴったり同じ。 */

type Road = Pick<RouteInfo, 'path' | 'guide' | 'names'>;

/** お金のかかる道とみなす、有料の区間の長さ */
const TOLL_M = 100;
/** これより短い区間は、見比べるときに気にしない */
const SHORT_M = 300;
/** 選んだ道の目印の数 */
const MARKS = 3;

const sum = (ranges: Range[]): number => ranges.reduce((all, [from, to]) => all + to - from, 0);

/** 有料の区間の長さ（m） */
export const tollM = ({ tolls = [] }: RouteInfo): number => sum(tolls);
export const hasToll = (road: RouteInfo): boolean => tollM(road) > TOLL_M;
/** 有料の道かフェリーを使うか */
export const isPaid = (road: RouteInfo): boolean => hasToll(road) || !!road.ferry;
/** 地図を押して決めた所か（そうでなければ、選んだ道の目印） */
export const isTapped = (via: Via): via is Via & { name: string } => via.name !== undefined;
/** 地図で押した所を通るように、頼んで作った道か */
export const isCustom = ({ via }: RouteInfo): boolean => !!via?.some(isTapped);

const lineOf = ({ path, guide }: Road): Line => ({ path, along: guide?.along ?? [] });
const lengthOf = (road: Road): number => road.guide?.along.at(-1) ?? 0;
const overlap = ([from, to]: Range, ranges: Range[]): number =>
  ranges.reduce((all, [a, b]) => all + Math.max(0, Math.min(to, b) - Math.max(from, a)), 0);

const points = new WeakMap<LatLng[], Set<string>>();
const keyOf = ({ lat, lng }: LatLng) => `${lat},${lng}`;
function pointsOf(path: LatLng[]): Set<string> {
  const known = points.get(path);
  if (known) return known;
  const made = new Set(path.map(keyOf));
  points.set(path, made);
  return made;
}

/** `road` のうち、`others` のどれとも重ならない区間 */
function ownParts(road: Road, others: Road[]): Range[] {
  const { path, along } = lineOf(road);
  const sets = others.map((other) => pointsOf(other.path));
  const shared = path.map((p) => sets.map((set) => set.has(keyOf(p))));
  const parts: Range[] = [];
  for (let i = 1; i < path.length; i++) {
    if (sets.some((_, n) => shared[i - 1]![n] && shared[i]![n])) continue;
    const last = parts.at(-1);
    if (last && last[1] === along[i - 1]) last[1] = along[i]!;
    else parts.push([along[i - 1]!, along[i]!]);
  }
  return parts;
}

/** `road` のうち、`other` と重なる割合 */
export const sharedShare = (road: Road, other: Road): number => 1 - sum(ownParts(road, [other])) / Math.max(1, lengthOf(road));
/** 同じ道とみてよいか */
export const isSameRoad = (a: Road, b: Road): boolean => sharedShare(a, b) > 0.98 && sharedShare(b, a) > 0.98;

/** 先頭の道と、選んでいる道を優先して、2本にする。 */
export function keepTwo(roads: RouteInfo[], chosen?: RouteInfo | null): RouteInfo[] {
  const at = roads.findIndex((road) => road.path === chosen?.path);
  return at > 1 ? [roads[0]!, roads[at]!] : roads.slice(0, 2);
}

/** 地図で押した所を通る道を先頭にして、ほかの道を2本まで並べる。 */
export const withCustom = (custom: RouteInfo, roads: RouteInfo[], chosen?: RouteInfo | null): RouteInfo[] => [
  custom,
  ...keepTwo(roads.filter((road) => !isCustom(road) && !isSameRoad(road, custom)), chosen),
];

/** その道だけが通る区間。ほかの2本をつないだような道なら、先頭の道と違う所。 */
function characteristic(roads: Road[], i: number): Range[] {
  const road = roads[i]!;
  const others = roads.filter((_, j) => j !== i);
  for (const against of [others, i > 0 ? [roads[0]!] : []]) {
    const parts = against.length > 0 ? ownParts(road, against) : [];
    if (sum(parts) > SHORT_M) return parts;
  }
  return [[0, lengthOf(road)]];
}

const longest = (parts: Range[]): Range => parts.reduce((best, part) => (part[1] - part[0] > best[1] - best[0] ? part : best));

/** 地図で時間を出す場所の候補。その道だけが通る区間の、どのあたりか。 */
const SHARES = [0.5, 0.4, 0.6, 0.3, 0.7, 0.2, 0.8, 0.1, 0.9];

/**
 * 地図で、それぞれの道の時間を出す場所。できるだけ区間のまん中で、札どうしや `taken`（行き先など）に重ならない組み合わせを選ぶ。
 * `gap` は2つの場所の離れ具合。1以上なら、重ならない。
 */
export function timeSpots(roads: Road[], gap: (a: LatLng, b: LatLng) => number, taken: LatLng[]): LatLng[] {
  const options = compareRoads(roads).map(({ part: [from, to] }, i) =>
    SHARES.map((share) => ({ place: pointAt(lineOf(roads[i]!), from + (to - from) * share), off: Math.abs(share - 0.5) })),
  );
  let best: { places: LatLng[]; cost: number } = { places: [], cost: Infinity };
  const search = (places: LatLng[], cost: number): void => {
    if (cost >= best.cost) return;
    if (places.length === options.length) {
      best = { places, cost };
      return;
    }
    for (const { place, off } of options[places.length]!) {
      const crowd = [...taken, ...places].reduce((sum, other) => sum + 10 * Math.max(0, 1 - gap(place, other)), 0);
      search([...places, place], cost + off + crowd);
    }
  };
  search([], 0);
  return best.places;
}

export interface Look {
  /** 道の名前。その道だけが通る区間で、いちばん長いもの。 */
  title: string;
  /** その道だけが通る、いちばん長い区間。地図では、ここに時間を出す。 */
  part: Range;
}

let last: { paths: LatLng[][]; looks: Look[] } | null = null;

/** 見比べるための名前と場所。画面を描くたびに呼ばれるので、直前の答えを覚えておく。 */
export function compareRoads(roads: Road[]): Look[] {
  if (last?.paths.length === roads.length && roads.every(({ path }, i) => path === last!.paths[i])) return last.looks;
  const parts = roads.map((_, i) => characteristic(roads, i));
  const ranked = roads.map((road, i) => rank(road.names ?? [], parts[i]!));
  // 同じ名前が2本に付くときは、長く通るほうの名前にし、もう一方には次に長い名前を付ける
  const isTaken = (name: string, m: number, i: number) =>
    ranked.some(([top], j) => j !== i && top?.[0] === name && (top[1] > m || (top[1] === m && j < i)));
  const looks = ranked.map((names, i): Look => {
    const best = names.find(([name, m]) => m > SHORT_M && !isTaken(name, m, i)) ?? names[0];
    return { title: best?.[0] ?? '', part: longest(parts[i]!) };
  });
  last = { paths: roads.map(({ path }) => path), looks };
  return looks;
}

/** 名前ごとに、`parts` の中で通る長さを合わせ、長い順に並べる。 */
function rank(names: Stretch[], parts: Range[]): [name: string, m: number][] {
  const total = new Map<string, number>();
  for (const { name, from, to } of names) total.set(name, (total.get(name) ?? 0) + overlap([from, to], parts));
  return [...total].filter(([, m]) => m > 0).sort((a, b) => b[1] - a[1]);
}

/** 選んだ道の目印。計算し直すときや、道を外れて引き直すときに、同じ道を通るために使う。 */
export function marksOf(road: RouteInfo, roads: RouteInfo[]): Via[] {
  const parts = characteristic(roads, roads.indexOf(road));
  const line = lineOf(road);
  const long = longest(parts);
  return parts
    .filter(([from, to]) => to - from > Math.max(SHORT_M, (long[1] - long[0]) / 4))
    .sort((a, b) => b[1] - b[0] - (a[1] - a[0]))
    .slice(0, MARKS)
    .map(([from, to]): Via => ({ ...pointAt(line, (from + to) / 2), at: (from + to) / 2 }))
    .sort((a, b) => a.at! - b.at!);
}

/** 目印をすべて通る道か */
export const follows = (road: RouteInfo, marks: Via[]): boolean =>
  !!road.guide && marks.every((mark) => (nearest(lineOf(road), mark)?.away ?? Infinity) < 25);
