import { afterEach, describe, expect, it, vi } from 'vitest';
import { addressOf, reword, searchPlaces } from '../src/lib/osm/search';

const HERE = { lat: 35.3192, lng: 139.5467 };
const hit = (name: string, lat: number, lng: number, category: string, type: string, importance = 0.05) => ({
  name,
  lat: String(lat),
  lon: String(lng),
  category,
  type,
  importance,
  display_name: `${name}, 若宮大路, 小町一丁目, 鎌倉市, 神奈川県, 248-0006, 日本`,
});

/** 「1秒に1回まで」の待ち時間を飛ばす。 */
const skipWaiting = () => vi.stubGlobal('setTimeout', (work: () => void) => queueMicrotask(work));

/** 問い合わせの言葉ごとに答えを決めて、聞いた言葉を記録する。 */
function fakeService(answers: Record<string, unknown[]>) {
  const asked: string[] = [];
  skipWaiting();
  vi.stubGlobal('fetch', async (url: string) => {
    const { host, searchParams } = new URL(url);
    const query = searchParams.get('q')!;
    asked.push(host.startsWith('msearch') ? `住所:${query}` : query);
    return new Response(JSON.stringify(answers[query] ?? []));
  });
  return asked;
}

afterEach(() => void vi.unstubAllGlobals());

describe('場所の検索', () => {
  it('地図に載っている言い方に直す', () => {
    expect(
      ['海老名サービスエリア', '大黒パーキングエリア', '朝比奈インター', '釜利谷ジャンクション', 'スタバ 鎌倉', 'セブンイレブン', 'セブン', 'EV充電', 'ディズニーランド'].map(reword),
    ).toEqual(['海老名SA', '大黒PA', '朝比奈IC', '釜利谷JCT', 'スターバックス 鎌倉', 'セブン-イレブン', 'セブン-イレブン', 'charging station', '東京ディズニーランド']);
    // 直してはいけないもの
    for (const same of ['サービスエリア', 'インターコンチネンタルホテル', 'セブンパークアリオ柏', 'マックスバリュ', '充電池の店']) expect(reword(same)).toBe(same);
  });

  it('住所は、都道府県から短くまとめる', () => {
    expect(addressOf('スターバックス, 若宮大路, 小町一丁目, 鎌倉市, 神奈川県, 248-0006, 日本', 'スターバックス')).toBe('神奈川県 鎌倉市 小町一丁目 若宮大路');
    expect(addressOf('海ほたるPA, 東京湾アクアライン;東京湾横断道路, 中島, 木更津市, 千葉県, 日本', '海ほたるPA')).toBe('千葉県 木更津市 中島 東京湾アクアライン');
    expect(addressOf('日本', '日本')).toBeUndefined();
  });

  it('店の種類は、現在地の座標を付けて探し、近い順に並べる', async () => {
    const asked = fakeService({
      'コンビニ 35.3192,139.5467': [
        hit('遠い店', 35.35, 139.56, 'shop', 'convenience'),
        hit('近い店', 35.32, 139.547, 'shop', 'convenience'),
        hit('コンビニ前', 35.3193, 139.5467, 'highway', 'bus_stop'),
      ],
    });
    const found = await searchPlaces('コンビニ', HERE, 10);
    expect(found.map((p) => [p.name, p.category])).toEqual([
      ['近い店', 'コンビニ'],
      ['遠い店', 'コンビニ'],
    ]);
    expect(asked).toEqual(['コンビニ 35.3192,139.5467']);
  });

  it('近くになければ、範囲を広げて探し直す', async () => {
    const asked = fakeService({ 'charging station': [hit('', 35.6, 139.6, 'amenity', 'charging_station')] });
    expect((await searchPlaces('EV充電', HERE, 10)).map((p) => p.name)).toEqual(['EV充電']);
    expect(asked).toEqual(['charging station 35.3192,139.5467', 'charging station']);
  });

  it('駅は、通路や線路ではなく駅そのものを先頭にする', async () => {
    fakeService({
      '東京 駅': [
        hit('東京駅 八重洲北口', 35.6818, 139.7685, 'highway', 'corridor', 0.1),
        hit('東京駅前', 35.681, 139.7655, 'highway', 'bus_stop', 0.05),
        hit('東京', 35.6812, 139.7671, 'railway', 'station', 0.6),
      ],
    });
    const found = await searchPlaces('東京駅', HERE, 10);
    expect(found[0]).toMatchObject({ name: '東京駅', category: '駅' });
    expect(found.some((p) => p.name.includes('八重洲'))).toBe(false);
  });

  it('同じ名前なら近いほうを、名前が違えば有名なほうを先にする', async () => {
    fakeService({
      '江の島 展望灯台': [hit('江の島展望灯台', 35.2997, 139.478, 'tourism', 'attraction', 0.3)],
      マクドナルド: [hit('マクドナルド', 35.69, 139.7, 'amenity', 'fast_food'), hit('マクドナルド', 35.319, 139.551, 'amenity', 'fast_food')],
      'マクドナルド 35.3192,139.5467': [hit('マクドナルド', 35.319, 139.551, 'amenity', 'fast_food')],
    });
    const shops = await searchPlaces('マック', HERE, 10);
    expect(shops.map((p) => p.lng)).toEqual([139.551, 139.7]);
    expect((await searchPlaces('江の島 展望灯台', HERE, 10))[0]?.name).toBe('江の島展望灯台');
  });

  it('番地まである住所は、国土地理院で探す', async () => {
    const asked = fakeService({
      '神奈川県鎌倉市御成町18-10': [{ geometry: { coordinates: [139.5467, 35.3192] }, properties: { title: '神奈川県鎌倉市御成町１８番１０号' } }] as unknown[],
    });
    const [place] = await searchPlaces('神奈川県鎌倉市御成町18-10', HERE, 10);
    expect(place).toMatchObject({ name: '神奈川県鎌倉市御成町18番10号', lat: 35.3192, lng: 139.5467 });
    expect(asked).toEqual(['住所:神奈川県鎌倉市御成町18-10']);
  });

  it('混み合って断られたら、1度だけ聞き直す', async () => {
    skipWaiting();
    let count = 0;
    vi.stubGlobal('fetch', async (url: string) => (!url.startsWith('https:') ? new Response(null, { status: 404 }) : ++count === 1 ? new Response('<html>', { status: 503 }) : new Response(JSON.stringify([hit('箱根神社', 35.2047, 139.0253, 'amenity', 'place_of_worship', 0.4)]))));
    expect((await searchPlaces('箱根 神社', HERE, 10))[0]?.name).toBe('箱根神社');
    expect(count).toBe(2);
  });
});
