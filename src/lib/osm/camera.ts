import type { Map as MapLibre, Marker } from 'maplibre-gl';
import type { Drive } from '../drive';
import type { Fix, LatLng } from '../geo';
import { inside } from './route';
import { nearest, pointAt, type Line } from './track';

/**
 * 車の印と、それを追うカメラ。位置は1秒に1回ほどしか届かないので、間は滑らかに動かす。
 * 動き出したら進む向きを上にし、車を画面の下のほうに置いて、先の道を広く見せる。案内中はさらに傾ける。
 * 止まっても、最後の向きのままにする（信号待ちのたびに回らないように）。
 */
const FRAME_MS = 32; // 1秒に約30回。これより多くしても見た目は変わらず、熱くなる。
const PITCH = 48;
/** 上の何割を空けて車を下に寄せるか。案内中と、行き先なしで走っているとき。 */
const LOW = 0.42;
const LOW_FREE = 0.3;
/** 案内していないときのズーム */
export const ZOOM = 15.3;
/** 地図を回す速さの上限（度/秒）。動き出したときや U ターンで、目が回らないようにする。 */
const MAX_SPIN = 120;
const M_PER_DEG = 111_195;

/** 向きの差を -180〜180 度で返す。何周回った後の向きでもよい。 */
export const turnBy = (from: number, to: number): number => ((((to - from) % 360) + 540) % 360) - 180;
/** 差を時間に応じて縮める割合 */
const ease = (dt: number, speed: number): number => 1 - Math.exp(-dt * speed);

/** 画面の1点が何 m にあたるかから、ズームを求める。 */
const zoomAt = (metersPerPixel: number, lat: number): number =>
  Math.log2((78_271.5 * Math.cos((lat * Math.PI) / 180)) / metersPerPixel);

/** 位置が届いてから `seconds` 秒たった今、いるはずの場所 */
function moved({ lat, lng, heading, speed }: Fix, seconds: number): LatLng {
  if (heading === null) return { lat, lng };
  const [angle, away] = [(heading * Math.PI) / 180, (speed * seconds) / M_PER_DEG];
  return { lat: lat + Math.cos(angle) * away, lng: lng + (Math.sin(angle) * away) / Math.cos((lat * Math.PI) / 180) };
}

/** 次に曲がる所が見えて、近づくほど大きくなるズーム */
export function zoomFor(drive: Drive, speed: number, height: number, lat: number): number {
  const progress = drive.track.progress;
  const highway = inside(drive.route.guide.highways, progress);
  const cruising = Math.max(highway ? 14.6 : 15.6, 17 - (speed * 3.6) / 55);
  const distance = drive.cue?.distance ?? Infinity;
  if (distance > 900) return cruising;
  // 車から上に見えている長さに、曲がる所までが収まるズーム（傾けた分だけ遠くまで見える）
  const metersPerPixel = Math.max(distance, 60) / (height * 0.5);
  return Math.min(17.4, Math.max(cruising, zoomAt(metersPerPixel, lat) + 0.7));
}

/** カメラの見せ方 */
interface View {
  bearing: number;
  zoom: number;
  pitch: number;
  /** 車を画面の下に寄せる割合 */
  low: number;
  /** 車から画面の中心までのずれ（度） */
  north: number;
  east: number;
}

export class CarView {
  /** 車を追うか。false の間は、印だけが動く。 */
  following = true;
  /** 指で触っている間は、カメラを動かさない */
  touched = false;

  #map: MapLibre;
  #marker: Marker;
  #element: HTMLElement;
  #frame = 0;
  #last = 0;
  #receivedAt = 0;
  #drive: Drive | null = null;
  #line: Line | null = null;
  #fix: Fix | null = null;
  #at: number | null = null;
  #point: LatLng | null = null;
  #heading = 0;
  /** 進む向きがわかったか。一度も動いていない間は、北を上にする。 */
  #known = false;
  /** 案内の道に乗ったか */
  #placed = false;
  #camera: View | null = null;

  constructor(map: MapLibre, marker: Marker) {
    this.#map = map;
    this.#marker = marker;
    this.#element = marker.getElement();
  }

