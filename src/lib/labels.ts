import { formatAddress } from './format';
import { distanceM, type LatLng } from './geo';
import { key as nameKey } from './osm/search';
import { createStore, storage, useStore } from './store';
import { openZip } from './zip';

/**
 * Google マップで付けたラベル（自宅・職場・友達の家など）。
 * Google から直接受け取る仕組みは、日本のアカウントではまだ使えない。Google の公式の書き出し（データ エクスポート）の
 * ファイルを選んでもらい、中身をこの端末にだけ保存する。
 * https://support.google.com/accounts/answer/14452558
 */
export interface Label extends LatLng {
  name: string;
  address?: string;
  kind?: 'home' | 'work';
}
interface Saved {
  /** 取り込んだ時刻 */
  at: number;
  labels: Label[];
}

/** ラベルの印。24×24 の枠に描いた形。 */
export const SHAPES = {
  home: 'M12 3 2.6 11.3h2.8V20.5h4.9v-5.8h3.4v5.8h4.9v-9.2h2.8z',
  work: 'M9 3.5h6A1.5 1.5 0 0 1 16.5 5v2.5H20A1.5 1.5 0 0 1 21.5 9v3.2h-7.3V11H9.8v1.2H2.5V9A1.5 1.5 0 0 1 4 7.5h3.5V5A1.5 1.5 0 0 1 9 3.5zm.3 4h5.4V5.3H9.3zM2.5 13.9h7.3v1.3h4.4v-1.3h7.3V19A1.5 1.5 0 0 1 20 20.5H4A1.5 1.5 0 0 1 2.5 19z',
  place: 'M6.5 3h11A1.5 1.5 0 0 1 19 4.5V21l-7-4.7L5 21V4.5A1.5 1.5 0 0 1 6.5 3z',
};
export const shapeOf = ({ kind }: Pick<Label, 'kind'>) => SHAPES[kind ?? 'place'];

/** 書き出す内容に「マップ」だけを選んだ状態で開く。書き方は https://support.google.com/accounts/answer/3024190 */
export const EXPORT_PAGE = 'https://takeout.google.com/settings/takeout/custom/maps';

const KEY = 'drive-deck.labels';
/** ラベルのファイルは小さい。何百MBにもなる行動の記録などは開かない。 */
const MAX_BYTES = 5_000_000;
const MAX_FILES = 500;

const store = createStore<Saved | null>(storage.read<Saved>(KEY));
const NONE: Label[] = [];
export const useLabels = (): Label[] => useStore(store)?.labels ?? NONE;
export const useLabelsDate = (): number | null => useStore(store)?.at ?? null;

export function saveLabels(labels: Label[]): void {
  const saved = { at: Date.now(), labels };
  store.set(saved);
  storage.write(KEY, saved);
}

export function forgetLabels(): void {
  store.set(null);
  storage.remove(KEY);
}

/** 画面にそのまま出せる説明 */
export class LabelFileError extends Error {}

export interface LabelFile {
  labels: Label[];
  /** ファイルに場所が入っていなくて、使えないラベルの数 */
  skipped: number;
}

/** 書き出したファイル（ZIP のままでも、中の JSON でもよい）からラベルを読む。 */
export async function readLabels(file: Blob): Promise<LabelFile> {
  const entries = await openZip(file);
  if (!entries) {
    const found = file.size <= MAX_BYTES ? parseLabels(await file.text()) : null;
    if (found) return found;
    throw new LabelFileError('このファイルからは読み取れませんでした。「takeout-」で始まるファイルを、開かずにそのまま選んでください。');
  }
  // 中の名前は Google の表示言語で変わるので、それらしい名前のものから順に、中身で見分ける
  const files = entries.filter((e) => /\.json$/i.test(e.name) && e.size <= MAX_BYTES);
  const likely = files.filter((e) => /label|ラベル/i.test(e.name));
  for (const entry of [...likely, ...files.filter((e) => !likely.includes(e))].slice(0, MAX_FILES)) {
    const found = parseLabels(await entry.text());
    if (found) return found;
  }
  throw new LabelFileError('このファイルに、ラベルは入っていませんでした。書き出すときに「マップ」を選んでください。「マップ（マイプレイス）」や「保存済み」には、ラベルは入りません。');
}

interface Feature {
  geometry?: { coordinates?: unknown } | null;
  properties?: { name?: unknown; address?: unknown } | null;
}

/** ラベルの一覧でなければ null。 */
export function parseLabels(text: string): LabelFile | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const { features } = (data ?? {}) as { features?: unknown };
  if (!Array.isArray(features)) return null;
  const named = (features as (Feature | null)[]).filter((f) => typeof f?.properties?.name === 'string' && f.properties.name.trim());
  const labels = named.flatMap((f) => toLabel(f!) ?? []);
  return labels.length > 0 ? { labels, skipped: named.length - labels.length } : null;
}

function toLabel({ geometry, properties }: Feature): Label | null {
  const [lng, lat] = Array.isArray(geometry?.coordinates) ? (geometry.coordinates as unknown[]) : [];
  if (typeof lat !== 'number' || typeof lng !== 'number' || !(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return null;
  if (lat === 0 && lng === 0) return null; // Google は、場所が分からないものをこう書く
  const name = String(properties?.name).replace(/\s+/g, ' ').trim();
  const address = typeof properties?.address === 'string' ? formatAddress(properties.address) : '';
  const kind = /^(home|自宅)$/i.test(name) ? 'home' : /^(work|職場)$/i.test(name) ? 'work' : undefined;
  return { name: kind === 'home' ? '自宅' : kind === 'work' ? '職場' : name, lat, lng, ...(address && { address }), ...(kind && { kind }) };
}

/** 自宅・職場・近い順 */
export function arrange(labels: Label[], near: LatLng | null): Label[] {
  const order = ({ kind }: Label) => (kind === 'home' ? 0 : kind === 'work' ? 1 : 2);
  return [...labels].sort((a, b) => order(a) - order(b) || (near ? distanceM(near, a) - distanceM(near, b) : 0));
}

/** 名前か住所に、打った文字が入っているもの */
export function findLabels(labels: Label[], query: string): Label[] {
  const wanted = nameKey(query);
  return wanted ? labels.filter(({ name, address = '' }) => nameKey(name).includes(wanted) || nameKey(address).includes(wanted)) : [];
}
