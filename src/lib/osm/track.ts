import type { Fix, LatLng } from '../geo';

/** 案内している道の、どこにいるか */
export interface Track {
  /** 出発点からの道のり（m） */
  progress: number;
  /** 道の上に乗れた（出発直後は駐車場などにいて、まだ道の上ではない） */
  joined: boolean;
  /** 道から外れたとみられる回数。続いたら引き直す。 */
  strayed: number;
  /** 遠くの位置に飛んだとみられる回数。1回だけなら測位のずれとみなす。 */
  jumped: number;
}

export interface Line {
  path: LatLng[];
  along: number[];
}

const M_PER_DEG = 111_195;
const ON_LINE_M = 30;
const OFF_LINE_M = 45;

export interface Spot {
  at: number;
  away: number;
  /** その場所での道の向き（度） */
  bearing: number;
}

/** `from`〜`to` m の範囲で、いちばん近い道の上の点を探す。 */
export function nearest({ path, along }: Line, point: LatLng, from = 0, to = Infinity): Spot | null {
  const shrink = Math.cos((point.lat * Math.PI) / 180) * M_PER_DEG;
  let best: Spot | null = null;
  for (let i = 1; i < path.length; i++) {
    const [start, end] = [along[i - 1]!, along[i]!];
    if (end < from) continue;
    if (start > to) break;
    const [a, b] = [path[i - 1]!, path[i]!];
    const [dx, dy] = [(b.lng - a.lng) * shrink, (b.lat - a.lat) * M_PER_DEG];
    if (dx === 0 && dy === 0) continue;
    const [px, py] = [(point.lng - a.lng) * shrink, (point.lat - a.lat) * M_PER_DEG];
    const share = Math.min(1, Math.max(0, (px * dx + py * dy) / (dx * dx + dy * dy)));
    const away = Math.hypot(px - share * dx, py - share * dy);
    if (!best || away < best.away) {
      best = { away, at: start + share * (end - start), bearing: ((Math.atan2(dx, dy) * 180) / Math.PI + 360) % 360 };
    }
  }
  return best;
}

/** 出発点から `at` m の場所と、道の向き */
export function pointAt({ path, along }: Line, at: number): LatLng & { bearing: number } {
  let low = 1;
  let high = path.length - 1;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (along[middle]! < at) low = middle + 1;
    else high = middle;
  }
  const [a, b] = [path[low - 1]!, path[low]!];
  const length = along[low]! - along[low - 1]!;
  const share = length > 0 ? Math.min(1, Math.max(0, (at - along[low - 1]!) / length)) : 0;
  const shrink = Math.cos((a.lat * Math.PI) / 180);
  return {
    lat: a.lat + (b.lat - a.lat) * share,
    lng: a.lng + (b.lng - a.lng) * share,
    bearing: ((Math.atan2((b.lng - a.lng) * shrink, b.lat - a.lat) * 180) / Math.PI + 360) % 360,
  };
}

/** 道の線の、`from`〜`to` m の部分 */
export function slice(line: Line, from: number, to: number): LatLng[] {
  const { path, along } = line;
  const start = Math.max(0, from);
  const end = Math.min(along.at(-1) ?? 0, to);
  if (end <= start) return [];
  const middle = path.filter((_, i) => along[i]! > start && along[i]! < end);
  return [pointAt(line, start), ...middle, pointAt(line, end)].map(({ lat, lng }) => ({ lat, lng }));
}

/** 2つの向きの差（0〜180度） */
export const angleBetween = (a: number, b: number): number => Math.abs(((a - b + 540) % 360) - 180);

export const startTrack = (joined = false): Track => ({ progress: 0, joined, strayed: 0, jumped: 0 });
/** 前に案内していた道の続き。閉じていた間に進んだ分は、最初の位置ですぐ追いつく。 */
export const resumeTrack = (progress: number): Track => ({ progress, joined: true, strayed: 0, jumped: 1 });

/** 道の判断に使える向き。切り返しなどの、ゆっくりした動きの向きは当てにしない。 */
export const steadyHeading = ({ heading, speed }: Fix): number | null => (speed > 1.5 ? heading : null);

/** 位置が届くたびに呼び、道のどこまで進んだかを更新する。 */
export function advance(line: Line, track: Track, fix: Fix): Track {
  if (fix.accuracy > 120) return track; // トンネルの出口などの大まかな測位では判断しない
  const slack = Math.min(fix.accuracy, 40);
  const heading = steadyHeading(fix);
  const agrees = (spot: Spot) => heading === null || angleBetween(heading, spot.bearing) < 100;

  const ahead = nearest(line, fix, track.progress - 80, track.progress + 600);
  if (ahead && ahead.away <= ON_LINE_M + slack / 2) {
    // 道には乗っているが、逆向きに走っている
    const backwards = !agrees(ahead) || ahead.at < track.progress - 60;
    if (backwards) return { ...track, strayed: track.strayed + 1, jumped: 0 };
    return { progress: Math.max(track.progress, ahead.at), joined: true, strayed: 0, jumped: 0 };
  }

  // 長いトンネルを抜けたときや、近道をして先の道に戻ったとき
  const rejoined = nearest(line, fix, track.progress);
  // 出発前に止まっている間は、近くを通る先の道と取り違えないように、走り出して向きがわかるまで待つ
  const known = track.joined || heading !== null;
  if (known && rejoined && rejoined.away <= ON_LINE_M && agrees(rejoined)) {
    if (track.jumped < 1) return { ...track, jumped: track.jumped + 1 };
    return { progress: rejoined.at, joined: true, strayed: 0, jumped: 0 };
  }

  const away = Math.min(ahead?.away ?? Infinity, rejoined?.away ?? Infinity);
  // 出発直後は駐車場などから道に出るまで待つ
  const limit = track.joined ? OFF_LINE_M + slack : 150 + slack;
  return { ...track, jumped: 0, strayed: away > limit ? track.strayed + 1 : track.strayed };
}

/** 何回続いたら引き直すか。位置は約1秒ごとに届く。 */
export const isLost = (track: Track): boolean => track.strayed >= (track.joined ? 3 : 5);
