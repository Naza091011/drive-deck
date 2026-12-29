import { distanceM, type LatLng } from '../geo';
import { inside, type Guide, type Light, type Range } from './route';
import { pointAt } from './track';

/**
 * 全国の信号の位置（scripts/lights.py が作ったファイル）を読み、これから走る道の上にあるものを数える。
 */
const BASE = './lights/';
const CELL = 0.5;
const UNIT = 1e-5;

/** 0 = 車の信号 / 1・2 = 片方の向きだけの車の信号 / 3 = 歩行者用だけが地図にある横断歩道 */
export interface Signal extends LatLng {
  kind: 0 | 1 | 2 | 3;
}

/** 0.5度四方ごとのファイル。先頭に4種類の個数、続けて南西の角からの位置が並ぶ。 */
export function readCell(buffer: ArrayBuffer, y: number, x: number): Signal[] {
  const view = new DataView(buffer);
  const list: Signal[] = [];
  let offset = 8;
  for (const kind of [0, 1, 2, 3] as const) {
    const count = view.getUint16(kind * 2, true);
    for (let i = 0; i < count; i++, offset += 4) {
      list.push({
        kind,
        lat: y * CELL + view.getUint16(offset, true) * UNIT,
        lng: x * CELL + view.getUint16(offset + 2, true) * UNIT,
      });
    }
  }
  return list;
}

const cells = new Map<string, Promise<Signal[]>>();

function loadCell(y: number, x: number): Promise<Signal[]> {
  const name = `${y}_${x}`;
  const known = cells.get(name);
  if (known) return known;
  const loading = fetch(`${BASE}${name}.bin`).then(async (response) => {
    if (response.status === 404) return []; // 信号が1つもない所
    if (!response.ok) throw new Error(`信号のデータ ${response.status}`);
    return readCell(await response.arrayBuffer(), y, x);
  });
  cells.set(name, loading);
  loading.catch(() => cells.delete(name)); // 電波が戻ったら読み直せるようにする
  return loading;
}

/** 道の近くにある信号を読み込む。 */
export async function signalsAlong(path: LatLng[]): Promise<Signal[]> {
  const needed = new Map<string, [number, number]>();
  for (const { lat, lng } of path) {
    const [y, x] = [Math.floor(lat / CELL), Math.floor(lng / CELL)];
    needed.set(`${y}_${x}`, [y, x]);
  }
  return (await Promise.all([...needed.values()].map(([y, x]) => loadCell(y, x)))).flat();
}

/* ---------- 道の線と重ねる ---------- */

/** 線からこれ以上離れた信号は、隣の道のもの */
const ON_LINE_M = 3;
const GRID = 0.001; // 約100m
const M_PER_DEG = 111_195;

interface Hit {
  at: number;
  kind: Signal['kind'];
}

/** 線の上にある信号を、出発点からの道のり順に並べる。 */
export function hitsOn(path: LatLng[], along: number[], signals: Signal[], motorways: Range[]): Hit[] {
  const grid = new Map<string, Signal[]>();
  for (const signal of signals) {
    const key = `${Math.floor(signal.lat / GRID)},${Math.floor(signal.lng / GRID)}`;
    const list = grid.get(key);
    if (list) list.push(signal);
    else grid.set(key, [signal]);
  }

  const seen = new Map<Signal, number[]>();
  const hits: Hit[] = [];
  for (let i = 1; i < path.length; i++) {
    const [a, b] = [path[i - 1]!, path[i]!];
    const shrink = Math.cos((a.lat * Math.PI) / 180) * M_PER_DEG;
    const [dx, dy] = [(b.lng - a.lng) * shrink, (b.lat - a.lat) * M_PER_DEG];
    const length = Math.hypot(dx, dy);
    if (length === 0) continue;

    const near = new Set<Signal>();
    const parts = Math.ceil(length / 40);
    for (let t = 0; t <= parts; t++) {
      const y = Math.floor((a.lat + ((b.lat - a.lat) * t) / parts) / GRID);
      const x = Math.floor((a.lng + ((b.lng - a.lng) * t) / parts) / GRID);
      for (let u = -1; u <= 1; u++) for (let v = -1; v <= 1; v++) grid.get(`${y + u},${x + v}`)?.forEach((s) => near.add(s));
    }
    for (const signal of near) {
      const [px, py] = [(signal.lng - a.lng) * shrink, (signal.lat - a.lat) * M_PER_DEG];
      const share = Math.min(1, Math.max(0, (px * dx + py * dy) / (length * length)));
      if (Math.hypot(px - share * dx, py - share * dy) > ON_LINE_M) continue;
      const at = along[i - 1]! + share * (along[i]! - along[i - 1]!);
      const before = seen.get(signal) ?? [];
      // 同じ信号が前後の線の両方に乗るのは1回と数える。戻ってきて2度通るなら2回。
      if (before.some((other) => Math.abs(other - at) < 12) || inside(motorways, at)) continue;
      seen.set(signal, [...before, at]);
      hits.push({ at, kind: signal.kind });
    }
  }
  return hits.sort((a, b) => a.at - b.at);
}

