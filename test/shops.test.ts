import { readFileSync } from 'node:fs';
import type { FeatureCollection, Point } from 'geojson';
import type { Map as MapLibre } from 'maplibre-gl';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { distanceM, type LatLng } from '../src/lib/geo';
import { findPlaces } from '../src/lib/osm/find';
import { key } from '../src/lib/osm/key';
import { brief, Landmarks } from '../src/lib/osm/landmarks';
import { readRoute } from '../src/lib/osm/route';
import { suggestPlaces } from '../src/lib/osm/search';
import kisarazu from './fixtures/kamakura-kisarazu.json';

/** 公開するデータ（public/）を、そのまま読んで試す。 */
const HERE = { lat: 35.3192, lng: 139.5467 };
const opened: string[] = [];
beforeAll(() => {
  vi.stubGlobal('fetch', async (path: string) => {
    opened.push(path);
    return new Response(readFileSync(new URL(`../public/${path}`, import.meta.url)));
  });
});
beforeEach(() => void opened.splice(0));

const find = async (text: string, near: LatLng | null = HERE) => (await findPlaces(text, { near, limit: 10 })).hits.map((hit) => hit.place);
const names = async (text: string, near: LatLng | null = HERE) => (await find(text, near)).map((place) => place.name);
const away = (places: LatLng[], from: LatLng = HERE) => places.map((place) => distanceM(from, place));

describe('名前の比べ方', () => {
  it('書き方だけが違う名前を、同じとみなす', () => {
    for (const same of [
      ['スターバックスコーヒー', 'ｽﾀｰﾊﾞｯｸｽ 珈琲', 'すたーばっくす・コーヒー'],
      ['茅ヶ崎', '茅ケ崎', '茅が崎'],
      ['渡邊寿司', '渡辺鮨'],
      ['海老名サービスエリア', '海老名SA'],
      ['道の駅', '道駅'],
    ]) expect(new Set(same.map(key)).size, same.join()).toBe(1);
  });
});

describe('店と施設の検索', () => {
  it('呼び名でも、打っている途中でも、近い店から出す', async () => {
    for (const [text, name] of [['スタバ', 'スターバックス'], ['マック', 'マクドナルド'], ['セブン', 'セブン-イレブン'], ['すたば', 'スターバックス']] as const) {
      const places = await find(text);
      expect(places).toHaveLength(10);
      expect(places.every((place) => place.name.startsWith(name)), `${text} → ${places.map((p) => p.name).join('、')}`).toBe(true);
      expect(away(places)[0]!, text).toBeLessThan(3_000);
    }
    expect((await names('すたーばっ'))[0]).toContain('スターバックス');
  });

  it('種類だけなら、近い順に並べる', async () => {
    const places = await find('コンビニ');
    expect(new Set(places.map((place) => place.category))).toEqual(new Set(['コンビニ']));
    expect(away(places)).toEqual(away(places).toSorted((a, b) => a - b));
    expect((await find('トイレ'))[0]?.category).toBe('トイレ');
  });

  it('地名と種類を、続けて書いても分けて書いても、その町の中から探す', async () => {
    for (const text of ['渋谷 ラーメン', '渋谷のラーメン', '渋谷ラーメン']) {
      const places = await find(text);
      expect(places.length, text).toBeGreaterThan(5);
      expect(Math.max(...away(places, { lat: 35.658, lng: 139.7016 })), text).toBeLessThan(3_000);
    }
  });

  it('有名な所は、遠くても、読みや呼び名でも先頭に出す', async () => {
    expect((await names('東京タワー'))[0]).toBe('東京タワー');
    expect((await names('かまくら'))[0]).toBe('鎌倉駅');
    expect((await names('江ノ島水族館'))[0]).toContain('新江ノ島水族館');
    expect((await names('羽田'))[0]).toContain('羽田空港');
    expect((await names('usj'))[0]).toContain('ユニバーサル');
    expect((await names('海老名サービスエリア'))[0]).toContain('海老名');
  });

  it('サービスエリアは、上りと下りを1つずつ出す', async () => {
    const ebina = await find('海老名サービスエリア');
    expect(ebina.slice(0, 2).map((place) => place.name).toSorted()).toEqual(['海老名SA (上り)', '海老名SA (下り)']);
    expect(ebina[0]!.category).toBe('サービスエリア');
    expect(ebina.filter((place) => /^海老名SA/.test(place.name))).toHaveLength(2);
    expect((await names('海ほたる'))[0]).toMatch(/^海ほたるPA/);
    expect((await names('道の駅 どうし'))[0]).toBe('道の駅 どうし');
  });

  it('同じ名前の町が離れた所にもあれば、探している種類の多いほうを選ぶ', async () => {
    const [gunma, shiga] = [{ lat: 36.62, lng: 138.6 }, { lat: 35.01, lng: 135.95 }];
    for (const text of ['草津 温泉', '草津温泉']) expect(away(await find(text), gunma)[0]!, text).toBeLessThan(6_000);
    expect(away(await find('草津 カフェ'), shiga)[0]!).toBeLessThan(6_000);
  });

  it('有名な地名は、その名前の集まっている所に出す', async () => {
    for (const [text, at] of [
      ['熱海温泉', { lat: 35.1, lng: 139.07 }],
      ['富士山五合目', { lat: 35.39, lng: 138.73 }],
      ['白浜温泉', { lat: 33.68, lng: 135.35 }],
    ] as const) expect(away(await find(text), at)[0]!, text).toBeLessThan(5_000);
  });

  it('有名な所は、近くに同じ名前のものがあっても、地名と種類に読めても、先頭に出す', async () => {
    for (const [text, city] of [
      ['厳島神社', '廿日市市'],
      ['善光寺', '長野市'],
      ['太宰府天満宮', '太宰府市'],
      ['足立美術館', '安来市'],
      ['大塚国際美術館', '鳴門市'],
      ['美ら海水族館', '国頭郡本部町'],
    ] as const) expect((await find(text))[0]?.address, text).toContain(city);
  });

  it('打っている間は、手元のデータだけを少しずつ読む', async () => {
    expect((await suggestPlaces('こめだk', HERE, 8))[0]?.name).toContain('コメダ');
    expect(opened.every((path) => path.startsWith('./places/') || path.startsWith('./lights/'))).toBe(true);
    expect(opened.length).toBeLessThan(40);
  });

  it('現在地がわからなくても探せる', async () => {
    expect((await names('東京タワー', null))[0]).toBe('東京タワー');
    expect((await names('スタバ', null))[0]).toContain('スターバックス');
  });
});

