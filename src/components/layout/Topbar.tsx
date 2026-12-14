import { useT } from '../../i18n/I18n';
import { useStore } from '../../store/AppStore';
import { PUBLIC_DEMO } from '../../lib/demoMode';
import { GlobalSearch } from '../system/GlobalSearch';
import { NotificationCenter } from '../../modules/notifications/NotificationCenter';

export function Topbar({ title }: { title: string }) {
  const t = useT();
  const { data, branch, setBranch } = useStore();
  const date = new Date().toLocaleDateString('ar-EG-u-nu-latn', { weekday: 'long', day: 'numeric', month: 'long' });
  return (
    <header className="topbar">
      <h1>{title}</h1>
      {/* one row of controls; at phone widths it drops under the title and the
          keyboard hint goes away, because a touch screen has no Ctrl key */}
      <div className="topbar-actions">
        <button className="gs-trigger" onClick={() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true })); }}>
          بحث سريع <span className="gs-kbd">Ctrl K</span>
        </button>
        {data.branches.length > 1 && (
          <select value={branch} onChange={e => setBranch(e.target.value)} className="topbar-branch">
            {data.branches.map((b: any) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        )}
        {PUBLIC_DEMO && (
          <span className="badge demo-chip" title="البيانات تجريبية وتبقى على جهازك — لا يُحفظ شيء على خادم">
            <span className="demo-chip-full">نسخة تجريبية — البيانات على جهازك</span>
            <span className="demo-chip-short">نسخة تجريبية</span>
          </span>
        )}
        <span className="badge b-primary topbar-date">{date}</span>
        <NotificationCenter />
      </div>
      <GlobalSearch />
    </header>
  );
}
