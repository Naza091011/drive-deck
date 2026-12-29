import { distanceM, getGeo, onGeo, type Fix } from './geo';
import { nextCue, type Cue } from './osm/guidance';
import { enrich } from './osm/lights';
import { advancePace, EVEN, pausePace, secondsLeft, type Pace } from './osm/pace';
import type { Guide } from './osm/route';
import { advance, isLost, resumeTrack, startTrack, steadyHeading, type Track } from './osm/track';
import { recomputeRoute, type RouteInfo } from './places';
import { createStore, storage, useStore } from './store';
import { getTrip, isSame, onTrip, setRoute, type Destination } from './trip';

/** 走行中の案内の状態。位置が届くたびに新しくなる。 */
export interface Drive {
  route: RouteInfo & { guide: Guide };
  track: Track;
  /** 計算と比べた、実際の進み具合 */
  pace: Pace;
  /** 次の案内。目的地に着いたか、道を外れている間は null。 */
  cue: Cue | null;
  /** 道を外れたので、新しい道を探している */
  searching: boolean;
  arrived: boolean;
}

const store = createStore<Drive | null>(null);
export const getDrive = store.get;
export const useDrive = () => useStore(store);
export const onDrive = store.subscribe;

/** いまの位置から目的地まで */
export function remaining({ route: { guide }, track, pace }: Drive): { distanceM: number; durationMs: number } {
  const total = guide.along.at(-1) ?? 0;
  return { distanceM: Math.max(0, total - track.progress), durationMs: secondsLeft(guide, track.progress, pace) * 1000 };
}

const ARRIVED_M = 35;
let usedFix: Fix | null = null;

/** どの道をどこまで進んだか。iOS がこのアプリを終了させても、信号待ちの間に続きを出せるように残す。 */
interface Reached {
  /** 道を計算した時刻（RouteInfo.at）で見分ける */
  route: number;
  progress: number;
  pace?: Pace;
}
const REACHED_KEY = 'drive-deck.reached';
let reached = storage.read<Reached>(REACHED_KEY);

function remember(route: number, progress: number, pace: Pace): void {
  if (reached?.route === route && Math.abs(progress - reached.progress) < 30) return;
  reached = { route, progress, pace };
  storage.write(REACHED_KEY, reached);
}

/** 位置か行き先が変わったときに呼ばれ、案内を進める。 */
function update(): void {
  const { selected, drivingSince } = getTrip();
  const route = selected?.route;
  if (route?.guide) void addLights(selected!, route);
  if (!selected || !drivingSince || !route?.guide) {
    store.set(null);
    return;
  }
  const guide = route.guide;
  const before = store.get();
  const sameLine = before?.route.path === route.path;
  const resumed = !sameLine && reached?.route === route.at ? reached : null;
  // 引き直した道では、もう道の上にいるものとして見張る
  let track = sameLine ? before.track : resumed ? resumeTrack(resumed.progress) : startTrack(before !== null && before.searching);
  let pace = sameLine ? before.pace : pausePace(before?.pace ?? resumed?.pace ?? EVEN);

  const { fix } = getGeo();
  const total = guide.along.at(-1) ?? 0;
  if (fix && (fix !== usedFix || !sameLine) && !(sameLine && before.arrived)) {
    track = advance({ path: route.path, along: guide.along }, track, fix);
    usedFix = fix;
    if (track.joined && track.strayed === 0) pace = advancePace(pace, guide, track.progress, fix.at);
    if (track.joined) remember(route.at, track.progress, pace);
  }
  const near = !!fix && fix.accuracy < 60 && distanceM(fix, selected) < 40;
  const arrived = (sameLine && before.arrived) || (track.joined && (total - track.progress < ARRIVED_M || near));
  const searching = !arrived && isLost(track);
  store.set({ route: { ...route, guide }, track, pace, arrived, searching, cue: arrived || searching ? null : nextCue(guide, track.progress) });
  if (searching && fix) void reroute(selected, fix);
}

/* ---------- 道を外れたとき ---------- */

let asking = false;
let restUntil = 0;
let failures = 0;

async function reroute(target: Destination, fix: Fix): Promise<void> {
  if (asking || Date.now() < restUntil || document.visibilityState !== 'visible') return;
  asking = true;
  try {
    const route = await recomputeRoute(fix, steadyHeading(fix), target);
    failures = 0;
    // 待っている間に元の道へ戻っていたら、そのまま続ける
    if (store.get()?.searching && isSame(getTrip().selected, target)) setRoute(target, route);
  } catch (error) {
    failures += 1;
    console.warn('ルートを引き直せませんでした', error);
  } finally {
    asking = false;
    // 無料の公共サービスなので、つながらないときは間隔を空けていく
    restUntil = Date.now() + Math.min(60_000, 4_000 * 2 ** failures);
  }
}

/* ---------- 信号と IC の名前を足す ---------- */

const RETRY_MS = 30_000;
const tried = new WeakMap<RouteInfo['path'], number>();

async function addLights(target: Destination, route: RouteInfo): Promise<void> {
  if (!route.guide || route.guide.lights) return;
  if (Date.now() - (tried.get(route.path) ?? -Infinity) < RETRY_MS) return;
  tried.set(route.path, Date.now());
  const guide = await enrich(route.path, route.guide);
  // 読んでいる間に別の道へ変わっていたら捨てる
  const { selected } = getTrip();
  if (isSame(selected, target) && selected?.route?.path === route.path) setRoute(target, { ...route, guide });
}

/** アプリの起動時に1度呼ぶ。戻り値で停止。 */
export function startDrive(): () => void {
  const stops = [onGeo(update), onTrip(update)];
  const retry = () => {
    restUntil = 0;
    failures = 0;
    update();
  };
  window.addEventListener('online', retry);
  document.addEventListener('visibilitychange', update);
  update();
  return () => {
    stops.forEach((stop) => stop());
    window.removeEventListener('online', retry);
    document.removeEventListener('visibilitychange', update);
  };
}
