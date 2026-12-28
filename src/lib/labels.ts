import { formatAddress } from './format';
import { distanceM, type LatLng } from './geo';
import { key as nameKey } from './osm/key';
import { placeKey, type Place } from './places';
import { createStore, storage, useStore } from './store';
import { openZip } from './zip';

/**
 * 自分で名前を付けた場所（自宅・職場・友達の家など）。この端末にだけ保存する。
 * この画面で付けるほか、Google マップで付けたものも取り込める。Google から直接受け取る仕組みは、日本のアカウントでは
 * まだ使えないので、Google の公式の書き出し（データ エクスポート）のファイルを選んでもらう。
 * https://support.google.com/accounts/answer/14452558
 */
export interface Label extends LatLng {
  name: string;
  address?: string;
  kind?: 'home' | 'work';
  /** この画面で付けたもの。Google から取り込み直しても残す。 */
  own?: true;
}
interface Saved {
  /** Google から取り込んだ時刻。取り込んでいなければ null。 */
  at: number | null;
  labels: Label[];
  /** 最後に作った控え。digest がいまのラベルと違えば、控えを作ったあとに変わっている。 */
  backup?: { at: number; digest: string };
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
export const getLabels = (): Label[] => store.get()?.labels ?? NONE;
export const useLabels = (): Label[] => useStore(store)?.labels ?? NONE;
export const useLabelsDate = (): number | null => useStore(store)?.at ?? null;

function save(next: Saved | null): void {
  const saved = next?.labels.length ? next : null;
  store.set(saved);
  if (saved) storage.write(KEY, saved);
  else storage.remove(KEY);
}

/** 変えた後の一覧を保存して、元に戻すための関数を返す。 */
function change(labels: Label[], at = store.get()?.at ?? null): () => void {
  const before = store.get();
  save({ ...before, at, labels });
  return () => save(before);
}

/** その場所に付いているラベル。同じ建物に2つあるときは、名前も同じほう。 */
export function labelAt(labels: Label[], place: Place): Label | undefined {
  const here = labels.filter((label) => placeKey(label) === placeKey(place));
  return here.find(({ name }) => name === place.name) ?? here[0];
}

export const tidyName = (text: string): string => text.replace(/\s+/g, ' ').trim();
export const kindOf = (name: string): Label['kind'] => (name === '自宅' ? 'home' : name === '職場' ? 'work' : undefined);

/** 場所に名前を付ける。もう付いていれば、名前を直す。「自宅」と「職場」は1つだけなので、前の場所から移す。 */
export function putLabel(place: Place, name: string): () => void {
  const { lat, lng, address } = place;
  const kind = kindOf(name);
  const old = labelAt(getLabels(), place);
  const label: Label = { name, lat, lng, ...(address && { address }), ...(kind && { kind }), own: true };
  void navigator.storage?.persist?.().catch(() => false); // ここにしかないので、端末の空きが減っても消さないように頼む
  return change([...getLabels().filter((l) => l !== old && !(kind && l.kind === kind)), label]);
}

export const removeLabel = (label: Label): (() => void) => change(getLabels().filter((l) => l !== label));

const own = () => getLabels().filter((label) => label.own);

/** いまあるものに、ないものだけを足す。場所や「自宅」「職場」が重なれば、いまあるほうを使う。 */
const merge = (kept: Label[], found: Label[]): Label[] => [
  ...kept,
  ...found.filter((label) => !labelAt(kept, label) && !(label.kind && kept.some(({ kind }) => kind === label.kind))),
];

/** Google から取り込んだものを入れ替える。この画面で付けたものは残す。 */
export const importLabels = (found: Label[]): void => void change(merge(own(), found), Date.now());

/** Google から取り込んだものだけを消す。 */
export const forgetImported = (): void => void change(own(), null);

const digest = (labels: Label[]): string => labels.map((label) => `${placeKey(label)} ${label.name}`).sort().join('\n');

/** 最後に作った控えの時刻と、いまのラベルが全部入っているか。 */
export function useBackup(): { at: number; complete: boolean } | null {
  const saved = useStore(store);
  return saved?.backup ? { at: saved.backup.at, complete: saved.backup.digest === digest(saved.labels) } : null;
}

/** 控えのファイルを作り、handOver で渡す。途中でやめたら false。 */
export async function backUpLabels(handOver: (file: File) => Promise<boolean>): Promise<boolean> {
  const { at: imported = null, labels = NONE } = store.get() ?? {};
  const made = Date.now();
  // Google の書き出しと同じ形（GeoJSON）なので、同じ読み方で戻せる
  const features = labels.map(({ lat, lng, name, address, own }) => ({
    type: 'Feature',
    geometry: { type: 'Point', coordinates: [lng, lat] },
    properties: { name, address, own },
  }));
  const text = JSON.stringify({ type: 'FeatureCollection', driveDeck: { made, imported }, features }, null, 2);
  const day = new Date(made).toLocaleDateString('sv-SE'); // 2026-01-31 の形になる
  if (!(await handOver(new File([text], `Drive Deckのラベル ${day}.json`, { type: 'application/json' })))) return false;
  const saved = store.get();
  save(saved && { ...saved, backup: { at: made, digest: digest(labels) } });
  return true;
}

/** 控えから戻す。いまあるラベルは残す。足した数と、元に戻すための関数を返す。 */
export function restoreLabels(found: Label[], { made, imported }: Backup): { added: number; undo(): void } {
  const before = getLabels();
  const undo = change(merge(before, found), store.get()?.at ?? imported);
  const saved = store.get();
  if (!saved?.backup || saved.backup.at < made) save(saved && { ...saved, backup: { at: made, digest: digest(found) } });
  return { added: getLabels().length - before.length, undo };
}

/** 画面にそのまま出せる説明 */
export class LabelFileError extends Error {}

export interface LabelFile {
  labels: Label[];
  /** ファイルに場所が入っていなくて、使えないラベルの数 */
  skipped: number;
  /** Google の書き出しではなく、この画面で作った控えのとき */
  backup?: Backup;
}
interface Backup {
  made: number;
  /** 控えを作ったときの、Google から取り込んだ時刻 */
  imported: number | null;
}

/** 控えか、Google の書き出し（ZIP のままでも、中の JSON でもよい）からラベルを読む。 */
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
  properties?: { name?: unknown; address?: unknown; own?: unknown } | null;
}

