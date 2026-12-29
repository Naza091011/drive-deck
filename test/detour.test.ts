import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { LatLng } from '../src/lib/geo';
import { detours, MAX_SPOTS, uTurns } from '../src/lib/osm/detour';
import { nextCue, plain } from '../src/lib/osm/guidance';
import { enrich, exitsOn } from '../src/lib/osm/lights';
import { readRoute, type ApiRoute, type Guide } from '../src/lib/osm/route';
import { nearest, pointAt } from '../src/lib/osm/track';

vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
vi.stubGlobal('fetch', async (url: string) => {
  const file = `public/${url.replace('./', '')}`;
  return existsSync(file) ? new Response(readFileSync(file)) : new Response('', { status: 404 });
});
const { routeRequest } = await import('../src/lib/osm/valhalla');

const load = (name: string) => readRoute(JSON.parse(readFileSync(`test/fixtures/${name}.json`, 'utf8')) as ApiRoute);

const M_PER_DEG = 111_195;
/** 北へまっすぐ12km。100mごとに交差点があり、1時間に36km進む。 */
function straight(change: Partial<Guide> = {}): { path: LatLng[]; guide: Guide } {
  const along = Array.from({ length: 121 }, (_, i) => i * 100);
  return {
    path: along.map((m) => ({ lat: 35 + m / M_PER_DEG, lng: 137 })),
    guide: {
      steps: [],
      along,
      clock: [
        [0, 0],
        [12_000, 1_200],
      ],
      highways: [],
      tunnels: [],
      joints: along.map((m) => [m, m % 200 === 0]),
      lights: [],
      ...change,
    },
  };
}
/** 出発点からの道のり */
const metres = ({ lat }: LatLng) => Math.round((lat - 35) * M_PER_DEG);
const plan = ({ path, guide }: ReturnType<typeof straight>, at: number, speed = 0, exits: number[] = []) =>
  detours(path, guide, at, speed, exits).map(({ through, avoid }) => ({ through: metres(through), avoid: avoid.map(metres) }));

describe('迂回の条件', () => {
  it('曲がれる所のすぐ先から、交差点の間ごとに避ける', () => {
    const [first] = plan(straight(), 1_000);
    expect(first!.through).toBe(1_030);
    expect(first!.avoid.slice(0, 5)).toEqual([1_250, 1_350, 1_450, 1_550, 1_650]); // 1200m の交差点で離れる
    expect(first!.avoid.slice(5, 8)).toEqual([1_750, 1_950, 2_150]); // 500m より先は、まばらに
    expect(first!.avoid.length).toBeLessThanOrEqual(MAX_SPOTS);
  });

  it('信号のある交差点があれば、そこを渡り切った所から避ける', () => {
    const lit = straight({ lights: [{ at: 1_590, end: 1_630 }, { at: 5_000, end: 5_000 }] });
    expect(plan(lit, 1_000)[0]!.avoid.slice(0, 2)).toEqual([1_650, 1_750]);
    // 遠すぎる信号は待たない
    expect(plan(lit, 3_000)[0]!.avoid[0]).toBe(3_250);
  });

  it('速く走っているほど、先の交差点で離れる', () => {
    const [first] = plan(straight(), 1_000, 15);
    expect(first!.through).toBe(1_180);
    expect(plan(straight(), 1_000, 25)[0]!.avoid[0]).toBe(1_450);
  });

  it('だめだったときは、離れる所を先に延ばし、避ける道を短くする', () => {
    const [first, second, third] = plan(straight(), 1_000);
    expect([first, second, third].map((d) => d!.avoid[0])).toEqual([1_250, 1_450, 1_650]);
    expect(second!.avoid.length).toBe(Math.ceil(first!.avoid.length / 2));
    expect(third!.avoid.length).toBe(Math.ceil(first!.avoid.length / 4));
  });

  it('目的地の前は空けておき、近すぎるときは何も返さない', () => {
    const [first] = plan(straight(), 10_000);
    expect(Math.max(...first!.avoid)).toBeLessThan(11_700);
    expect(plan(straight(), 11_700)).toEqual([]);
  });

  it('高速では、休憩所ではなく出口で離れる', () => {
    const highway = straight({ highways: [[2_000, 9_000]], joints: [0, 2_000, 4_000, 4_300, 6_000, 6_400, 9_000, 10_000].map((m) => [m, true]) });
    const [first] = plan(highway, 3_000, 20, [6_000]); // 4000m は出口ではない
    expect(first!.through).toBe(3_700);
    expect(first!.avoid[0]).toBe(6_200);
    expect(Math.max(...first!.avoid), '降りる予定の所までしか避けない').toBeLessThan(9_000);
    expect(plan(highway, 3_000, 20)[0]!.avoid[0], '出口がわからなければ、最初の分かれ道').toBe(4_150);
    expect(plan(highway, 7_000, 20), '降りる予定の所まで、出口がない').toEqual([]);
  });

  it('ふつうの道では、高速に入る前に離れる。曲がる所がなければ、高速に入らない道を探す', () => {
    const soon = straight({ highways: [[3_000, 9_000]] });
    expect(Math.max(...plan(soon, 1_000)[0]!.avoid)).toBeLessThan(3_000);
    expect(plan(soon, 2_900)[0]!.avoid[0]).toBeGreaterThan(3_000);
  });

  it('前の版で保存した道でも使える', () => {
    const { guide, path } = straight();
    const { joints: _joints, ...old } = guide;
    expect(plan({ path, guide: old }, 1_000)[0]!.avoid[0]).toBe(1_150);
  });
});

