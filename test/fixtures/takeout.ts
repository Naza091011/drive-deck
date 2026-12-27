import { crc32, deflateRawSync } from 'node:zlib';

/** Google の書き出しファイルの模擬。場所はどれも、誰の家でもない公共の場所。 */

const feature = (name: string, lng: number, lat: number, address?: string) => ({
  geometry: { coordinates: [lng, lat], type: 'Point' },
  properties: { ...(address && { address }), name },
  type: 'Feature',
});

export const LABELS_JSON = JSON.stringify(
  {
    type: 'FeatureCollection',
    features: [
      feature('友達の家', 139.5503, 35.3258, '日本、〒248-0005 神奈川県鎌倉市雪ノ下２丁目１−３１'),
      feature('Work', 139.6197, 35.2247, '日本、〒240-0105 神奈川県横須賀市秋谷３丁目５'),
      feature('Home', 139.5467, 35.3172, '日本、〒248-0006 神奈川県鎌倉市小町１丁目'),
      feature('🍜 いつもの ラーメン', 139.4875, 35.3088),
      feature('場所のないラベル', 0, 0),
    ],
  },
  null,
  2,
);

/** 「マップ（マイプレイス）」に入っている、スター付きの場所。ラベルではない。 */
export const STARRED_JSON = JSON.stringify({
  type: 'FeatureCollection',
  features: [
    {
      geometry: { coordinates: [139.7671, 35.6812], type: 'Point' },
      properties: { date: '2024-05-01T00:00:00Z', google_maps_url: 'http://maps.google.com/?cid=1', location: { name: '東京駅', address: '東京都千代田区', country_code: 'JP' } },
      type: 'Feature',
    },
  ],
});

type Bytes = Uint8Array<ArrayBuffer>;
type Shape = { stored?: boolean; zip64?: boolean; locked?: boolean };

const utf8 = (text: string): Bytes => new TextEncoder().encode(text);
/** [値, バイト数] を順に並べる。 */
function pack(...fields: [value: number, bytes: 2 | 4 | 8][]): Bytes {
  const view = new DataView(new ArrayBuffer(fields.reduce((sum, [, bytes]) => sum + bytes, 0)));
  let at = 0;
  for (const [value, bytes] of fields) {
    if (bytes === 2) view.setUint16(at, value, true);
    else if (bytes === 4) view.setUint32(at, value, true);
    else view.setBigUint64(at, BigInt(value), true);
    at += bytes;
  }
  return new Uint8Array(view.buffer);
}

/** Google と同じように、大きさを後ろの一覧にだけ書いた ZIP を作る。 */
export function makeZip(files: Record<string, string | Bytes>, { stored = false, zip64 = false, locked = false }: Shape = {}): Bytes {
  const parts: Bytes[] = [];
  let at = 0;
  const put = (...chunks: Bytes[]) => chunks.forEach((chunk) => (parts.push(chunk), (at += chunk.length)));
  const list: Bytes[] = [];
  const method = stored ? 0 : 8;
  const flags = 0x0808 | (locked ? 1 : 0); // 名前は UTF-8・大きさは後ろに書く
  const FULL = 0xffffffff;

  for (const [path, content] of Object.entries(files)) {
    const [name, data] = [utf8(path), typeof content === 'string' ? utf8(content) : content];
    const packed = stored ? data : deflateRawSync(data);
    const [offset, crc] = [at, crc32(data)];
    put(pack([0x04034b50, 4], [45, 2], [flags, 2], [method, 2], [0, 4], [0, 4], [0, 4], [0, 4], [name.length, 2], [0, 2]), name, packed);
    const size = zip64 ? 8 : 4;
    put(pack([0x08074b50, 4], [crc, 4], [packed.length, size], [data.length, size]));

    // 更新時刻の欄（種類 0x5455）のあとに、64 ビットの大きさと位置（種類 1）
    const extra = zip64 ? pack([0x5455, 2], [2, 2], [0, 2], [1, 2], [24, 2], [data.length, 8], [packed.length, 8], [offset, 8]) : pack();
    const [shownPacked, shownSize, shownOffset] = zip64 ? [FULL, FULL, FULL] : [packed.length, data.length, offset];
    list.push(
      pack([0x02014b50, 4], [45, 2], [45, 2], [flags, 2], [method, 2], [0, 4], [crc, 4], [shownPacked, 4], [shownSize, 4]),
      pack([name.length, 2], [extra.length, 2], [0, 2], [0, 2], [0, 2], [0, 4], [shownOffset, 4]),
      name,
      extra,
    );
  }

  const start = at;
  put(...list);
  const [count, length, end] = [Object.keys(files).length, at - start, at];
  if (zip64) {
    put(pack([0x06064b50, 4], [44, 8], [45, 2], [45, 2], [0, 4], [0, 4], [count, 8], [count, 8], [length, 8], [start, 8]));
    put(pack([0x07064b50, 4], [0, 4], [end, 8], [1, 4]));
  }
  const [shownCount, shownLength, shownStart] = zip64 ? [0xffff, FULL, FULL] : [count, length, start];
  put(pack([0x06054b50, 4], [0, 2], [0, 2], [shownCount, 2], [shownCount, 2], [shownLength, 4], [shownStart, 4], [0, 2]));

  const whole = new Uint8Array(at);
  let from = 0;
  for (const part of parts) {
    whole.set(part, from);
    from += part.length;
  }
  return whole;
}

/** 「マップ」だけを書き出したときの ZIP。写真や、ほかの記録も一緒に入っている。 */
export const TAKEOUT = makeZip({
  'Takeout/archive_browser.html': '<!doctype html><title>Google データ エクスポート</title>',
  'Takeout/マップ/写真と動画/2024-05-01.jpg': new Uint8Array(40_000).fill(7),
  'Takeout/マップ/写真と動画/2024-05-01.json': '{"title":"2024-05-01.jpg"}',
  'Takeout/マップ/車両プロファイル/車両プロファイル.json': '{"vehicles":[]}',
  'Takeout/マップ/ラベル付きの場所/ラベル付きの場所.json': LABELS_JSON,
});
