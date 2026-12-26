import { inside, isLeft, isRight, type Guide, type Light, type Step, type Turn } from './route';

/** 文の部品。strong は大きく出す数字。 */
export type Phrase = (string | { strong: string })[];

export interface Cue {
  step: Step;
  /** そこまでの道のり（m） */
  distance: number;
  /** そこまでにある信号の数（曲がる所の信号も数える） */
  lights: number;
  /** 曲がる所に信号があるか */
  atLight: boolean;
  phrase: Phrase;
  /** もうすぐなので目立たせる */
  near: boolean;
  /** すぐ続けて次があるとき、その案内 */
  then: { step: Step; phrase: Phrase } | null;
}

/** 曲がり角を過ぎてから、次の案内に切り替えるまで */
const PASSED_M = 12;

/** 信号のない、高速の中の分かれ道 */
const onMotorway = (step: Step) => step.highway && step.kind !== 'enter';

/** 信号と曲がり角の点は少しずれているので、この幅なら「その信号を曲がる」とみなす。 */
const lightAt = (step: Step, lights: Light[]): Light | undefined =>
  step.kind === 'arrive' || onMotorway(step) ? undefined : lights.find((l) => step.at >= l.at - 15 && step.at <= l.end + 35);

/** `from` から `step` までの信号を数える。 */
function count(step: Step, lights: Light[], from: number): { lights: number; atLight: boolean } {
  const own = lightAt(step, lights);
  const before = lights.filter((l) => l !== own && l.end + 5 > from && l.at < step.at).length;
  return { lights: before + (own ? 1 : 0), atLight: !!own };
}

const WORDS: Record<Turn, string> = {
  straight: 'まっすぐ',
  'slight-left': '斜め左',
  left: '左',
  'sharp-left': '左',
  'slight-right': '斜め右',
  right: '右',
  'sharp-right': '右',
  uturn: 'Uターン',
};

const sideOf = (turn: Turn): string => (isLeft(turn) ? '左' : isRight(turn) ? '右' : '');

/** 1つ・9つ・10個 */
const things = (n: number): Phrase => [{ strong: String(n) }, n < 10 ? 'つ' : '個'];
/** 次の信号 / 3つ目の信号 */
const nth = (n: number): Phrase => (n === 1 ? ['次の信号'] : [...things(n), '目の信号']);

/**
 * 「3つ目の信号を右」のような案内文を作る。
 * 曲がる所に信号がないときは「信号を2つ過ぎて右」と、通り過ぎる数で伝える。
 */
export function phrase(step: Step, lights: number, atLight: boolean): Phrase {
  const side = sideOf(step.turn);
  const word = WORDS[step.turn];
  const past: Phrase = lights > 0 && !atLight ? ['信号を', ...things(lights), '過ぎて'] : [];
  const plain = past.length === 0;

  switch (step.kind) {
    case 'turn':
      if (step.turn === 'uturn') return atLight ? [...nth(lights), 'でUターン'] : [...past, plain ? 'この先でUターン' : 'Uターン'];
      if (atLight) return [...nth(lights), `を${word}`];
      return plain ? [step.deadEnd ? `突き当たりを${word}` : `この先を${word}`] : [...past, word];
    case 'fork':
      if (step.highway) return [side ? `分岐を${side}へ` : '分岐をまっすぐ'];
      if (atLight) return [...nth(lights), `を${word}`];
      return plain ? [side ? `分かれ道を${side}へ` : '分かれ道をまっすぐ'] : [...past, side ? `${side}へ` : 'まっすぐ'];
    case 'side':
      return [...(atLight ? [...nth(lights), 'の先、'] : past), side ? `${side}の側道へ` : '側道へ'];
    case 'enter':
      if (atLight) return [...nth(lights), side ? `を${side}、高速の入口へ` : 'をまっすぐ、高速の入口へ'];
      if (plain) return [side ? `${side}の入口から高速へ` : 'まっすぐ高速の入口へ'];
      return [...past, side ? `${side}の入口へ` : '高速の入口へ'];
    case 'junction':
      return [side ? `分岐を${side}へ` : '分岐をまっすぐ'];
    case 'exit':
      return [side ? `${side}の出口へ` : 'まっすぐ出口へ'];
    case 'ring':
      if (!atLight && !plain) return [...past, 'ロータリーへ'];
      return step.count ? ['ロータリーの', ...things(step.count), '目の出口へ'] : ['ロータリーに入る'];
    case 'ring-exit':
      return ['ここで出る'];
    case 'arrive':
      return plain ? [side ? `目的地は${side}側` : 'まもなく目的地'] : [...past, '目的地'];
  }
}

export const plain = (parts: Phrase): string => parts.map((p) => (typeof p === 'string' ? p : p.strong)).join('');

/** いまの位置から見た、次の案内。目的地まで来ていれば null。 */
export function nextCue(guide: Guide, progress: number): Cue | null {
  const index = guide.steps.findIndex((s) => s.at + (s.kind === 'arrive' ? 0 : PASSED_M) > progress);
  const step = guide.steps[index];
  if (!step) return null;
  const lights = guide.lights ?? [];
  const distance = Math.max(0, step.at - progress);
  const counted = count(step, lights, progress);

  const after = guide.steps[index + 1];
  const gap = after ? after.at - step.at : Infinity;
  let then: Cue['then'] = null;
  if (after && after.kind !== 'ring-exit' && gap < (step.highway ? 700 : 250)) {
    const own = lightAt(step, lights);
    const next = count(after, lights.filter((l) => l !== own), step.at + PASSED_M);
    const close = next.lights === 0 && after.kind === 'turn' && !after.deadEnd;
    const words = after.kind === 'arrive' ? ['目的地'] : phrase(after, next.lights, next.atLight);
    then = { step: after, phrase: close ? [`すぐ${WORDS[after.turn]}`] : words };
  }

  return {
    step,
    distance,
    ...counted,
    phrase: phrase(step, counted.lights, counted.atLight),
    near: distance < (inside(guide.highways, progress) ? 350 : 90),
    then,
  };
}

/** 次に曲がる所までの信号に、手前から番号を振る（地図に出す）。 */
export function numberedLights(guide: Guide, progress: number): { at: number; n: number; turn: boolean }[] {
  const cue = nextCue(guide, progress);
  if (!cue || !guide.lights) return [];
  const own = lightAt(cue.step, guide.lights);
  return guide.lights
    .filter((l) => l === own || (l.end + 5 > progress && l.at < cue.step.at))
    .map((l, i) => ({ at: (l.at + l.end) / 2, n: i + 1, turn: l === own }));
}

/** 運転席から読みやすいように、近いほど細かく丸める。["250", "m"] */
export function roundDistance(meters: number): [value: string, unit: 'm' | 'km'] {
  if (meters >= 9_950) return [String(Math.round(meters / 1000)), 'km'];
  if (meters >= 975) return [(Math.round(meters / 100) / 10).toFixed(1), 'km'];
  const step = meters >= 300 ? 50 : 10;
  return [String(Math.round(meters / step) * step), 'm'];
}
