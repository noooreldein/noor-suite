import { type ReactNode, useEffect, useState } from 'react';
import { useNarrow } from '../../lib/useNarrow';

/** Filters on a phone: one control in the row, the controls themselves in a sheet.
 *
 * A list page's toolbar is a tabs row, a search box, saved views and three or four buttons. On
 * a 390 screen that stack is taller than the first four rows of the list, so the data starts
 * below the fold and the reader scrolls past chrome to reach what they came for. Below the
 * breakpoint the same controls render inside a sheet that comes up from the bottom, and the
 * row keeps only «تصفية» beside the page's create action. Nothing is hidden and no control is
 * reimplemented: the children are the same elements, rendered in whichever place has room.
 */
export function FilterSheet({ children, count }: { children: ReactNode; count?: number }) {
  const narrow = useNarrow();
  const [open, setOpen] = useState(false);
  // Escape closes it. Found on the live URL: the sheet answered a backdrop tap and «تم» but not
  // the key every other overlay in this app answers, so a keyboard user was stuck in it.
  useEffect(() => {
    if (!open) return;
    const on = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', on);
    return () => window.removeEventListener('keydown', on);
  }, [open]);
  if (!narrow) return <>{children}</>;
  return (
    <>
      <button className="btn btn-outline" onClick={() => setOpen(true)} aria-haspopup="dialog">
        تصفية{count ? ` (${count})` : ''}
      </button>
      {open && (
        <div className="sheet-backdrop" onClick={() => setOpen(false)}>
          <div className="sheet" role="dialog" aria-modal="true" aria-label="تصفية"
            onClick={e => e.stopPropagation()}>
            <div className="sheet-head">
              <b>تصفية</b>
              <button className="btn btn-ghost btn-sm" onClick={() => setOpen(false)}>تم</button>
            </div>
            <div className="sheet-body">{children}</div>
          </div>
        </div>
      )}
    </>
  );
}
