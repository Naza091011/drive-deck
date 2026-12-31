import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { LatLng } from '../src/lib/geo';
import type { RouteInfo, Via } from '../src/lib/places';
import { compareRoads, follows, hasToll, isCustom, isPaid, isSameRoad, keepTwo, marksOf, sharedShare, timeSpots, tollM, withCustom } from '../src/lib/osm/choices';
import { callRoad } from '../src/lib/osm/roads';
import { readRoute, type ApiRoute } from '../src/lib/osm/route';
import { nearest } from '../src/lib/osm/track';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
const { routeRequest } = await import('../src/lib/osm/valhalla');

const load = (name: string): RouteInfo[] =>
  ([JSON.parse(readFileSync(`test/fixtures/${name}.json`, 'utf8'))] as (ApiRoute | ApiRoute[])[]).flat().map((answer) => {
    const read = readRoute(answer);
    return { ...read, durationMs: answer.duration * 1000, distanceM: answer.distance, origin: read.path[0]!, at: 0 };
  });

const nagoya = load('nagoya-hoshigaoka-roads');
const [taiko, highway, sakura] = nagoya as [RouteInfo, RouteInfo, RouteInfo];
const [dekimachi] = load('nagoya-hoshigaoka-via') as [RouteInfo];
const tokyo = load('shinjuku-haneda-roads');
const [bayside] = load('shinjuku-haneda-free') as [RouteInfo];

const TOKYO: LatLng = { lat: 35.68, lng: 139.76 };
const NAGOYA: LatLng = { lat: 35.17, lng: 136.9 };

describe('道の呼び名', () => {
  it('名前と番号を並べる', () => {
    expect(callRoad('太閤通', '68', NAGOYA)).toBe('太閤通(68号)');
    expect(callRoad('国道246号', '246', TOKYO)).toBe('国道246号'); // もう番号が入っている
    expect(callRoad('内堀通り', undefined, TOKYO)).toBe('内堀通り');
    expect(callRoad(undefined, '296', TOKYO)).toBe('296号');
    expect(callRoad(undefined, undefined, TOKYO)).toBe('');
  });

  it('番号しかない高速は、よく知られた名前にする', () => {
    expect(callRoad(undefined, 'C2', TOKYO)).toBe('首都高速中央環状線');
    expect(callRoad(undefined, 'C2', NAGOYA)).toBe('名古屋第二環状自動車道');
    expect(callRoad(undefined, 'AH1; E1', TOKYO)).toBe('東名高速道路'); // AH1 はアジアハイウェイの番号
    expect(callRoad(undefined, 'E1', { lat: 35.3, lng: 136.7 })).toBe('名神高速道路');
    expect(callRoad(undefined, 'E99', TOKYO)).toBe('高速E99');
  });
});

describe('道を見比べる', () => {
  it('有料の区間とフェリーがわかる', () => {
    expect(nagoya.map(hasToll)).toEqual([false, true, false]);
    expect(tollM(highway)).toBeGreaterThan(9_000);
    expect(tokyo.map(isPaid)).toEqual([true, true, true]);
    expect(isPaid(bayside)).toBe(false);
    expect(isPaid({ ...taiko, ferry: true })).toBe(true);
  });

  it('その道だけが通る所の名前で呼ぶ', () => {
    expect(compareRoads(nagoya).map(({ title }) => title)).toEqual(['太閤通(68号)', '名古屋高速都心環状線', '桜通(68号)']);
    const titles = compareRoads(tokyo).map(({ title }) => title);
    expect(new Set(titles).size).toBe(3);
    expect(titles.slice(0, 2)).toEqual(['首都高速中央環状線', '首都高速都心環状線']);
    expect(compareRoads([bayside])[0]!.title).toBe('東京湾岸道路(357号)');
    expect(compareRoads([])).toEqual([]);
  });

  it('時間の札を出す区間は、ほかの道と重ならない', () => {
    compareRoads(nagoya).forEach(({ part: [from, to] }, i) => {
      const { path, guide } = nagoya[i]!;
      const middle = path[guide!.along.findIndex((m) => m >= (from + to) / 2)]!;
      nagoya.forEach((other, j) => {
        if (j !== i) expect(nearest({ path: other.path, along: other.guide!.along }, middle)!.away, `${i} と ${j}`).toBeGreaterThan(20);
      });
    });
  });

  it('同じ道かどうかを見分ける', () => {
    expect(isSameRoad(taiko, taiko)).toBe(true);
    expect(isSameRoad(taiko, sakura)).toBe(false);
    expect(sharedShare(taiko, taiko)).toBe(1);
    expect(sharedShare(taiko, highway)).toBeLessThan(0.5);
  });
});

