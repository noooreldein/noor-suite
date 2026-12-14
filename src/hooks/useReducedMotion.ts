import { useEffect, useState } from 'react';

/** Does the reader want less movement?
 *
 *  The stylesheet turns its own animations off with a media query, but a counter is driven in
 *  JavaScript and never sees one: the dashboard's figures kept tweening from zero for 940ms
 *  with reduced motion on, which is the one place the setting was ignored. A preference that is
 *  honoured in CSS and ignored in JS is not honoured — the reader sees the movement anyway.
 */
export function useReducedMotion(): boolean {
  const query = '(prefers-reduced-motion: reduce)';
  const [reduced, setReduced] = useState(() =>
    typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : false);
  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const on = () => setReduced(mq.matches);
    on();
    mq.addEventListener?.('change', on);
    return () => mq.removeEventListener?.('change', on);
  }, []);
  return reduced;
}
