/** The actions of one row, behind one button, for widths where a row of buttons does not fit.
 *
 *  A sideways swipe is not a signal: on a phone a table whose actions are all past the right
 *  edge looks like a table with no actions at all. This puts them behind «⋯» where a thumb
 *  already goes, and it is one component so every table answers the same way.
 */
import { useEffect, useRef, useState } from 'react';

export interface RowAction {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  title?: string;
  /** a money-out or otherwise irreversible action: shown apart, never first */
  dangerous?: boolean;
}

export function RowMenu({ actions, label = 'إجراءات الصف', heading }: { actions: RowAction[]; label?: string; heading?: string }) {
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState<{ top: number; left: number } | null>(null);
  const box = useRef<HTMLDivElement | null>(null);
  const trigger = useRef<HTMLButtonElement | null>(null);
  const firstItem = useRef<HTMLButtonElement | null>(null);

  // A menu that opens without taking focus is a menu a keyboard user has to Tab into, and the
  // items behind the trigger are a scroll away on a long table. Focus moves to the first action,
  // and every way of closing the menu puts focus back on the button that opened it, so the row
  // you were on is the row you are on.
  const close = (refocus = true) => {
    setOpen(false);
    if (refocus) trigger.current?.focus();
  };
  useEffect(() => { if (open) firstItem.current?.focus(); }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  if (!actions.length) return null;
  const ordered = [...actions.filter(a => !a.dangerous), ...actions.filter(a => a.dangerous)];

  return (
    <div ref={box} style={{ position: 'relative', display: 'inline-block' }}>
      <button ref={trigger} className="btn btn-outline btn-sm" aria-label={label} aria-haspopup="menu" aria-expanded={open}
        onClick={() => {
          // fixed, not absolute: the menu lives inside a table that scrolls, and an
          // absolutely positioned panel is clipped by that scroller — the control opened
          // and nothing appeared, which is worse than no control
          const r = trigger.current?.getBoundingClientRect();
          if (r) setAt({ top: r.bottom + 4, left: Math.max(8, Math.min(r.left, window.innerWidth - 168)) });
          setOpen(o => !o);
        }} style={{ minWidth: 36 }}>⋯</button>
      {open && (
        <div role="menu"
          style={{
            position: 'fixed', top: at?.top ?? 0, left: at?.left ?? 0, zIndex: 200,
            background: 'var(--card)', border: '1px solid var(--line)', borderRadius: 'var(--r-2)',
            boxShadow: 'var(--shadow-float)', minWidth: 140, padding: 4, display: 'grid', gap: 2,
          }}>
          {/* the record the actions belong to: a menu floats over other rows, and an
              action that moves money must name its own subject */}
          {heading && (
            <div style={{ fontSize: 'var(--t-xs)', color: 'var(--soft)', padding: '4px 8px 6px', borderBottom: '1px solid var(--line)', marginBottom: 2 }}>
              {heading}
            </div>
          )}
          {ordered.map((a, i) => (
            <button key={a.label} role="menuitem" className="btn btn-ghost btn-sm" disabled={a.disabled}
              ref={i === 0 ? firstItem : undefined}
              title={a.title} onClick={() => { close(); a.onClick(); }}
              style={{ justifyContent: 'flex-start', textAlign: 'start', opacity: a.disabled ? 0.45 : 1 }}>
              {a.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
