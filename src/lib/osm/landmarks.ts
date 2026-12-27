import type { Feature, Point } from 'geojson';
import type { GeoJSONSource, Map as MapLibre } from 'maplibre-gl';
import type { LatLng } from '../geo';
import type { Place } from '../places';
import { KINDS } from './kinds';
import { inside, type Guide } from './route';
import { blocksIn, loadBlock, loadCatalog, placeOf, project, unproject, type Catalog, type Chain, type Shop } from './shops';

/**
 * 地図に重ねる店と施設の名前。映っている所の分だけを読んで、目立つものから順に出す。
 * 案内する道があるときは、道沿いと曲がり角の店を先に出す（曲がる所の目印になるように）。
 */
const FIRST_ZOOM = 14;
/** 開いてすぐは、地図が描き終わるのを待つ（走っていて終わらなければ、この時間まで） */
const START_MS = 2_000;
/** 地図が動いている間に、読むものを見直す間隔 */
const EVERY_MS = 400;
/** 読めなかったときに、次に読みにいくまで */
const RETRY_MS = 6_000;
/** 先回りして読む区画の数の上限 */
const MANY = 36;
/** 道や曲がり角から、これくらいまでを「そば」とみなす */
const BESIDE_M = 45;
const CORNER_M = 70;
/** 道沿いの店の印が道の線を隠さないように、線の真ん中からこれだけは離す（px）。 */
const CLEAR_PX = 21;

export interface Way {
  path: LatLng[];
  guide: Guide;
}
/** 世界全体を 0〜1 とした位置で表した、四角い範囲 */
type Box = [west: number, north: number, east: number, south: number];
interface Beside {
  /** 0 = 離れている / 1 = 道沿い / 2 = 曲がり角 */
  near: number;
  /** 道沿いなら、進む向きに見て道のどちら側か */
  side?: 'left' | 'right';
  /** 印を置く所 */
  at: LatLng;
}

/** 全角の文字を1とした、文字の幅 */
const widthOf = (text: string) => [...text].reduce((sum, c) => sum + (c < '\u2000' ? 0.55 : 1), 0);
const LINE = 9;

function cut(text: string, limit: number): string {
  if (widthOf(text) <= limit) return text;
  let end = text.length;
  while (widthOf(text.slice(0, end)) > limit - 1) end--;
  return `${text.slice(0, end)}…`;
}

/** 地図の上での書き方。支店の名前は省き、長ければ、切れ目で2行に分けるか途中までにする。 */
export function brief(name: string): string {
  const words = name.split(' ');
  if (words.length > 1 && /.[店館院校所]$/.test(words.at(-1)!) && words.slice(0, -1).join('').length > 1) words.pop();
  const text = words.join(' ');
  if (widthOf(text) <= LINE) return text;
  if (words.length === 1) return cut(text, LINE * 2 - 2);
  const pairs = words.slice(1).map((_, i) => [words.slice(0, i + 1).join(' '), words.slice(i + 1).join(' ')] as const);
  const longer = ([a, b]: readonly [string, string]) => Math.max(widthOf(a), widthOf(b));
  return pairs
    .reduce((best, pair) => (longer(pair) < longer(best) ? pair : best))
    .map((line) => cut(line, LINE))
    .join('\n');
}

/** チェーン店の名前。長ければ、前の部分だけの呼び名にする（ケンタッキーフライドチキン → ケンタッキー）。 */
const briefChain = ({ name, called }: Chain): string =>
  (widthOf(name) > LINE && called.filter((c) => name.startsWith(c)).sort((a, b) => b.length - a.length)[0]) || brief(name);

export class Landmarks {
  #map: MapLibre;
  #onState: (readable: boolean) => void;
  #book: Catalog | null = null;
  /** 読んである区画と、その中の店 */
  #blocks = new Set<number>();
  #shops: Shop[] = [];
  /** 地図に出している店。描き直すたびに、続きの番号を付ける。 */
  #shown: Shop[] = [];
  #from = 0;
  #zoom = 0;
  #way: Way | null = null;
  #timer: ReturnType<typeof setTimeout> | undefined;
  #busy = false;
  #again = false;
  #stopped = false;

