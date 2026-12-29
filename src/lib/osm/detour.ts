import type { LatLng } from '../geo';
import { secondsAt, type Guide } from './route';
import { pointAt } from './track';

/**
 * 「迂回」: この先の道を避けて、別の道を計算してもらうための条件を決める。
 *
 * どこまで混んでいるかはわからないので、いまの道を離れる所を1つ決め、その先をしばらく「通らない道」にする。
 * 細い路地に入らせないように、離れる所は信号のある交差点や高速の出口から選ぶ。
 */
export interface Detour {
  /** ここまでは今の道を進む。すぐ手前で急に曲がらせないため。 */
  through: LatLng & { bearing: number };
  /** 通らない所 */
  avoid: LatLng[];
}

/** 計算でこの秒数ぶんの道を避ける。短いと渋滞の途中に戻り、高速では長いと下の道を走る時間が延びる。 */
const REACH_S = { road: 8 * 60, highway: 5 * 60 };
/** 信号のある交差点を探す範囲 */
const LOOK_M = 1_000;
/** 目的地の前は、着けるように空けておく */
const DOORSTEP_M = 300;
/** 1回に避ける所の数。サーバーが受け付けるのは、合わせて50まで。 */
export const MAX_SPOTS = 25;
/** 計算を頼む回数 */
const TRIES = 3;

/** `from` m から先で、Uターンする回数 */
export const uTurns = ({ steps }: Guide, from: number): number => steps.filter((s) => s.turn === 'uturn' && s.at > from).length;

type Joint = [at: number, open: boolean];

/** 交わる所を記録していない、前の版で保存した道なら、仮に100mごとに置く。 */
const jointsOf = ({ joints, along }: Guide): Joint[] =>
  joints ?? Array.from({ length: Math.floor((along.at(-1) ?? 0) / 100) }, (_, i): Joint => [i * 100, true]);

/**
 * 迂回の条件を、良さそうな順に返す。別の道が見つからなければ次を試す。
 * あとのものほど、離れる所を先に延ばし、避ける道を短くする。
 *
 * `at` はいまの道のり（m）、`speed` は速さ（m/秒）、`exits` は高速を降りられる所の道のり（わからなければ空）。
 */
export function detours(path: LatLng[], guide: Guide, at: number, speed: number, exits: number[]): Detour[] {
  const { along, highways, lights } = guide;
  const line = { path, along };
  const joints = jointsOf(guide);
  const last = (along.at(-1) ?? 0) - DOORSTEP_M;

  const highway = highways.find(([from, to]) => at >= from && at < to);
  // 曲がる用意ができるまでの距離。高速は、車線を移る分も長くとる。
  const from = at + (highway ? 300 + speed * 20 : 30 + speed * 10);

  // 高速なら、降りる予定の所までの間で離れる。ふつうの道なら、高速に入る所まで。そこまでに曲がれなければ、高速に入らない道を探す。
  const ahead = highways.find(([start]) => start > from);
  const turningsTo = (end: number) => joints.flatMap(([m, open]) => (open && m >= from && m < Math.min(end, last) ? [m] : []));
  const until = (highway ? [highway[1]] : (ahead ?? [Infinity])).find((end) => turningsTo(end).length > 0);
  if (until === undefined) return [];

  const light = (m: number) => lights?.find((l) => m >= l.at - 20 && m <= l.end + 20);
  const isGood = (m: number) => (highway ? exits.some((e) => Math.abs(e - m) < 5) : m < from + LOOK_M && !!light(m));
  const turnings = turningsTo(until);
  // 大きな交差点では、渡り切った所から先を避ける
  const starts = [...turnings.filter(isGood), ...turnings].map((m) => Math.max(m, light(m)?.end ?? 0) + 1);
  const choices = [...new Set(starts)].slice(0, TRIES);

  const reach = highway ? REACH_S.highway : REACH_S.road;
  const found = Array.from({ length: TRIES }, (_, i) => {
    const spots = spotsAlong(guide, joints, choices[Math.min(i, choices.length - 1)]!, Math.min(until, last), reach);
    return spots.slice(0, Math.ceil(spots.length / 2 ** i));
  });
  return found
    .filter((spots, i) => spots.length > 0 && !found.slice(0, i).some((other) => other.length === spots.length && other[0] === spots[0]))
    .map((spots) => ({
      through: pointAt(line, from),
      avoid: spots.map((m) => {
        const { lat, lng } = pointAt(line, m);
        return { lat, lng };
      }),
    }));
}

/** `start` から先の、通らない所。すぐ戻ってこられないように、はじめの500mは交差点の間ごと、その先は150mおきに置く。 */
function spotsAlong(guide: Guide, joints: Joint[], start: number, end: number, reach: number): number[] {
  const latest = secondsAt(guide, start) + reach;
  const spots: number[] = [];
  for (let i = 0; i + 1 < joints.length && spots.length < MAX_SPOTS; i++) {
    const [a, b] = [joints[i]![0], joints[i + 1]![0]];
    const middle = (a + b) / 2;
    if (middle < start) continue;
    if (b > end || secondsAt(guide, a) > latest) break;
    // 交差点の中に置くと、交わる道まで通れなくなる。離れる交差点では、向こう側での右折のために、広めにみる。
    const before = spots.at(-1);
    if (b - a < (before === undefined ? 35 : 12)) continue;
    if (before !== undefined && middle - before < (a - start < 500 ? 35 : 150)) continue;
    // 長い区間は、途中の入口から入れないように分ける
    const parts = Math.ceil((b - a) / 400);
    for (let k = 0; k < parts; k++) spots.push(a + ((k + 0.5) * (b - a)) / parts);
  }
  return spots.slice(0, MAX_SPOTS);
}
