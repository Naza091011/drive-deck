import { distanceM, type LatLng } from '../geo';
import { callRoad } from './roads';

/** 矢印の向き */
export type Turn =
  | 'straight'
  | 'slight-left'
  | 'left'
  | 'sharp-left'
  | 'slight-right'
  | 'right'
  | 'sharp-right'
  | 'uturn';

/**
 * turn = 交差点を曲がる / fork = 道が分かれる所 / side = 側道へ下りる
 * enter = 高速の入口 / junction = 別の高速へ移る所 / exit = 高速の出口
 * ring = ロータリーに入る / ring-exit = ロータリーを出る / arrive = 目的地
 */
export type StepKind = 'turn' | 'fork' | 'side' | 'enter' | 'junction' | 'exit' | 'ring' | 'ring-exit' | 'arrive';

export interface Lane {
  /** この車線から行ける向き */
  to: Turn[];
  /** 次の案内どおりに進める車線か */
  use: boolean;
}

export interface Step {
  kind: StepKind;
  turn: Turn;
  /** 出発点からの道のり（m） */
  at: number;
  where: LatLng;
  /** この先しばらく高速道路か（ズームや距離の決め方を変える） */
  highway: boolean;
  /** 突き当たりか */
  deadEnd?: boolean;
  /** 交差点の名前 */
  crossing?: string;
  /** 案内板に出ている IC・JCT・出口の名前 */
  sign?: string;
  /** 出口の番号 */
  exit?: string;
  /** この先の道の名前 */
  road?: string;
  /** この先の高速の番号（E16 など） */
  ref?: string;
  /** ○○方面 */
  toward?: string;
  /** ロータリーで何番目の出口か */
  count?: number;
  lanes?: Lane[];
}

export type Range = [from: number, to: number];

/** 1つの交差点の信号。上り用と下り用が別の場所にあることがあるので、幅で持つ。 */
export interface Light {
  at: number;
  end: number;
}

export interface Guide {
  steps: Step[];
  /** 道の線の各点が、出発点から何 m か */
  along: number[];
  /** [道のり, かかる秒数] を並べたもの。間は一定の速さとみなす。 */
  clock: [at: number, seconds: number][];
  highways: Range[];
  tunnels: Range[];
  /** 道が交わる所と、そこでほかの道へ行けるか */
  joints?: [at: number, open: boolean][];
  /** null = まだ読めていない */
  lights: Light[] | null;
}

/** 通る道の名前と、その区間 */
export interface Stretch {
  name: string;
  from: number;
  to: number;
}

/** 経路の返事から読み取ったもの */
export interface Reading {
  path: LatLng[];
  guide: Guide;
  names: Stretch[];
  /** 有料の区間 */
  tolls: Range[];
  /** フェリーに乗る */
  ferry: boolean;
}

/* ---------- 受け取ったデータの形（OSRM 形式のうち使う所だけ） ---------- */

interface ApiIntersection {
  geometry_index: number;
  /** 交わる道ごとに、車で入れるか */
  entry?: boolean[];
  /** 来た道と、進む道の番号 */
  in?: number;
  out?: number;
  classes?: string[];
  lanes?: { indications: string[]; valid: boolean }[];
}
interface ApiStep {
  distance: number;
  duration: number;
  name?: string;
  ref?: string;
  junction_name?: string;
  exits?: string;
  destinations?: string;
  maneuver: { type: string; modifier?: string; exit?: number; bearing_before?: number; bearing_after?: number };
  intersections: ApiIntersection[];
}
export interface ApiRoute {
  distance: number;
  duration: number;
  geometry: string;
  legs: { steps: ApiStep[] }[];
}

/** 小数6桁の polyline を緯度経度に戻す。 */
export function decodeLine(encoded: string): LatLng[] {
  const path: LatLng[] = [];
  let index = 0;
  let lat = 0;
  let lng = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = encoded.charCodeAt(index++) - 63;
      result |= (byte & 31) << shift;
      shift += 5;
    } while (byte >= 32);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lng += next();
    path.push({ lat: lat / 1e6, lng: lng / 1e6 });
  }
  return path;
}