/** 1つの大きな交差点に点がいくつもあるので、運転者が「1つ」と数える単位にまとめる。 */
export function groupLights(hits: Hit[]): Light[] {
  const cars: (Light & { sides: Set<number> })[] = [];
  for (const { at, kind } of hits) {
    if (kind === 3) continue;
    const last = cars.at(-1);
    // 上り用と下り用が交差点の両側に分かれているときは、離れていても1つ
    const pair = last && kind !== 0 && last.sides.size === 1 && !last.sides.has(0) && !last.sides.has(kind);
    if (last && at - last.end <= (pair ? 90 : 35)) {
      last.end = at;
      last.sides.add(kind);
    } else cars.push({ at, end: at, sides: new Set([kind]) });
  }

  const walkers: Light[] = [];
  for (const { at, kind } of hits) {
    if (kind !== 3) continue;
    // 車の信号のある交差点に付いた横断歩道
    if (cars.some((c) => at >= c.at - 45 && at <= c.end + 75)) continue;
    const last = walkers.at(-1);
    if (last && at - last.end <= 40) last.end = at;
    else walkers.push({ at, end: at });
  }
  return [...cars.map(({ at, end }) => ({ at, end })), ...walkers].sort((a, b) => a.at - b.at);
}

export async function lightsOn(path: LatLng[], guide: Guide): Promise<Light[]> {
  return groupLights(hitsOn(path, guide.along, await signalsAlong(path), guide.highways));
}

/* ---------- 高速の入口・出口の名前 ---------- */

type Junction = [lat: number, lng: number, name: string];
let junctions: Promise<Junction[]> | null = null;

function loadJunctions(): Promise<Junction[]> {
  junctions ??= fetch(`${BASE}ic.json`).then((response) => {
    if (!response.ok) throw new Error(`出入口の名前 ${response.status}`);
    return response.json() as Promise<Junction[]>;
  });
  junctions.catch(() => (junctions = null));
  return junctions;
}

/** `limit` m 以内で、いちばん近い所の名前 */
function nearestName(list: Junction[], where: LatLng, limit: number, pattern: RegExp): string | undefined {
  let best: { name: string; away: number } | null = null;
  for (const [lat, lng, name] of list) {
    if (Math.abs(lat - where.lat) > 0.02 || Math.abs(lng - where.lng) > 0.02) continue;
    const away = distanceM(where, { lat, lng });
    if (away <= limit && pattern.test(name) && away < (best?.away ?? Infinity)) best = { name, away };
  }
  return best?.name;
}

/** 案内板のデータに名前がない入口・出口に、近くの IC の名前を付ける。 */
export function nameSteps(guide: Guide, list: Junction[]): Guide {
  const nearest = (where: LatLng, limit: number, pattern: RegExp) => nearestName(list, where, limit, pattern);
  const steps = guide.steps.map((step) => {
    if (step.sign) return step;
    // 入口は本線まで離れているので広く探す。都市高速の細かい出口と取り違えないように、IC だけにする。
    const sign =
      step.kind === 'enter' && !step.crossing
        ? nearest(step.where, 1_500, /(IC|インター|インターチェンジ)$/)
        : step.kind === 'exit' || step.kind === 'junction'
          ? nearest(step.where, 60, step.kind === 'exit' ? /^(?!.*(JCT|ジャンクション)$)/ : /(JCT|ジャンクション)$/)
          : undefined;
    return sign ? { ...step, sign } : step;
  });
  return { ...guide, steps };
}

const WAY_OUT = /IC|JCT|ジャンクション|インター|出口|出入口|ランプ/;
/** 休憩する所や、ETC がないと出られない所 */
const NOT_OUT = /SA|PA|サービスエリア|パーキングエリア|スマート|SIC/;

/** `from`〜`to` m の高速で、下りたり別の高速へ移ったりできる所の道のり */
export async function exitsOn(path: LatLng[], guide: Guide, from: number, to: number): Promise<number[]> {
  const joints = (guide.joints ?? []).filter(([at, open]) => open && at >= from && at < to && inside(guide.highways, at));
  if (joints.length === 0) return [];
  const list = await loadJunctions().catch(() => []);
  return joints.map(([at]) => at).filter((at) => {
    const name = nearestName(list, pointAt({ path, along: guide.along }, at), 80, /./);
    return !!name && WAY_OUT.test(name) && !NOT_OUT.test(name);
  });
}

/** 道案内に、信号と IC の名前を足す。読めなくても道案内そのものは使えるので、読めた分だけを足す。 */
export async function enrich(path: LatLng[], guide: Guide): Promise<Guide> {
  const [lights, named] = await Promise.all([
    lightsOn(path, guide).catch(() => null),
    guide.steps.some((s) => s.kind === 'enter' || s.kind === 'exit' || s.kind === 'junction')
      ? loadJunctions().then((list) => nameSteps(guide, list), () => guide)
      : guide,
  ]);
  return { ...named, lights };
}