  /** 位置や案内が変わるたびに呼ぶ。 */
  update(fix: Fix | null, drive: Drive | null): void {
    if (fix !== this.#fix) this.#receivedAt = performance.now();
    const sameLine = drive?.route.path === this.#drive?.route.path;
    if (!drive !== !this.#drive) {
      this.#camera = null;
      this.#placed = false;
    }
    this.#fix = fix;
    this.#drive = drive;
    if (!sameLine || !drive) {
      this.#line = drive && { path: drive.route.path, along: drive.route.guide.along };
      this.#at = null;
    }
    this.#element.classList.toggle('me--driving', drive !== null);
    this.#element.classList.toggle('me--moving', drive !== null || (fix?.heading ?? null) !== null);
    if (fix) this.start();
  }

  start(): void {
    if (this.#frame) return;
    this.#last = performance.now() - FRAME_MS;
    this.#frame = requestAnimationFrame(this.#tick);
  }

  stop(): void {
    cancelAnimationFrame(this.#frame);
    this.#frame = 0;
  }

  /** 案内中: カメラの滑らかな動きをやめて、次は車の場所へまっすぐ合わせる。 */
  snap(): void {
    this.#camera = null;
    this.start();
  }

  /** 案内していないとき: いま映している所から、車の場所へ滑らかに戻る。 */
  glide(): void {
    const point = this.#point ?? this.#fix;
    if (!point) return;
    const { bearing, zoom, pitch, low } = this.#cruise();
    this.#map.easeTo({ center: [point.lng, point.lat], bearing, zoom, pitch, padding: this.#padding(low), duration: 600 });
    this.start();
  }

  #tick = (now: number): void => {
    this.#frame = requestAnimationFrame(this.#tick);
    if (now - this.#last < FRAME_MS - 4) return;
    const dt = Math.min(0.2, (now - this.#last) / 1000);
    this.#last = now;
    const settledCar = this.#moveCar(now, dt);
    let settledCamera = true;
    if (this.following && !this.touched) settledCamera = this.#moveCamera(dt);
    else if (!this.#drive) this.#camera = null; // 指で動かした所から続ける
    if (settledCar && settledCamera) this.stop();
  };

  /** 車の印を動かし、もう動かす必要がなければ true を返す。 */
  #moveCar(now: number, dt: number): boolean {
    const [drive, fix, line] = [this.#drive, this.#fix, this.#line];
    if (!fix) return true;
    const waited = Math.min(1.5, (now - this.#receivedAt) / 1000);
    let settled: boolean;
    if (drive && line && drive.track.joined && !drive.searching) {
      const total = line.along.at(-1) ?? 0;
      const goal = Math.min(total, drive.track.progress + (drive.arrived ? 0 : fix.speed * waited));
      const gap = goal - (this.#at ?? goal);
      // 予測が行き過ぎても後ろには戻さず、次の位置が追いつくのを待つ
      this.#at = this.#at === null || Math.abs(gap) > 120 ? goal : this.#at + Math.max(0, gap) * ease(dt, 3);
      this.#point = pointAt(line, this.#at);
      const ahead = pointAt(line, Math.min(total, this.#at + 12)).bearing;
      if (this.#placed) this.#heading += turnBy(this.#heading, ahead) * ease(dt, 6);
      else this.#heading = ahead; // 案内を始めた瞬間に、地図がぐるっと回らないようにする
      this.#placed = this.#known = true;
      settled = fix.speed < 0.5 && gap < 0.3 && Math.abs(turnBy(this.#heading, ahead)) < 0.5;
    } else {
      this.#at = null;
      const goal = moved(fix, waited);
      const from = this.#point ?? goal;
      const far = Math.abs(from.lat - goal.lat) + Math.abs(from.lng - goal.lng) > 0.005;
      const share = far ? 1 : ease(dt, 4);
      this.#point = { lat: from.lat + (goal.lat - from.lat) * share, lng: from.lng + (goal.lng - from.lng) * share };
      const turn = fix.heading === null ? 0 : turnBy(this.#heading, fix.heading);
      this.#heading += this.#known ? turn * ease(dt, 6) : turn;
      this.#known ||= fix.heading !== null;
      settled =
        (fix.speed < 0.5 || waited === 1.5) &&
        Math.abs(this.#point.lat - goal.lat) + Math.abs(this.#point.lng - goal.lng) < 1e-6 &&
        Math.abs(turn) < 0.5;
    }
    this.#marker.setLngLat([this.#point.lng, this.#point.lat]).setRotation(this.#heading);
    return settled;
  }

  /** 上を空けて、車を下に寄せる */
  #padding(low: number) {
    return { top: this.#map.getContainer().clientHeight * low, bottom: 0, left: 0, right: 0 };
  }

  /** 案内していないときの見せ方 */
  #cruise(): View {
    return { bearing: this.#known ? this.#heading : 0, zoom: ZOOM, pitch: 0, low: this.#known ? LOW_FREE : 0, north: 0, east: 0 };
  }

  /** いま映している見せ方 */
  #shown(point: LatLng): View {
    const map = this.#map;
    const { lng, lat } = map.getCenter();
    const low = (map.getPadding().top ?? 0) / map.getContainer().clientHeight;
    return { bearing: map.getBearing(), zoom: map.getZoom(), pitch: map.getPitch(), low, north: lat - point.lat, east: lng - point.lng };
  }

  /** 案内中の見せ方 */
  #goal(drive: Drive, point: LatLng): View {
    const { clientWidth: width, clientHeight: height } = this.#map.getContainer();
    const way = drive.track.joined || !this.#line ? null : nearest(this.#line, point, 0, 1_000);
    if (way && this.#line) {
      // まだ道に出ていない間は、車といちばん近い赤い線が両方見えるように、真上から映す
      const to = pointAt(this.#line, way.at);
      const zoom = zoomAt((Math.max(way.away, 60) * 2.2) / (Math.min(width, height) * 0.8), point.lat);
      return {
        bearing: this.#heading,
        zoom: Math.min(17.4, Math.max(11, zoom)),
        pitch: 0,
        low: 0,
        north: (to.lat - point.lat) / 2,
        east: (to.lng - point.lng) / 2,
      };
    }
    return { bearing: this.#heading, zoom: zoomFor(drive, this.#fix?.speed ?? 0, height, point.lat), pitch: PITCH, low: LOW, north: 0, east: 0 };
  }

  /** カメラを動かし、もう動かす必要がなければ true を返す。 */
  #moveCamera(dt: number): boolean {
    const [drive, point] = [this.#drive, this.#point];
    if (!point) return true;
    if (!drive && this.#map.isMoving()) {
      this.#camera = null; // 車の場所へ戻る動き（glide）が終わったら、そこから続ける
      return false;
    }
    const goal = drive ? this.#goal(drive, point) : this.#cruise();
    const camera = (this.#camera ??= drive ? { ...goal } : this.#shown(point));
    // ゆっくりの間は GPS の向きが揺れるので、地図もゆっくり回す
    const pace = drive ? 1 : Math.min(1, Math.max(0.4, (this.#fix?.speed ?? 0) / 4));
    const turn = turnBy(camera.bearing, goal.bearing) * ease(dt, 2.5 * pace);
    camera.bearing += Math.sign(turn) * Math.min(Math.abs(turn), MAX_SPIN * dt);
    for (const key of ['zoom', 'pitch', 'low', 'north', 'east'] as const) camera[key] += (goal[key] - camera[key]) * ease(dt, 1.2);
    this.#map.jumpTo({
      center: [point.lng + camera.east, point.lat + camera.north],
      bearing: camera.bearing,
      zoom: camera.zoom,
      pitch: camera.pitch,
      padding: this.#padding(camera.low),
    });
    return (
      Math.abs(goal.zoom - camera.zoom) < 0.01 &&
      Math.abs(goal.pitch - camera.pitch) < 0.5 &&
      Math.abs(goal.low - camera.low) < 0.002 &&
      Math.abs(goal.north - camera.north) + Math.abs(goal.east - camera.east) < 1e-5 &&
      Math.abs(turnBy(camera.bearing, goal.bearing)) < 0.5
    );
  }
}
