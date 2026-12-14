import { useEffect, useRef } from 'react';
import { routes, RoutePath } from '../../router/router';
import { useStore } from '../../store/AppStore';
import { useT } from '../../i18n/I18n';
import { useOrg } from '../../org/Org';
import { canAccess, ROLE_LABEL } from '../../lib/permissions';
import type { Role } from '../../lib/permissions';
import { moduleAllowed } from '../../lib/license';

interface Props {
  route: RoutePath;
  onNavigate: (p: RoutePath) => void;
  /** Held by the app, because the control that opens the drawer lives in the top bar. A menu
   *  button floating over the content is a button that covers a row of the list it is meant
   *  to help you leave. */
  open: boolean;
  setOpen: (v: boolean | ((o: boolean) => boolean)) => void;
}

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

export function Sidebar({ route, onNavigate, open, setOpen }: Props) {
  const { settings, setSettings } = useStore();
  const t = useT();
  const { org } = useOrg();
  const role = (org?.role ?? null) as Role | null;

  // The active row's band, handed to the pill as two custom properties. One full-size element
  // is clipped to it rather than a background moving between rows, because a background that
  // travels has to be a separate box per row and then the text sits on a moving rectangle
  // instead of on a still one.
  const nav = useRef<HTMLElement | null>(null);
  useEffect(() => {
    const place = () => {
      const el = nav.current;
      if (!el) return;
      const row = el.querySelector<HTMLElement>('.side-link.active');
      if (!row) { el.style.setProperty('--pill-top', '0px'); el.style.setProperty('--pill-bottom', '0px'); return; }
      // The pill covers the whole scroll content, not the visible box, so an inset measured
      // from the content's bottom is the number the clip reads. Without this the box was the
      // scroller's visible height, every bottom inset larger than it clipped the pill to
      // nothing, and the pill was present in the DOM and invisible on the screen.
      const height = el.scrollHeight;
      el.style.setProperty('--pill-h', `${height}px`);
      el.style.setProperty('--pill-top', `${row.offsetTop}px`);
      el.style.setProperty('--pill-bottom', `${height - (row.offsetTop + row.offsetHeight)}px`);
    };
    place();
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(place) : null;
    if (ro && nav.current) ro.observe(nav.current);
    window.addEventListener('resize', place);
    return () => { if (ro) ro.disconnect(); window.removeEventListener('resize', place); };
  }, [route, role]);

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
        <nav className="side-links" ref={nav} onClick={() => setOpen(false)}>
          {/* One pill, two edges. The leading edge arrives in 0.36s and the trailing edge in
              0.55s, so the pill stretches into the new row instead of sliding as a block; a
              single clip-path transition cannot give its four edges two timings, so each edge
              is its own element and both are clipped to the same band. */}
          <div className="nav-pill" aria-hidden="true">
            <span className="nav-pill-edge nav-pill-lead" />
            <span className="nav-pill-edge nav-pill-trail" />
          </div>
          {groups.map(g => {
            const items = g.items.filter(p => canAccess(role, p));
            if (!items.length) return null;
            return (
              <div key={g.label}>
                <div className="side-group">{g.label}</div>
                {/* href, not onClick alone: an <a> without one is not in the tab order and does
                    not answer Enter, so the whole navigation was mouse-only. The hash router
                    already listens for the hash, and onClick still closes the drawer on a
                    phone. aria-current says which one you are on, which a class name alone
                    never told a screen reader. */}
                {items.map(p => (
                  <a key={p} href={`#/${p}`} aria-current={route === p ? 'page' : undefined}
                    className={`side-link ${route === p ? 'active' : ''}`} onClick={() => onNavigate(p)}>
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
    </>
  );
}
