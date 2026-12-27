/**
 * places.py が整えた全国の店と施設を、アプリが少しずつ読める形に詰める。
 *
 *     node --max-old-space-size=10000 scripts/places.mjs          （全部。約1分）
 *     node --max-old-space-size=10000 scripts/places.mjs --spots  （駅・観光地・ICだけ）
 *
 * できるもの（public/places/<版>/）:
 *   list.bin      区画の一覧・チェーン店・市区町村（最初に1度だけ読む）
 *   p/<番号>.bin  店と施設。混んでいる所ほど細かく区切り、1つに数百件ずつ入れる
 *   w/<番号>.bin  言葉の索引。「2文字の並び → それが出てくる組の番号」
 *   c/<番号>.bin, k/<番号>.bin  チェーンごと・種類ごとの、組の番号
 * どれも deflate で縮めてある。中の並びは src/lib/osm/shops.ts と合わせること。
 * ほかに、lights.py が作った .places/spots.json に、市区町村・有名さ・呼び名を足して、public/lights/spots.json にする。
 */
import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { deflateRawSync } from 'node:zlib';
import { kindNumber } from '../src/lib/osm/kinds.ts';
import { key, sideless } from '../src/lib/osm/key.ts';
import { GROUP, pairs, SHARDS, tokenOf } from '../src/lib/osm/pairs.ts';

const root = new URL('..', import.meta.url).pathname;
const meta = JSON.parse(readFileSync(`${root}.places/meta.json`, 'utf8'));
const release = meta.release.slice(0, 10);
const out = `${root}public/places/`;
/** 1つの区画に入れる件数の上限 */
const FULL = 640;

const pack = (parts) => deflateRawSync(Buffer.concat(parts.map((p) => Buffer.from(p.buffer ?? p, p.byteOffset, p.byteLength))), { level: 9, memLevel: 9 });
const text = (lines) => Buffer.from(lines.join('\n'), 'utf8');

/* ---------- 読む ---------- */
/** 地図と同じ図法で、世界全体を 0〜1 とした位置 */
const project = (lat, lng) => {
  const sin = Math.sin((lat * Math.PI) / 180);
  return { x: (Number(lng) + 180) / 360, y: 0.5 - Math.log((1 + sin) / (1 - sin)) / (4 * Math.PI) };
};
const places = [];
for await (const line of createInterface({ input: createReadStream(`${root}.places/places.tsv`, 'utf8') })) {
  const [lat, lng, kind, chain, rank, fame, doubt, city, town, name] = line.split('\t');
  if (kind === 'airport') continue; // spots.json に全部ある。こちらは位置の間違いが多い
  places.push({
    ...project(lat, lng),
    kind: kindNumber.get(kind) ?? kindNumber.get('other'),
    chain: Number(chain) + 1,
    rank: Number(rank),
    fame: Number(fame),
    doubt: Number(doubt),
    level: 0,
    city: Number(city),
    town,
    name,
    key: key(name),
  });
}
console.log(`${places.length.toLocaleString()} 件`);

/* ---------- 市区町村 ---------- */
/** 市区町村を行き先にしたときは、役所へ向かう。役所がデータになければ、店の集まっているあたり。 */
const cities = meta.cities.map((city) => [...city, 0]);
for (const p of places) cities[p.city][5]++;
const hall = kindNumber.get('townhall');
const lat = (y) => (Math.atan(Math.sinh(Math.PI * (1 - 2 * y))) * 180) / Math.PI;
for (const p of places) {
  if (p.kind !== hall || !/^\S+(?:役所|役場)$/.test(p.name)) continue;
  const city = cities[p.city];
  const [short] = city[1].match(/(?:[^市郡]+|四日市|廿日市|野々市)[市区町村]$/) ?? [];
  if ([`${short}役所`, `${short}役場`, `${city[1]}役所`, `${city[1]}役場`].includes(p.name)) {
    city[3] = Number(lat(p.y).toFixed(4));
    city[4] = Number((p.x * 360 - 180).toFixed(4));
  }
}

