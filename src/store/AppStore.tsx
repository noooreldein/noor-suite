/**
 * Global app store — a single React context holding the local DB
 * plus UI state (toasts, confirm dialogs). Mutation via collection CRUD
 * which persists to localStorage on every change.
 */
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import * as db from '../lib/db';
import * as backend from '../lib/backend';
import { createToastGate } from '../lib/toastGate';
import { branchDeltas } from '../lib/branches';
import { cashIssue, type Acct, type JLine, type Journal } from '../lib/accounting';
import { uid } from '../lib/id';
import { Collection, Settings } from '../types/core';
import { backfillNumbers } from '../lib/invoiceNumber';

export interface Toast { id: string; msg: string; kind: 'ok' | 'err' }

interface StoreCtx {
  data: db.DBData;
  settings: Settings;
  setSettings: (patch: Partial<Settings>) => void;
  add: (col: Collection, rec: any) => string;
  /** Blocks an entry that would take cash (1101) or bank (1102) below zero. */
  cashBlocked: (lines: JLine[]) => boolean;
  update: (col: Collection, id: string, patch: any) => void;
  /** Merge several rows of one collection by id against the live state.
   *  `update` computes its merge from the render snapshot, so a caller that
   *  writes a burst of rows from one async loop (the analysis chain writes nine
   *  agent rows in a row) would read a stale snapshot and silently drop every
   *  patch after the first. This applies the whole burst in one functional
   *  update, then sends each row to the cloud the same way `update` does. */
  patchMany: (col: Collection, rows: any[]) => void;
  remove: (col: Collection, id: string) => void;
  toasts: Toast[];
  toast: (msg: string, kind?: 'ok' | 'err') => void;
  /** Collections the last cloud read could not load. Shown as a line in the
   *  shell, because a read that fails must not look like an empty company. */
  loadFailures: string[];
  setLoadFailures: (names: string[]) => void;
  reseed: () => void;
  ingest: (remote: db.DBData) => void;
  /** add a row that the server already wrote (through a function) */
  append: (col: Collection, rec: any) => void;
  appendMany: (col: Collection, recs: any[]) => void;
  runOperation: (fn: () => void) => Promise<backend.ApplyOutcome>;
  enterCloud: () => void;
  enterLocal: () => void;
  exportAll: () => string;
  importAll: (json: string) => boolean;
  /** active working branch (stock location) — per user, per device */
  branch: string;
  setBranch: (id: string) => void;
}

const Ctx = createContext<StoreCtx>(null as any);

