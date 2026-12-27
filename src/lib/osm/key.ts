/**
 * 名前を比べるための形。店のデータを作るとき（scripts/places.mjs）と、検索するときの両方で使う。
 * ここを変えたら、データも作り直すこと。
 */

/** 読み方や書き方が違うだけの言葉。左を右にそろえる（右は、ひらがなにして長音を除いた後の形）。 */
const SAME: [RegExp, string][] = [
  [/珈琲|coffee/g, 'こひ'],
  [/cafe/g, 'かふえ'],
  [/拉麺|らあめん|らあ麺|ら麺/g, 'らめん'],
  [/寿司|寿し|鮨/g, 'すし'],
  [/蕎麦/g, 'そば'],
  [/やきとり|焼き鳥|焼とり/g, '焼鳥'],
  [/焼き/g, '焼'],
  [/お寺/g, '寺'],
  [/さびすえりあ/g, 'sa'],
  [/ぱきんぐえりあ/g, 'pa'],
  [/いんた(?:ちえんじ)?$/, 'ic'],
  [/じやんくしよん$/, 'jct'],
];
const OLD = '髙﨑嵜濱濵澤邊邉齋齊斎廣國圓櫻榮龍冨嶋嶌藏壽鐵寶惠德黑鷗篭檜麵鹽舘學會驛縣灣埼嚴峯瀧條眞繩嶽萬與彌龜佛應團總營關傳來淺當豐蟲單辨辯埜渕舖﨟';
const NEW = '高崎崎浜浜沢辺辺斉斉斉広国円桜栄竜富島島蔵寿鉄宝恵徳黒鴎籠桧麺塩館学会駅県湾崎厳峰滝条真縄岳万与弥亀仏応団総営関伝来浅当豊虫単弁弁野淵舗臈';
const KANJI = new Map([...OLD].map((c, i) => [c, [...NEW][i]!]));
const SMALL = new Map([...'ぁぃぅぇぉっゃゅょゎゕゖ'].map((c, i) => [c, [...'あいうえおつやゆよわかけ'][i]!]));
const V: Record<string, string> = { ゔぁ: 'ば', ゔぃ: 'び', ゔぇ: 'べ', ゔぉ: 'ぼ', ゔ: 'ぶ' };

/** 全角と半角をそろえ、空白を1つにする。 */
export const tidy = (text: string): string => text.normalize('NFKC').replace(/\s+/g, ' ').trim();

/** 「スターバックス コーヒー」→「すたばつくすこひ」、「茅ヶ崎」「茅ケ崎」→「茅が崎」 */
export function key(text: string): string {
  let s = text
    .normalize('NFKC')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC');
  s = s
    .replace(/(?<=[\u3400-\u9fff々])(?:ヶ|[ケガ](?=[\u3400-\u9fff]))/g, 'が')
    .replace(/(?<=[\u3400-\u9fff々])[のノ](?=[\u3400-\u9fff])/g, '')
    .replace(/[\u30a1-\u30f6]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0x60))
    .replace(/ゔ[ぁぃぇぉ]?/g, (c) => V[c]!)
    .replace(/[^0-9a-z\u3041-\u3096\u3400-\u9fff々〆]/g, '')
    .replace(/[ぁぃぅぇぉっゃゅょゎゕゖ]/g, (c) => SMALL.get(c)!)
    .replace(/[\u3400-\u9fff]/g, (c) => KANJI.get(c) ?? c);
  for (const [other, usual] of SAME) s = s.replace(other, usual);
  return s;
}

/** 「海老名SA (上り)」→「海老名SA」 */
export const sideless = (name: string): string => name.replace(/ \([上下内外集]\S*\)$/, '');

/** 読みを比べるための形。「とうきょう」と「ときょ」のような、のばす音の違いをならす。 */
export const sound = (key: string): string => key.replace(/(?<=[おこそとのほもよろごぞどぼぽうくすつぬふむゆるぐずづぶぷ])[うお]/g, '');
