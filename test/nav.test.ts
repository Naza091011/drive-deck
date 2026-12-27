import { existsSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import type { Fix } from '../src/lib/geo';
import { nextCue, numberedLights, plain, roundDistance } from '../src/lib/osm/guidance';
import { enrich, groupLights, readCell } from '../src/lib/osm/lights';
import { readRoute, secondsAt, type ApiRoute, type Guide } from '../src/lib/osm/route';
import { advance, isLost, pointAt, resumeTrack, slice, startTrack, type Line, type Track } from '../src/lib/osm/track';
import type { LatLng } from '../src/lib/geo';
import { sunAltitude } from '../src/lib/theme';

/** 実際に受け取ったルート（使う項目だけ残したもの）と、配っている信号のデータで確かめる。 */
const load = (name: string) => JSON.parse(readFileSync(`test/fixtures/${name}.json`, 'utf8')) as ApiRoute;

vi.stubGlobal('fetch', async (url: string) => {
  const file = `public/${url.replace('./', '')}`;
  return existsSync(file) ? new Response(readFileSync(file)) : new Response('', { status: 404 });
});

interface Trip {
  path: LatLng[];
  guide: Guide;
}
const open = async (name: string): Promise<Trip> => {
  const { path, guide } = readRoute(load(name));
  return { path, guide: await enrich(path, guide) };
};
const say = (guide: Guide, at: number) => {
  const cue = nextCue(guide, at);
  return cue && plain(cue.phrase);
};

describe('道案内（鎌倉 → 木更津）', () => {
  let trip: Trip;
  beforeAll(async () => {
    trip = await open('kamakura-kisarazu');
  });

  it('曲がるのが何個目の信号かを数え、通り過ぎるたびに減らす', () => {
    const { guide } = trip;
    expect(say(guide, 0)).toBe('次の信号を左');
    expect(say(guide, 1_440)).toBe('10個目の信号を右');
    expect(say(guide, 2_000)).toBe('7つ目の信号を右');
    expect(say(guide, 3_600)).toBe('2つ目の信号を右');
    expect(say(guide, 5_000)).toBe('次の信号を右');
    const cue = nextCue(guide, 5_000)!;
    expect(cue.step.crossing).toBe('朝比奈');
    expect(cue.then && plain(cue.then.phrase)).toBe('左の入口から高速へ');
    expect(numberedLights(guide, 3_600).map(({ n, turn }) => [n, turn])).toEqual([[1, false], [2, true]]);
  });

  it('曲がる所に信号がないときは、通り過ぎる信号の数で伝える', () => {
    expect(say(trip.guide, 1_070)).toBe('信号を1つ過ぎて左');
    expect(say(trip.guide, 1_300)).toBe('この先を左');
  });

  it('高速の入口・分岐・出口を、案内板の名前と一緒に出す', () => {
    const { guide } = trip;
    const entrance = nextCue(guide, 6_120)!;
    expect(plain(entrance.phrase)).toBe('左の入口から高速へ');
    expect(entrance.step).toMatchObject({ kind: 'enter', sign: '朝比奈IC', road: '横浜横須賀道路', ref: 'E16', highway: true });
    const junction = nextCue(guide, 6_700)!;
    expect(junction.step).toMatchObject({ kind: 'junction', sign: '釜利谷JCT', exit: '4-1' });
    expect(junction.lights).toBe(0);
    expect(say(guide, 45_000)).toBe('左の出口へ');
  });

  it('目的地まで案内し、所要時間は受け取ったものと合う', () => {
    const { guide } = trip;
    const total = guide.along.at(-1)!;
    expect(say(guide, total - 50)).toBe('まもなく目的地');
    expect(nextCue(guide, total)).toBeNull();
    expect(secondsAt(guide, 0)).toBe(0);
    expect(secondsAt(guide, total)).toBeCloseTo(load('kamakura-kisarazu').duration, 0);
  });
});

describe('道案内（ほかの道）', () => {
  it('新宿: Uターン・側道・信号のある高速の入口', async () => {
    const { guide } = await open('shinjuku-haneda');
    expect(say(guide, 0)).toBe('2つ目の信号でUターン');
    expect(say(guide, 1_260)).toBe('信号を2つ過ぎて左の側道へ');
    expect(say(guide, 2_100)).toBe('2つ目の信号を右、高速の入口へ');
    expect(nextCue(guide, 16_000)!.step).toMatchObject({ kind: 'exit', sign: '空港中央', exit: 'B16' });
  });

  it('名古屋: 名前のない高速をはさんでも、分岐と出口を取り違えない', async () => {
    const { guide } = await open('nagoya-toyota');
    const highway = guide.steps.filter((s) => s.highway).map((s) => [s.kind, s.sign]);
    expect(highway[0]![0]).toBe('enter');
    expect(highway.at(-1)).toEqual(['exit', '豊田東IC']);
    expect(highway.filter(([kind]) => kind === 'exit')).toHaveLength(1);
  });
});

describe('信号', () => {
  it('ファイルを読む（車・片側だけ・歩行者用）', () => {
    const view = new DataView(new ArrayBuffer(8 + 3 * 4));
    [1, 0, 1, 1].forEach((n, i) => view.setUint16(i * 2, n, true));
    [[100, 200], [300, 400], [500, 600]].forEach(([a, b], i) => {
      view.setUint16(8 + i * 4, a!, true);
      view.setUint16(10 + i * 4, b!, true);
    });
    const list = readCell(view.buffer, 70, 279);
    expect(list.map((s) => s.kind)).toEqual([0, 2, 3]);
    expect(list[0]!.lat).toBeCloseTo(35.001, 6);
    expect(list[0]!.lng).toBeCloseTo(139.502, 6);
  });

  it('大きな交差点にいくつ点があっても1つと数える', () => {
    const at = (list: [number, 0 | 1 | 2 | 3][]) => groupLights(list.map(([a, kind]) => ({ at: a, kind }))).map((l) => [l.at, l.end]);
    expect(at([[100, 0], [130, 0], [300, 0]])).toEqual([[100, 130], [300, 300]]);
    expect(at([[100, 1], [180, 2], [400, 1], [480, 1]])).toEqual([[100, 180], [400, 400], [480, 480]]); // 上りと下りの組は1つ
    expect(at([[80, 3], [100, 0], [160, 3], [500, 3], [520, 3]])).toEqual([[100, 100], [500, 520]]); // 交差点に付いた横断歩道は数えない
  });
});

describe('道の上の位置', () => {
  let trip: Trip;
  let line: Line;
  beforeAll(async () => {
    trip = await open('kamakura-kisarazu');
    line = { path: trip.path, along: trip.guide.along };
  });
  const fix = (at: number, { north = 0, east = 0, heading, accuracy = 8 }: { north?: number; east?: number; heading?: number | null; accuracy?: number } = {}): Fix => {
    const p = pointAt(line, at);
    return {
      lat: p.lat + north / 111_195,
      lng: p.lng + east / (111_195 * Math.cos((p.lat * Math.PI) / 180)),
      accuracy,
      heading: heading === undefined ? p.bearing : heading,
      speed: 12,
      at: 0,
    };
  };
  const drive = (from: number, to: number, step = 14, start: Track = startTrack()) => {
    let track = start;
    for (let at = from; at <= to; at += step) track = advance(line, track, fix(at, { north: (at % 5) - 2, east: 3 - (at % 7) }));
    return track;
  };

  it('走ると進み、少しのずれでは戻らない', () => {
    const track = drive(0, 5_000);
    expect(track.joined).toBe(true);
    expect(track.progress).toBeGreaterThan(4_970);
    expect(track.progress).toBeLessThan(5_010);
    expect(advance(line, track, fix(4_980)).progress).toBe(track.progress);
  });

  it('曲がりそこねて離れたら、3回続いたところで引き直す', () => {
    let track = drive(0, 6_090);
    const corner = pointAt(line, 6_090);
    const north = (m: number): Fix => ({ ...fix(6_090), lat: corner.lat + m / 111_195, heading: 0 });
    track = [60, 75, 90].reduce((t, m) => advance(line, t, north(m)), track);
    expect(isLost(track)).toBe(true);
  });

  it('逆向きに走っても気づく', () => {
    let track = drive(0, 3_000);
    for (const at of [2_990, 2_978, 2_966]) track = advance(line, track, fix(at, { heading: (pointAt(line, at).bearing + 180) % 360 }));
    expect(isLost(track)).toBe(true);
  });

  it('切り返しなどのゆっくりした動きは、逆向きとみなさない', () => {
    let track = drive(0, 3_000);
    for (const at of [2_998, 2_997, 2_996, 2_995]) {
      track = advance(line, track, { ...fix(at, { heading: (pointAt(line, at).bearing + 180) % 360 }), speed: 1.2 });
    }
    expect(isLost(track)).toBe(false);
  });

  it('長いトンネルを抜けて遠くに現れたら、2回確かめて追いつく', () => {
    let track = drive(0, 9_000);
    track = advance(line, track, fix(12_000));
    expect(track.progress).toBeLessThan(9_010);
    track = advance(line, track, fix(12_020));
    expect(track.progress).toBeGreaterThan(12_000);
    expect(isLost(track)).toBe(false);
  });

  it('閉じていた間に進んだ分は、最初の位置ですぐ追いつく', () => {
    const track = advance(line, resumeTrack(2_000), fix(8_000, { heading: null }));
    expect(track.progress).toBeGreaterThan(7_990);
    expect(advance(line, resumeTrack(2_000), fix(2_010, { heading: null })).progress).toBeGreaterThan(2_000);
  });

  it('出発前に止まっている間は、近くを通る先の道と取り違えない', () => {
    let track = startTrack();
    for (let i = 0; i < 5; i++) track = advance(line, track, fix(5_000, { heading: null }));
    expect([track.progress, track.joined]).toEqual([0, false]);
    for (const at of [5_010, 5_024]) track = advance(line, track, fix(at));
    expect(track.progress).toBeGreaterThan(5_000);
  });

  it('大まかな測位と、出発直後の駐車場では引き直さない', () => {
    let track = drive(0, 3_000);
    for (let i = 0; i < 6; i++) track = advance(line, track, fix(3_000, { north: 400, accuracy: 500 }));
    expect(isLost(track)).toBe(false);
    let parked = startTrack();
    for (let i = 0; i < 10; i++) parked = advance(line, parked, fix(0, { north: -90, heading: null }));
    expect([parked.joined, isLost(parked)]).toEqual([false, false]);
  });

  it('線の一部を切り出せる', () => {
    const part = slice(line, 100, 400);
    expect(part.length).toBeGreaterThan(2);
    expect(part[0]).toEqual({ lat: pointAt(line, 100).lat, lng: pointAt(line, 100).lng });
    expect(slice(line, 400, 100)).toEqual([]);
  });
});

it('距離は、近いほど細かく丸める', () => {
  expect([14_300, 1_240, 980, 640, 283, 34].map((m) => roundDistance(m).join(''))).toEqual(['14km', '1.2km', '1.0km', '650m', '280m', '30m']);
});

it('太陽の高さから昼か夜かを決める', () => {
  const tokyo = { lat: 35.68, lng: 139.77 };
  // 12月下旬の東京は、日の出が 6:49 ごろ、日の入りが 16:33 ごろ。南中高度は 90 - 35.7 - 23.4 = 30.9 度
  expect(sunAltitude(tokyo, Date.parse('2026-12-26T11:41:00+09:00'))).toBeCloseTo(30.9, 0);
  expect(Math.abs(sunAltitude(tokyo, Date.parse('2026-12-26T06:49:00+09:00')))).toBeLessThan(1.2);
  expect(Math.abs(sunAltitude(tokyo, Date.parse('2026-12-26T16:33:00+09:00')))).toBeLessThan(1.2);
  expect(sunAltitude(tokyo, Date.parse('2026-06-21T18:50:00+09:00'))).toBeGreaterThan(-2);
});
