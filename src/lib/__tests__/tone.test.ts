import { describe, it, expect } from 'vitest';
import { deltaTone, differenceTone, NEGATIVE, INK } from '../tone';

describe('colour means work to do', () => {
  it('a fall is work to do, a rise is a fact', () => {
    expect(deltaTone(-3)).toBe(NEGATIVE);
    expect(deltaTone(4)).toBe(INK);
    expect(deltaTone(0)).toBe(INK);
  });

  it('a drawer that counts exactly right is not news, and a gap in either direction is', () => {
    expect(differenceTone(0)).toBe(INK);
    expect(differenceTone(0.004)).toBe(INK);
    expect(differenceTone(-50)).toBe(NEGATIVE);
    expect(differenceTone(50)).toBe(NEGATIVE);
  });

  it('never returns a raw CSS colour name', () => {
    for (const v of [deltaTone(-1), deltaTone(1), differenceTone(0), differenceTone(9)]) {
      expect(['inherit', 'var(--bad)']).toContain(v);
    }
  });
});
