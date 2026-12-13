/** Organization context — active workspace, role, members. Cloud mode only. */
import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import * as backend from '../lib/backend';
import { useStore } from '../store/AppStore';
import type { Role } from '../lib/permissions';

interface OrgCtx {
  ready: boolean;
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

const Ctx = createContext<OrgCtx>(null as any);
const LS_KEY = 'ns_active_org';

export function OrgProvider({ children }: { children: React.ReactNode }) {
  const { data } = useStore();
  const [orgs, setOrgs] = useState<backend.OrgInfo[]>([]);
  const [org, setOrg] = useState<backend.OrgInfo | null>(null);
  const [members, setMembers] = useState<any[]>([]);
  const [invites, setInvites] = useState<any[]>([]);
  const [ready, setReady] = useState(false);

  const loadWorkspace = useCallback(async () => {
    const user = await backend.getUser();
    if (!user) { setReady(true); return; } // guest/local — no workspace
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

  return (
    <Ctx.Provider value={{ ready, org, orgs, members, invites, refresh, switchOrg, setMembers, setInvites, setOrgs }}>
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