/* ---------- 駅・観光地・IC ---------- */
/** 正式な名前では気づきにくいもの */
const RENAMED = { 東京国際空港: '羽田空港', 成田国際空港: '成田空港', 大阪国際空港: '伊丹空港' };
/** よく使われる呼び名 */
const CALLED = {
  羽田空港: '東京国際空港 はねだくうこう',
  成田空港: '成田国際空港 なりたくうこう',
  伊丹空港: '大阪国際空港 いたみくうこう',
  関西国際空港: '関西空港 関空 かんくう',
  中部国際空港: '中部空港 セントレア',
  東京ディズニーランド: 'ディズニーランド',
  東京ディズニーシー: 'ディズニーシー',
  'ユニバーサル・スタジオ・ジャパン': 'USJ ユニバ ユニバーサルスタジオ',
  富士急ハイランド: '富士急 ふじきゅう',
  東京スカイツリー: 'スカイツリー',
  新江ノ島水族館: '江ノ島水族館 えのすい えのしますいぞくかん',
  沖縄美ら海水族館: '美ら海水族館 ちゅらうみすいぞくかん',
  '横浜・八景島シーパラダイス': '八景島シーパラダイス 八景島 はっけいじま',
  恩賜上野動物園: '上野動物園 うえのどうぶつえん',
  よこはま動物園ズーラシア: 'ズーラシア',
  鎌倉大仏: 'かまくらだいぶつ',
  鶴岡八幡宮: 'つるがおかはちまんぐう',
  清水寺: 'きよみずでら',
  浅草寺: 'せんそうじ',
  伏見稲荷大社: 'ふしみいなり',
  嚴島神社: '厳島神社 いつくしまじんじゃ',
  通天閣: 'つうてんかく',
  富士山: 'ふじさん',
  高尾山: 'たかおさん',
  芦ノ湖: 'あしのこ',
  海ほたるPA: '海ほたる うみほたる',
};
const apart = ([y1, x1], [y2, x2]) => Math.hypot(y1 - y2, (x1 - x2) * 0.81) * 111; // km
const raw = JSON.parse(readFileSync(`${root}.places/spots.json`, 'utf8'));
const spots = { ...raw, gate: [] };
const isRoadStop = ([, , name]) => name.startsWith('道の駅');
for (const [kind, rows] of Object.entries(raw)) {
  if (kind === 'roadstop') continue;
  for (const row of rows.filter(isRoadStop)) {
    // 建物の種類で載っているもの
    if (!raw.roadstop.some((r) => apart(r, row) < 1)) raw.roadstop.push(row.with(2, row[2].replace(/^道の駅\s*/, '道の駅 ')));
  }
  spots[kind] = rows.filter((row) => !isRoadStop(row)).map((row) => row.with(2, RENAMED[row[2]] ?? row[2]));
}
// 同じ名前の出入口は、上りと下りなどに分かれているので、1つにする
const gates = new Map();
for (const [y, x, name] of JSON.parse(readFileSync(`${root}public/lights/ic.json`, 'utf8'))) {
  if (/[SP]A$/.test(name) && spots.sapa.some((r) => sideless(r[2]) === name && apart(r, [y, x]) < 5)) continue; // 休憩所そのものが載っている
  const same = gates.get(name) ?? [];
  gates.set(name, same);
  if (!same.some((g) => apart(g, [y, x]) < 5)) same.push([y, x, name, '', 0]);
}
spots.gate = [...gates.values()].flat();

// 近くの店や施設の名前に、何度も出てくるほど有名とみなす（「高尾山口駅前」「高尾山薬王院」…）
const named = new Map();
const heads = new Set();
for (const [kind, rows] of Object.entries(spots)) {
  for (const row of rows) {
    const word = key(sideless(row[2])).replace(kind === 'station' ? /駅$/ : /$^/, '');
    if (word.length < 2) continue;
    const spot = { ...project(row[0], row[1]), row, reach: (kind === 'nature' ? 10_000 : 4_000) / (40_075_017 * Math.cos((row[0] * Math.PI) / 180)), votes: 0 };
    row.spot = spot;
    heads.add(word.slice(0, 2));
    named.set(word, [...(named.get(word) ?? []), spot]);
  }
}
for (const p of places) {
  for (let i = 0; i + 1 < p.key.length; i++) {
    if (!heads.has(p.key.slice(i, i + 2))) continue;
    for (let j = i + 2; j <= Math.min(p.key.length, i + 14); j++)
      for (const spot of named.get(p.key.slice(i, j)) ?? []) if (Math.hypot(spot.x - p.x, spot.y - p.y) < spot.reach) spot.votes++;
  }
}
/** 駅の名前は町の名前でもあるので、ほかの場所より多く出てくる */
const fameOf = (kind, name, votes) => {
  if ((kind === 'gate' && !/(?:IC|SA|PA|JCT)$/.test(name)) || (kind === 'port' && !/[港場]$/.test(name))) return 0; // 「横須賀」のように町の名前だけのもの
  return (kind === 'station' || kind === 'gate' ? [8, 40, 150] : [3, 10, 30]).filter((n) => votes >= n).length;
};
/** 外国語の地図にも名前が載っている所ほど有名とみなす。駅は、どこもたくさんの言葉で載っているので数えない。 */
const renownOf = (kind, languages) => (kind === 'station' ? 0 : [1, 2, 4].filter((n) => languages >= n).length);
/** 同じ名前がいくつもあるときは、いちばん有名なものだけを呼び名で探せるようにする。 */
const best = new Map();
for (const row of Object.values(spots).flat()) {
  const name = sideless(row[2]);
  if (CALLED[name] && !(best.get(name)?.spot.votes >= row.spot.votes)) best.set(name, row);
}

