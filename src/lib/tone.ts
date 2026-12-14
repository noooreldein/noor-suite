/** Colour means work to do, and nothing else.
 *
 *  Two screens painted a settled figure green — a stock movement that went up, and a drawer
 *  that counted exactly right — with a raw CSS colour name, so the value also escaped the
 *  design gate, which reads hex and tokens. Green there says "this number is settled and fine",
 *  a judgement about the number rather than a job for the reader. A number being healthy is not
 *  work to do, so it takes the ordinary ink and the eye is left free for the row that needs it.
 *
 *  One function per meaning, returning a token, so two screens cannot hold two opinions about
 *  what red means.
 */

/** Something left: stock out, money out. Worth a look. */
export const NEGATIVE = 'var(--bad)';

/** Ordinary ink: the value is a fact, not a task. */
export const INK = 'inherit';

/** A quantity that moved. Only the fall is work to do. */
export function deltaTone(delta: number): string {
  return Number(delta) < 0 ? NEGATIVE : INK;
}

/** A difference that should be zero: the drawer against what the shift says it holds.
 *  Any gap is work to do, in either direction — an overage is as much a problem as a shortage,
 *  and a zero is not news. */
export function differenceTone(diff: number): string {
  return Math.abs(Number(diff)) > 0.005 ? NEGATIVE : INK;
}
