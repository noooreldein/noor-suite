/**
 * Local database engine — localStorage-backed persistence layer.
 * Inspired by the collection pattern used by Odoo/ERPNext models:
 * every entity is a "collection" with CRUD + query helpers.
 */
import { Collection } from '../types/core';
import { DEFAULT_COA, migrateLegacyLedger } from './accounting';

export interface DBData {
  products: any[];
  partners: any[];
  invoices: any[];
  leads: any[];
  employees: any[];
  attendance: any[];
  tasks: any[];
  ledger: any[];
  purchaseOrders: any[];
  notifications: any[];
  stockMoves: any[];
  branches: any[];
  shifts: any[];
  accounts: any[];
  journals: any[];
  companySettings: any[];
  payrollRuns: any[];
  advances: any[];
  leaves: any[];
  activity: any[];
  workOrders: any[];
  quotations: any[];
  projects: any[];
  files: any[];
  reminders: any[];
  payments: any[];
  /** The analysis engine: one row per specialist per project, and the reports. */
  analysisRuns: any[];
  blueprints: any[];
  /** The service catalogue: what this company sells, by key, unit and price. */
  services: any[];
  settings: any;
  meta: { version: number; seededAt?: string; seedVersion?: number; legacyMigrated?: boolean };
}

const KEY = 'noor-suite-db-v1';

export function load(): DBData {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) return normalize(JSON.parse(raw));
  } catch { /* corrupted storage -> reseed */ }
  return empty();
}

export function save(data: DBData): void {
  localStorage.setItem(KEY, JSON.stringify(data));
}

export function reset(): DBData {
  localStorage.removeItem(KEY);
  return empty();
}

export function importJSON(text: string): DBData | null {
  try {
    const parsed = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || !('products' in parsed)) return null;
    return normalize(parsed);
  } catch {
    return null;
  }
}

export function empty(): DBData {
  return {
    products: [], partners: [], invoices: [], leads: [], employees: [],
    attendance: [], tasks: [], ledger: [], purchaseOrders: [], notifications: [], stockMoves: [], shifts: [], branches: [],
    accounts: DEFAULT_COA.map(a => ({ ...a, createdAt: new Date().toISOString() })),
    journals: [],
    payments: [],
    companySettings: [],
    payrollRuns: [],
    advances: [],
    leaves: [],
    activity: [],
    workOrders: [],
    quotations: [],
    projects: [],
    files: [],
    reminders: [],
    analysisRuns: [],
    blueprints: [],
    services: [],
    settings: null,
    meta: { version: 2 },
  };
}

export function normalize(data: any): DBData {
  const base = empty();
  const out: DBData = { ...base, ...data, meta: { ...base.meta, ...(data.meta || {}) } };
  (Object.keys(base).filter(k => k !== 'settings' && k !== 'meta') as Collection[]).forEach(k => {
    if (!Array.isArray((out as any)[k])) (out as any)[k] = [];
  });
  if (typeof out.settings !== 'object' || out.settings === null) out.settings = null;
  // ensure a main branch always exists (structural data, not mock data)
  if (!out.branches.some(b => b.id === 'main')) {
    out.branches = [{ id: 'main', name: 'الفرع الرئيسي', createdAt: new Date().toISOString() }, ...out.branches];
  }
  // one-time migration: flat product.stock -> per-branch branchStock
  out.products = out.products.map((p: any) => p.branchStock ? p : { ...p, branchStock: { main: Number(p.stock) || 0 } });
  // ensure a chart of accounts always exists (structural data, not mock data)
  if (!out.accounts.length) {
    out.accounts = DEFAULT_COA.map(a => ({ ...a, id: a.id, createdAt: new Date().toISOString() }));
  } else {
    // a later release may add an account (1105 سلف الموظفين): postings to a code
    // that is missing from the chart balance arithmetically but vanish from the
    // trial balance, so any default account the company lacks is added back
    const have = new Set(out.accounts.map((a: any) => a.code));
    const missing = DEFAULT_COA.filter(a => !have.has(a.code));
    if (missing.length) out.accounts = [...out.accounts, ...missing.map(a => ({ ...a, createdAt: new Date().toISOString() }))];
  }
  // one-time migration: legacy single-sided ledger -> balanced journal entries
  if (out.ledger.length && !out.meta.legacyMigrated) {
    out.journals = [...migrateLegacyLedger(out.ledger), ...out.journals];
    out.meta.legacyMigrated = true;
  }
  return out;
}
