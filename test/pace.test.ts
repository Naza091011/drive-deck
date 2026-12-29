import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { advancePace, EVEN, pausePace, secondsLeft, type Pace } from '../src/lib/osm/pace';
import { readRoute, secondsAt, type ApiRoute, type Guide } from '../src/lib/osm/route';

/** 10 km を20分で走る道。後ろの半分を高速にもできる。 */
const road = (highways: Guide['highways'] = []): Guide => ({
  steps: [],
  along: [0, 10_000],
  clock: [
    [0, 0],
    [10_000, 1200],
  ],
  highways,
  tunnels: [],
  lights: null,
});

/** 1秒ごとに位置が届く中を、計算の `slow` 倍の時間をかけて from から to まで走る。 */
function ride(guide: Guide, from: number, to: number, slow: number, before: { pace: Pace; time: number } = { pace: EVEN, time: 0 }) {
  let { pace, time } = before;
  for (let at = from; at < to; time += 1000) {
    pace = advancePace(pace, guide, at, time);
    at += 10_000 / 1200 / slow;
  }
  return { pace: advancePace(pace, guide, to, time), time };
}
const minutesLeft = (guide: Guide, at: number, pace: Pace) => secondsLeft(guide, at, pace) / 60;

describe('到着時刻の見積もり直し', () => {
  it('計算どおりに走っていれば、残り時間は計算のまま', () => {
    expect(minutesLeft(road(), 0, EVEN)).toBe(20);
    expect(minutesLeft(road(), 5_000, ride(road(), 0, 5_000, 1).pace)).toBeCloseTo(10, 1);
  });

  it('のろのろ運転が続くほど、残りの時間を長く見積もる', () => {
    const guide = road();
    const early = ride(guide, 0, 1_000, 2);
    const later = ride(guide, 1_000, 5_000, 2, early);
    expect(minutesLeft(guide, 1_000, early.pace)).toBeGreaterThan(18.5); // 計算では18分
    expect(minutesLeft(guide, 5_000, later.pace)).toBeCloseTo(14, 0); // 計算では10分。このまま続けば20分
    // 流れ出したら、だんだん計算に戻る
    const freed = ride(guide, 5_000, 9_000, 1, later);
    expect(freed.pace.road.spent / freed.pace.road.planned).toBeLessThan(later.pace.road.spent / later.pace.road.planned);
  });

  it('すいていて速く進めば、短く見積もる', () => {
    expect(minutesLeft(road(), 5_000, ride(road(), 0, 5_000, 0.7).pace)).toBeLessThan(9.2);
  });

  it('街の混み具合を、この先の高速に当てはめない', () => {
    const guide = road([[5_000, 10_000]]);
    const { pace } = ride(guide, 0, 4_900, 2);
    expect(minutesLeft(guide, 5_000, pace)).toBeCloseTo(10, 5);
    expect(minutesLeft(guide, 4_000, pace)).toBeGreaterThan(12.5); // 一般道の残り2分だけが延びる
    expect(minutesLeft(guide, 4_000, pace)).toBeLessThan(13);
  });

  it('休憩しても、先の時間を何倍にもしない', () => {
    const guide = road();
    let { pace, time } = ride(guide, 0, 5_000, 1);
    for (let s = 0; s < 40 * 60; s++) pace = advancePace(pace, guide, 5_000, (time += 1000));
    ({ pace } = ride(guide, 5_000, 6_000, 1, { pace, time }));
    expect(minutesLeft(guide, 6_000, pace)).toBeLessThan(8.5); // 計算では8分
  });

  it('位置が届かなかった間は、かかった時間に数えない', () => {
    const guide = road();
    const { pace, time } = ride(guide, 0, 3_000, 1);
    // 3 km から 4 km までのどこかで、30分休んでいたかもしれない
    const after = ride(guide, 4_000, 6_000, 1, { pace, time: time + 30 * 60_000 });
    expect(minutesLeft(guide, 6_000, after.pace)).toBeCloseTo(8, 1);
  });

  it('位置が先へ飛んでも、時刻が戻っても、狂わない', () => {
    const guide = road();
    const { pace, time } = ride(guide, 0, 2_000, 1);
    const jumped = advancePace(pace, guide, 7_000, time + 1000);
    expect(minutesLeft(guide, 7_000, jumped)).toBeCloseTo(6, 1);
    expect(minutesLeft(guide, 7_000, advancePace(jumped, guide, 7_000, time - 60_000))).toBeCloseTo(6, 1);
  });

  it('道を引き直しても、混み具合は引き継ぐ', () => {
    const { pace, time } = ride(road(), 0, 5_000, 2);
    const other = road();
    const kept = advancePace(pausePace(pace), other, 0, time + 1000);
    expect(minutesLeft(other, 0, kept)).toBeGreaterThan(26); // 計算では20分
  });

  it('本物のルートでも、着くまでに残りが0になる', () => {
    const { guide } = readRoute(JSON.parse(readFileSync('test/fixtures/kamakura-kisarazu.json', 'utf8')) as ApiRoute);
    const total = guide.along.at(-1)!;
    let pace = EVEN;
    let before = Infinity;
    for (let at = 0; at <= total; at += 20) {
      pace = advancePace(pace, guide, at, secondsAt(guide, at) * 1000);
      const left = secondsLeft(guide, at, pace);
      expect(left).toBeLessThan(before + 1);
      before = left;
    }
    expect(secondsLeft(guide, total, pace)).toBe(0);
    expect(secondsLeft(guide, 0, pace) / secondsAt(guide, total)).toBeCloseTo(1, 1);
  });
});
