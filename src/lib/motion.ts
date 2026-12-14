/** The motion language, in one place.
 *
 *  The numbers are the reference the user picked, measured rather than chosen, and they are
 *  identical in every product that carries the shared token block. They live in theme.css so
 *  a stylesheet can use them; they are mirrored here because a count-up is driven in
 *  JavaScript and cannot read a CSS custom property cheaply per frame. Two copies of one
 *  number is how the entrance and the counter drift apart, so motion.test.ts parses
 *  theme.css and fails when these disagree with the tokens.
 *
 *  What is deliberately absent, because the reference has none of it: no hover lift, no
 *  pointer scale, no bounce, no overshoot. If this product wants one of those it is a
 *  decision to write down, not a default to inherit.
 */
export const MOTION = {
  /** opacity of an entering section or card */
  fade: 240,
  /** the same entrance's translateY, from this many pixels */
  rise: 350,
  riseFrom: 20,
  /** between siblings in DOM order */
  stagger: 40,
  /** a long list shares this much, it does not run to seconds */
  staggerCap: 400,
  /** the container leads its first card */
  lead: 20,
  /** count-up, expo.out */
  count: 940,
  /** the same curve when a screen needs it snappier */
  countQuick: 660,
  /** sparkline draw, left to right, near linear */
  draw: 650,
  /** nav pill, leading and trailing edge */
  pillIn: 360,
  pillOut: 550,
} as const;

/** expo.out: the curve the reference uses for the entrance and for every counter. Fast away
 *  from the start, a long settle, no overshoot. */
export function easeExpoOut(t: number): number {
  const x = Math.min(1, Math.max(0, t));
  return x === 1 ? 1 : 1 - Math.pow(2, -10 * x);
}

/** The stagger step for a container of n siblings: 40ms each, capped so the last one starts
 *  within 400ms of the first. */
export function staggerStep(n: number): number {
  if (n <= 1) return 0;
  return Math.min(MOTION.stagger, MOTION.staggerCap / n);
}