export function measure(path: LatLng[]): number[] {
  const along = [0];
  for (let i = 1; i < path.length; i++) along.push(along[i - 1]! + distanceM(path[i - 1]!, path[i]!));
  return along;
}

/* ---------- 名前 ---------- */

export const JAPANESE = /[\u3040-\u30ff\u3400-\u9fff]/;

/** 全角の英数字を半角にそろえ、かっこ書きを落とす。 */
export const tidy = (name: string) =>
  name
    .normalize('NFKC')
    .replace(/\([^)]*\)/g, '')
    .trim();

/** 「今小路; Imakoji」のように日本語とローマ字が並んでいるので、日本語だけを残す。 */
function japanese(names: string | undefined, separator: string): string[] {
  const list = (names ?? '').split(separator).filter((n) => JAPANESE.test(n)).map(tidy);
  return [...new Set(list.filter(Boolean))];
}

/** 「半蔵門; 内堀通り」のように、交差点や橋の名前と並んでいることがある。道らしい名前を選ぶ。 */
const ROADLIKE = /(通り?|筋|線|道|路|号|環状|京浜|バイパス|ライン|ルート)$/;
function rawRoad(step: ApiStep): string | undefined {
  const names = (step.name ?? '').split('; ').filter((n) => JAPANESE.test(n));
  return names.find((n) => ROADLIKE.test(tidy(n))) ?? names[0];
}
const roadRef = (step: ApiStep) => step.ref?.split('; ')[0];
/** E16・C2・K6 のような高速の番号 */
const isHighwayRef = (ref: string | undefined) => !!ref && /^[A-Z]{1,2}\d{0,3}[A-Z]?$/.test(ref);

const PLACE = /(JCT|ジャンクション|IC|インター|インターチェンジ|出口|入口|出入口|ランプ|料金所)$/;

/** 案内板の行き先。「E1A, E1: 厚木南, 名古屋」の左側は道の番号。 */
function signs(step: ApiStep): { places: string[]; toward: string[] } {
  const text = step.destinations ?? '';
  const names = japanese(text.includes(': ') ? text.slice(text.indexOf(': ') + 2) : text, ', ');
  return {
    places: names.filter((n) => PLACE.test(n)),
    toward: names.filter((n) => !PLACE.test(n) && !/(高速道路|PA|SA)$/.test(n)), // 道の名前は別に出している
  };
}

/* ---------- 道の種類 ---------- */

const has = (point: ApiIntersection | undefined, name: string) => !!point?.classes?.includes(name);
const isMotorway = (step: ApiStep) => step.intersections.some((i) => has(i, 'motorway'));
const startsAsRamp = (step: ApiStep) => has(step.intersections[0], 'motorway') || has(step.intersections[0], 'toll');
const endsOnMotorway = (step: ApiStep) => has(step.intersections.at(-1), 'motorway');
const endsAsRamp = (step: ApiStep) => endsOnMotorway(step) || has(step.intersections.at(-1), 'toll');
const RAMP = new Set(['on ramp', 'off ramp', 'fork', 'merge']);
/** 道なりに進めばよいので、案内しないもの */
const SILENT = new Set(['depart', 'new name', 'notification', 'merge']);

/** 出口の番号（11-03 など）ではない、道の番号か */
const isRoadRef = (ref: string | undefined) => !!ref && /^[A-Z]{0,2}\d{0,3}[A-Z]?$/.test(ref);
/** 名前や番号のある本線か。短くて名前のないものは、本線どうしをつなぐ道や出口の坂。 */
const isMainLine = (step: ApiStep) => !!rawRoad(step) || isRoadRef(roadRef(step)) || step.distance > 2_000;

/** `from` から先が、ふつうの道に出ないまま高速につながるか。つながるなら、その高速の区間を返す。 */
function motorwayAhead(steps: ApiStep[], from: number, mainLine: boolean): ApiStep | null {
  let far = 0;
  for (let i = from; i < steps.length && far < 5_000; i++) {
    const step = steps[i]!;
    if (isMotorway(step)) {
      if (!mainLine || isMainLine(step)) return step;
    } else if (!startsAsRamp(step) && (i > from || rawRoad(step))) return null;
    far += step.distance;
  }
  return null;
}