const byCell = new Map();
for (const p of places) {
  const cell = `${Math.floor(p.x * 2 ** 14)},${Math.floor(p.y * 2 ** 14)}`; // 約2km
  const list = byCell.get(cell);
  if (list) list.push(p);
  else byCell.set(cell, [p]);
}
const cityAt = ({ x, y }) => {
  const [cx, cy] = [Math.floor(x * 2 ** 14), Math.floor(y * 2 ** 14)];
  for (let r = 1; r < 8; r++) {
    let best = null;
    let away = Infinity;
    for (let i = -r; i <= r; i++)
      for (let j = -r; j <= r; j++)
        for (const p of byCell.get(`${cx + i},${cy + j}`) ?? []) {
          const d = Math.hypot(p.x - x, p.y - y);
          if (d < away) [best, away] = [p, d];
        }
    if (best) return best.city;
  }
  return -1; // 近くに何もない山や島
};
const used = new Map([['', 0]]);
for (const [kind, rows] of Object.entries(spots)) {
  spots[kind] = rows.map((row) => {
    const [y, x, name, reading, languages] = row;
    const city = cityAt(project(y, x));
    const place = city < 0 ? '' : `${cities[city][0]} ${cities[city][1]}`;
    if (!used.has(place)) used.set(place, used.size);
    if (best.get(sideless(name)) === row) return [y, x, name, [reading, CALLED[sideless(name)]].filter(Boolean).join(' '), used.get(place), 3];
    return [y, x, name, reading, used.get(place), Math.max(fameOf(kind, name, row.spot?.votes ?? 0), renownOf(kind, languages))];
  });
}
writeFileSync(`${root}public/lights/spots.json`, JSON.stringify({ cities: [...used.keys()], spots }));
console.log(Object.entries(spots).map(([kind, rows]) => `${kind} ${rows.length}`).join(', '));
if (process.argv.includes('--spots')) process.exit();

/* ---------- 地図に出しはじめるズーム ---------- */
/**
 * 目立つものから順に、間が空いている所へ置いていく。店の少ない所では小さな店も早くから出て、
 * 混んでいる所では大きな目印だけになる。level 0〜4 = ズーム 14〜18
 */
const EARLIEST = [0, 0, 1, 1, 2, 3, 3];
const GAP = 48; // px
const onMap = places.filter((p) => p.rank < 7).sort((a, b) => a.rank - b.rank || b.fame - a.fame || a.key.length - b.key.length);
{
  let rest = onMap;
  const placed = [];
  for (let level = 0; level < 4; level++) {
    const size = GAP / (512 * 2 ** (14 + level));
    const cells = new Map();
    const cellOf = (x, y) => Math.floor(y / size) * 2 ** 26 + Math.floor(x / size);
    const add = (p) => {
      const c = cellOf(p.x, p.y);
      const list = cells.get(c);
      if (list) list.push(p);
      else cells.set(c, [p]);
    };
    const free = (p) => {
      const c = cellOf(p.x, p.y);
      for (const dy of [-(2 ** 26), 0, 2 ** 26])
        for (const dx of [-1, 0, 1]) for (const q of cells.get(c + dy + dx) ?? []) if (Math.hypot(p.x - q.x, p.y - q.y) < size) return false;
      return true;
    };
    placed.forEach(add);
    const later = [];
    for (const p of rest) {
      if (EARLIEST[p.rank] <= level && free(p)) {
        p.level = level;
        placed.push(p);
        add(p);
      } else later.push(p);
    }
    rest = later;
    console.log(`ズーム ${14 + level} から出すもの ${placed.length.toLocaleString()} 件`);
  }
  for (const p of rest) p.level = 4;
}

