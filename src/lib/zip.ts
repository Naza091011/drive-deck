/**
 * ZIP の中から、必要なファイルだけを取り出す。
 * 写真が一緒に入っていて大きいこともあるので、全体は読まない。末尾にある一覧で場所を調べ、その部分だけを読む。
 * 形: https://pkware.cachefly.net/webdocs/casestudies/APPNOTE.TXT
 */
export interface ZipEntry {
  name: string;
  /** 元の大きさ（バイト） */
  size: number;
  text(): Promise<string>;
}

const END = 0x06054b50;
const END_64 = 0x06064b50;
const LOCATOR_64 = 0x07064b50;
const LISTED = 0x02014b50;
const FILE = 0x04034b50;
/** この値なら、本当の値は 64 ビットの欄にある */
const ELSEWHERE = 0xffffffff;

const read = async (file: Blob, from: number, length: number) => new DataView(await file.slice(from, from + length).arrayBuffer());
const big = (view: DataView, at: number) => Number(view.getBigUint64(at, true));

/** ZIP でなければ null。 */
export async function openZip(file: Blob): Promise<ZipEntry[] | null> {
  if (file.size < 22) return null;
  const tail = await read(file, Math.max(0, file.size - 22 - 0xffff), 22 + 0xffff);
  let end = tail.byteLength - 22;
  while (end >= 0 && tail.getUint32(end, true) !== END) end -= 1;
  if (end < 0) return null;

  let [length, start] = [tail.getUint32(end + 12, true), tail.getUint32(end + 16, true)];
  if (end >= 20 && tail.getUint32(end - 20, true) === LOCATOR_64) {
    const record = await read(file, big(tail, end - 12), 56);
    if (record.byteLength === 56 && record.getUint32(0, true) === END_64) [length, start] = [big(record, 40), big(record, 48)];
  }

  const list = await read(file, start, length);
  const entries: ZipEntry[] = [];
  for (let at = 0; at + 46 <= list.byteLength && list.getUint32(at, true) === LISTED; ) {
    const [nameLength, extraLength, noteLength] = [28, 30, 32].map((o) => list.getUint16(at + o, true)) as [number, number, number];
    const extra = at + 46 + nameLength;
    const next = extra + extraLength + noteLength;
    if (next > list.byteLength) break;
    const [size, packed, offset] = sizes(list, at, extra, extra + extraLength);
    const locked = (list.getUint16(at + 8, true) & 1) === 1;
    const method = list.getUint16(at + 10, true);
    entries.push({
      name: new TextDecoder().decode(new Uint8Array(list.buffer, at + 46, nameLength)),
      size,
      async text() {
        if (locked || (method !== 0 && method !== 8)) throw new Error('この ZIP の圧縮には対応していません');
        const head = await read(file, offset, 30);
        if (head.byteLength < 30 || head.getUint32(0, true) !== FILE) throw new Error('ZIP が壊れています');
        const from = offset + 30 + head.getUint16(26, true) + head.getUint16(28, true);
        const data = file.slice(from, from + packed);
        return method === 0 ? data.text() : new Response(data.stream().pipeThrough(new DecompressionStream('deflate-raw'))).text();
      },
    });
    at = next;
  }
  return entries;
}

/** [元の大きさ, 圧縮後の大きさ, 位置]。大きすぎて書けない値は、追加の欄（種類 1）に順に並んでいる。 */
function sizes(list: DataView, at: number, extra: number, extraEnd: number): [number, number, number] {
  const values = [24, 20, 42].map((o) => list.getUint32(at + o, true)) as [number, number, number];
  for (let field = extra; field + 4 <= extraEnd; field += 4 + list.getUint16(field + 2, true)) {
    if (list.getUint16(field, true) !== 1) continue;
    let from = field + 4;
    values.forEach((value, i) => {
      if (value !== ELSEWHERE || from + 8 > extraEnd) return;
      values[i] = big(list, from);
      from += 8;
    });
  }
  return values;
}
