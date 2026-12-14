import { useEffect, useState } from 'react';

/** Mini inline sparkline for KPI tiles.
 *
 *  It draws left to right over --m-draw, near linear, once its values exist: the same rule
 *  as every other entrance here, the animation waits for data rather than for a mount. */
export function Sparkline({ values, color = 'var(--primary)', w = 110, h = 30 }: {
  values: number[]; color?: string; w?: number; h?: number;
}) {
  const ready = values.length >= 2;
  const [drawn, setDrawn] = useState(false);
  useEffect(() => {
    if (!ready) { setDrawn(false); return; }
    if (typeof requestAnimationFrame === 'undefined') { setDrawn(true); return; }
    const id = requestAnimationFrame(() => setDrawn(true));
    return () => cancelAnimationFrame(id);
  }, [ready]);
  if (!ready) return null;
  const max = Math.max(...values, 1);
  const min = Math.min(...values, 0);
  const range = max - min || 1;
  const pts = values.map((v, i) =>
    `${(i / (values.length - 1)) * w},${h - ((v - min) / range) * (h - 4) - 2}`
  ).join(' ');
  return (
    <svg width={w} height={h} viewBox={`0 0 ${w} ${h}`} style={{ display: 'block' }}>
      <polyline className="spark-line" data-drawn={drawn ? '1' : '0'} pathLength={1}
        points={pts} fill="none" stroke={color} strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}