/* ---------- 区切る ---------- */
/** 四分木で、混んでいる所ほど細かく区切る。 */
function split(list, z, x, y, found) {
  if (list.length === 0) return;
  if (list.length <= FULL || z === 18) {
    found.push({ z, x, y, list });
    return;
  }
  const scale = 2 ** (z + 1);
  const four = [[], [], [], []];
  for (const p of list) four[(Math.floor(p.y * scale) - y * 2) * 2 + Math.floor(p.x * scale) - x * 2].push(p);
  four.forEach((part, i) => split(part, z + 1, x * 2 + (i & 1), y * 2 + (i >> 1), found));
}
const blocks = [];
split(places.filter((p) => p.rank < 7), 0, 0, 0, blocks); // 地図に出すもの
const shown = blocks.length;
split(places.filter((p) => p.rank === 7), 0, 0, 0, blocks); // 検索だけに使うもの

/* ---------- 詰める ---------- */
rmSync(out, { recursive: true, force: true });
const base = `${out}${release}/`;
for (const part of ['p', 'w', 'c', 'k']) mkdirSync(`${base}${part}`, { recursive: true });

/** 言葉・チェーン・種類 → 組の番号の一覧 */
const [index, byChain, byKind] = [new Map(), new Map(), new Map()];
const cityKeys = meta.cities.map(([, city]) => key(city));
let group = 0;
let size = 0;
for (const [n, { z, x, y, list }] of blocks.entries()) {
  list.sort((a, b) => a.chain - b.chain || a.kind - b.kind || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
  const towns = [...new Set(list.map((p) => `${p.city}\t${p.town}`))];
  const townNumber = new Map(towns.map((t, i) => [t, i]));
  const scale = 2 ** z;
  const count = list.length;
  const at = new Uint16Array(count * 2);
  const [kinds, marks, levels] = [new Uint8Array(count), new Uint8Array(count), new Uint8Array(count)];
  const [chains, spots] = [new Uint16Array(count), new Uint16Array(count)];
  list.forEach((p, i) => {
    at[i] = Math.min(65535, (p.x * scale - x) * 65536);
    at[count + i] = Math.min(65535, (p.y * scale - y) * 65536);
    kinds[i] = p.kind;
    marks[i] = p.rank | (p.fame << 4) | (p.doubt << 6);
    levels[i] = p.level;
    chains[i] = p.chain;
    spots[i] = townNumber.get(`${p.city}\t${p.town}`);
    const here = group + Math.floor(i / GROUP);
    const add = (lists, entry) => {
      const known = lists.get(entry);
      if (!known) lists.set(entry, [here]);
      else if (known.at(-1) !== here) known.push(here);
    };
    if (p.name) for (const pair of pairs(p.key)) add(index, tokenOf(pair));
    for (const pair of pairs(cityKeys[p.city] + key(p.town))) add(index, tokenOf(`@${pair}`));
    if (p.chain) add(byChain, p.chain - 1);
    add(byKind, p.kind);
  });
  const file = pack([new Uint16Array([count, towns.length]), at, chains, spots, kinds, marks, levels, text([...towns, ...list.map((p) => p.name)])]);
  writeFileSync(`${base}p/${n}.bin`, file);
  size += file.length;
  group += Math.ceil(count / GROUP);
}
console.log(`区画 ${blocks.length}（地図 ${shown}） 組 ${group} 合計 ${(size / 1e6).toFixed(1)} MB 平均 ${(size / blocks.length / 1000).toFixed(1)} KB`);

/* ---------- 索引 ---------- */
/** 間隔を Rice 符号で書く。[番号の差] を、上の桁は 1 の並び、下の桁は k ビットで表す。 */
function rice(list, bits) {
  const k = Math.max(0, Math.floor(Math.log2(Math.max(1, (group / list.length) * 0.7))));
  const start = bits.length;
  bits.number(k, 5);
  let last = -1;
  for (const id of list) {
    const gap = id - last - 1;
    last = id;
    bits.ones(gap >> k);
    bits.number(gap & ((1 << k) - 1), k);
  }
  return bits.length - start;
}
class Bits {
  bytes = new Uint8Array(1 << 16);
  length = 0;
  #room(more) {
    if ((this.length + more) >> 3 < this.bytes.length - 8) return;
    const bigger = new Uint8Array(this.bytes.length * 2 + (more >> 3));
    bigger.set(this.bytes);
    this.bytes = bigger;
  }
  number(value, width) {
    this.#room(width);
    for (let i = width - 1; i >= 0; i--, this.length++) if ((value >> i) & 1) this.bytes[this.length >> 3] |= 128 >> (this.length & 7);
  }
  ones(count) {
    this.#room(count + 1);
    for (let i = 0; i < count; i++, this.length++) this.bytes[this.length >> 3] |= 128 >> (this.length & 7);
    this.length++;
  }
  done() {
    return this.bytes.slice(0, (this.length + 7) >> 3);
  }
}
const shards = Array.from({ length: SHARDS }, () => []);
for (const [token, list] of index) shards[token % SHARDS].push([token, list]);
let words = 0;
let biggest = 0;
for (const [n, entries] of shards.entries()) {
  entries.sort((a, b) => a[0] - b[0]);
  const bits = new Bits();
  const lengths = entries.map(([, list]) => rice(list, bits));
  const file = pack([
    new Uint32Array([entries.length]),
    Uint32Array.from(entries, ([token]) => token),
    Uint32Array.from(entries, ([, list]) => list.length),
    Uint32Array.from(lengths),
    bits.done(),
  ]);
  writeFileSync(`${base}w/${n}.bin`, file);
  words += file.length;
  biggest = Math.max(biggest, file.length);
}
for (const [name, lists] of [['c', byChain], ['k', byKind]]) {
  for (const [n, list] of lists) {
    const bits = new Bits();
    rice(list, bits);
    const file = pack([new Uint32Array([list.length]), bits.done()]);
    writeFileSync(`${base}${name}/${n}.bin`, file);
    words += file.length;
  }
}
console.log(`索引 ${index.size.toLocaleString()} 語 合計 ${(words / 1e6).toFixed(1)} MB 平均 ${(words / SHARDS / 1000).toFixed(1)} KB 最大 ${(biggest / 1000).toFixed(1)} KB`);

