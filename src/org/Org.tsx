/** Organization context — active workspace, role, members. Cloud mode only. */
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import * as backend from '../lib/backend';
import { useStore } from '../store/AppStore';
import type { Role } from '../lib/permissions';

interface OrgCtx {
  ready: boolean;
  /** Set when the workspace could not be loaded. While it is set no screen inside
   *  the app renders: working inside a company whose data never loaded is worse
   *  than not getting in at all. */
  loadError: LoadError | null;
  org: backend.OrgInfo | null;
  orgs: backend.OrgInfo[];
  members: any[];
  invites: any[];
  refresh: () => Promise<void>;
  switchOrg: (id: string) => void;
  setMembers: (m: any[]) => void;
  setInvites: (i: any[]) => void;
  setOrgs: (o: backend.OrgInfo[]) => void;
}

type LoadError = { kind: 'session' | 'other'; detail: string };

/** An expired session can never succeed on retry, so it must not be offered one. */
export function isSessionError(err: any): boolean {
  const status = Number(err?.status ?? err?.statusCode ?? 0);
  const msg = String(err?.message ?? err?.error_description ?? '');
  return status === 401 || /jwt|token|session/i.test(msg);
}

const Ctx = createContext<OrgCtx>(null as any);
const LS_KEY = 'ns_active_org';

export function OrgProvider({ children }: { children: React.ReactNode }) {
  const { data } = useStore();
  const [orgs, setOrgs] = useState<backend.OrgInfo[]>([]);
  const [org, setOrg] = useState<backend.OrgInfo | null>(null);
  const [members, setMembers] = useState<any[]>([]);
  const [invites, setInvites] = useState<any[]>([]);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<LoadError | null>(null);
  const [retrying, setRetrying] = useState(false);

  const loadWorkspace = useCallback(async () => {
    // Anything that throws in here used to leave `ready` false forever with no
    // message and no way out. Every failure now lands in loadError, which renders
    // the screen below instead of the app, so no screen can be used with a company
    // that never loaded. There is no fall-through to a last-known company and no
    // automatic retry: a server having a bad minute must not be hammered by every
    // open tab, so retrying is a button a person presses.
    setLoadError(null);
    try {
      // No session at all is not a failure: it is a guest or a local-only workspace,
      // and the sign-in screen is Gate's business, not this loader's. Only a session
      // that exists and is rejected means the session ended.
      const { data: sess } = await backend.getSession();
      if (!sess?.session) { setReady(true); return; }
      const { user, error } = await backend.getUserChecked();
      if (error) { setLoadError({ kind: isSessionError(error) ? 'session' : 'other', detail: error.message ?? '' }); return; }
      if (!user) { setReady(true); return; } // session present but no user — treat as guest
      let all = await backend.loadOrgs();
      if (!all.length) {
        // first cloud login: bootstrap the personal organization
        await backend.ensureOrg(data.settings?.companyName || '');
        all = await backend.loadOrgs();
      }
      setOrgs(all);
      const saved = localStorage.getItem(LS_KEY);
      const active = all.find(o => o.id === saved) ?? all[0] ?? null;
      backend.setActiveOrg(active?.id ?? null);
      setOrg(active);
      if (active) {
        setMembers(await backend.loadMembers());
        setInvites(await backend.listInvites());
      }
      setReady(true);
    } catch (e: any) {
      setLoadError({ kind: isSessionError(e) ? 'session' : 'other', detail: String(e?.message ?? e ?? '') });
    }
  }, []);

  useEffect(() => { void loadWorkspace(); // eslint-disable-line
  }, []);

  const refresh = useCallback(async () => { await loadWorkspace(); }, [loadWorkspace]);

  // A cheap dirty check, no registry: every field on the page is snapshotted when the
  // workspace finishes loading, and the switch asks only if one of them has changed since.
  // Fields that appear later are not in the snapshot and do not raise the question — a
  // missed prompt is better than a prompt that always fires, because a prompt people learn
  // to dismiss protects nothing.
  const snapshot = useRef<WeakMap<Element, string>>(new WeakMap());
  useEffect(() => {
    if (!ready) return;
    const map = new WeakMap<Element, string>();
    document.querySelectorAll('input, textarea, select').forEach(el => {
      const f = el as HTMLInputElement;
      map.set(el, f.type === 'checkbox' || f.type === 'radio' ? String(f.checked) : f.value);
    });
    snapshot.current = map;
  }, [ready]);

  const anythingUnsaved = () => {
    let dirty = false;
    document.querySelectorAll('input, textarea, select').forEach(el => {
      const f = el as HTMLInputElement;
      const before = snapshot.current.get(el);
      if (before === undefined) return;
      const now = f.type === 'checkbox' || f.type === 'radio' ? String(f.checked) : f.value;
      if (now !== before) dirty = true;
    });
    return dirty;
  };

  const switchOrg = useCallback((id: string) => {
    // The reload is the safety mechanism, not a shortcut: it is what guarantees no
    // component keeps rendering the previous company's rows after the switch. Do not
    // "improve" this into a seamless in-place switch — that is the change that
    // reintroduces a cross-company leak, because a screen that holds company A's data
    // would then keep it while every request goes out as company B.
    //
    // Because it reloads, unsaved work is lost, so it asks first. The question is
    // unconditional because the app has no registry of dirty forms yet; the honest fix
    // is for each form to register itself and for this to ask only when one is dirty.
    if (anythingUnsaved()) {
      const ok = window.confirm('في بيانات مكتوبة ومش محفوظة — التبديل بيعيد تحميل الصفحة وهتضيع. تكمّل؟');
      if (!ok) return;
    }
    localStorage.setItem(LS_KEY, id);
    location.reload();
  }, []);

  const retry = useCallback(async () => {
    setRetrying(true);
    try { await loadWorkspace(); } finally { setRetrying(false); }
  }, [loadWorkspace]);

  const signInAgain = useCallback(async () => {
    try { await backend.signOut(); } catch { /* the session is already gone */ }
    location.reload();
  }, []);

  if (loadError) {
    return <WorkspaceError error={loadError} retrying={retrying} onRetry={retry} onSignIn={signInAgain} />;
  }

  return (
    <Ctx.Provider value={{ ready, loadError, org, orgs, members, invites, refresh, switchOrg, setMembers, setInvites, setOrgs }}>
      {children}
    </Ctx.Provider>
  );
}