describe('時間の札の置き場所', () => {
  /** 画面で、札2つぶん離れているか。1以上なら重ならない。 */
  const gapAt = (zoom: number) => (a: LatLng, b: LatLng) => {
    const scale = (512 * 2 ** zoom) / 360;
    return Math.max((Math.abs(a.lng - b.lng) * scale) / 78, (Math.abs(a.lat - b.lat) * scale) / Math.cos((a.lat * Math.PI) / 180) / 36);
  };

  it('札どうしも、現在地や行き先とも重ならない', () => {
    for (const [roads, zoom] of [[nagoya, 11.4], [tokyo, 10.6]] as const) {
      const gap = gapAt(zoom);
      const ends = [roads[0]!.path[0]!, roads[0]!.path.at(-1)!];
      const spots = timeSpots(roads, gap, ends);
      const all = [...spots, ...ends];
      expect(spots).toHaveLength(3);
      spots.forEach((spot, i) =>
        all.forEach((other, j) => {
          if (i !== j) expect(gap(spot, other), `${i} と ${j}`).toBeGreaterThanOrEqual(1);
        }),
      );
      spots.forEach((spot, i) => expect(nearest({ path: roads[i]!.path, along: roads[i]!.guide!.along }, spot)!.away).toBeLessThan(1));
    }
  });

  it('広く空いていれば、区間のまん中に置く', () => {
    const [spot] = timeSpots([taiko], () => 9, []);
    expect(nearest({ path: taiko.path, along: taiko.guide!.along }, spot!)!.at).toBeCloseTo(taiko.guide!.along.at(-1)! / 2, -1);
  });
});

describe('選んだ道の目印', () => {
  it('その道だけが、目印をすべて通る', () => {
    for (const roads of [nagoya, tokyo]) {
      roads.forEach((road, i) => {
        const marks = marksOf(road, roads);
        expect(marks.length).toBeGreaterThan(0);
        expect(marks.length).toBeLessThanOrEqual(3);
        expect(marks.map(({ at }) => at)).toEqual(marks.map(({ at }) => at).sort((a, b) => a! - b!));
        expect(roads.map((other) => follows(other, marks))).toEqual(roads.map((_, j) => i === j));
      });
    }
  });
});

describe('地図で押した所を通る道と並べる', () => {
  const stop: Via = { lat: 35.18192, lng: 136.93711, name: '出来町通(215号)', radius: 200, road: 'secondary' };
  const custom: RouteInfo = { ...dekimachi, via: [{ ...stop, at: 6_000 }] };

  it('先頭に置き、ほかは2本まで。選んでいた道を残す', () => {
    expect(isCustom(custom)).toBe(true);
    expect(isCustom({ ...sakura, via: marksOf(sakura, nagoya) })).toBe(false);
    expect(withCustom(custom, nagoya)).toEqual([custom, taiko, highway]);
    expect(withCustom(custom, nagoya, sakura)).toEqual([custom, taiko, sakura]);
    expect(keepTwo(nagoya, highway)).toEqual([taiko, highway]);
  });

  it('前に頼んだ道や、同じ道は並べない', () => {
    const again: RouteInfo = { ...taiko, path: [...taiko.path], via: [{ ...taiko.path[40]!, name: '太閤通' }] };
    expect(withCustom(again, [custom, taiko, highway])).toEqual([again, highway]);
  });
});

describe('道の計算の頼み方', () => {
  const from = { lat: 35.1709, lng: 136.8815 };
  const to = { lat: 35.1634, lng: 136.9858 };
  const costing = (tolls: boolean, strict?: boolean) => routeRequest(from, to, null, tolls, { strict }).costing_options.auto;

  it('有料道路を使わないときも、無料の高速やバイパスは避けない', () => {
    expect(costing(false)).toMatchObject({ use_tolls: 0, use_ferry: 0 });
    expect(costing(false)).not.toHaveProperty('use_highways');
    expect(costing(true)).not.toHaveProperty('use_tolls');
    expect(costing(true).use_ferry).toBeGreaterThan(0);
    expect(costing(false)).not.toHaveProperty('exclude_tolls'); // 橋を渡らないと行けない所もある
    expect(costing(false, true)).toMatchObject({ exclude_tolls: true, exclude_ferries: true });
  });

  it('通る所を、出発点と行き先の間に入れる', () => {
    const via: Via[] = [
      { lat: 35.175, lng: 136.92, bearing: 92.4, at: 3_000 },
      { lat: 35.18192, lng: 136.93711, name: '出来町通(215号)', radius: 120.4, road: 'secondary' },
      { lat: 35.18, lng: 136.95, name: '細い道', radius: 40, road: 'minor' },
    ];
    const { locations } = routeRequest(from, to, 80, true, { via });
    expect(locations).toEqual([
      { lat: 35.1709, lon: 136.8815, heading: 80, heading_tolerance: 60 },
      { lat: 35.175, lon: 136.92, type: 'through', heading: 92, heading_tolerance: 60 },
      {
        lat: 35.18192,
        lon: 136.93711,
        type: 'through',
        radius: 120,
        rank_candidates: false,
        search_filter: { min_road_class: 'secondary', max_road_class: 'secondary' },
      },
      {
        lat: 35.18,
        lon: 136.95,
        type: 'through',
        radius: 40,
        rank_candidates: false,
        search_filter: { min_road_class: 'service_other', max_road_class: 'unclassified' },
      },
      { lat: 35.1634, lon: 136.9858 },
    ]);
  });
});
