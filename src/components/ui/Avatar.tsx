import { initials } from '../../lib/format';

const TONES = ['var(--primary-soft)', 'var(--ok-fill)', 'var(--warn-fill)', 'var(--primary-soft)'];
const INKS = ['var(--primary)', 'var(--ok)', 'var(--warn)', 'var(--primary-text)'];

export function Avatar({ name, size = 36, seed = 0 }: { name: string; size?: number; seed?: number }) {
  const i = seed % TONES.length;
  return (
    <span style={{
      width: size, height: size, borderRadius: 'var(--r-2)',
      background: TONES[i], color: INKS[i], fontWeight: 700,
      display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
      fontSize: 'var(--t-xs)',
    }}>{initials(name)}</span>
  );
}
