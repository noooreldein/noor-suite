/** Dependency-free bar chart — SVG bars + crisp HTML labels/values (no distorted canvas text). */
import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { money, CURRENCY } from '../../lib/format';
interface Datum { label: string; value: number }

export function BarChart({ data, height = 200, color = 'var(--primary)' }: { data: Datum[]; height?: number; color?: string }) {
  const hostRef = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const max = Math.max(...data.map(d => d.value), 1);
  const H = height - 48;
  const W = 100 / data.length;
  const barH = (v: number) => (v / max) * (H - 18);

  useLayoutEffect(() => {
    const el = hostRef.current;
    if (!el) return;
    const measure = () => setWidth(el.clientWidth);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Which bars carry a printed value, decided once for the whole chart rather than per bar.
  //
  // Per-bar "does this label fit its own column" was wrong in both directions: on the dashboard
  // every label was wider than its column so all of them went, and on bi every label fitted its
  // own column so none went - the collision came from the pitch between bars, not from a label
  // being too wide for its own slot. So: measure the pitch and the widest label, take the
  // smallest stride that clears the pitch, label every stride-th bar, and always label the tallest
  // bar because that is the number a person actually reads. If even stride 1 does not clear the
  // pitch, label the tallest bar alone; the rest keep their <title> and the tooltip.
  const plan = useMemo(() => {
    if (!width || !data.length) return { indices: [] as number[] };
    const host = hostRef.current;
    if (!host) return { indices: [] as number[] };
    const probe = document.createElement('span');
    const cs = getComputedStyle(host);
    probe.style.cssText = `position:absolute;visibility:hidden;white-space:nowrap;font:${cs.font};font-size:var(--t-xs);font-weight:700;`;
    host.appendChild(probe);
    const widths = data.map((d) => {
      probe.textContent = money(d.value, null);
      return probe.getBoundingClientRect().width;
    });
    host.removeChild(probe);
    const pitch = width / data.length;
    const widest = Math.max(...widths, 0);
    const k = Math.max(1, Math.ceil(widest / Math.max(pitch, 1)));
    const tallest = data.reduce((best, d, i) => (d.value > data[best].value ? i : best), 0);
    const indices: number[] = [];
    if (k > data.length) {
      indices.push(tallest);
    } else {
      for (let i = 0; i < data.length; i += k) indices.push(i);
      if (!indices.includes(tallest)) indices.push(tallest);
    }
    return { indices };
  }, [width, data]);

  if (!data.length) return null;
  return (
    <div ref={hostRef} style={{ position: 'relative' }}>
      <svg viewBox={`0 0 ${100} ${H}`} preserveAspectRatio="none" style={{ width: '100%', height: H, display: 'block' }}>
        {data.map((d, i) => {
          const h = barH(d.value);
          return (
            <rect key={i} x={i * W + W * 0.2} y={H - h} width={W * 0.6} height={h} rx="1.5" fill={color} opacity="0.85">
              <title>{`${d.label}: ${money(d.value, CURRENCY)}`}</title>
            </rect>
          );
        })}
      </svg>
      {/* values aligned to bar tops, only on the bars the plan chose */}
      <div style={{ position: 'absolute', top: 0, insetInline: 0, height: H, pointerEvents: 'none', direction: 'ltr' }}>
        {data.map((d, i) => d.value > 0 && plan.indices.includes(i) && (
          <span key={i} data-value-label style={{
            position: 'absolute', bottom: barH(d.value) + 3,
            left: `${(i + 0.5) * W}%`, transform: 'translateX(-50%)',
            fontSize: 'var(--t-xs)', fontWeight: 700, color: 'var(--ink)',
          }}>{money(d.value, null)}</span>
        ))}
      </div>
      {/* labels: one column per bar, ellipsis-truncated, full name on hover */}
      <div style={{ display: 'grid', gridTemplateColumns: `repeat(${data.length}, 1fr)`, direction: 'ltr', marginTop: 4, minHeight: 42 }}>
        {data.map((d, i) => (
          <div key={i} title={d.label} style={{ display: 'flex', justifyContent: 'center', overflow: 'hidden', fontSize: 'var(--t-xs)', color: 'var(--soft)', padding: '0 2px' }}>
            <span style={{ maxWidth: '100%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{d.label}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
