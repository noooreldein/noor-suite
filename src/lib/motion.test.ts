import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { MOTION, easeExpoOut, staggerStep } from './motion';

/** The tokens and the numbers in motion.ts are the same numbers. Two copies of one value is
 *  how an entrance and its counter drift apart, so the stylesheet is the source and this
 *  fails when they disagree. */
describe('motion tokens', () => {
  const css = readFileSync('src/styles/theme.css', 'utf8');
  const token = (name: string) => {
    const m = css.match(new RegExp(`--${name}:\\s*([0-9.]+)(?:ms|s|px)`));
    expect(m, `--${name} is not in theme.css`).toBeTruthy();
    return Number(m![1]);
  };

  it('matches the durations in theme.css, one by one', () => {
    expect(MOTION.fade).toBe(token('m-fade'));
    expect(MOTION.rise).toBe(token('m-rise'));
    expect(MOTION.riseFrom).toBe(token('m-rise-from'));
    expect(MOTION.stagger).toBe(token('m-stagger'));
    expect(MOTION.staggerCap).toBe(token('m-stagger-cap'));
    expect(MOTION.lead).toBe(token('m-lead'));
    expect(MOTION.count).toBe(token('m-count'));
    expect(MOTION.countQuick).toBe(token('m-count-quick'));
    expect(MOTION.draw).toBe(token('m-draw'));
    expect(MOTION.pillIn).toBe(token('m-pill-in'));
    expect(MOTION.pillOut).toBe(token('m-pill-out'));
  });

  it('keeps the reference numbers, so a later edit has to be deliberate', () => {
    expect([MOTION.fade, MOTION.rise, MOTION.riseFrom]).toEqual([240, 350, 20]);
    expect([MOTION.stagger, MOTION.staggerCap, MOTION.lead]).toEqual([40, 400, 20]);
    expect([MOTION.count, MOTION.countQuick, MOTION.draw]).toEqual([940, 660, 650]);
    expect([MOTION.pillIn, MOTION.pillOut]).toEqual([360, 550]);
  });
});

describe('easeExpoOut', () => {
  it('starts at 0, ends at 1, and never overshoots', () => {
    expect(easeExpoOut(0)).toBe(0);
    expect(easeExpoOut(1)).toBe(1);
    for (let i = 0; i <= 100; i++) {
      const v = easeExpoOut(i / 100);
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
  });

  it('is fast away from the start: a fifth of the time covers most of the distance', () => {
    expect(easeExpoOut(0.2)).toBeGreaterThan(0.7);
  });

  it('is 97% done half way, which is why a count of 9 reads 9 from then on', () => {
    expect(easeExpoOut(0.5)).toBeCloseTo(0.96875, 5);
    expect(Math.round(9 * easeExpoOut(0.5))).toBe(9);
  });

  it('clamps outside 0..1 rather than returning nonsense', () => {
    expect(easeExpoOut(-1)).toBe(0);
    expect(easeExpoOut(2)).toBe(1);
  });
});

describe('staggerStep', () => {
  it('is the plain 40ms until the cap binds', () => {
    expect(staggerStep(2)).toBe(40);
    expect(staggerStep(10)).toBe(40);
  });

  it('shares the cap instead of running long: 20 items step 20ms, 400ms in total', () => {
    expect(staggerStep(20)).toBe(20);
    expect(staggerStep(20) * 20).toBe(400);
  });

  it('a single child does not wait', () => {
    expect(staggerStep(1)).toBe(0);
    expect(staggerStep(0)).toBe(0);
  });
});
