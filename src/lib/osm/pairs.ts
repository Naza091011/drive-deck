/** 言葉の索引の作り方。データを作るとき（scripts/places.mjs）と検索するときで、同じものを使う。 */

/** 索引は、区画の中の16件ずつを1組として数える。 */
export const GROUP = 16;
/** 索引を分けて入れるファイルの数 */
export const SHARDS = 1024;

/** 名前の始まりと終わり。「^東」「京$」のような並びも索引に入れて、先頭や全体の一致を見分ける。 */
const [START, END] = ['^', '$'];

/** 「東京駅」→ ^東・東京・京駅・駅$ */
export function pairs(word: string): Set<string> {
  const found = new Set<string>();
  if (!word) return found;
  const all = START + word + END;
  for (let i = 0; i + 1 < all.length; i++) found.add(all.slice(i, i + 2));
  return found;
}

/** 言葉を32ビットの番号にする（FNV-1a）。番号を SHARDS で割った余りが、入っているファイルになる。 */
export function tokenOf(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    hash = Math.imul(hash ^ (code & 255), 0x01000193);
    hash = Math.imul(hash ^ (code >> 8), 0x01000193);
  }
  hash ^= hash >>> 15;
  return Math.imul(hash, 0x2c1b3c6d) >>> 0;
}