export function AppStoreProvider({ children, seedFn }: { children: React.ReactNode; seedFn: () => db.DBData }) {
  const [data, setData] = useState<db.DBData>(() => {
    const loaded = db.load();
    const base = loaded.settings ? loaded : db.empty();
    // Rows created before invoice numbers existed get one here, once, and keep it.
    // A number derived at print time would change with the row and never match the
    // statement the customer quotes it from.
    const numbered = backfillNumbers(base.invoices ?? []);
    return numbered.changed ? { ...base, invoices: numbered.invoices } : base;
  });
  const [cloud, setCloud] = useState(false);
  const [branch, setBranchState] = useState<string>(() => localStorage.getItem('ns_branch') || 'main');
  const setBranch = useCallback((id: string) => { setBranchState(id); localStorage.setItem('ns_branch', id); }, []);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [loadFailures, setLoadFailures] = useState<string[]>([]);
  const dataRef = useRef<db.DBData | null>(null);

  /* Two tabs, one company: a tab that never hears about another tab's write shows
   * numbers that are minutes out of date, which in an ERP is a wrong number in
   * front of a customer. Every successful write raises a signal in localStorage
   * (the one thing tabs share) and every tab listens for it; a tab coming back
   * into view also re-reads, for the case where the signal was missed. */
  const TAB_ID = useMemo(() => Math.random().toString(36).slice(2), []);
  const WRITE_KEY = 'ns_last_write';
  const signalWrite = useCallback(() => {
    try { localStorage.setItem(WRITE_KEY, JSON.stringify({ at: Date.now(), tab: TAB_ID })); } catch { /* storage full */ }
  }, [TAB_ID]);

  useEffect(() => { dataRef.current = data; if (!cloud) db.save(data); }, [data, cloud]);

  // apply theme & direction
  useEffect(() => {
    const s = data.settings;
    if (!s) return;
    document.documentElement.lang = s.lang;
    document.documentElement.dir = s.lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.dataset.theme = s.theme;
  }, [data.settings]);

  /* Active atomic operation batch — while set, cloud writes are diverted
   * into it and applied as ONE server-side RPC (ns_apply_op). */
  const opBatch = useRef<backend.Operation | null>(null);

  const commit = useCallback((fn: (d: db.DBData) => db.DBData) => {
    setData(prev => fn(prev));
  }, []);

  const showToast = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => {
    const id = uid('t');
    setToasts(t => [...t, { id, msg, kind }]);
    setTimeout(() => setToasts(t => t.filter(x => x.id !== id)), 2800);
  }, []);

  /* A success toast is the report of a result, never a prediction of one — see lib/toastGate,
   *  which holds a screen's «تم الحفظ» until the write it describes comes back, and drops it
   *  when the write was refused. The gate is the module the tests exercise, not a copy of it. */
  const gateRef = useRef<ReturnType<typeof createToastGate> | null>(null);
  if (!gateRef.current) {
    gateRef.current = createToastGate({
      show: showToast,
      isCloud: () => backend.getMode() === 'cloud',
      refusal: () => backend.lastRefusal(),
    });
  }
  const toast = useCallback((msg: string, kind: 'ok' | 'err' = 'ok') => gateRef.current!.toast(msg, kind), []);
  const beginWrite = useCallback(() => gateRef.current!.begin(), []);
  const endWrite = useCallback((ok: boolean) => gateRef.current!.settle(ok), []);

  const add = useCallback((col: Collection, rec: any) => {
    // the ported collections live in tables keyed by uuid
    const id = rec.id ?? (backend.PORTED[col] ? crypto.randomUUID() : uid(col.slice(0, 3)));
    const full = { ...rec, id, createdAt: new Date().toISOString() };
    commit(d => ({ ...d, [col]: [...(d as any)[col], full] }));
    if (opBatch.current) { opBatch.current.upserts.push({ c: col as any, e: full }); return id; }
    if (backend.getMode() === 'cloud') {
      beginWrite();
      backend.upsert(col as any, full).then(ok => {
        if (ok) signalWrite();
        // a refusal is not a connection problem: endWrite says what the server said, and drops
        // the screen's «تم الحفظ» rather than letting it stand beside the refusal
        endWrite(ok);
      });
    }
    return id;
  }, [commit]);

  const update = useCallback((col: Collection, id: string, patch: any) => {
    // Compute prev/merged SYNCHRONOUSLY from the current snapshot: React defers
    // the setData updater inside a batch, so reading `merged` after commit()
    // used to race (undefined) — this also silently skipped cloud sync before.
    const prev = (data as any)[col]?.find((r: any) => r.id === id);
    const merged = prev ? { ...prev, ...patch, updatedAt: new Date().toISOString() } : undefined;
    if (merged) commit(d => ({ ...d, [col]: (d as any)[col].map((r: any) => r.id === id ? merged : r) }));
    if (opBatch.current) {
      // product stock changes ride the atomic op as per-branch deltas, never as blind upserts
      if (col === 'products' && prev && merged) opBatch.current.deltas.push(...branchDeltas(prev, merged));
      else if (merged) opBatch.current.upserts.push({ c: col as any, e: merged });
      return;
    }
    if (backend.getMode() === 'cloud' && merged) {
      // collections that live in columns take the changed fields only
      const write = backend.PORTED[col]
        ? backend.updateRow(col as any, id, patch)
        : backend.upsert(col as any, merged);
      beginWrite();
      write.then(ok => { if (ok) signalWrite(); endWrite(ok); });
    }
  }, [commit, data, beginWrite, endWrite, signalWrite]);

  const remove = useCallback((col: Collection, id: string) => {
    // rows are stored under a per-company row id; the entity keeps that id
    const rowId = (data as any)[col]?.find((r: any) => r.id === id)?.rowId as string | undefined;
    commit(d => ({ ...d, [col]: (d as any)[col].filter((r: any) => r.id !== id) }));
    if (opBatch.current) { opBatch.current.deletes.push({ c: col as any, id: rowId ?? id }); return; }
    if (backend.getMode() === 'cloud') {
      beginWrite();
      backend.remove(col as any, id, rowId).then(ok => { if (ok) signalWrite(); endWrite(ok); });
    }
  }, [commit, beginWrite, endWrite, signalWrite]);

  /** Run a composite operation (sale, receive, transfer...) so that every
   * write inside fn reaches the cloud as ONE atomic server-side RPC. */
  // Returns the outcome so a caller can wait for the server before telling the
  // person it worked. A composite operation that the server refuses used to be
  // toasted as a success by the caller, and the refusal arrived afterwards as a
  // message that vanished in three seconds.
  const runOperation = useCallback(async (fn: () => void): Promise<backend.ApplyOutcome> => {
    const batch: backend.Operation = { orgId: backend.getActiveOrg(), upserts: [], deltas: [], deletes: [] };
    opBatch.current = batch;
    try { fn(); } finally { opBatch.current = null; }
    if (backend.getMode() !== 'cloud') return { status: 'applied' };
    {
      const r = await backend.applyOperation(batch);
        if (r.status === 'rejected') {
          // business rejection (stock/permission): undo the optimistic local
          // changes by re-adopting the server state
          toast(r.msg, 'err');
          const remote = await backend.loadAll();
          if (remote) ingest(remote);
        } else if (r.status === 'applied' && r.invoices?.length) {
          // the database allocated the invoice numbers: show them now, not after
          // a reload
          const nums = new Map(r.invoices.map(x => [x.id, x.no]));
          commit(d => ({
            ...d,
            invoices: ((d as any).invoices ?? []).map((i: any) => nums.has(i.id) ? { ...i, no: nums.get(i.id) } : i),
            // the server stamps the journal note with the number too; the screen
            // should say the same thing before a reload
            journals: ((d as any).journals ?? []).map((j: any) => {
              const no = nums.get(j.ref);
              if (!no || (j.note ?? '').includes(no)) return j;
              return { ...j, note: `${j.note ?? ''} — ${no}` };
            }),
          }));
        } else if (r.status === 'unreachable') {
          toast('تعذر تنفيذ العملية سحابيًا — سيُعاد تلقائيًا عند الاتصال', 'err');
        }
      return r;
    }
  }, []);

  const setSettings = useCallback((patch: Partial<Settings>) => {
    const merged: any = { ...data.settings, ...patch };
    commit(d => ({ ...d, settings: merged }));
    if (backend.getMode() === 'cloud')
      backend.saveSettings(merged).then(ok => { if (!ok) toast('تعذر حفظ الإعدادات سحابيًا — سيُعاد تلقائيًا', 'err'); });
  }, [commit, data]);

  const append = useCallback((col: Collection, rec: any) => {
    commit(d => ({ ...d, [col]: [...((d as any)[col] ?? []), rec] }));
  }, [commit]);

  const appendMany = useCallback((col: Collection, recs: any[]) => {
    if (!recs.length) return;
    commit(d => {
      const have = new Set(((d as any)[col] ?? []).map((r: any) => r.id));
      const fresh = recs.filter(r => !have.has(r.id));
      return { ...d, [col]: [...((d as any)[col] ?? []), ...fresh] };
    });
  }, [commit]);

  const ingest = useCallback((remote: db.DBData) => {
    // normalize() re-applies the structural rows (chart of accounts, main
    // branch) that every company needs, whatever the server sent
    setData(db.normalize(remote));
  }, []);

  /* Re-read the company from the server and adopt it, unless this tab has writes
   * of its own still in flight (adopting then would throw them away). */
  const refreshing = useRef(false);
  const refreshFromServer = useCallback(async () => {
    if (backend.getMode() !== 'cloud' || refreshing.current) return;
    refreshing.current = true;
    try {
      // The other tab's signal can arrive a moment before its write is visible to
      // this connection. So read, and keep reading until the data actually changes
      // or three seconds pass — a deadline rather than a fixed count, so it stops
      // as soon as the first read already has the new rows.
      const deadline = Date.now() + 3000;
      // Baseline on the first read, then keep reading until the payload changes
      // (the other tab's write has landed) or the deadline passes.
      let previous: string | null = null;
      for (;;) {
        const remote = await backend.loadAll();
        if (remote) {
          const next = JSON.stringify(remote);
          ingest(remote);
          setLoadFailures(backend.getLoadFailures().map(c => backend.FAILURE_LABELS[c] ?? c));
          if (previous !== null && next !== previous) break;
          previous = next;
        }
        if (Date.now() >= deadline) break;
        await new Promise(r => setTimeout(r, 400));
      }
    } catch { /* the next signal or focus will try again */ }
    finally { refreshing.current = false; }
  }, [ingest]);

  useEffect(() => {
    // The mode is local until the user signs in, so it must not be checked when
    // the listeners are attached — only when an event actually arrives.
    let timer: any = null;
    const onStorage = (e: StorageEvent) => {
      if (e.key !== 'ns_last_write' || !e.newValue) return;
      let who = '';
      try { who = JSON.parse(e.newValue).tab; } catch { return; }
      if (who === TAB_ID) return;               // our own write
      clearTimeout(timer);
      timer = setTimeout(() => { refreshFromServer(); }, 400);
    };
    const onVisible = () => { if (document.visibilityState === 'visible') refreshFromServer(); };
    window.addEventListener('storage', onStorage);
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('focus', onVisible);
      document.removeEventListener('visibilitychange', onVisible);
      clearTimeout(timer);
    };
  }, [refreshFromServer, TAB_ID]);

  const enterCloud = useCallback(() => { backend.setMode('cloud'); setCloud(true); }, []);

  const enterLocal = useCallback(() => { backend.setMode('local'); setCloud(false); }, []);


  const patchMany = useCallback((col: Collection, rows: any[]) => {
    if (!rows || !rows.length) return;
    const byId = new Map(rows.map((r: any) => [r.id, r]));
    commit(d => {
      const current = (d as any)[col] ?? [];
      return { ...d, [col]: current.map((r: any) => byId.has(r.id) ? { ...r, ...byId.get(r.id), updatedAt: new Date().toISOString() } : r) };
    });
    if (backend.getMode() === 'cloud') {
      rows.forEach((row: any) => {
        // a ported row's id can differ from the id the app minted (the table
        // keys on a uuid and the entity keeps its readable id); rowId is the
        // row, so an update must use it or it patches nothing
        const key = row.rowId ?? row.id;
        const write = backend.PORTED[col] ? backend.updateRow(col as any, key, row) : backend.upsert(col as any, row);
        write.then(ok => { if (!ok) toast('تعذر الحفظ السحابي — سيُعاد تلقائيًا عند الاتصال', 'err'); else signalWrite(); });
      });
    }
  }, [commit, toast, signalWrite]);


  /** Refuse a posting that would drive cash or bank negative. Callers run this
   * BEFORE any other mutation in the same operation, so a blocked entry leaves
   * no half-posted invoice or stock move behind. */
  const cashBlocked = useCallback((lines: JLine[]) => {
    const issue = cashIssue(data.accounts as Acct[], data.journals as Journal[], lines);
    if (!issue) return false;
    toast(`مرفوض: رصيد ${issue.name} (${issue.code}) لا يكفي — المتاح ${issue.available.toFixed(2)} والمطلوب ${issue.needed.toFixed(2)}. سجّل إيداعًا أو استخدم حسابًا آخر.`, 'err');
    return true;
  }, [data.accounts, data.journals, toast]);

  const reseed = useCallback(() => {
    setData(db.reset());
    const fresh = db.normalize(seedFn());
    // A marker, so a screen can say "these numbers are the demo's" instead of leaving a visitor
    // to guess whether 382,526.32 is the business they just opened. It is set here, where the
    // demo is loaded, and never on a workspace someone built themselves.
    fresh.settings = { ...(fresh.settings ?? {}), seededDemo: true } as any;
    // the seed builds rows directly, so it bypasses the load-time numbering pass: a
    // seeded invoice would print its row id instead of a series number
    const numbered = backfillNumbers(fresh.invoices ?? []);
    setData(numbered.changed ? { ...fresh, invoices: numbered.invoices } : fresh);
  }, [seedFn]);

  const exportAll = useCallback(() => JSON.stringify(data, null, 2), [data]);

  const importAll = useCallback((json: string) => {
    const parsed = db.importJSON(json);
    if (!parsed) return false;
    setData(parsed);
    return true;
  }, []);

  const value = useMemo(() => ({
    data, settings: data.settings, setSettings, add, update, remove, cashBlocked,
    toasts, toast, loadFailures, setLoadFailures, reseed, exportAll, importAll, ingest, append, appendMany, patchMany, enterCloud, enterLocal, branch, setBranch, runOperation,
  }), [data, setSettings, add, update, patchMany, remove, cashBlocked, toasts, toast, loadFailures, reseed, exportAll, importAll, ingest, append, appendMany, enterCloud, enterLocal, branch, setBranch, runOperation]);

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useStore(): StoreCtx {
  return useContext(Ctx);
}
