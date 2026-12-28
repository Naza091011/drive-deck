import { beforeEach, describe, expect, it } from 'vitest';
import { arrange, backUpLabels, findLabels, forgetImported, getLabels, importLabels, labelAt, LabelFileError, parseLabels, putLabel, readLabels, removeLabel, restoreLabels } from '../src/lib/labels';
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

describe('自分で付けるラベル', () => {
  const place = (lat: number, name = '地図で選んだ場所', address?: string) => ({ name, lat, lng: 139.5, ...(address && { address }) });
  const shown = () => getLabels().map((l) => `${l.name} ${l.lat}`);
  beforeEach(() => getLabels().forEach(removeLabel));

  it('付けて、直して、消して、そのつど元に戻せる', () => {
    const undoFirst = putLabel(place(35.1, 'とんかつ屋', '神奈川県 鎌倉市'), 'いつもの店');
    expect(getLabels()).toEqual([{ name: 'いつもの店', lat: 35.1, lng: 139.5, address: '神奈川県 鎌倉市', own: true }]);
    const undoRename = putLabel(getLabels()[0]!, 'とんかつ');
    expect(getLabels()).toEqual([{ name: 'とんかつ', lat: 35.1, lng: 139.5, address: '神奈川県 鎌倉市', own: true }]);
    const undoRemove = removeLabel(getLabels()[0]!);
    expect(shown()).toEqual([]);
    undoRemove();
    expect(shown()).toEqual(['とんかつ 35.1']);
    undoRename();
    expect(shown()).toEqual(['いつもの店 35.1']);
    undoFirst();
    expect(shown()).toEqual([]);
  });

  it('自宅と職場は1つだけで、付け直すと移る。ほかの名前は、いくつあってもよい', () => {
    for (const lat of [35.1, 35.2]) for (const name of ['自宅', '駐車場']) putLabel(place(lat + (name === '自宅' ? 0 : 0.01)), name);
    expect(shown()).toEqual(['駐車場 35.11', '自宅 35.2', '駐車場 35.21']);
    expect(getLabels()[1]!.kind).toBe('home');
    putLabel(getLabels()[1]!, '実家');
    expect(getLabels().at(-1)).toEqual({ name: '実家', lat: 35.2, lng: 139.5, own: true });
  });

  it('同じ建物に2つあるときは、名前も同じほうを直す', () => {
    importLabels([{ name: '歯医者', lat: 35.1, lng: 139.5 }, { name: '薬局', lat: 35.1, lng: 139.5 }]);
    putLabel(place(35.1, '薬局'), 'くすり');
    expect(shown()).toEqual(['歯医者 35.1', 'くすり 35.1']);
    expect(labelAt(getLabels(), place(35.1))!.name).toBe('歯医者');
    expect(labelAt(getLabels(), place(35.2))).toBeUndefined();
  });

  it('取り込み直しても残り、場所や自宅が重なれば、自分で付けたほうを使う', () => {
    const google = (name: string, lat: number, kind?: 'home') => ({ name, lat, lng: 139.5, ...(kind && { kind }) });
    importLabels([google('自宅', 35.1, 'home'), google('友達の家', 35.2), google('海', 35.3)]);
    putLabel(place(35.4), '自宅');
    putLabel(getLabels().find((l) => l.name === '海')!, 'いつもの海');
    expect(shown()).toEqual(['友達の家 35.2', '自宅 35.4', 'いつもの海 35.3']);
    importLabels([google('自宅', 35.1, 'home'), google('友達の新しい家', 35.5), google('海', 35.3)]);
    expect(shown()).toEqual(['自宅 35.4', 'いつもの海 35.3', '友達の新しい家 35.5']);
    forgetImported();
    expect(shown()).toEqual(['自宅 35.4', 'いつもの海 35.3']);
  });

  describe('控え', () => {
    const clear = () => getLabels().forEach(removeLabel);
    const backUp = async () => {
      let file!: File;
      expect(await backUpLabels(async (given) => ((file = given), true))).toBe(true);
      return file;
    };
    const restore = async (file: File) => {
      const { labels, backup } = await readLabels(file);
      return restoreLabels(labels, backup!);
    };

    it('控えを作って、空のところに戻すと、まったく同じになる', async () => {
      importLabels(parseLabels(LABELS_JSON)!.labels);
      putLabel(place(35.1, '地図で選んだ場所', '東京都 千代田区 丸の内1-9-1'), 'Home');
      putLabel(place(35.123456789012), '🏖️ "いつもの" 海 \\ <b>');
      const labels = getLabels();
      const file = await backUp();
      expect(file.name).toMatch(/^Drive Deckのラベル \d{4}-\d\d-\d\d\.json$/);
      clear();
      const { added, undo } = await restore(file);
      expect(added).toBe(6);
      expect(getLabels()).toEqual(labels);
      importLabels([]); // Google から取り込んだものだけが入れ替わる
      expect(getLabels()).toEqual(labels.filter((l) => l.own));
      undo();
      expect(getLabels()).toEqual([]);
    });

    it('いまあるラベルは残し、ないものだけを足す', async () => {
      for (const [lat, name] of [[35.1, '自宅'], [35.2, '友達の家'], [35.3, '海']] as const) putLabel(place(lat), name);
      const file = await backUp();
      removeLabel(getLabels()[2]!);
      putLabel(place(35.2), '健太の家');
      putLabel(place(35.4), '自宅');
      const { added, undo } = await restore(file);
      expect(added).toBe(1);
      expect(shown()).toEqual(['健太の家 35.2', '自宅 35.4', '海 35.3']);
      undo();
      expect(shown()).toEqual(['健太の家 35.2', '自宅 35.4']);
      expect((await restore(await backUp())).added).toBe(0);
    });

    it('途中でやめたら、作ったことにしない', async () => {
      putLabel(place(35.1), '海');
      expect(await backUpLabels(async () => false)).toBe(false);
      expect(getLabels()).toHaveLength(1);
    });

    it('Google のファイルとは見分ける', () => {
      expect(parseLabels(LABELS_JSON)!.backup).toBeUndefined();
    });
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