/** ラベルの一覧でなければ null。 */
export function parseLabels(text: string): LabelFile | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  const { features, driveDeck } = (data ?? {}) as { features?: unknown; driveDeck?: Backup };
  if (!Array.isArray(features)) return null;
  const named = (features as (Feature | null)[]).filter((f) => typeof f?.properties?.name === 'string' && f.properties.name.trim());
  const labels = named.flatMap((f) => toLabel(f!) ?? []);
  return labels.length > 0 ? { labels, skipped: named.length - labels.length, ...(driveDeck && { backup: driveDeck }) } : null;
}

function toLabel({ geometry, properties }: Feature): Label | null {
  const [lng, lat] = Array.isArray(geometry?.coordinates) ? (geometry.coordinates as unknown[]) : [];
  if (typeof lat !== 'number' || typeof lng !== 'number' || !(Math.abs(lat) <= 90 && Math.abs(lng) <= 180)) return null;
  if (lat === 0 && lng === 0) return null; // Google は、場所が分からないものをこう書く
  const own = properties?.own === true;
  const written = tidyName(String(properties?.name));
  const name = own ? written : /^home$/i.test(written) ? '自宅' : /^work$/i.test(written) ? '職場' : written; // Google の表示言語で変わる
  const address = typeof properties?.address === 'string' ? formatAddress(properties.address) : '';
  const kind = kindOf(name);
  return { name, lat, lng, ...(address && { address }), ...(kind && { kind }), ...(own && { own }) };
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
