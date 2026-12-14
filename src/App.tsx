import { useEffect, useMemo, useState } from 'react';
import { AppStoreProvider, useStore } from './store/AppStore';
import { I18nProvider } from './i18n/I18n';
import { useRoute, routeTitle } from './router/router';
import { Sidebar } from './components/layout/Sidebar';
import { Topbar } from './components/layout/Topbar';
// NotificationCenter lives in the Topbar on this branch; the expiry banner is the
// licence warning main added and it belongs above the page, where the workspace renders.
import { ExpiryBanner } from './components/system/ExpiryBanner';
import { Reveal } from './components/ui/Reveal';
import { seedIsStale } from './seed/seed';
import { DashboardPage } from './modules/dashboard/DashboardPage';
import { PosPage } from './modules/pos/PosPage';
import { SalesPage } from './modules/sales/SalesPage';
import { EtaxPage } from './modules/etax/EtaxPage';
import { PurchaseOrdersPage } from './modules/purchases/PurchaseOrdersPage';
import { InventoryPage } from './modules/inventory/InventoryPage';
import { PartnersPage } from './modules/partners/PartnersPage';
import { CrmPage } from './modules/crm/CrmPage';
import { HrPage } from './modules/hr/HrPage';
import { ProjectsPage } from './modules/projects/ProjectsPage';
import { QuotationsPage } from './modules/quotations/QuotationsPage';
import { AnalysisPage } from './modules/analysis/AnalysisPage';
import { ServicesPage } from './modules/catalogue/ServicesPage';
import { ClientProjectsPage } from './modules/pipeline/ClientProjectsPage';
import { RemindersPage } from './modules/reminders/RemindersPage';
import { WorkOrdersPage } from './modules/workshop/WorkOrdersPage';
import { AccountingPage } from './modules/accounting/AccountingPage';
import { BiPage } from './modules/bi/BiPage';
import { ReportsPage } from './modules/reports/ReportsPage';
import { CalendarPage } from './modules/calendar/CalendarPage';
import { SettingsPage } from './modules/settings/SettingsPage';
import { TeamPage } from './modules/team/TeamPage';
import { OrgProvider, useOrg } from './org/Org';
import { seed } from './seed/seed';
import { Onboarding } from './components/system/Onboarding';
import { LockScreen } from './components/system/LockScreen';
import { AuthScreen } from './components/system/AuthScreen';

import { PUBLIC_DEMO } from './lib/demoMode';
import * as backend from './lib/backend';
import { detectConflicts, logSync } from './lib/sync';
import { ErrorBoundary } from './components/system/ErrorBoundary';
import { ModuleLock } from './components/system/LicenseLock';
import { moduleAllowed } from './lib/license';

function Toasts() {
  const { toasts } = useStore();
  if (!toasts.length) return null;
  return (
    <div className="toasts">
      {toasts.map(t => <div key={t.id} className={`toast ${t.kind}`}>{t.msg}</div>)}
    </div>
  );
}

const pages: Record<string, () => JSX.Element> = {
  dashboard: DashboardPage,
  pos: PosPage,
  sales: () => <SalesPage kind="sale" />,
  etax: EtaxPage,
  purchaseOrders: PurchaseOrdersPage,
  purchases: () => <SalesPage kind="purchase" />,
  inventory: InventoryPage,
  partners: PartnersPage,
  crm: CrmPage,
  hr: HrPage,
  workshop: WorkOrdersPage,
  projects: ProjectsPage,
  quotations: QuotationsPage,
  analysis: AnalysisPage,
  services: ServicesPage,
  pipeline: ClientProjectsPage,
  reminders: RemindersPage,
  accounting: AccountingPage,
  reports: ReportsPage,
  bi: BiPage,
  calendar: CalendarPage,
  settings: SettingsPage,
  team: TeamPage,
};