describe('地図に出す店の名前', () => {
  it('長い名前は、支店名を省いて、切れ目で2行に分けるか途中までにする', () => {
    expect(brief('鎌倉小町 小町通り本店')).toBe('鎌倉小町');
    expect(brief('湘南薬品 湘南カマクラ薬局')).toBe('湘南薬品\n湘南カマクラ薬局');
    expect(brief('コノミヤ')).toBe('コノミヤ');
    expect(brief('とてもとても長い名前がついているお店')).toBe('とてもとても長い名前がついてい…');
    expect(brief('旅する帽子屋 とてもとても長い呼び名')).toBe('旅する帽子屋\nとてもとても長い…');
  });

  it('道沿いの店は、道の線を隠さない所に置き、道のどちら側かを付ける', async () => {
    const { path, guide } = readRoute(kisarazu as never);
    const [zoom, half] = [16.2, 0.004];
    const { lat, lng } = path[Math.floor(path.length / 40)]!;
    let shown: FeatureCollection<Point> = { type: 'FeatureCollection', features: [] };
    const map = {
      on() {},
      off() {},
      once: (_: string, run: () => void) => setTimeout(run),
      getZoom: () => zoom,
      getBounds: () => ({ getNorth: () => lat + half, getSouth: () => lat - half, getWest: () => lng - half, getEast: () => lng + half }),
      getSource: () => ({ setData: (data: typeof shown) => (shown = data) }),
    };
    const states: boolean[] = [];
    const landmarks = new Landmarks(map as unknown as MapLibre, (readable) => states.push(readable));
    landmarks.follow({ path, guide });
    await vi.waitFor(() => expect(shown.features.length).toBeGreaterThan(30), 5_000);
    landmarks.stop();
    expect(states).toEqual([true]);

    const beside = shown.features.filter((f) => f.properties!.side);
    expect(new Set(beside.map((f) => f.properties!.side))).toEqual(new Set(['left', 'right']));
    const at = (f: (typeof beside)[number]) => ({ lat: f.geometry.coordinates[1]!, lng: f.geometry.coordinates[0]! });
    const closest = Math.min(...beside.map((f) => Math.min(...path.map((p) => distanceM(p, at(f))))));
    expect(closest).toBeGreaterThan(10);

    const place = landmarks.placeAt(beside[0]!.properties!.n);
    expect(place).toMatchObject({ category: expect.any(String), address: expect.stringContaining('神奈川県') });
    expect(place!.name).toBeTruthy();
    expect(landmarks.placeAt(-1)).toBeNull();
  });
});