const TURNS: Record<string, Turn> = {
  uturn: 'uturn',
  'sharp left': 'sharp-left',
  left: 'left',
  'slight left': 'slight-left',
  straight: 'straight',
  'slight right': 'slight-right',
  right: 'right',
  'sharp right': 'sharp-right',
};

export const isLeft = (turn: Turn): boolean => turn === 'left' || turn === 'slight-left' || turn === 'sharp-left';
export const isRight = (turn: Turn): boolean => turn === 'right' || turn === 'slight-right' || turn === 'sharp-right';

/** ロータリーの出口が、入ってきた向きから見てどちらか */
function turnBetween(before: number, after: number): Turn {
  const angle = ((after - before + 540) % 360) - 180;
  const size = Math.abs(angle);
  if (size < 30) return 'straight';
  if (size > 160) return 'uturn';
  const side = angle < 0 ? 'left' : 'right';
  return size < 60 ? `slight-${side}` : side;
}

function lanesOf(step: ApiStep): Lane[] | undefined {
  const lanes = step.intersections[0]?.lanes?.map(
    (lane): Lane => ({
      to: lane.indications.map((i) => TURNS[i]).filter((t): t is Turn => t !== undefined),
      use: lane.valid,
    }),
  );
  // どの車線でも行けるなら、出す意味がない
  return lanes && lanes.length > 1 && lanes.some((l) => l.use) && lanes.some((l) => !l.use) ? lanes : undefined;
}