function Gate() {
  const { data, ingest, enterCloud, enterLocal, toast, loadFailures, setLoadFailures, reseed } = useStore();
  const { refresh: refreshOrg } = useOrg();
  const [unlocked, setUnlocked] = useState(() => !data.settings?.passwordHash);
  const [auth, setAuth] = useState<'checking' | 'out' | 'in'>('checking');

  useEffect(() => {
    // A public-demo build is guest-only: no session is looked for, so the sign-in
    // screen cannot appear, and nothing can point at a hosted project.
    if (PUBLIC_DEMO) {
      // The site's button promises you are inside in one click, so a visitor with
      // nothing saved yet gets the demo company instead of the setup form. A
      // visitor who already has local data keeps it, and nothing leaves the device.
      //
      // Unless that local data is an older demo. The demo is not a business, it is a
      // picture of one, and a build that reads yesterday's rows gets yesterday's answers:
      // the month's sales are derived from ledger rows the old seed never wrote, so the
      // dashboard reads 0.00 next to a list of that workspace's own invoices. That is the
      // screen contradicting itself, and the visitor cannot tell it from a broken product.
      // So a workspace the demo wrote and this build cannot read is reseeded, once, and the
      // visitor is told in one line instead of being left to wonder. A workspace someone
      // built themselves is never touched: `seededAt` is only ever written by seed().
      if (!data.settings?.companyName) reseed();
      else if (seedIsStale(data.meta)) {
        reseed();
        toast('النسخة التجريبية اتحدّثت، فاتعملت بيانات تجريبية جديدة — أي حاجة كنت ضفتها في النسخة القديمة اتمسحت.');
      }
      enterLocal();
      setAuth('in');
      return;
    }
    (async () => {
    const { data: s } = await backend.getSession();
      if (s.session) {
        localStorage.removeItem('ns_guest');
        enterCloud();
        try {
          // multi-tenant: make sure the workspace context is loaded
          // (creates the personal org on first login), then attach org_id
          // to any legacy rows so teammates can see them
          // a reload can race the session restore: the first reads then go out
          // with a token PostgREST does not accept yet and come back empty, which
          // used to drop the user onto the setup screen. If the company did not
          // arrive, wait for the session to settle and read once more.
          let loaded = await backend.loadAll();
          for (let attempt = 0; attempt < 2 && loaded && !loaded.settings?.companyName; attempt++) {
            await new Promise(r => setTimeout(r, 1200));
            loaded = (await backend.loadAll()) ?? loaded;
          }
          if (loaded) await refreshOrg();
          // seed the chart of accounts after the org context exists, so the
          // rows belong to the company rather than to a legacy null org
          const remote = loaded ? await backend.ensureStructure(loaded) : null;
          if (remote) {
            await backend.migrateOrgIds(remote);
            // device-sync conflict detection: rows whose server copy changed after our last local edit
            const AR_COLL: Record<string, string> = { products: 'المنتجات', partners: 'الجهات', invoices: 'الفواتير', leads: 'الفرص', employees: 'الموظفين', attendance: 'الحضور', tasks: 'المهام', ledger: 'دفتر الحسابات', purchaseOrders: 'أوامر الشراء', notifications: 'التنبيهات', stockMoves: 'حركات المخزون', shifts: 'الورديات', accounts: 'الحسابات', journals: 'القيود', branches: 'الفروع' };
            const conflicts = detectConflicts(data, remote, backend.getLoadMeta());
            if (conflicts.length) {
              conflicts.forEach(c => logSync({ at: c.at, kind: 'conflict', msg: `تم تحديث سجل في «${AR_COLL[c.coll] ?? c.coll}» من جهاز آخر — تم اعتماد نسخة السحابة` }));
              toast(`${conflicts.length} سجل تم تحديثه من جهاز آخر — راجع سجل المزامنة في الإعدادات`);
            }
            // automatic daily cloud backup (any device counts)
            try {
              const last = await backend.latestBackupAt();
              const hasData = Object.keys(backend.getLoadMeta()).some(c => Object.keys(backend.getLoadMeta()[c] ?? {}).length);
              // skip the very first (empty) load; also refresh if the newest snapshot is empty
              const stale = !last || last.size < 500 || Date.now() - new Date(last.created_at).getTime() > 24 * 3600 * 1000;
              if (hasData && stale) {
                const payload = JSON.stringify(remote);
                if (await backend.createBackup(payload)) logSync({ at: new Date().toISOString(), kind: 'backup', msg: 'نسخة احتياطية سحابية تلقائية اتعملت' });
              }
            } catch { /* non-fatal */ }
            const cloudEmpty = !remote.settings?.companyName;
            if (cloudEmpty && data.settings?.companyName) {
              const rep = await backend.migrateLocal(data);
              const fresh = await backend.loadAll();
              ingest(backend.mergeLocal(data, fresh ?? remote));
              if (rep.failed > 0) toast(`ترحيل البيانات: نجح ${rep.ok} — فشل ${rep.failed} (سيُعاد تلقائيًا)`, 'err');
              else toast(`تم ترحيل ${rep.ok} سجل إلى حسابك السحابي`);
            } else {
              ingest(remote);
              // say which collections could not be read; the screen keeps the
              // rows it already had for them
              const failed = backend.getLoadFailures();
              setLoadFailures(failed.map(c => backend.FAILURE_LABELS[c] ?? c));
            }
          }
        } catch { toast('تعذر تحميل البيانات السحابية — حاول التحديث', 'err'); }
        setAuth('in');
      } else if (localStorage.getItem('ns_guest') === '1') { enterLocal(); setAuth('in'); }
      else setAuth('out');
    })().catch(() => setAuth('out'));
  }, []); // eslint-disable-line

  if (auth === 'checking') return null;
  if (auth === 'out' && !PUBLIC_DEMO) return <AuthScreen onDone={() => location.reload()} onGuest={() => { localStorage.setItem('ns_guest', '1'); enterLocal(); setAuth('in'); }} />;
  // the demo build never asks for anything on the way in: no setup form, no lock
  if (!PUBLIC_DEMO) {
    // A cloud read that failed is not «you have no company». Falling through to the setup form
    // invites a signed-in user to create a second company on top of the one the server could not
    // reach — the screen looks helpful and the action is wrong. Say what happened and offer the
    // retry instead.
    if (!data.settings?.companyName && loadFailures.length > 0) {
      return (
        <div className="ws-error" role="alert">
          <div className="ws-error-card">
            <div className="ws-error-title">تعذّر الوصول لبيانات شركتك</div>
            <p className="ws-error-body">
              الخادم ما ردّش، فالنظام مش عارف يقرأ إعدادات شركتك. ده مش حساب جديد ومش شركة جديدة —
              البيانات في مكانها، والسيرفر هو اللي مش بيرد. جرّب تاني بعد لحظة.
            </p>
            <button className="btn btn-primary" onClick={() => location.reload()}>إعادة المحاولة</button>
            <details className="ws-error-details">
              <summary>تفاصيل</summary>
              <div className="ws-error-detail">{loadFailures.join('، ')}</div>
            </details>
          </div>
        </div>
      );
    }
    if (!data.settings?.companyName) return <Onboarding />;
    if (data.settings?.passwordHash && !unlocked) return <LockScreen onUnlock={() => setUnlocked(true)} />;
  }
  return <Shell />;
}

