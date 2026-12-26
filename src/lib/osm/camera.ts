import type { Map as MapLibre, Marker } from 'maplibre-gl';
import type { Drive } from '../drive';
import type { Fix, LatLng } from '../geo';
import { inside } from './route';
import { nearest, pointAt, type Line } from './track';

/**
 * 車の印と、それを追うカメラ。位置は1秒に1回ほどしか届かないので、間は道に沿って滑らかに動かす。
 * 案内中は進む向きを上にして少し傾け、車を画面の下のほうに置いて、先の道を広く見せる。
 */
const FRAME_MS = 32; // 1秒に約30回。これより多くしても見た目は変わらず、熱くなる。
const PITCH = 48;
/** 案内中に、上の何割を空けて車を下に寄せるか */
const LOW = 0.42;

/** 向きの差を -180〜180 度で返す。 */
const turnBy = (from: number, to: number): number => ((to - from + 540) % 360) - 180;
/** 差を時間に応じて縮める割合 */
const ease = (dt: number, speed: number): number => 1 - Math.exp(-dt * speed);

/** 画面の1点が何 m にあたるかから、ズームを求める。 */
const zoomAt = (metersPerPixel: number, lat: number): number =>
  Math.log2((78_271.5 * Math.cos((lat * Math.PI) / 180)) / metersPerPixel);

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
    this.#fix = fix;
    this.#drive = drive;
    if (!sameLine || !drive) {
      this.#line = drive && { path: drive.route.path, along: drive.route.guide.along };
      this.#at = null;
    }
    if (!drive) this.#camera = null;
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

  /** カメラの滑らかな動きをやめて、次は車の場所へまっすぐ合わせる。 */
  snap(): void {
    this.#camera = null;
    this.start();
  }

  #tick = (now: number): void => {
    this.#frame = requestAnimationFrame(this.#tick);
    if (now - this.#last < FRAME_MS - 4) return;
    const dt = Math.min(0.2, (now - this.#last) / 1000);
    this.#last = now;
    const settledCar = this.#moveCar(now, dt);
    const settledCamera = this.#drive && this.following && !this.touched ? this.#moveCamera(dt) : true;
    if (settledCar && settledCamera) this.stop();
  };

  /** 車の印を動かし、もう動かす必要がなければ true を返す。 */
  #moveCar(now: number, dt: number): boolean {
    const [drive, fix, line] = [this.#drive, this.#fix, this.#line];
    if (!fix) return true;
    let settled: boolean;
    if (drive && line && drive.track.joined && !drive.searching) {
      const waited = Math.min(1.5, (now - this.#receivedAt) / 1000);
      const total = line.along.at(-1) ?? 0;
      const goal = Math.min(total, drive.track.progress + (drive.arrived ? 0 : fix.speed * waited));
      const gap = goal - (this.#at ?? goal);
      // 予測が行き過ぎても後ろには戻さず、次の位置が追いつくのを待つ
      this.#at = this.#at === null || Math.abs(gap) > 120 ? goal : this.#at + Math.max(0, gap) * ease(dt, 3);
      this.#point = pointAt(line, this.#at);
      const ahead = pointAt(line, Math.min(total, this.#at + 12)).bearing;
      if (this.#placed) this.#heading += turnBy(this.#heading, ahead) * ease(dt, 6);
      else this.#heading = ahead; // 案内を始めた瞬間に、地図がぐるっと回らないようにする
      this.#placed = true;
      settled = fix.speed < 0.5 && gap < 0.3 && Math.abs(turnBy(this.#heading, ahead)) < 0.5;
    } else {
      this.#at = null;
      const from = this.#point ?? fix;
      const far = Math.abs(from.lat - fix.lat) + Math.abs(from.lng - fix.lng) > 0.005;
      const share = far ? 1 : ease(dt, 4);
      this.#point = { lat: from.lat + (fix.lat - from.lat) * share, lng: from.lng + (fix.lng - from.lng) * share };
      if (fix.heading !== null) this.#heading += turnBy(this.#heading, fix.heading) * ease(dt, 6);
      settled = Math.abs(this.#point.lat - fix.lat) + Math.abs(this.#point.lng - fix.lng) < 1e-6;
    }
    this.#marker.setLngLat([this.#point.lng, this.#point.lat]).setRotation(this.#heading);
    return settled;
  }

  /** 目指す見せ方 */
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
    const point = this.#point;
    if (!point) return true;
    const goal = this.#goal(this.#drive!, point);
    const camera = (this.#camera ??= { ...goal });
    camera.bearing += turnBy(camera.bearing, goal.bearing) * ease(dt, 2.5);
    for (const key of ['zoom', 'pitch', 'low', 'north', 'east'] as const) camera[key] += (goal[key] - camera[key]) * ease(dt, 1.2);
    this.#map.jumpTo({
      center: [point.lng + camera.east, point.lat + camera.north],
      bearing: camera.bearing,
      zoom: camera.zoom,
      pitch: camera.pitch,
      padding: { top: this.#map.getContainer().clientHeight * camera.low, bottom: 0, left: 0, right: 0 },
    });
    const moved = Math.abs(goal.north - camera.north) + Math.abs(goal.east - camera.east);
    return (
      Math.abs(goal.zoom - camera.zoom) < 0.01 &&
      Math.abs(goal.pitch - camera.pitch) < 0.5 &&
      moved < 1e-5 &&
      Math.abs(turnBy(camera.bearing, goal.bearing)) < 0.5
    );
  }
}
