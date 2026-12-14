import React, { useEffect, useRef } from 'react';

interface Props {
  title: string;
  onClose: () => void;
  children: React.ReactNode;
  width?: number;
}

const FOCUSABLE = 'input:not([type="hidden"]), select, textarea, button, a[href], [tabindex]:not([tabindex="-1"])';

export function Modal({ title, onClose, children, width = 560 }: Props) {
  const box = useRef<HTMLDivElement | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  // A dialog that opens while focus stays on the button behind it is a dialog a keyboard user
  // is not in: Tab then walks the page underneath, and Escape closes something they were not
  // looking at. Focus goes in on open, Tab cycles inside while it is open, and closing puts
  // focus back on the control that opened it.
  useEffect(() => {
    opener.current = document.activeElement as HTMLElement | null;
    // the first field, not the close button: a dialog that opens with focus on «×» invites the
    // one keypress that throws the form away
    const el = box.current;
    const field = el?.querySelector<HTMLElement>('input:not([type="hidden"]), select, textarea');
    const first = field ?? el?.querySelector<HTMLElement>(FOCUSABLE);
    (first ?? el)?.focus();
    return () => { opener.current?.focus?.(); };
  }, []);

  useEffect(() => {
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [onClose]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key !== 'Tab') return;
    const nodes = [...(box.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? [])]
      .filter((n) => !n.hasAttribute('disabled') && n.getClientRects().length > 0);
    if (!nodes.length) return;
    const first = nodes[0];
    const last = nodes[nodes.length - 1];
    if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
  };

  return (
    <div className="overlay" onMouseDown={e => e.target === e.currentTarget && onClose()}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} tabIndex={-1}
        ref={box} onKeyDown={onKeyDown} style={{ maxWidth: width }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h3>{title}</h3>
          {/* the close control said «حذف» — the word for delete — on every dialog in the app,
              which is the last word a person wants beside a form they are halfway through */}
          <button onClick={onClose} aria-label="إغلاق"
            style={{ background: 'none', border: 'none', fontSize: 'var(--t-lg)', color: 'var(--soft)', cursor: 'pointer' }}>×</button>
        </div>
        {children}
      </div>
    </div>
  );
}
