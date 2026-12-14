import { useState } from 'react';
import { routes, RoutePath } from '../../router/router';
import { useStore } from '../../store/AppStore';
import { useT } from '../../i18n/I18n';
import { useOrg } from '../../org/Org';
import { canAccess, ROLE_LABEL } from '../../lib/permissions';
import type { Role } from '../../lib/permissions';
import { moduleAllowed } from '../../lib/license';

interface Props { route: RoutePath; onNavigate: (p: RoutePath) => void; }

const icons: Record<string, string> = {
  dashboard: '◧', pos: '▣', sales: '▤', purchases: '▦', purchaseOrders: '⧉', inventory: '❋',
  partners: '☺', crm: '◈', hr: '✚', workshop: '⚒', projects: '◫', accounting: '₪',
  reports: '▤▤', bi: '⌁', calendar: '▦▦', settings: '⚙', etax: '⌗',
  quotations: '☺', pipeline: '☺', reminders: '☺', team: '☺', analysis: '✧', services: '❖',
};

const groups: { label: string; items: RoutePath[] }[] = [
  { label: 'الرئيسية', items: ['dashboard', 'pos'] },
  { label: 'المبيعات', items: ['sales', 'etax', 'workshop', 'crm', 'partners'] },
  { label: 'المخازن', items: ['inventory', 'purchaseOrders', 'purchases'] },
  { label: 'الإدارة', items: ['hr', 'projects', 'pipeline', 'services', 'quotations', 'analysis', 'reminders', 'accounting'] },
  { label: 'التحليلات', items: ['reports', 'bi', 'calendar', 'settings', 'team'] },
];

export function Sidebar({ route, onNavigate }: Props) {
  const [open, setOpen] = useState(false);
  const { settings, setSettings } = useStore();
  const t = useT();
  const { org } = useOrg();
  const role = (org?.role ?? null) as Role | null;
  return (
    <>
      <aside className={`sidebar ${open ? 'open' : ''}`}>
        <div className="brand">
          <div className="brand-badge">M</div>
          <div>
            <div className="brand-name">{t('app_name')}</div>
            <div className="brand-sub">{t('app_sub')}</div>
          </div>
        </div>
        <nav className="side-links" onClick={() => setOpen(false)}>
          {groups.map(g => {
            const items = g.items.filter(p => canAccess(role, p));
            if (!items.length) return null;
            return (
              <div key={g.label}>
                <div className="side-group">{g.label}</div>
                {items.map(p => (
                  <a key={p} className={`side-link ${route === p ? 'active' : ''}`} onClick={() => onNavigate(p)}>
                    <span style={{ width: 18, textAlign: 'center' }}>{icons[p] ?? '☺'}</span>
                    {routes.find(r => r.path === p)!.title}
                    {!moduleAllowed(p) && <span style={{ marginInlineStart: 'auto', fontSize: 'var(--t-xs)', opacity: .65 }}>🔒</span>}
                  </a>
                ))}
              </div>
            );
          })}
        </nav>
        {org && (
          <div style={{ padding: '6px 10px 10px', borderTop: '1px solid var(--line)', fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>
            <div style={{ fontWeight: 700, color: 'var(--ink)', fontSize: 'var(--t-xs)' }}>{org.name}</div>
            <div>{ROLE_LABEL[role as Role]} {role === 'owner' ? '👑' : ''}</div>
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, padding: '0 6px' }}>
          <button className="btn btn-sm btn-outline grow" onClick={() => setSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' })}>
            {settings.theme === 'dark' ? '☀' : '☾'} {t('dark_mode')}
          </button>
          <button className="btn btn-sm btn-outline" onClick={() => setSettings({ lang: settings.lang === 'ar' ? 'en' : 'ar' })}>
            {t('language')}
          </button>
        </div>
      </aside>
      <button className="burger" style={{ position: 'fixed', bottom: 18, insetInlineEnd: 18, zIndex: 60, background: 'var(--primary)', color: 'var(--primary-ink)', border: 'none', borderRadius: 'var(--r-pill)', width: 44, height: 44, fontSize: 'var(--t-lg)' }} onClick={() => setOpen(o => !o)}>☰</button>
    </>
  );
}
