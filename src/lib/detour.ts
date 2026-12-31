import { getDrive, takeDetour } from './drive';
import { formatDuration } from './format';
import { getGeo } from './geo';
import { isPaid } from './osm/choices';
import { detours, MAX_SPOTS, uTurns } from './osm/detour';
import { exitsOn } from './osm/lights';
import { secondsAt } from './osm/route';
import { nearest, pointAt, steadyHeading } from './osm/track';
import { orNull, type Wish } from './osm/valhalla';
import { computeRoute, type RouteInfo } from './places';
import { getSettings } from './settings';
import { hideToast, showToast, showUndo } from './toast';
import { getTrip, isSame } from './trip';

/** これ以上長くなるなら遠回りとみなす */
const LONG_MS = 15 * 60_000;
/** 運転中でも気づいて押せるように、長めに出す */
const SHOW_MS = 15_000;
/** 高速の出口の名前を調べる範囲 */
const LOOK_M = 60_000;

interface Found {
  route: RouteInfo;
  /** いまの道より長くかかる時間（ミリ秒） */
  extra: number;
  /** 途中でUターンする */
  turnsBack: boolean;
  /** 有料を使わずに走っていたのに、有料の道を通る */
  paid: boolean;
}
/** すぐに変えてよいか。遠回りの道などは、ほかの道も探し、それしかなければ確かめてから変える。 */
const isFine = ({ extra, turnsBack, paid }: Found) => extra < LONG_MS && !turnsBack && !paid;
const cost = ({ extra, turnsBack, paid }: Found) => extra + (turnsBack ? LONG_MS : 0) + (paid ? LONG_MS : 0);

/** 「迂回」: この先の道を避けて、別の道に変える。続けて押すと、さらに別の道を探す。 */
export async function detour(): Promise<void> {
  const drive = getDrive();
  const { selected } = getTrip();
  const { fix } = getGeo();
  if (!drive || !selected) return;
  const { route, track } = drive;
  const { path, guide } = route;
  const unchanged = () => getDrive()?.route.path === path && isSame(getTrip().selected, selected);

  // 線の上の位置から計算する。測位のずれで、高架の下や隣の道から始めないため。
  const line = { path, along: guide.along };
  const here = pointAt(line, track.progress);
  const [origin, heading] = track.joined || !fix ? [here, here.bearing] : [fix, steadyHeading(fix)];
  const planned = (secondsAt(guide, guide.along.at(-1) ?? 0) - secondsAt(guide, track.progress)) * 1000;
  const usual = uTurns(guide, track.progress);
  const unpaid = (route.free ?? !getSettings().tolls) && !isPaid(route);

  let best: Found | null = null;
  try {
    const exits = await exitsOn(path, guide, track.progress, track.progress + LOOK_M);
    const wishes = detours(path, guide, track.progress, fix?.speed ?? 0, exits).map(({ through, avoid }): Wish => {
      // 出発前に選んだ所は、避けた区間より先にあるものだけを通る
      const until = nearest(line, avoid.at(-1)!, track.progress)?.at ?? Infinity;
      const via = route.via?.filter(({ at = 0 }) => at > until) ?? [];
      return { through, avoid: [...(route.avoid ?? []), ...avoid].slice(-2 * MAX_SPOTS), via, free: route.free };
    });
    if (wishes[0]?.via?.length) wishes.splice(1, 0, { ...wishes[0], via: [] }); // そこへ戻ると遠回りなら、あきらめる
    for (const wish of wishes) {
      const next = await computeRoute(origin, heading, selected, wish).catch(orNull);
      if (!unchanged()) break;
      if (!next) continue;
      const turnsBack = !!next.guide && uTurns(next.guide, 0) > usual;
      const found = { route: next, extra: next.durationMs - planned, turnsBack, paid: unpaid && isPaid(next) };
      if (isFine(found) || !best || cost(found) < cost(best)) best = found;
      if (isFine(found)) break;
    }
  } catch (error) {
    console.warn('迂回の道を計算できませんでした', error);
    if (!best) {
      showToast({ message: 'つながりにくいため、別の道を計算できませんでした' });
      return;
    }
  }
  if (!unchanged()) return; // 計算している間に、道を外れたり、行き先を変えたりした
  if (!best) {
    showToast({ message: 'この先に、別の道は見つかりませんでした' });
    return;
  }

  const { route: next, extra } = best;
  const minutes = Math.round(extra / 60_000);
  const time = minutes === 0 ? '時間はほぼ同じです' : `渋滞なしなら${minutes > 0 ? '+' : '−'}${formatDuration(Math.abs(extra))}`;
  const change = () => showUndo(`別の道に変えました\n${time}`, takeDetour(selected, next), SHOW_MS);
  if (isFine(best)) change();
  else {
    const accept = () => (unchanged() ? change() : hideToast());
    const why = best.paid ? '別の道は有料です' : extra < LONG_MS ? 'Uターンがある道です' : '別の道は遠回りです';
    showToast({ message: `${why}\n${time}`, action: { label: '変える', onClick: accept } }, SHOW_MS);
  }
}
