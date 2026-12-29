import { inside, secondsAt, type Guide } from './route';

/**
 * 走っている間の、残り時間の見積もり直し。
 *
 * この案内に使える渋滞の情報は、無料では手に入らない。かわりに、走ってきた分が計算の何倍かかったかを測って、残りにも掛ける。
 * 走り始めは計算どおりとみなし、長く走るほど、実際の進み具合を信じる。
 */
interface Flow {
  /** 実際にかかった秒数 */
  spent: number;
  /** 計算での秒数 */
  planned: number;
}

export interface Pace {
  /** 街の混み具合を高速に当てはめないように、分けて測る */
  road: Flow;
  highway: Flow;
  /** 測りかけの区切りの始まりと、最後に位置が届いた時刻（ミリ秒） */
  piece: { time: number; seconds: number; highway: boolean; seen: number } | null;
}

const NOTHING: Flow = { spent: 0, planned: 0 };
/** まだ何も測っていない（計算どおり） */
export const EVEN: Pace = { road: NOTHING, highway: NOTHING, piece: null };

/** 計算でこの秒数を進むごとに区切って測る */
const PIECE_S = 60;
/** 1区切りの遅れに上限をかける。休憩や短い渋滞が、この先もずっと続くと考えないため。 */
const SLOWEST = 2;
const FASTEST = 0.5;
/** 計算どおりに走った実績が、これだけあるものとして始める */
const TRUST_S = 15 * 60;
/** 古い区切りほど軽くする。街を抜けたら、街の混み具合を忘れる。 */
const FADE_S = 60 * 60;
/** これより長く位置が届かなかったときは、走っていたのか休んでいたのかわからないので、測り直す */
const UNSEEN_MS = 60_000;

/** 道の上にいる間、位置が届くたびに呼ぶ。`at` は出発点からの道のり（m）、`time` は位置を測った時刻。 */
export function advancePace(pace: Pace, guide: Guide, at: number, time: number): Pace {
  const seconds = secondsAt(guide, at);
  const highway = inside(guide.highways, at);
  const start = { time, seconds, highway, seen: time };
  const { piece } = pace;
  if (!piece || piece.highway !== highway || time < piece.seen || time - piece.seen > UNSEEN_MS) return { ...pace, piece: start };

  const planned = seconds - piece.seconds;
  if (planned < PIECE_S) return { ...pace, piece: { ...piece, seen: time } };
  if (planned > PIECE_S * 3) return { ...pace, piece: start }; // 先の道へ飛んだ

  const rate = Math.min(SLOWEST, Math.max(FASTEST, (time - piece.time) / 1000 / planned));
  const kind = highway ? 'highway' : 'road';
  const keep = Math.exp(-planned / FADE_S);
  const { spent, planned: before } = pace[kind];
  return { ...pace, [kind]: { spent: spent * keep + rate * planned, planned: before * keep + planned }, piece: start };
}

/** 道が変わったときは、測りかけの区切りだけを捨てる。 */
export const pausePace = (pace: Pace): Pace => (pace.piece ? { ...pace, piece: null } : pace);

const rateOf = ({ spent, planned }: Flow): number => (spent + TRUST_S) / (planned + TRUST_S);

/** `at` m の所から目的地までの秒数 */
export function secondsLeft(guide: Guide, at: number, pace: Pace): number {
  const between = (from: number, to: number) => (to > from ? secondsAt(guide, to) - secondsAt(guide, from) : 0);
  const all = between(at, guide.along.at(-1) ?? 0);
  const highway = guide.highways.reduce((sum, [from, to]) => sum + between(Math.max(from, at), to), 0);
  return Math.max(0, (all - highway) * rateOf(pace.road) + highway * rateOf(pace.highway));
}
