/** Dependency-free line chart — SVG graph + crisp HTML labels (no distorted canvas text). */
interface Datum { label: string; value: number }

export function LineChart({ data, height = 200, color = 'var(--primary)', dashedFrom, dashedLabel }:
  { data: Datum[]; height?: number; color?: string;
    /** Index where the solid history ends and the dashed projection starts. */
    dashedFrom?: number;
    /** What the dashed part is, printed beside it. A projection drawn like data is a claim. */
    dashedLabel?: string }) {
  if (data.length < 2) return null;
  const max = Math.max(...data.map(d => d.value), 0.0001);
  const H = height - 26;
  const x = (i: number) => (i / (data.length - 1)) * 100;
  const y = (v: number) => H - (v / max) * H;
  const pts = data.map((d, i) => `${x(i)},${y(d.value)}`).join(' ');
  // show at most ~6 x labels so long month names never collide
  const skip = Math.ceil(data.length / 6);
  return (
    <div>
      <svg viewBox={`0 0 100 ${H}`} preserveAspectRatio="none" style={{ width: '100%', height: H, display: 'block' }}>
        <polygon points={`0,${H} ${pts} 100,${H}`} style={{ fill: color }} opacity="0.12" />
        {dashedFrom === undefined ? (
          <polyline points={pts} fill="none" style={{ stroke: color }} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
        ) : (
          <>
            {/* the history is measured, the rest is not: two segments, not one line pretending
                to be one kind of thing */}
            <polyline points={data.slice(0, dashedFrom + 1).map((d, i) => `${x(i)},${y(d.value)}`).join(' ')}
              fill="none" style={{ stroke: color }} strokeWidth="1.6" vectorEffect="non-scaling-stroke" />
            <polyline points={data.slice(dashedFrom).map((d, i) => `${x(dashedFrom + i)},${y(d.value)}`).join(' ')}
              fill="none" style={{ stroke: color }} strokeWidth="1.6" strokeDasharray="4 3" opacity="0.75"
              vectorEffect="non-scaling-stroke" />
          </>
        )}
        {/* each point carries its number: a line with no values on it asks the reader to guess,
            and a reader who cannot read a point cannot check the line either */}
        {data.map((d, i) => <circle key={i} cx={x(i)} cy={y(d.value)} r="1" style={{ fill: color }}>
          <title>{`${d.label}: ${Math.round(d.value).toLocaleString('en-US')}`}</title>
        </circle>)}
      </svg>
      {dashedFrom !== undefined && dashedLabel && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 6, alignItems: 'center', fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>
          <svg width="26" height="6" aria-hidden="true"><line x1="0" y1="3" x2="26" y2="3" stroke="currentColor" strokeWidth="1.6" strokeDasharray="4 3" /></svg>
          <span>{dashedLabel}</span>
        </div>
      )}
      <div style={{ position: 'relative', height: 22, direction: 'ltr', fontSize: 'var(--t-xs)', color: 'var(--soft)', whiteSpace: 'nowrap' }}>
        {data.map((d, i) => (i % skip === 0 || i === data.length - 1) && (
          <span key={i} style={{
            position: 'absolute',
            left: `${x(i)}%`,
            transform: i === 0 ? 'none' : i === data.length - 1 ? 'translateX(-100%)' : 'translateX(-50%)',
          }}>{d.label}</span>
        ))}
      </div>
    </div>
  );
}