export function useOrg(): OrgCtx {
  return useContext(Ctx);
}

export function activeRole(): Role | null {
  return (useContext(Ctx) as OrgCtx)?.org?.role ?? null;
}

/**
 * What a person sees when the workspace did not load. It replaces the whole app
 * rather than sitting on top of it: the only safe thing to do with a workspace
 * whose company list never arrived is to stop, because the alternative is a
 * screen that looks normal and writes into a company that is not there.
 *
 * Two failures, two buttons, because they are not the same problem. An ended
 * session will never succeed on retry, so it offers sign-in; anything else (a
 * dropped connection, a server having a bad minute) offers one retry that the
 * person presses, never a loop.
 */
function WorkspaceError({ error, retrying, onRetry, onSignIn }: {
  error: LoadError;
  retrying: boolean;
  onRetry: () => void;
  onSignIn: () => void;
}) {
  const { settings } = useStore();
  const en = settings?.lang === 'en';
  const session = error.kind === 'session';
  return (
    <div className="ws-error" role="alert">
      <div className="ws-error-card">
        <div className="ws-error-title">
          {session ? (en ? 'Your session ended' : 'انتهت الجلسة') : (en ? 'The workspace could not be loaded' : 'تعذّر تحميل مساحة العمل')}
        </div>
        <p className="ws-error-body">
          {session
            ? (en
              ? 'Signing in again brings you back to the same company. Retrying here would not work, because the session itself has expired.'
              : 'سجّل الدخول تاني وهترجع لنفس الشركة. إعادة المحاولة هنا مش هتنجح، لأن الجلسة نفسها انتهت.')
            : (en
              ? 'The company and its data did not arrive. Nothing was saved halfway, and nothing can be changed until they do. Check the connection, then try once more.'
              : 'الشركة وبياناتها ما وصلوش. مفيش حاجة اتحفظت ناقصة، ومفيش حاجة هتتغيّر لحد ما يوصلوا. اتأكد من الاتصال وجرّب تاني.')}
        </p>
        {session
          ? <button className="btn btn-primary" onClick={onSignIn}>{en ? 'Sign in' : 'تسجيل الدخول'}</button>
          : <button className="btn btn-primary" onClick={onRetry} disabled={retrying}>
              {retrying ? (en ? 'Trying…' : 'بيجرّب…') : (en ? 'Try again' : 'إعادة المحاولة')}
            </button>}
        {/* The raw error is for whoever is debugging, not for the person in front of the
            screen: an English "TypeError: Failed to fetch" under an Arabic sentence reads
            as the machine being broken rather than the connection being down. Behind a
            disclosure it keeps its value and stops being the thing people see. */}
        {error.detail && (
          <details className="ws-error-details">
            <summary>{en ? 'Details' : 'تفاصيل'}</summary>
            <div className="ws-error-detail">{error.detail}</div>
          </details>
        )}
      </div>
    </div>
  );
}
