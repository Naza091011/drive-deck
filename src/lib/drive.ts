import { distanceM, getGeo, onGeo, type Fix } from './geo';
import { nextCue, type Cue } from './osm/guidance';
import { enrich } from './osm/lights';
import { advancePace, EVEN, pausePace, secondsLeft, type Pace } from './osm/pace';
import type { Guide } from './osm/route';
import { advance, isLost, resumeTrack, startTrack, steadyHeading, type Track } from './osm/track';
import { NoRoute } from './osm/valhalla';
import { recomputeRoute, type RouteInfo } from './places';
import { createStore, storage, useStore } from './store';
import { showToast } from './toast';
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
    left = [];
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
  if (searching && fix && !goBack(selected, fix)) void reroute(selected, fix, route.avoid);
}

/* ---------- 別の道に変える ---------- */

/** 「迂回」で離れた道と、そのときいた所。新しい順。 */
let left: { route: Drive['route']; progress: number }[] = [];

/** 案内する道を変える。`progress` は、その道のどこにいるか。 */
function follow(target: Destination, route: RouteInfo, progress: number): void {
  const now = store.get();
  // まだ道に出ていないなら、新しい道でも出るまで待つ
  if (now?.track.joined) {
    reached = { route: route.at, progress, pace: pausePace(now.pace) };
    storage.write(REACHED_KEY, reached);
  }
  setRoute(target, route);
}

/** いまいる所から始まる道に変える。戻り値を呼ぶと、元の道に戻る。 */
export function takeDetour(target: Destination, next: RouteInfo): () => void {
  const { route, track } = store.get()!;
  const others = left;
  left = [{ route, progress: track.progress }, ...others];
  follow(target, next, 0);
  return () => {
    left = others;
    follow(target, route, track.progress);
  };
}

/** 迂回の道に曲がらず、前の道をそのまま進んでいたら、その案内に戻す。 */
function goBack(target: Destination, fix: Fix): boolean {
  for (const [i, { route, progress }] of left.entries()) {
    const track = advance({ path: route.path, along: route.guide.along }, resumeTrack(progress), fix);
    if (track.progress <= progress) continue;
    left = left.slice(i + 1);
    follow(target, route, track.progress);
    showToast({ message: '曲がらずに進んだので、\n前の道に戻しました' });
    return true;
  }
  return false;
}

/* ---------- 道を外れたとき ---------- */

let asking = false;
let restUntil = 0;
let failures = 0;

async function reroute(target: Destination, fix: Fix, avoid: RouteInfo['avoid']): Promise<void> {
  if (asking || Date.now() < restUntil || document.visibilityState !== 'visible') return;
  asking = true;
  try {
    const heading = steadyHeading(fix);
    const route = await recomputeRoute(fix, heading, target, { avoid }).catch((error: unknown) => {
      if (avoid && error instanceof NoRoute) return recomputeRoute(fix, heading, target); // 避けた道を通らないと着けない
      throw error;
    });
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
