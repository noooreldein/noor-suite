/** The one animated gradient in the tree, and it is loading state, not decoration.
 *  Under prefers-reduced-motion it stops moving and becomes a flat bar. */
export function Skeleton({ h = 14, w = '100%' }: { h?: number; w?: string }) {
  return (
    <div className="skeleton" style={{
      height: h, width: w, borderRadius: 'var(--r-2)',
      background: 'linear-gradient(90deg, var(--line) 25%, var(--bg) 50%, var(--line) 75%)',
      backgroundSize: '200% 100%',
      animation: 'sk 1.2s infinite linear',
    }} />
  );
}
