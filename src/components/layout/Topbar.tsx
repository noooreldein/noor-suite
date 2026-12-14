import { useEffect, useState } from 'react';
import { useT } from '../../i18n/I18n';
import { useStore } from '../../store/AppStore';
import { PUBLIC_DEMO } from '../../lib/demoMode';
import { GlobalSearch } from '../system/GlobalSearch';
import { NotificationCenter } from '../../modules/notifications/NotificationCenter';

/** Below the phone breakpoint the bar has room for four things: the menu, the title, the demo
 *  chip and one more control. Everything else moves into the «المزيد» panel - rendered once,
 *  in whichever of the two places the current width has room for. */
function useNarrow(max = 560) {
  const q = `(max-width:${max}px)`;
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && window.matchMedia(q).matches);
  useEffect(() => {
    const mq = window.matchMedia(q);
    const on = () => setNarrow(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [q]);
  return narrow;
}

export function Topbar({ title, onMenu, menuOpen }: { title: string; onMenu: () => void; menuOpen: boolean }) {
  const t = useT();
  const { data, branch, setBranch } = useStore();
  const narrow = useNarrow();
  const date = new Date().toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <header className="topbar">
      {/* The drawer's control belongs in the header, in its own row, not floating over the
          list: the floating circle it replaces sat on top of the status chip of whichever
          row happened to be under it. It had no glyph and no name either, so it read as a
          decoration that did nothing. */}
      <button className="topbar-menu" onClick={onMenu} aria-label={menuOpen ? 'إغلاق القائمة' : 'القائمة'}
        aria-expanded={menuOpen} aria-controls="side-nav">
        القائمة
      </button>
      <h1>{title}</h1>
      {/* one row of controls; at phone widths it drops under the title and the
          keyboard hint goes away, because a touch screen has no Ctrl key */}
      <div className="topbar-actions">
        <button className="gs-trigger" onClick={() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true })); }}>بحث سريع <span className="gs-kbd">Ctrl K</span>
        </button>
        {data.branches.length > 1 && (
          <select value={branch} onChange={e => setBranch(e.target.value)} className="topbar-branch">
            {data.branches.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        {PUBLIC_DEMO && (
          // «وهمية», not «محفوظة»: saved reads as saved until you delete it, and clearing the
          // browser takes this away. The word has to stop someone typing a real customer's name
          // into a demo, so it says the data is pretend rather than that it is safe.
          <span className="badge demo-chip" title="بيانات وهمية على جهازك — لا يُحفظ شيء على خادم">
            <span className="demo-chip-full">نسخة تجريبية — بيانات وهمية على جهازك</span>
            <span className="demo-chip-short">نسخة تجريبية</span>
          </span>
        )}
        <span className="badge b-primary topbar-date">{date}</span>
        {!narrow && <NotificationCenter />}
      </div>
      {/* One row on a phone: the menu, the title, the demo chip, the bell, and this. The branch,
          the search and the date move behind it instead of stacking in two more rows above the
          data - three rows of chrome at 390 is a screen that starts a third of the way down.
          The chip stays in the bar: it is the thing that tells a visitor whose data this is. */}
      <details className="topbar-more">
        <summary aria-label="المزيد من الأدوات">⋯</summary>
        <div className="topbar-more-panel">
          {data.branches.length > 1 && (
            <select value={branch} onChange={e => setBranch(e.target.value)} className="topbar-branch" aria-label="الفرع">
              {data.branches.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          )}
          <button className="gs-trigger" onClick={() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true })); }}>بحث سريع</button>
          <span className="topbar-more-date">{date}</span>
          {narrow && <NotificationCenter />}
        </div>
      </details>
      <GlobalSearch />
    </header>
  );
}
