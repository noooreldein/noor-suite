import { useState } from 'react';
import { routes, RoutePath } from '../../router/router';
import { useStore } from '../../store/AppStore';
import { useT } from '../../i18n/I18n';
import { useOrg } from '../../org/Org';
import { canAccess, ROLE_LABEL } from '../../lib/permissions';
import type { Role } from '../../lib/permissions';
import { moduleAllowed } from '../../lib/license';

interface Props { route: RoutePath; onNavigate: (p: RoutePath) => void; }

/* The navigation is words, not glyphs. It carried a private set of geometric symbols —
   ◧ ▣ ▤ ⧉ ◈ ◫ ⌗ — which were a fifth icon language nobody else used and which rendered as
   whatever the platform's fallback font had. An icon earns its place when it labels an
   action at a glance; a nav label already says what it is, and at this width the words are
   the fastest thing on the screen. */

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
                    {routes.find(r => r.path === p)!.title}
                    {!moduleAllowed(p) && <span className="side-locked">مقفول</span>}
                  </a>
                ))}
              </div>
            );
          })}
        </nav>
        {org && (
          <div style={{ padding: '6px 10px 10px', borderTop: '1px solid var(--line)', fontSize: 'var(--t-xs)', color: 'var(--soft)' }}>
            <div style={{ fontWeight: 700, color: 'var(--ink)', fontSize: 'var(--t-xs)' }}>{org.name}</div>
            <div>{ROLE_LABEL[role as Role]}</div>
          </div>
        )}
        <div style={{ display: 'flex', gap: 8, padding: '0 6px' }}>
          {/* The dark-mode toggle is gone rather than shipped half-designed: it wrote a
              setting nothing ever applied, so it changed nothing on screen. A control that
              does nothing is worse than an absent one. */}
          <button className="btn btn-sm btn-outline" onClick={() => setSettings({ lang: settings.lang === 'ar' ? 'en' : 'ar' })}>
            {t('language')}
          </button>
        </div>
      </aside>
      <button className="burger" style={{ position: 'fixed', bottom: 18, insetInlineEnd: 18, zIndex: 60, background: 'var(--primary)', color: 'var(--primary-ink)', border: 'none', borderRadius: 'var(--r-pill)', width: 44, height: 44, fontSize: 'var(--t-lg)' }} onClick={() => setOpen(o => !o)}></button>
    </>
  );
}
