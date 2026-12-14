import { useEffect, useRef, useState } from 'react';
import { MOTION, easeExpoOut } from '../../lib/motion';

/** A number that counts up when its data lands.
 *
 *  Every counter on a screen rides the same tween: the same duration, the same expo.out
 *  curve, and the same start, because they mount together once the rows exist. `start` is
 *  the caller's "the data is here" flag — a counter that runs while the value is still 0
 *  counts from nothing to nothing and then jumps.
 *
 *  The value is interpolated and rounded on the frame, so the digits never show a fraction
 *  for a count of invoices.
 */
export function CountUp({ value, start = true, duration = MOTION.count }: {
  value: number;
  start?: boolean;
  duration?: number;
}) {
  const target = Number.isFinite(value) ? value : 0;
  const [shown, setShown] = useState(start ? 0 : target);
  const frame = useRef<number | null>(null);

  useEffect(() => {
    if (!start) { setShown(0); return; }
    if (typeof requestAnimationFrame === 'undefined') { setShown(target); return; }
    const began = performance.now();
    const tick = (now: number) => {
      const p = Math.min(1, (now - began) / duration);
      setShown(Math.round(target * easeExpoOut(p)));
      if (p < 1) frame.current = requestAnimationFrame(tick);
    };
    frame.current = requestAnimationFrame(tick);
    return () => { if (frame.current !== null) cancelAnimationFrame(frame.current); };
  }, [target, start, duration]);

  return <>{shown}</>;
}
