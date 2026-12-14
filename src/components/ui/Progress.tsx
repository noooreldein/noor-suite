export function Progress({ value, tone = 'var(--primary)' }: { value: number; tone?: string }) {
  return (
    <div style={{ background: 'var(--line)', borderRadius: 'var(--r-pill)', height: 8, overflow: 'hidden' }}>
      <div style={{ width: `${Math.min(100, Math.max(0, value))}%`, background: tone, height: '100%', borderRadius: 'var(--r-pill)', transition: 'width var(--dur-2) var(--ease)' }} />
    </div>
  );
}