  /** `onState` には、店のデータが読めているかどうかを渡す。 */
  constructor(map: MapLibre, onState: (readable: boolean) => void) {
    this.#map = map;
    this.#onState = onState;
    this.#timer = setTimeout(this.#look, START_MS);
    map.once('idle', this.#begin);
    map.on('move', this.#later);
  }

  stop(): void {
    this.#stopped = true;
    this.#map.off('idle', this.#begin);
    this.#map.off('move', this.#later);
    clearTimeout(this.#timer);
  }

  /** 案内する道に合わせて、道沿いの店を選び直す。 */
  follow(way: Way | null): void {
    this.#way = way;
    this.draw();
  }

  /** 地図の上で押された店 */
  placeAt(n: unknown): Place | null {
    const shop = this.#shown[Number(n) - this.#from];
    return shop && this.#book ? placeOf(this.#book, shop) : null;
  }

  #begin = (): void => {
    clearTimeout(this.#timer);
    void this.#look();
  };

  #later = (): void => {
    this.#timer ??= setTimeout(this.#look, EVERY_MS);
  };

  /** 映っている範囲を、上下左右に `margin` 倍ずつ広げた四角 */
  #box(margin: number): Box {
    const bounds = this.#map.getBounds();
    const [west, north] = project({ lat: bounds.getNorth(), lng: bounds.getWest() });
    const [east, south] = project({ lat: bounds.getSouth(), lng: bounds.getEast() });
    const [w, h] = [(east - west) * margin, (south - north) * margin];
    return [west - w, north - h, east + w, south + h];
  }

  /** 映っている所の区画が足りなければ読む。 */
  #look = async (): Promise<void> => {
    this.#timer = undefined;
    if (this.#busy) {
      this.#again = true;
      return;
    }
    const zoom = Math.floor(this.#map.getZoom());
    if (zoom < FIRST_ZOOM) return;
    this.#busy = true;
    this.#again = false;
    let failed = false;
    try {
      this.#book ??= await loadCatalog();
      const need = blocksIn(this.#book, ...this.#box(0.05));
      if (need.some((n) => !this.#blocks.has(n))) {
        // 少し先まで読んでおく
        const ahead = blocksIn(this.#book, ...this.#box(0.5));
        const wanted = ahead.length > MANY ? need : ahead;
        const read = await Promise.all(wanted.map((n) => loadBlock(n).catch(() => null)));
        if (this.#stopped) return;
        failed = read.includes(null);
        this.#blocks = new Set(wanted.filter((_, i) => read[i]));
        this.#shops = read.flatMap((shops) => shops ?? []);
        this.#onState(this.#blocks.size > 0);
        this.draw();
      } else if (zoom !== this.#zoom) this.draw();
    } catch (error) {
      console.warn('店のデータを読めません', error);
      failed = true;
      if (!this.#stopped) this.#onState(false);
    } finally {
      this.#busy = false;
      if (!this.#stopped && (failed || this.#again)) this.#timer ??= setTimeout(this.#look, failed ? RETRY_MS : EVERY_MS);
    }
  };

  /** 読んであるものから、いまのズームと道に合わせて選んで描く。 */
  draw(): void {
    const book = this.#book;
    const source = this.#map.getSource('shops') as GeoJSONSource | undefined;
    if (!book || !source) return;
    this.#zoom = Math.floor(this.#map.getZoom());
    const level = this.#zoom - FIRST_ZOOM;
    const beside = this.#way && besideOf(this.#way, this.#box(0.6), this.#zoom);
    this.#from += this.#shown.length;
    this.#shown = [];
    const features: Feature<Point>[] = [];
    for (const shop of this.#shops) {
      if (shop.level > level + (beside ? 2 : 0)) continue;
      const { near, side, at }: Beside = beside?.(shop) ?? { near: 0, at: shop };
      if (shop.level > level + near) continue;
      const { rank, fame, kind, chain, name } = shop;
      const text = chain < 0 ? brief(name) : briefChain(book.chains[chain]!);
      features.push({
        type: 'Feature',
        properties: {
          n: this.#from + this.#shown.length,
          name: text,
          mark: KINDS[kind]!.mark,
          strong: rank - near < 3,
          order: rank * 10 - fame * 4 + text.length / 4 - near * 40,
          ...(side && { side }),
        },
        geometry: { type: 'Point', coordinates: [at.lng, at.lat] },
      });
      this.#shown.push(shop);
    }
    source.setData({ type: 'FeatureCollection', features });
  }
}

/** 店が案内する道のそばにあるかを調べる。高速道路からは寄れないので、数えない。 */
function besideOf({ path, guide }: Way, [west, north, east, south]: Box, zoom: number): (shop: Shop) => Beside {
  const meter = 1 / (40_075_017 * Math.cos((path[0]!.lat * Math.PI) / 180));
  const clear = CLEAR_PX / (512 * 2 ** (zoom + 0.5)); // 次にズームが変わるまでの、真ん中のズームで測る
  const points = path.map(project);
  const parts = points.slice(1).flatMap(([bx, by], i) => {
    const [ax, ay] = points[i]!;
    const seen = Math.max(ax, bx) > west && Math.min(ax, bx) < east && Math.max(ay, by) > north && Math.min(ay, by) < south;
    return seen && !inside(guide.highways, (guide.along[i]! + guide.along[i + 1]!) / 2) ? [[ax, ay, bx - ax, by - ay] as const] : [];
  });
  const corners = guide.steps.filter((step) => !inside(guide.highways, step.at)).map((step) => project(step.where));
  return (shop) => {
    const [x, y] = project(shop);
    let closest = BESIDE_M * meter;
    let side: Beside['side'];
    let at: LatLng = shop;
    for (const [ax, ay, dx, dy] of parts) {
      const length = Math.hypot(dx, dy);
      if (!length) continue;
      const t = Math.min(1, Math.max(0, ((x - ax) * dx + (y - ay) * dy) / length ** 2));
      const [px, py] = [ax + dx * t, ay + dy * t];
      const away = Math.hypot(x - px, y - py);
      if (away >= closest) continue;
      closest = away;
      const right = dx * (y - ay) - dy * (x - ax) > 0; // y は南へ行くほど大きい
      side = right ? 'right' : 'left';
      const out = (right ? clear : -clear) / length;
      at = away < clear ? unproject([px - dy * out, py + dx * out]) : shop;
    }
    const corner = corners.some(([cx, cy]) => Math.hypot(x - cx, y - cy) < CORNER_M * meter);
    return { near: corner ? 2 : side ? 1 : 0, side, at };
  };
}