/** 経路の返事を、地図に引く線と道案内に分ける。 */
export function readRoute(route: ApiRoute): Reading {
  const path = decodeLine(route.geometry);
  const along = measure(path);
  const total = along.at(-1) ?? 0;
  const steps = route.legs.flatMap((leg) => leg.steps);
  const at = (step: ApiStep | undefined) => (step ? along[step.intersections[0]!.geometry_index]! : total);

  const clock: [number, number][] = [];
  let seconds = 0;
  for (const step of steps) {
    clock.push([at(step), seconds]);
    seconds += step.duration;
  }

  const points = steps.flatMap((step) => step.intersections);
  const ranges = (name: string): Range[] => {
    const found: Range[] = [];
    points.forEach((point, i) => {
      if (!has(point, name)) return;
      const from = along[point.geometry_index]!;
      const to = i + 1 < points.length ? along[points[i + 1]!.geometry_index]! : total;
      const last = found.at(-1);
      if (last && from - last[1] < 1) last[1] = to;
      else found.push([from, to]);
    });
    return found;
  };

  /**
   * road = ふつうの道 / entering = 入口や分岐から本線に入るまで
   * highway = 高速の本線 / leaving = 出口からふつうの道に出るまで
   */
  let on: 'road' | 'entering' | 'highway' | 'leaving' = 'road';
  let currentRoad: string | undefined;
  const list: Step[] = [];

  steps.forEach((step, i) => {
    const { type, modifier } = step.maneuver;
    const before = on;
    const turn = TURNS[modifier ?? ''] ?? 'straight';
    let kind: StepKind | null = null;
    let target: ApiStep | null = null;

    if (type === 'arrive') kind = 'arrive';
    else if (SILENT.has(type)) kind = null;
    else if (type === 'roundabout' || type === 'rotary') kind = 'ring';
    else if (type.startsWith('exit ')) kind = 'ring-exit';
    else if (on === 'highway') {
      target = motorwayAhead(steps, i, true);
      if (!target) kind = 'exit';
      else kind = rawRoad(target) && rawRoad(target) !== currentRoad ? 'junction' : 'fork';
    } else if (on === 'road' && (RAMP.has(type) || startsAsRamp(step)) && (target = motorwayAhead(steps, i, false))) {
      kind = 'enter';
      target = motorwayAhead(steps, i, true) ?? target;
    } else if (RAMP.has(type)) kind = on === 'road' && type !== 'fork' ? 'side' : 'fork';
    else if (turn !== 'straight') kind = 'turn';

    if (kind) {
      const highway = kind !== 'arrive' && (kind === 'enter' || before === 'entering' || before === 'highway');
      const via = target ? steps.slice(i, steps.indexOf(target) + 1) : [step];
      const next = kind === 'enter' || kind === 'junction' ? target! : step;
      const [road, ref] = [rawRoad(next), roadRef(next)];
      const ring = kind === 'ring' ? steps[i + 1]?.maneuver : undefined;
      const wanted = kind === 'junction' ? /JCT|ジャンクション/ : kind === 'exit' ? /^(?!.*(JCT|ジャンクション))/ : /./;
      list.push(
        compact({
          kind,
          turn: ring ? turnBetween(step.maneuver.bearing_before ?? 0, ring.bearing_after ?? 0) : turn,
          at: at(step),
          where: path[step.intersections[0]!.geometry_index]!,
          highway,
          lanes: lanesOf(step),
          deadEnd: type === 'end of road' || undefined,
          crossing: japanese(step.junction_name, ', ')[0],
          sign: highway ? via.flatMap((s) => signs(s).places).find((name) => wanted.test(name)) : undefined,
          exit: kind === 'exit' || kind === 'junction' ? step.exits?.split('; ')[0] : undefined,
          road: road && tidy(road),
          ref: highway && isHighwayRef(ref) ? ref : undefined,
          toward: via
            .map((s) => signs(s).toward.filter((name) => !road?.includes(name)).slice(0, 3).join('・'))
            .find(Boolean),
          count: kind === 'ring' ? step.maneuver.exit : undefined,
        }),
      );
    }

    if (kind === 'exit' || before === 'leaving') on = endsAsRamp(step) ? 'leaving' : 'road';
    else if (endsOnMotorway(step)) on = 'highway';
    else if (kind === 'enter' || (target && kind !== 'fork')) on = 'entering';
    else if (before === 'entering' || before === 'highway') on = endsAsRamp(step) ? 'entering' : 'road';
    currentRoad = rawRoad(step) ?? currentRoad;
  });

  const joints: [number, boolean][] = [];
  for (const point of points) {
    const where = Math.round(along[point.geometry_index]! * 10) / 10;
    const open = !!point.entry?.some((ok, i) => ok && i !== point.in && i !== point.out);
    const last = joints.at(-1);
    if (last && where - last[0] < 0.5) last[1] ||= open;
    else joints.push([where, open]);
  }

  const names: Stretch[] = [];
  steps.forEach((step, i) => {
    const [from, to] = [at(step), at(steps[i + 1])];
    const middle = step.intersections[step.intersections.length >> 1]!;
    const road = rawRoad(step);
    const name = callRoad(road && tidy(road), step.ref, path[middle.geometry_index]!);
    if (name && to > from) names.push({ name, from, to });
  });

  return {
    path,
    guide: { steps: list, along, clock, highways: ranges('motorway'), tunnels: ranges('tunnel'), joints, lights: null },
    names,
    tolls: ranges('toll'),
    ferry: ranges('ferry').length > 0,
  };
}

/** 値のない項目を落とす。 */
function compact(step: Step): Step {
  return Object.fromEntries(Object.entries(step).filter(([, value]) => value !== undefined)) as unknown as Step;
}

/** 出発点から `at` m の所に着くまでの秒数 */
export function secondsAt(guide: Guide, at: number): number {
  const { clock } = guide;
  let i = clock.findIndex(([from]) => from > at);
  if (i === -1) return clock.at(-1)?.[1] ?? 0;
  i = Math.max(1, i);
  const [[fromAt, from], [toAt, to]] = [clock[i - 1]!, clock[i]!];
  return toAt > fromAt ? from + ((Math.max(at, fromAt) - fromAt) / (toAt - fromAt)) * (to - from) : to;
}

export const inside = (ranges: Range[], at: number): boolean => ranges.some(([from, to]) => at >= from && at < to);
