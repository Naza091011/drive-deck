import { describe, expect, it } from 'vitest';
import { arrange, findLabels, LabelFileError, parseLabels, readLabels } from '../src/lib/labels';
import { openZip } from '../src/lib/zip';
import { LABELS_JSON, makeZip, STARRED_JSON, TAKEOUT } from './fixtures/takeout';

type Data = string | Uint8Array<ArrayBuffer>;
const file = (data: Data) => new Blob([data]);
const names = async (data: Data) => (await readLabels(file(data))).labels.map((l) => l.name);
const ALL = ['友達の家', '職場', '自宅', '🍜 いつもの ラーメン'];

describe('ZIP', () => {
  it('一覧を読み、必要なファイルだけを取り出す', async () => {
    for (const shape of [{}, { stored: true }, { zip64: true }]) {
      const entries = (await openZip(file(makeZip({ 'a/1.txt': 'あいうえお'.repeat(50), '空.txt': '' }, shape))))!;
      expect(entries.map((e) => [e.name, e.size])).toEqual([['a/1.txt', 750], ['空.txt', 0]]);
      expect(await entries[0]!.text()).toBe('あいうえお'.repeat(50));
      expect(await entries[1]!.text()).toBe('');
    }
  });

  it('ZIP でなければ null、中身が読めなければ失敗にする', async () => {
    for (const other of ['', '{}', 'PK だけで始まる文章。ZIP ではない。'.repeat(10)]) expect(await openZip(file(other))).toBeNull();
    const [locked] = (await openZip(file(makeZip({ 'a.json': '{}' }, { locked: true }))))!;
    await expect(locked!.text()).rejects.toThrow();
  });
});

describe('Googleマップのラベル', () => {
  it('書き出した ZIP のままでも、中の JSON だけでも読める', async () => {
    expect(await names(TAKEOUT)).toEqual(ALL);
    expect(await names(LABELS_JSON)).toEqual(ALL);
    expect(await names(makeZip({ 'Takeout/Maps/My labeled places/Labeled places.json': LABELS_JSON }, { zip64: true }))).toEqual(ALL);
    expect(await names(makeZip({ 'x/知らない名前.json': LABELS_JSON }))).toEqual(ALL); // フォルダの名前は表示言語で変わる
  });

  it('名前・住所・場所だけを取り出す', () => {
    const { labels, skipped } = parseLabels(LABELS_JSON)!;
    expect(skipped).toBe(1); // 場所のないもの
    expect(labels.slice(1)).toEqual([
      { name: '職場', kind: 'work', lat: 35.2247, lng: 139.6197, address: '神奈川県横須賀市秋谷３丁目５' },
      { name: '自宅', kind: 'home', lat: 35.3172, lng: 139.5467, address: '神奈川県鎌倉市小町１丁目' },
      { name: '🍜 いつもの ラーメン', lat: 35.3088, lng: 139.4875 },
    ]);
  });

  it('おかしな中身は飛ばす', () => {
    const point = (coordinates: unknown, properties: unknown = { name: 'x' }) => ({ geometry: { type: 'Point', coordinates }, properties });
    const broken = [null, {}, point(null), point(['139', '35']), point([139, 95]), point([[139, 35], [140, 36]]), point([139, 35], null), point([139, 35], { name: ' ' }), point([139, 35], { name: 5 })];
    expect(parseLabels(JSON.stringify({ features: broken }))).toBeNull();
    expect(parseLabels(JSON.stringify({ features: [...broken, point([139, 35], { name: ' 広場\n前 ', address: 3 })] }))).toEqual({ labels: [{ name: '広場 前', lat: 35, lng: 139 }], skipped: 4 });
    for (const other of ['', 'null', '[]', '{"features":{}}', 'title,note\nあ,い']) expect(parseLabels(other)).toBeNull();
  });

  it('違うファイルなら、どうすればよいかを伝える', async () => {
    const wrong = async (data: Data) => readLabels(file(data)).then(() => null, (e) => (e instanceof LabelFileError ? e.message : String(e)));
    expect(await wrong(makeZip({ 'Takeout/マップ（マイプレイス）/保存した場所.json': STARRED_JSON }))).toContain('「マップ」を選んで');
    expect(await wrong(STARRED_JSON)).toContain('「takeout-」で始まるファイル');
    expect(await wrong('%PDF-1.7')).toContain('「takeout-」で始まるファイル');
  });

  it('自宅・職場・近い順に並べる', () => {
    const { labels } = parseLabels(LABELS_JSON)!;
    expect(arrange(labels, null).map((l) => l.name)).toEqual(['自宅', '職場', '友達の家', '🍜 いつもの ラーメン']);
    expect(arrange(labels, { lat: 35.309, lng: 139.488 }).map((l) => l.name)).toEqual(['自宅', '職場', '🍜 いつもの ラーメン', '友達の家']);
  });

  it('名前と住所から探す', () => {
    const { labels } = parseLabels(LABELS_JSON)!;
    const found = (query: string) => findLabels(labels, query).map((l) => l.name);
    expect(found('友達')).toEqual(['友達の家']);
    expect(found('いつものラーメン')).toEqual(['🍜 いつもの ラーメン']);
    expect(found('雪ノ下2丁目')).toEqual(['友達の家']);
    expect([found(' '), found('ない名前')]).toEqual([[], []]);
  });
});
