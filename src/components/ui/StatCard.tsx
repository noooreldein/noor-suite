// The tone a caller names is a UI label; the variable it reads is the token's own name.
const TONE_VAR: Record<string, string> = {
  primary: '--primary', green: '--ok', red: '--bad', amber: '--warn', blue: '--blue',
};

export function StatCard({ label, value, sub, tone, unit }: { label: string; value: string | number; sub?: string; tone?: 'primary' | 'green' | 'red' | 'amber' | 'blue'; unit?: string }) {
  const color = tone ? `var(${TONE_VAR[tone]})` : 'var(--ink)';
  return (
    <div className="kpi">
      <div className="k-label">{label}</div>
      <div className="k-num" style={{ color }}>
        {value}
        {unit && <span className="k-unit"> {unit}</span>}
      </div>
      {sub && <div className="k-sub">{sub}</div>}
    </div>
  );
}