function Shell() {
  const { loadFailures } = useStore();
  const [route, navigate] = useRoute();
  // the phone drawer: one piece of state, in the app, because two components need it
  const [menuOpen, setMenuOpen] = useState(false);
  const title = useMemo(() => routeTitle(route), [route]);
  const Page = pages[route] ?? DashboardPage;
  return (
    <>
      {loadFailures.length > 0 && (
        <div className="load-failures" role="alert">
          <div className="load-failures-title">تعذّر تحميل: {loadFailures.join('، ')}</div>
          <div className="load-failures-sub">
            الأقسام دي بتعرض آخر حاجة وصلت، مش إنها فاضية. جرّب تحديث الصفحة، ولو فضلت كده
            فالخادم هو اللي مش بيرد، مش البيانات.
          </div>
          <button className="btn btn-outline btn-sm" onClick={() => location.reload()}>إعادة المحاولة</button>
        </div>
      )}
    <div className="shell">
      <Sidebar route={route} onNavigate={navigate} open={menuOpen} setOpen={setMenuOpen} />
      <main className="main-area">
        <Topbar title={title} onMenu={() => setMenuOpen(o => !o)} menuOpen={menuOpen} />
        <div style={{ padding: '0 16px' }}><ExpiryBanner /></div>
        {/* The entrance belongs to the route, not to a page that remembered to ask for it: it
            was on the dashboard only, so twenty-two of twenty-three screens had no motion at
            all. Keyed by route so leaving and returning is an entrance, not a re-render. */}
        {moduleAllowed(route)
          ? <Reveal key={route} className="page-reveal"><Page /></Reveal>
          : <ModuleLock route={route} title={title} />}
        <Toasts />
      </main>
    </div>
    </>
  );
}

export default function App() {
  const seedFn = useMemo(() => seed, []);
  return (
    <ErrorBoundary>
      <AppStoreProvider seedFn={seedFn}>
        <I18nProvider>
          <OrgProvider>
            <Gate />
          </OrgProvider>
        </I18nProvider>
      </AppStoreProvider>
    </ErrorBoundary>
  );
}