/* ---------- 一覧 ---------- */
const n = blocks.length;
const list = pack([
  new Uint32Array([n, shown]),
  Uint32Array.from(blocks, (b) => b.x),
  Uint32Array.from(blocks, (b) => b.y),
  Uint16Array.from(blocks, (b) => b.list.length),
  Uint8Array.from(blocks, (b) => b.z),
  Buffer.from(JSON.stringify({ chains: meta.chains.map((c) => [c.name, kindNumber.get(c.kind), ...c.called]), cities })),
]);
writeFileSync(`${base}list.bin`, list);
// 端末は一度読んだものを取っておくので、中身が変わったらフォルダの名前も変える
const files = readdirSync(base, { recursive: true, withFileTypes: true }).filter((f) => f.isFile()).map((f) => `${f.parentPath.replace(/\/?$/, '/')}${f.name}`).sort(); // prettier-ignore
const hash = createHash('sha256');
let bytes = 0;
for (const file of files) {
  const content = readFileSync(file);
  hash.update(file.slice(base.length)).update(content);
  bytes += content.length;
}
const version = `${release}-${hash.digest('hex').slice(0, 6)}`;
renameSync(base, `${out}${version}`);
writeFileSync(`${root}src/lib/osm/shops.json`, `${JSON.stringify({ version })}\n`);
const licence = (name) => readFileSync(new URL(`./licenses/${name}.txt`, import.meta.url), 'utf8').trim();
writeFileSync(
  `${out}LICENSE.txt`,
  `Shops and facilities in Japan (${version}/)

Compiled from the open datasets below, with changes: names were tidied, categories simplified,
duplicates merged, town names added, and entries that look closed or misplaced left out.
It contains no OpenStreetMap data. Shops may have closed or moved since.

1. Overture Maps Foundation, places theme, release ${meta.release}
   https://overturemaps.org  https://docs.overturemaps.org/attribution
   - Meta, Microsoft, Uberall, PinMeTo, DAC, OpenTravel Alliance:
     Community Data License Agreement - Permissive - Version 2.0 (text below)
   - Foursquare Open Source Places: Copyright 2024 Foursquare Labs, Inc. All rights reserved.
     Licensed under the Apache License, Version 2.0 (text below)
     https://opensource.foursquare.com/places-notice-txt/
   - AllThePlaces (https://alltheplaces.xyz): CC0 1.0
2. Town names: Geolonia 住所データ, https://github.com/geolonia/japanese-addresses
   CC BY 4.0, https://creativecommons.org/licenses/by/4.0/deed.ja
   国土交通省「位置参照情報」と日本郵便「郵便番号データ」をもとに、株式会社 Geolonia が作成したもの

You may use this compilation under the same terms.

${'-'.repeat(80)}

${licence('CDLA-Permissive-2.0')}

${'-'.repeat(80)}

${licence('Apache-2.0')}
`,
);
console.log(`${version}: 一覧 ${(list.length / 1000).toFixed(1)} KB 全部で ${files.length} ファイル ${(bytes / 1e6).toFixed(1)} MB`);