describe('迂回（名古屋で記録した道）', () => {
  it('43個先の信号まで行くはずの道が、次の信号で離れて、避けた所を通らない', async () => {
    const old = load('nagoya-hoshigaoka');
    const guide = await enrich(old.path, old.guide);
    expect(plain(nextCue(guide, 2_000)!.phrase)).toBe('43個目の信号を左');
    const [first] = detours(old.path, guide, 2_000, 3, []);

    const next = load('nagoya-hoshigaoka-detour');
    expect(plain(nextCue(await enrich(next.path, next.guide), 0)!.phrase)).toBe('次の信号を左');
    const line = { path: next.path, along: next.guide.along };
    expect(first!.avoid.length).toBeGreaterThan(20);
    for (const spot of first!.avoid) expect(nearest(line, spot)!.away).toBeGreaterThan(20);
    expect(nearest(line, first!.through)!.away).toBeLessThan(1);
  });

  it('この先のUターンを数える', () => {
    const raw = JSON.parse(readFileSync('test/fixtures/nagoya-hoshigaoka-detour.json', 'utf8')) as ApiRoute;
    expect(uTurns(readRoute(raw).guide, 0)).toBe(0);
    raw.legs[0]!.steps[1]!.maneuver.modifier = 'uturn';
    const { guide } = readRoute(raw);
    expect(uTurns(guide, 0)).toBe(1);
    expect(uTurns(guide, 150)).toBe(0); // もう過ぎた
  });

  it('いまの向き・通る所・避ける所を、サーバーの形で頼む', () => {
    const { path, guide } = load('nagoya-hoshigaoka');
    const [first] = detours(path, guide, 2_000, 3, []);
    const here = pointAt({ path, along: guide.along }, 2_000);
    const body = routeRequest(here, path.at(-1)!, here.bearing, false, first);
    expect(body.locations.map((l) => ('type' in l ? l.type : 'break'))).toEqual(['break', 'through', 'break']);
    expect(body.exclude_locations).toHaveLength(first!.avoid.length);
    expect(body.exclude_locations![0]).toEqual({ lat: first!.avoid[0]!.lat, lon: first!.avoid[0]!.lng });
    expect(routeRequest(here, path.at(-1)!, null, true)).not.toHaveProperty('exclude_locations');
  });
});

describe('高速の出口', () => {
  /** 東名の、横浜町田ICと海老名SAのあたり */
  const place = (name: string, list: [number, number, string][]) => list.find(([, , n]) => n === name)!;
  it('ICとJCTは出口とみなし、SA・PA・スマートICは除く', async () => {
    const list = JSON.parse(readFileSync('public/lights/ic.json', 'utf8')) as [number, number, string][];
    const names = ['横浜町田IC', '綾瀬SIC', '海老名SA', '海老名JCT'];
    const path = names.map((name) => place(name, list)).map(([lat, lng]) => ({ lat, lng }));
    const along = path.map((_, i) => i * 1_000);
    const guide: Guide = { ...straight().guide, along, highways: [[0, 9_000]], joints: along.map((m) => [m, true]) };
    expect(await exitsOn(path, guide, 0, 9_000)).toEqual([0, 3_000]);
    expect(await exitsOn(path, guide, 500, 9_000)).toEqual([3_000]);
    expect(await exitsOn(path, { ...guide, highways: [] }, 0, 9_000)).toEqual([]);
  });
});
