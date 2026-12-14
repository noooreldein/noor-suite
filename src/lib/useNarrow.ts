import { useEffect, useState } from 'react';

/** True below the phone breakpoint.
 *
 * One hook, so the top bar, the table's card path and the filter sheet all change at the same
 * width. A second copy of this number is how a bar collapses at 560 while the cards switch at
 * 600 and one screen ends up with neither layout. */
export function useNarrow(max = 560): boolean {
  const q = `(max-width:${max}px)`;
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mq = window.matchMedia(q);
    const on = () => setNarrow(mq.matches);
    on();
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return narrow;
}
