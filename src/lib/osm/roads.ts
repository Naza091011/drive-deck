import type { LatLng } from '../geo';

/**
 * 道を見比べるときの呼び名。Google マップや標識と照らし合わせられるように、よく知られた名前と番号を使う。
 */

/** 高速の番号だけが届いたときの名前。区間の途中で名前が変わる番号は、場所で決める。 */
const EXPRESSWAYS: Record<string, string | ((at: LatLng) => string)> = {
  E1: ({ lng }) => (lng > 136.93 ? '東名高速道路' : '名神高速道路'), // 小牧IC
  E1A: ({ lng }) => (lng > 137.2 ? '新東名高速道路' : lng > 136.58 ? '伊勢湾岸自動車道' : '新名神高速道路'), // 豊田東JCT・四日市JCT
  E2: '山陽自動車道',
  E2A: '中国自動車道',
  E3: '九州自動車道',
  E4: '東北自動車道',
  E5: '道央自動車道',
  E6: '常磐自動車道',
  E8: '北陸自動車道',
  E11: ({ lng }) => (lng > 133.57 ? '高松自動車道' : '松山自動車道'), // 川之江JCT
  E17: '関越自動車道',
  E18: '上信越自動車道',
  E19: ({ lat }) => (lat > 36.08 ? '長野自動車道' : '中央自動車道'), // 岡谷JCT
  E20: '中央自動車道',
  E26: ({ lat }) => (lat > 34.58 ? '近畿自動車道' : '阪和自動車道'), // 松原JCT
  E27: '舞鶴若狭自動車道',
  E28: '神戸淡路鳴門自動車道',
  E30: '瀬戸中央自動車道',
  E34: ({ lng }) => (lng > 130.53 ? '大分自動車道' : '長崎自動車道'), // 鳥栖JCT
  E38: '道東自動車道',
  E41: '東海北陸自動車道',
  E49: '磐越自動車道',
  E50: '北関東自動車道',
  B: '首都高速湾岸線',
  C1: '首都高速都心環状線',
  C2: ({ lng }) => (lng > 138 ? '首都高速中央環状線' : '名古屋第二環状自動車道'),
  C3: ({ lng }) => (lng > 138 ? '東京外環自動車道' : '東海環状自動車道'),
  C4: '圏央道',
  CA: '東京湾アクアライン',
};

/** `name` は日本語の道の名前（なければ undefined）、`refs` は「E1; 246」のような番号の並び */
export function callRoad(name: string | undefined, refs: string | undefined, at: LatLng): string {
  const ref = refs?.split('; ').find((r) => !r.startsWith('AH')); // AH1 などはアジアハイウェイの番号
  const numbered = /^\d+$/.test(ref ?? '');
  if (name) return numbered && !/\d/.test(name) ? `${name}(${ref}号)` : name;
  if (!ref) return '';
  if (numbered) return `${ref}号`;
  const known = EXPRESSWAYS[ref];
  return typeof known === 'function' ? known(at) : (known ?? `高速${ref}`);
}
