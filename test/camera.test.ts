import { describe, expect, it } from 'vitest';
import { turnBy } from '../src/lib/osm/camera';

describe('地図の回し方', () => {
  it('近いほうへ回る', () => {
    expect(turnBy(10, 350)).toBe(-20);
    expect(turnBy(350, 10)).toBe(20);
    expect(turnBy(0, 180)).toBe(-180);
  });

  it('同じ向きに何周もした後でも、一周以上は回らない', () => {
    expect(turnBy(900, 10)).toBe(-170);
    expect(turnBy(-800, 10)).toBe(90);
  });
});
