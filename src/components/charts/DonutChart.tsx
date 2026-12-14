/** Dependency-free SVG donut chart. */
interface Datum { label: string; value: number; color?: string }

// The palette is the token set, not seven hexes of its own: a chart that carries its own
// colours keeps them when the theme changes, so dark mode got light-theme slices.
const PALETTE = ['var(--primary)', 'var(--ok)', 'var(--warn)', 'var(--bad)', 'var(--primary-text)', 'var(--soft)'];

export function DonutChart({ data, size = 160 }: { data: Datum[]; size?: number }) {
  const total = data.reduce((s, d) => s + d.value, 0);
  if (!total) return null;
  const R = 40, C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <div className="row" style={{ alignItems: 'center', gap: 20 }}>
      <svg viewBox="0 0 100 100" style={{ width: size, height: size }}>
        {data.map((d, i) => {
          const frac = d.value / total;
          const dash = `${frac * C} ${C}`;
          const el = (
            <circle key={d.label} cx="50" cy="50" r={R} fill="none"
              style={{ stroke: d.color ?? PALETTE[i % PALETTE.length] }} strokeWidth="16"
              strokeDasharray={dash} strokeDashoffset={-offset}
              transform="rotate(-90 50 50)" />
          );
          offset += frac * C;
          return el;
        })}
        <text x="50" y="50" textAnchor="middle" dy="3" style={{ fontSize: 'var(--t-xs)', fontWeight: 700, fill: 'var(--ink)' }}>{total.toLocaleString()}</text>
      </svg>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
        {data.map((d, i) => (
          <div key={d.label} className="row" style={{ gap: 7, fontSize: 'var(--t-xs)' }}>
            <span style={{ width: 10, height: 10, borderRadius: 'var(--r-1)', background: d.color ?? PALETTE[i % PALETTE.length] }} />
            <span>{d.label}</span>
            <span className="mono" style={{ color: 'var(--soft)' }}>{d.value}</span>
          </div>
        ))}
      </div>
    </div>
  );
}
