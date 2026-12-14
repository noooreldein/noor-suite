/** Supabase cloud backend — auth + per-user document rows (ns_* tables, RLS-isolated).
 * Every write is verified; failures go to a persistent retry queue flushed on reconnect. */
import { createClient } from '@supabase/supabase-js';
import type { Settings } from '../types/core';
import type { DBData } from './db';
import { DEFAULT_COA } from './accounting';

// Self-hosting: set VITE_SUPABASE_URL / VITE_SUPABASE_ANON_KEY at build time
// (see README). There is deliberately no baked-in default: the public demo build
// used to fall back to a hosted project with its key in the bundle, so a visitor
// who pressed "sign in" instead of "explore" was talking to that project. A build
// with no variables is a local-only build, which is what the demo is.
const URL: string = (import.meta as any).env?.VITE_SUPABASE_URL || '';
const ANON: string = (import.meta as any).env?.VITE_SUPABASE_ANON_KEY || '';
export const CLOUD_CONFIGURED = URL !== '' && ANON !== '';

// The client is only created when there is a project to point it at. A local-only build used
// to keep a placeholder client aimed at http://localhost:54321 and this comment claimed it
// "never makes a request with it" - which was a claim about the call sites, and nothing enforced
// it. Walking the deployed demo as a stranger showed nine refused requests on the settings
// screen alone (loadCounts counts nine tables), and the same on the workshop and reminders
// routes: a wall of red in the console for anyone who opens devtools, and a demo that would
// talk to whatever a visitor happened to be running on port 54321.
//
// So the placeholder is not a client at all. It answers every call the way a refused connection
// answers it - no data, an error - so the error paths that already work keep working, and no
// request leaves the page.
const NO_SERVER = { message: 'no server in a local build' };

function silentClient(): any {
  const answer = { data: null, error: NO_SERVER, count: 0, status: 0, statusText: 'no server' };
  const builder: any = new Proxy(function () {} as any, {
    get(_t, prop) {
      if (prop === 'then') return (ok: any, bad: any) => Promise.resolve(answer).then(ok, bad);
      if (prop === 'catch') return (bad: any) => Promise.resolve(answer).catch(bad);
      if (prop === 'finally') return (done: any) => Promise.resolve(answer).finally(done);
      return () => builder;
    },
    apply() { return builder; },
  });
  const auth = {
    getSession: async () => ({ data: { session: null }, error: null }),
    getUser: async () => ({ data: { user: null }, error: NO_SERVER }),
    signUp: async () => ({ data: { user: null, session: null }, error: NO_SERVER }),
    signInWithPassword: async () => ({ data: { user: null, session: null }, error: NO_SERVER }),
    signOut: async () => ({ error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
  };
  return new Proxy({} as any, {
    get(_t, prop) {
      if (prop === 'auth') return auth;
      if (prop === 'storage') return { from: () => builder };
      return () => builder;
    },
  });
}

export const sb = CLOUD_CONFIGURED ? createClient(URL, ANON) : silentClient();

export type Mode = 'local' | 'cloud';
let mode: Mode = 'local';
export const getMode = () => mode;
export const setMode = (m: Mode) => { mode = m; };

export type Coll = 'products' | 'partners' | 'invoices' | 'leads' | 'employees' | 'attendance' | 'tasks' | 'ledger' | 'purchaseOrders' | 'notifications' | 'stockMoves' | 'shifts' | 'accounts' | 'journals' | 'branches' | 'companySettings' | 'payrollRuns' | 'advances' | 'leaves' | 'activity' | 'workOrders' | 'quotations' | 'projects' | 'files' | 'reminders' | 'analysisRuns' | 'blueprints' | 'services' | 'payments';
const COLLS: Coll[] = ['payments', 'products', 'partners', 'invoices', 'leads', 'employees', 'attendance', 'tasks', 'ledger', 'purchaseOrders', 'notifications', 'stockMoves', 'shifts', 'accounts', 'journals', 'branches', 'companySettings', 'payrollRuns', 'advances', 'leaves', 'activity', 'workOrders', 'quotations', 'projects', 'files', 'reminders', 'analysisRuns', 'blueprints', 'services'];

export type Role = 'owner' | 'manager' | 'accountant' | 'cashier' | 'warehouse' | 'sales';
export interface OrgInfo { id: string; name: string; role: Role; }

// The company every write is stamped with. It is set once per page load, from the
// workspace loader, and a company switch is a full reload — so a tab's org is fixed for
// that tab's lifetime and a tab can only ever write to the company it is showing.
// That invariant is what stops a stale tab writing into the company another tab switched
// to. Do not call this from anywhere but the loader: changing it in place is the change
// that makes a wrong-company write possible.
let activeOrg: string | null = null;
export const setActiveOrg = (id: string | null) => { activeOrg = id; };
export const getActiveOrg = () => activeOrg;

/** Physical table name for a collection — camelCase collections map to
 * snake_case tables (purchaseOrders -> ns_purchase_orders, stockMoves ->
 * ns_stock_moves). The previous 1:1 join 404'd for both collections,
 * silently breaking every cloud load. */
const tbl = (c: Coll) => 'ns_' + c.replace(/([A-Z])/g, '_$1').toLowerCase();

export async function getSession() { return sb.auth.getSession(); }
export async function getUser() { const { data } = await sb.auth.getUser(); return data.user; }

/** getUser, keeping the error. A missing user means "guest" and an expired session
 *  also means "no user", so a caller that has to tell them apart — the workspace
 *  loader, which must offer sign-in rather than a retry that cannot work — needs
 *  the error itself. */
export async function getUserChecked() {
  const { data, error } = await sb.auth.getUser();
  return { user: data?.user ?? null, error };
}
export async function signUp(email: string, pw: string) { return sb.auth.signUp({ email, password: pw }); }
export async function signIn(email: string, pw: string) { return sb.auth.signInWithPassword({ email, password: pw }); }
export async function signOut() { return sb.auth.signOut(); }

/** Collections whose last read failed, and the last rows that were read
 *  successfully, so a failed read keeps what the screen already had. */
let lastLoadFailures: Coll[] = [];
let lastGood: Partial<Record<Coll, any[]>> = {};
export const getLoadFailures = (): Coll[] => lastLoadFailures;
/** What to show a person: the collection's name in the app's language. */
export const FAILURE_LABELS: Partial<Record<Coll, string>> = {
  products: 'المنتجات', partners: 'الجهات', invoices: 'الفواتير', leads: 'العملاء المحتملون',
  employees: 'الموظفون', advances: 'السلف', leaves: 'الإجازات', payrollRuns: 'المرتبات',
  attendance: 'الحضور', tasks: 'المهام', ledger: 'دفتر الحسابات', purchaseOrders: 'أوامر الشراء',
  notifications: 'التنبيهات', stockMoves: 'حركات المخزون', shifts: 'الورديات', accounts: 'الحسابات',
  journals: 'القيود', payments: 'التحصيلات', branches: 'الفروع', companySettings: 'إعدادات الشركة', activity: 'سجل النشاط',
  workOrders: 'أوامر التشغيل', quotations: 'عروض الأسعار', projects: 'المشاريع', files: 'الملفات',
  reminders: 'التذكيرات', analysisRuns: 'تشغيل الوكلاء', blueprints: 'مخططات الأعمال', services: 'كتالوج الخدمات',
};

export async function loadAll(): Promise<DBData | null> {
  const user = await getUser();
  if (!user) return null;
  const out: any = { products: [], partners: [], invoices: [], leads: [], employees: [], attendance: [], tasks: [], ledger: [], purchaseOrders: [], notifications: [], stockMoves: [], shifts: [], accounts: [], journals: [], settings: null, meta: { version: 2 } };
  // A collection that cannot be read is reported, not swallowed: the shell shows
  // which one failed and the screen keeps the rows it already had, so a customer
  // sees "could not load the branches" rather than a company with no branches.
  lastLoadFailures = [];
  const readCollection = async (c: Coll): Promise<any[]> => {
    const ported = PORTED[c];
    const cap = LOAD_LIMITS[c];
    if (c === 'purchaseOrders') {
      return loadPurchaseOrders();
    }
    if (c === 'stockMoves') {
      return loadStockMoves(cap ?? 300);
    }
    if (c === 'partners') {
      return loadPartners();
    }
    if (c === 'products') {
      return loadCatalog();
    }
    if (c === 'invoices') {
      return loadInvoicesWindow(cap ?? 400);
    }
    if (c === 'journals') {
      return loadJournalsWindow(cap ?? 400);
    }
    if (c === 'employees') return loadEmployees();
    if (c === 'advances') return loadAdvances();
    if (c === 'leaves') return loadLeaves();
    if (c === 'payrollRuns') return loadPayrollRuns();
    if (c === 'branches') return loadBranches();
    if (c === 'accounts') return loadAccounts();
    if (c === 'leads') return loadLeads();
    if (c === 'companySettings') return loadCompanySettings();
    if (c === 'activity') return loadActivity(cap ?? 200);
    if (c === 'workOrders') return loadWorkOrders();
    if (c === 'shifts') return loadShifts(cap ?? 300);
    if (ported) {
      // a ported collection can be capped too: notifications are a feed, and a
      // feed of every alert the company ever raised is not what a bell needs.
      // The timestamp column differs per table (reminders keep created_at), so
      // the shape says which one to order by.
      let pq = sb.from(ported.table).select('*');
      if (cap) pq = pq.order(ported.orderCol ?? 'created_at', { ascending: false }).limit(cap);
      const { data, error } = await pq;
      if (error) throw new Error(error.message);
      lastMeta[c] = Object.fromEntries((data ?? []).map((r: any) => [r.id, r.updated_date]));
      return (data ?? []).map((r: any) => ported.fromRow(r));
    }
    // the heavy collections come back newest-first and bounded: the reports ask
    // the database for their numbers instead of adding up everything here
    let q = sb.from(tbl(c)).select('id, data, org_id, updated_at');
    if (cap) q = q.order('created_at', { ascending: false }).limit(cap);
    const { data, error } = await q;
    if (error) throw new Error(error.message);
    // the row id is unique per company (ns_branches has a global primary key),
    // while the app's logical id stays stable in data.id — keep both
    lastMeta[c] = Object.fromEntries((data ?? []).map((r: any) => [r.id, r.updated_at]));
    return (data ?? []).map((r: any) => ({ ...r.data, id: r.data?.id ?? r.id, rowId: r.id, orgId: r.org_id ?? null }));
  };
  for (const c of COLLS) {
    try {
      out[c] = await readCollection(c);
      lastGood[c] = out[c];
    } catch (e) {
      lastLoadFailures.push(c);
      out[c] = lastGood[c] ?? [];
    }
  }
  // select('data') returns the row, so the settings live one level down at
  // row.data — reading the row itself left settings empty and dropped a
  // returning user back onto the setup screen
  const { data: st } = await sb.from('ns_settings').select('data').eq('id', `settings_${user.id}`).maybeSingle();
  const cloud = (st as any)?.data ?? null;
  if (!cloud) {
    // legacy global row (only readable by whoever owns it)
    const { data: old } = await sb.from('ns_settings').select('data').eq('id', 'settings').maybeSingle();
    const legacy = (old as any)?.data ?? null;
    if (legacy) {
      out.settings = legacy as Settings;
      await saveSettings(legacy as Settings); // re-key it to this user
    }
  } else out.settings = cloud as Settings;
  return out as DBData;
}


/** How much of a heavy collection the app keeps in memory. Everything older is
 *  still in the database and is reached through a report function. */
const LOAD_LIMITS: Partial<Record<Coll, number>> = {
  invoices: 400, journals: 400, stockMoves: 300, activity: 200, ledger: 300, attendance: 300,
  reminders: 200, notifications: 200,
};

// ---- collections that live in columns, not in a data blob -------------------
// Same business object, one shape: the ported tables replace the JSONB ones for
// tasks and notifications. The sales invoice keeps its own table because it is a
// different object from the ported billing invoice (see docs/merge/ci-notes.md).
// keepId: the app's id IS the row id on a text-keyed table (an account code,
// a branch). Those ids are referenced by other rows, so inventing a uuid for
// them would break every reference that already points at them.
type PortedShape = { table: string; orderCol?: string; keepId?: boolean; toRow: (e: any, uid: string) => any; fromRow: (r: any) => any };
const isUuid = (v: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v || '');
export const PORTED: Partial<Record<Coll, PortedShape>> = {
  services: {
    table: 'ns_services',
    orderCol: 'order',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, created_by_user_id: uid,
      key: e.key, name_ar: e.name_ar ?? e.key, name_en: e.name_en ?? e.name_ar ?? e.key,
      description_ar: e.description_ar ?? null, description_en: e.description_en ?? null,
      category: e.category ?? null, billing: e.billing ?? 'one_time',
      unit: e.unit ?? null, price: e.price ?? null, price_from: e.price_from ?? null,
      currency: e.currency ?? 'ج.م', active: e.active !== false, order: e.order ?? 0,
    }),
    fromRow: r => ({ id: r.id, key: r.key, name_ar: r.name_ar, name_en: r.name_en,
      description_ar: r.description_ar, description_en: r.description_en, category: r.category,
      billing: r.billing, unit: r.unit, price: r.price == null ? null : Number(r.price),
      price_from: r.price_from == null ? null : Number(r.price_from), currency: r.currency,
      active: r.active !== false, order: Number(r.order || 0), created_date: r.created_date }),
  },
  tasks: {
    table: 'ns_biz_tasks',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, created_by_user_id: uid,
      title: e.title ?? '(بلا عنوان)', description: e.description ?? null,
      status: e.stage ?? e.status ?? 'todo', priority: e.priority ?? 'medium',
      assignee_name: e.assignee ?? null, due_date: e.due || null,
    }),
    fromRow: r => ({ id: r.id, title: r.title, description: r.description ?? undefined,
      stage: r.status, priority: r.priority, assignee: r.assignee_name ?? undefined,
      due: r.due_date ?? undefined, createdAt: r.created_date }),
  },
  // a partner is a single row, and every invoice names one: keep the app's id
  partners: {
    table: 'ns_business_partners', keepId: true,
    toRow: (e, uid) => ({
      id: e.rowId ?? e.id, org_id: activeOrg, user_id: uid,
      name: e.name ?? '', type: e.type ?? null, phone: e.phone ?? null,
      email: e.email ?? null, address: e.address ?? null,
      payment_terms: e.paymentTerms ?? e.terms ?? null, notes: e.notes ?? null,
    }),
    fromRow: r => ({ id: r.id, name: r.name ?? '', type: r.type ?? '', phone: r.phone ?? '',
      email: r.email ?? '', address: r.address ?? '', paymentTerms: r.payment_terms ?? undefined,
      notes: r.notes ?? '' }),
  },
  // a POS shift and a stock movement are single-table rows; both keep the
  // app's id, because an invoice records which shift sold it
  shifts: {
    table: 'ns_op_shifts', keepId: true,
    toRow: (e, uid) => ({
      id: e.rowId ?? e.id, org_id: activeOrg, user_id: uid,
      opened_at: e.openedAt || null, closed_at: e.closedAt || null,
      opening_cash: e.openingCash ?? 0, counted_cash: e.countedCash ?? null,
      expected_cash: e.expectedCash ?? null, cash_diff: e.diff ?? null,
      sales_count: e.salesCount ?? null, sales_total: e.salesTotal ?? null,
    }),
    fromRow: r => ({ id: r.id, openedAt: r.opened_at ?? undefined, closedAt: r.closed_at ?? undefined,
      openingCash: Number(r.opening_cash ?? 0),
      countedCash: r.counted_cash == null ? undefined : Number(r.counted_cash),
      expectedCash: r.expected_cash == null ? undefined : Number(r.expected_cash),
      diff: r.cash_diff == null ? undefined : Number(r.cash_diff),
      salesCount: r.sales_count == null ? undefined : Number(r.sales_count),
      salesTotal: r.sales_total == null ? undefined : Number(r.sales_total) }),
  },
  stockMoves: {
    table: 'ns_stock_movements', keepId: true,
    toRow: (e, uid) => ({
      id: e.rowId ?? e.id, org_id: activeOrg, user_id: uid,
      product_id: e.productId ?? null, branch_id: e.branchId ?? null,
      qty: e.qty ?? 0, move_type: e.type ?? null, ref: e.ref ?? null,
      moved_on: e.date || null, name: e.name ?? null,
    }),
    fromRow: r => ({ id: r.id, date: r.moved_on ?? '', productId: r.product_id ?? undefined,
      branchId: r.branch_id ?? undefined, qty: Number(r.qty ?? 0), type: r.move_type ?? undefined,
      ref: r.ref ?? undefined, name: r.name ?? undefined }),
  },
  advances: {
    table: 'ns_hr_advances', keepId: true,
    toRow: (e, uid) => ({
      id: e.rowId ?? e.id, org_id: activeOrg, user_id: uid,
      employee_id: e.employeeId ?? null, amount: e.amount ?? 0,
      remaining: e.remaining ?? e.amount ?? 0, issued_on: e.date || null,
    }),
    fromRow: r => ({ id: r.id, employeeId: r.employee_id ?? undefined, amount: Number(r.amount ?? 0),
      remaining: Number(r.remaining ?? 0), date: r.issued_on ?? '' }),
  },
  leaves: {
    table: 'ns_hr_leaves', keepId: true,
    toRow: (e, uid) => ({
      id: e.rowId ?? e.id, org_id: activeOrg, user_id: uid,
      employee_id: e.employeeId ?? null, leave_type: e.type ?? null,
      from_date: e.from || null, to_date: e.to || null, days: e.days ?? 0,
      status: e.status ?? 'pending', requested_at: e.requestedAt || null,
      approved_at: e.approvedAt || null,
    }),
    fromRow: r => ({ id: r.id, employeeId: r.employee_id ?? undefined, type: r.leave_type ?? '',
      from: r.from_date ?? '', to: r.to_date ?? '', days: Number(r.days ?? 0), status: r.status ?? '',
      requestedAt: r.requested_at ?? undefined, approvedAt: r.approved_at ?? undefined }),
  },
  // staff, branches and the chart of accounts write to their own tables too.
  // Their ids are text and load-bearing: an account id is what a journal line
  // points at, so keepId keeps the app's id as the row id.
  employees: {
    table: 'ns_hr_employees', keepId: true,
    toRow: (e, uid) => ({
      id: e.rowId ?? e.id, org_id: activeOrg, user_id: uid,
      name: e.name ?? '', role: e.role ?? null, department: e.department ?? null,
      phone: e.phone ?? null, salary: e.salary ?? 0, allowances: e.allowances ?? 0,
      deductions: e.deductions ?? 0, leave_balance: e.leaveBalance ?? null,
      hired_at: e.hiredAt || null, salary_history: e.salaryHistory ?? [],
    }),
    fromRow: r => ({ id: r.id, name: r.name ?? '', role: r.role ?? '', department: r.department ?? '',
      phone: r.phone ?? '', salary: Number(r.salary ?? 0), allowances: Number(r.allowances ?? 0),
      deductions: Number(r.deductions ?? 0), leaveBalance: r.leave_balance == null ? undefined : Number(r.leave_balance),
      hiredAt: r.hired_at ?? undefined, salaryHistory: r.salary_history ?? [] }),
  },
  branches: {
    table: 'ns_op_branches', keepId: true,
    // the branch row keeps the branch's own id. Everything that names a branch —
    // stock moves, invoices, shifts, the branch selector — uses that id ('main'),
    // and the guards resolve it in this table, which is unique per company on
    // (org_id, id). Writing the old org-prefixed rowId instead put the row in a
    // different id space from every reference to it, so the first sale of a
    // company created in the app was refused.
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, user_id: uid,
      name: e.name ?? '', address: e.address ?? null,
    }),
    fromRow: r => ({ id: r.id, name: r.name ?? '', address: r.address ?? undefined }),
  },
  accounts: {
    table: 'ns_led_accounts', keepId: true,
    toRow: (e, uid) => ({
      id: e.rowId ?? e.id, org_id: activeOrg, user_id: uid,
      code: e.code ?? null, name: e.name ?? '', acct_type: e.type ?? 'asset',
      parent: e.parent ?? null, is_group: !!e.isGroup, opening: e.opening ?? 0,
    }),
    fromRow: r => ({ id: r.id, code: r.code ?? '', name: r.name ?? '', type: r.acct_type ?? 'asset',
      parent: r.parent ?? undefined, isGroup: !!r.is_group, opening: Number(r.opening ?? 0) }),
  },
  // leads, work orders and company settings write straight to their columns.
  // They used to be written into a JSONB blob and copied across by a trigger;
  // with the read already on the table, a write that went anywhere else was a
  // second source of truth waiting to disagree.
  leads: {
    table: 'ns_crm_leads',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, user_id: uid,
      name: e.name ?? '', company: e.company ?? null, phone: e.phone ?? null,
      stage: e.stage ?? 'new', value: e.value ?? 0, notes: e.notes ?? null,
    }),
    fromRow: r => ({ id: r.id, name: r.name ?? '', company: r.company ?? '', phone: r.phone ?? '',
      stage: r.stage ?? 'new', value: Number(r.value ?? 0), notes: r.notes ?? '' }),
  },
  workOrders: {
    table: 'ns_wo_work_orders',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, user_id: uid,
      number: e.number ?? null, customer_id: e.customerId ?? null,
      technician: e.technician ?? null, description: e.description ?? null,
      status: e.status ?? 'new', due_date: e.dueDate || null,
      delivered_at: e.deliveredAt || null,
      parts: e.parts ?? [], labor: e.labor ?? [],
      subtotal: e.subtotal ?? 0, vat: e.vat ?? 0, total: e.total ?? 0,
      invoice_id: e.invoiceId ?? null,
    }),
    fromRow: r => ({ id: r.id, number: r.number ?? '', customerId: r.customer_id ?? undefined,
      technician: r.technician ?? undefined, description: r.description ?? undefined,
      status: r.status ?? 'new', dueDate: r.due_date ?? undefined, deliveredAt: r.delivered_at ?? undefined,
      parts: r.parts ?? [], labor: r.labor ?? [], subtotal: Number(r.subtotal ?? 0),
      vat: Number(r.vat ?? 0), total: Number(r.total ?? 0), invoiceId: r.invoice_id ?? undefined }),
  },
  companySettings: {
    table: 'ns_co_company_settings',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, user_id: uid,
      po_approval_limit: e.poApprovalLimit ?? null,
    }),
    fromRow: r => ({ id: r.id, poApprovalLimit: r.po_approval_limit == null ? undefined : Number(r.po_approval_limit) }),
  },
  reminders: {
    table: 'ns_reminders',
    toRow: (e) => ({
      id: e.id, org_id: activeOrg, invoice_id: e.invoice_id, kind: e.kind,
      due_date: e.due_date ?? null, run_for: e.run_for,
      snoozed_until: e.snoozed_until ?? null, done_at: e.done_at ?? null,
    }),
    fromRow: r => ({ id: r.id, invoice_id: r.invoice_id, kind: r.kind, due_date: r.due_date,
      run_for: r.run_for, snoozed_until: r.snoozed_until, done_at: r.done_at }),
  },
  files: {
    table: 'ns_files',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, user_id: uid, key: e.key ?? '', filename: e.filename ?? '',
      mime: e.mime ?? null, size: e.size ?? 0, data: { ref: e.ref ?? null },
    }),
    fromRow: r => ({ id: r.id, filename: r.filename, mime: r.mime, size: Number(r.size || 0),
      key: r.key, ref: r.data?.ref ?? null, created_at: r.created_at }),
  },
  projects: {
    table: 'ns_projects',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, created_by_user_id: uid,
      name: e.name ?? '(بلا اسم)', code: e.code ?? null, idea: e.idea ?? null,
      industry: e.industry ?? null, audience: e.audience ?? null, market: e.market ?? null,
      objectives: e.objectives ?? null, stage: e.stage ?? 'draft', budget: e.budget ?? null,
      currency: e.currency ?? 'ج.م', status: e.status ?? 'draft', progress: e.progress ?? 0,
      notes: e.notes ?? null, language: e.language ?? 'ar',
    }),
    fromRow: r => ({ id: r.id, name: r.name, code: r.code, idea: r.idea, industry: r.industry,
      audience: r.audience, market: r.market, objectives: r.objectives, stage: r.stage,
      budget: r.budget == null ? null : Number(r.budget), currency: r.currency, status: r.status,
      progress: Number(r.progress || 0), notes: r.notes, language: r.language,
      submitted_date: r.submitted_date, created_date: r.created_date }),
  },
  quotations: {
    table: 'ns_quotations',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, created_by_user_id: uid, owner_user_id: uid,
      owner_name: e.owner_name ?? '', reference: e.reference ?? null,
      service_request_id: e.service_request_id || null, project_id: e.project_id || null, project_name: e.project_name ?? null,
      items: e.items ?? [], subtotal: e.subtotal ?? 0, tax_rate: e.tax_rate ?? 14,
      tax_amount: e.tax_amount ?? 0, total: e.total ?? 0, currency: e.currency ?? 'ج.م',
      status: e.status ?? 'draft', revision: e.revision ?? 1, history: e.history ?? [],
      notes: e.notes ?? null,
    }),
    fromRow: r => ({ id: r.id, owner_name: r.owner_name, reference: r.reference,
      service_request_id: r.service_request_id, project_id: r.project_id, project_name: r.project_name, items: r.items ?? [],
      subtotal: Number(r.subtotal || 0), tax_rate: Number(r.tax_rate || 0), tax_amount: Number(r.tax_amount || 0),
      total: Number(r.total || 0), currency: r.currency, status: r.status, revision: r.revision,
      history: r.history ?? [], notes: r.notes, created_date: r.created_date }),
  },
  // A collection is a row of columns in ns_payments, not a JSONB blob. Without this
  // shape the generic path asked ns_payments for a `data` column it does not have, so
  // every payment failed to load on a real company — and the reconciliation screen, whose
  // whole job is to compare collections against a statement, saw an empty list.
  //
  // taken_by is a user id in the table while the collect dialog records a typed name, so
  // the name is carried in the note rather than dropped or written into a uuid column.
  payments: {
    table: 'ns_payments', orderCol: 'paid_on',
    toRow: (e) => ({
      id: e.id, org_id: activeOrg, invoice_id: e.invoiceId, partner_id: e.partnerId ?? null,
      paid_on: e.date, amount: e.amount, method: e.method, reference: e.reference ?? null,
      note: e.note ?? (!isUuid(e.takenBy ?? '') && e.takenBy ? `استلمها: ${e.takenBy}` : null),
      taken_by: isUuid(e.takenBy ?? '') ? e.takenBy : null,
      reconciled_at: e.reconciledAt ?? null, reconciled_ref: e.reconciledRef ?? null,
    }),
    fromRow: r => ({
      id: r.id, invoiceId: r.invoice_id, partnerId: r.partner_id ?? undefined,
      date: r.paid_on, amount: Number(r.amount || 0), method: r.method,
      reference: r.reference ?? undefined, note: r.note ?? undefined,
      takenBy: r.taken_by ?? undefined, createdAt: r.created_at,
      reconciledAt: r.reconciled_at ?? undefined, reconciledRef: r.reconciled_ref ?? undefined,
    }),
  },
  notifications: {
    table: 'ns_biz_notifications',
    orderCol: 'created_date',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, owner_user_id: uid, created_by_user_id: uid,
      title: e.title ?? '', message: e.body ?? '', type: e.kind ?? 'info', read: !!e.read,
    }),
    fromRow: r => ({ id: r.id, title: r.title, body: r.message ?? '', read: !!r.read,
      kind: r.type ?? undefined, createdAt: r.created_date }),
  },
  /* The analysis engine's two collections. `output` is stored as text (the
     normalised AgentOutput, JSON-encoded) because that is how the engine hands
     it over and how the page reads it back; the blueprint's structured parts
     are jsonb columns and arrive as objects. */
  analysisRuns: {
    table: 'ns_analysis_runs',
    orderCol: 'order',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, created_by_user_id: uid,
      project_id: e.project_id, agent_id: e.agent_id, agent_name: e.agent_name ?? e.agent_id,
      order: e.order ?? 1, status: e.status ?? 'pending', attempts: e.attempts ?? 0,
      depends_on: e.depends_on ?? [], summary: e.summary ?? null, output: e.output ?? null,
      error: e.error ?? null, started_at: e.started_at ?? null, completed_at: e.completed_at ?? null,
    }),
    fromRow: r => ({ id: r.id, project_id: r.project_id, agent_id: r.agent_id, agent_name: r.agent_name,
      order: Number(r.order || 1), status: r.status, attempts: Number(r.attempts || 0),
      depends_on: r.depends_on ?? [], summary: r.summary, output: r.output, error: r.error,
      started_at: r.started_at, completed_at: r.completed_at, created_at: r.created_at }),
  },
  blueprints: {
    table: 'ns_blueprints',
    toRow: (e, uid) => ({
      id: e.id, org_id: activeOrg, created_by_user_id: uid, project_id: e.project_id,
      title: e.title ?? '', language: e.language ?? 'ar', version: e.version ?? 1,
      status: e.status ?? 'draft', executive_summary: e.executive_summary ?? '',
      confidence: e.confidence ?? 'medium', limitations: e.limitations ?? '',
      assumptions: e.assumptions ?? [], sections: e.sections ?? [],
      financial_scenarios: e.financial_scenarios ?? [], roadmap: e.roadmap ?? [],
      recommended_services: e.recommended_services ?? [], sources: e.sources ?? [],
      reviewed_by: e.reviewed_by ?? null, reviewed_at: e.reviewed_at ?? null, review_note: e.review_note ?? null,
    }),
    fromRow: r => ({ id: r.id, project_id: r.project_id, title: r.title, language: r.language,
      version: Number(r.version || 1), status: r.status, executive_summary: r.executive_summary,
      confidence: r.confidence, limitations: r.limitations, assumptions: r.assumptions ?? [],
      sections: r.sections ?? [], financial_scenarios: r.financial_scenarios ?? [],
      roadmap: r.roadmap ?? [], recommended_services: r.recommended_services ?? [],
      sources: r.sources ?? [], reviewed_by: r.reviewed_by, reviewed_at: r.reviewed_at,
      review_note: r.review_note, created_at: r.created_at }),
  },
};

// ---- verified writes + persistent retry queue ----
type Op = { coll: Coll; kind: 'upsert' | 'delete' | 'op'; entity?: any; id?: string };

export interface Operation {
  opId?: string;
  orgId: string | null;
  upserts: { c: Coll; e: any }[];
  deltas: { p: string; b: string; d: number }[];
  deletes: { c: Coll; id: string }[];
}
/** The last write failure, so the retry queue can tell "offline, try again" from
 *  "the server will never accept this row". A permanent refusal used to sit in
 *  the queue forever, and a queue full of rows that can never land is how a real
 *  write gets lost later. */
let lastWriteError: { status?: number; code?: string; message?: string } | null = null;
let droppedWrites = 0;
const permanentFailure = (e: { status?: number; code?: string } | null): boolean => {
  if (!e) return false;
  const st = Number(e.status ?? 0);
  if (st === 0) return false;                       // offline or network: retry
  if (st === 401 || st === 408 || st === 429) return false;
  if (st >= 500) return false;
  return st >= 400;                                 // 400, 403, 404, 409, 422
};
export const droppedWriteCount = () => droppedWrites;

/** Why the last write was refused, in words a person can act on.
 *
 *  A refusal the server will repeat for ever is not "offline, retrying": the screen used to say
 *  «سيُعاد تلقائيًا عند الاتصال» for a duplicate account code, which promises the write will land
 *  later when it will never land at all. The database knows which rule was broken; this carries
 *  that answer up to the toast instead of a reassuring guess. */
export function lastRefusal(): string | null {
  if (!permanentFailure(lastWriteError)) return null;
  const code = String(lastWriteError?.code ?? '');
  const detail = String(lastWriteError?.message ?? '');
  if (code === '23505' || /duplicate key/i.test(detail)) {
    if (/ns_led_accounts/.test(detail)) return 'رقم الحساب مستخدم بالفعل في هذه الشركة — اختر رقمًا آخر';
    if (/ns_branches/.test(detail)) return 'اسم الفرع مستخدم بالفعل في هذه الشركة — اختر اسمًا آخر';
    return 'السجل موجود بالفعل — لا يمكن تكراره';
  }
  return detail || 'الخادم رفض العملية — راجع البيانات';
}

const QKEY = 'ns_retry_queue';
let queue: Op[] = [];
try { queue = JSON.parse(localStorage.getItem(QKEY) ?? '[]'); } catch { queue = []; }
const persistQueue = () => localStorage.setItem(QKEY, JSON.stringify(queue));
export function pendingCount() { return queue.length; }

/** Atomic composite operation — applies stock deltas with row locks and row
 * upserts/deletes in ONE database transaction (no lost updates, no partial
 * sales). Falls back to the retry queue like any other write. */
export type ApplyOutcome =
  | { status: 'applied'; invoices?: { id: string; no: string }[] }
  | { status: 'rejected'; msg: string }
  | { status: 'unreachable' };

async function rawApplyOp(op: Operation): Promise<ApplyOutcome> {
  const user = await getUser(); if (!user) return { status: 'unreachable' };
  // Idempotency key: a repeated request after a lost response is a no-op
  // server-side (ns_apply_op records the id in the same transaction).
  const p_op = {
    opId: op.opId ?? crypto.randomUUID(),
    orgId: op.orgId ?? activeOrg,
    upserts: op.upserts.map(u => ({ t: tbl(u.c), e: u.e })),
    deltas: op.deltas,
    deletes: op.deletes.map(d => ({ t: tbl(d.c), id: d.id })),
  };
  op.opId = p_op.opId;
  let data: any = null, error: any = null;
  try { ({ data, error } = await sb.rpc('ns_apply_op', { p_op })); } catch { return { status: 'unreachable' }; }
  if (error) {
    // A package limit is a decision, not a network problem: the gate answers
    // 402 with the sentence to show. Retrying it would never succeed.
    const limitMsg = (error as any).message || '';
    if ((error as any).code === 'P0001' || (error as any).hint === 'plan_limit') {
      return { status: 'rejected', msg: limitMsg || 'وصلت لحد الباقة' };
    }
    // A refusal the server will repeat for ever (a constraint, a permission, a
    // bad row) is not "offline": telling the person it will retry when connected
    // hid a real refusal behind a success-shaped message and filled the queue
    // with rows that could never land.
    const st = Number((error as any).status ?? 0);
    const code = (error as any).code;
    // PostgREST errors carry a SQLSTATE in `code` and often no HTTP status, so
    // both signals count: a constraint or permission class code never gets better
    // by retrying.
    const permanent = (st >= 400 && st < 500 && st !== 401 && st !== 408 && st !== 429)
      || /^(23|42)/.test(String(code ?? ''));
    if (permanent) {
      const msg = code === '23505'
        ? 'العملية اترفضت — السجل موجود بالفعل (اتسجل قبل كده)'
        : ((error as any).message ?? 'تم رفض العملية');
      return { status: 'rejected', msg };
    }
    return { status: 'unreachable' }; // transport/server down -> safe to retry (idempotent)
  }
  if (data && data.ok === false) return { status: 'rejected', msg: data.msg ?? 'تم رفض العملية' };
  return { status: 'applied', invoices: Array.isArray(data?.invoices) ? data.invoices : [] };
}

/** Apply a composite operation atomically.
 * - rejected: business rule (stock, permissions) -> NEVER retried; caller
 *   reconciles local state with the server.
 * - unreachable: transient (offline) -> queued, and safe to retry because of
 *   the idempotency key. */
export async function applyOperation(op: Operation): Promise<ApplyOutcome> {
  const outcome = await rawApplyOp(op);
  if (outcome.status === 'unreachable')
    { queue.push({ coll: 'invoices', kind: 'op', entity: op }); persistQueue(); }
  return outcome;
}

/** The invoice as the app knows it, rebuilt from its document row and its lines.
 *  `no` is the issued number (INV-2026-000123) the database allocated. */
const invoiceFromRows = (d: any, lines: any[]) => ({
  id: d.id,
  no: d.doc_no ?? undefined,
  kind: d.kind,
  partnerId: d.partner_id ?? undefined,
  branchId: d.branch_id ?? undefined,
  date: d.doc_date ?? '',
  dueDate: d.due_date ?? undefined,
  subtotal: Number(d.subtotal ?? 0),
  vat: Number(d.vat ?? 0),
  total: Number(d.total ?? 0),
  collected: Number(d.collected ?? 0),
  status: d.status ?? undefined,
  note: d.note ?? undefined,
  paymentMethod: d.payment_method ?? undefined,
  shiftId: d.shift_id ?? undefined,
  workOrderId: d.work_order_id ?? undefined,
  secret: d.secret ?? undefined,
  etax: d.etax ?? undefined,
  cancelledAt: d.cancelled_at ?? undefined,
  cancelReason: d.cancel_reason ?? undefined,
  items: (lines ?? []).map((l: any) => ({
    productId: l.product_id ?? undefined,
    name: l.name ?? '',
    qty: Number(l.qty ?? 0),
    price: Number(l.price ?? 0),
    unit: l.unit ?? undefined,
    factor: l.factor === null || l.factor === undefined ? undefined : Number(l.factor),
    baseQty: l.base_qty === null || l.base_qty === undefined ? undefined : Number(l.base_qty),
    cost: l.cost === null || l.cost === undefined ? undefined : Number(l.cost),
    labor: l.labor ?? undefined,
  })),
  rowId: d.id,
  orgId: d.org_id ?? null,
});

/** One window of invoices with their lines: two queries, not one per invoice. */
export async function loadInvoicesWindow(cap: number, offset = 0): Promise<any[]> {
  const { data: docs, error } = await sb.from('ns_invoice_docs')
    .select('*')
    .order('doc_date', { ascending: false })
    .order('created_at', { ascending: false })
    .range(offset, offset + cap - 1);
  if (error || !docs) return [];
  if (!docs.length) return [];
  const ids = docs.map((d: any) => d.id);
  const { data: lines } = await sb.from('ns_invoice_lines').select('*').in('invoice_id', ids).order('position');
  const byInvoice = new Map<string, any[]>();
  for (const l of lines ?? []) {
    const list = byInvoice.get(l.invoice_id) ?? [];
    list.push(l);
    byInvoice.set(l.invoice_id, list);
  }
  return docs.map((d: any) => invoiceFromRows(d, byInvoice.get(d.id) ?? []));
}

/** One page of the invoice list, newest first, straight from the table. The app
 *  keeps a window in memory; the list asks for the next page when it needs it. */
export async function invoicesPage(offset: number, limit = 100): Promise<any[]> {
  return loadInvoicesWindow(limit, offset);
}

/** Purchase orders as the app knows them: header plus lines, two queries. */
export async function loadPurchaseOrders(): Promise<any[]> {
  const { data: docs, error } = await sb.from('ns_purchase_order_docs')
    .select('*')
    .order('ordered_on', { ascending: false })
    .limit(1000);
  if (error || !docs || !docs.length) return [];
  const ids = docs.map((d: any) => d.id);
  const { data: lines } = await sb.from('ns_purchase_order_lines').select('*').in('order_id', ids).order('position');
  const byOrder = new Map<string, any[]>();
  for (const l of lines ?? []) {
    const list = byOrder.get(l.order_id) ?? [];
    list.push(l);
    byOrder.set(l.order_id, list);
  }
  return docs.map((d: any) => ({
    id: d.id,
    number: d.order_no ?? undefined,
    supplierId: d.supplier_id ?? undefined,
    status: d.status ?? undefined,
    date: d.ordered_on ?? '',
    expectedDate: d.expected_on ?? undefined,
    total: Number(d.total ?? 0),
    notes: d.notes ?? undefined,
    approvedBy: d.approved_by ?? undefined,
    items: (byOrder.get(d.id) ?? []).map((l: any) => ({
      // the line's own id, so a receipt or a return can name the line the server knows;
      // and what has arrived, so a reload shows the same numbers the receipt wrote
      id: l.id,
      receivedQty: Number(l.received_qty ?? 0),
      productId: l.product_id ?? undefined,
      name: l.name ?? '',
      qty: Number(l.qty ?? 0),
      cost: Number(l.cost ?? 0),
      unit: l.unit ?? undefined,
      factor: l.factor === null ? undefined : Number(l.factor),
      baseQty: l.base_qty === null ? undefined : Number(l.base_qty),
    })),
    rowId: d.id,
    orgId: d.org_id ?? null,
  }));
}

/** The movement history as the app knows it: newest first, bounded, from the
 *  append-only table rather than the whole collection. */
export async function loadStockMoves(cap: number): Promise<any[]> {
  const { data, error } = await sb.from('ns_stock_movements')
    .select('*')
    .order('moved_on', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(cap);
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  return data.map((m: any) => ({
    id: m.id,
    date: m.moved_on ?? '',
    productId: m.product_id ?? undefined,
    branchId: m.branch_id ?? undefined,
    qty: Number(m.qty ?? 0),
    type: m.move_type ?? undefined,
    ref: m.ref ?? undefined,
    name: m.name ?? undefined,
    rowId: m.id,
    orgId: m.org_id ?? null,
  }));
}

/** Staff, advances and leave requests as the app knows them, read from the
 *  ported tables instead of the JSONB blob. Writes still go through the JSONB
 *  path; its triggers mirror every insert, update and delete into these tables,
 *  so the two cannot drift while the read side is new. */
const hrScope = (q: any) => (activeOrg ? q.eq('org_id', activeOrg) : q);

export async function loadEmployees(): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_hr_employees').select('*'));
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  return data.map((r: any) => ({
    id: r.id, name: r.name ?? '', role: r.role ?? '', department: r.department ?? '',
    phone: r.phone ?? '', salary: Number(r.salary ?? 0), allowances: Number(r.allowances ?? 0),
    deductions: Number(r.deductions ?? 0),
    leaveBalance: r.leave_balance == null ? undefined : Number(r.leave_balance),
    hiredAt: r.hired_at ?? undefined, salaryHistory: r.salary_history ?? [],
    createdAt: r.created_at, rowId: r.id, orgId: r.org_id ?? null,
  }));
}

export async function loadAdvances(): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_hr_advances').select('*'));
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  return data.map((r: any) => ({
    id: r.id, employeeId: r.employee_id ?? undefined, amount: Number(r.amount ?? 0),
    remaining: Number(r.remaining ?? 0), date: r.issued_on ?? '', createdAt: r.created_at,
    rowId: r.id, orgId: r.org_id ?? null,
  }));
}

export async function loadLeaves(): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_hr_leaves').select('*'));
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  return data.map((r: any) => ({
    id: r.id, employeeId: r.employee_id ?? undefined, type: r.leave_type ?? '',
    from: r.from_date ?? '', to: r.to_date ?? '', days: Number(r.days ?? 0),
    status: r.status ?? '', requestedAt: r.requested_at ?? undefined,
    approvedAt: r.approved_at ?? undefined, createdAt: r.created_at, rowId: r.id, orgId: r.org_id ?? null,
  }));
}

/** Payroll runs as the app knows them: the header plus its lines, from the two
 *  ported tables. Writes still go through the JSONB path, whose trigger rebuilds
 *  the run and its lines. */
export async function loadPayrollRuns(): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_hr_payroll_runs').select('*').order('run_date', { ascending: false }));
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  const ids = data.map((r: any) => r.id);
  let lines: any[] = [];
  if (ids.length) {
    const { data: ls, error: le } = await sb.from('ns_hr_payroll_lines').select('*').in('run_id', ids).order('position');
    if (le) return [];
    lines = ls ?? [];
  }
  const byRun = new Map<string, any[]>();
  for (const l of lines) {
    const a = byRun.get(l.run_id) ?? [];
    a.push({
      employeeId: l.employee_id ?? undefined, name: l.name ?? '',
      salary: Number(l.salary ?? 0), allowances: Number(l.allowances ?? 0), deductions: Number(l.deductions ?? 0),
      gross: Number(l.gross ?? 0), net: Number(l.net ?? 0), advance: Number(l.advance ?? 0), unpaid: Number(l.unpaid ?? 0),
    });
    byRun.set(l.run_id, a);
  }
  return data.map((r: any) => ({
    id: r.id, month: r.run_month ?? '', date: r.run_date ?? '',
    gross: r.gross == null ? undefined : Number(r.gross), total: Number(r.total ?? 0),
    advances: r.advances == null ? undefined : Number(r.advances), status: r.status ?? undefined,
    journalAccount: r.journal_account ?? undefined, paidFrom: r.paid_from ?? undefined,
    cancelledAt: r.cancelled_at ?? undefined, cancelledBy: r.cancelled_by ?? undefined,
    reversalRef: r.reversal_ref ?? undefined, createdAt: r.created_at,
    lines: byRun.get(r.id) ?? [], rowId: r.id, orgId: r.org_id ?? null,
  }));
}

/** Leads as the app knows them, from ns_crm_leads. */
export async function loadLeads(): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_crm_leads').select('*').order('created_at', { ascending: false }));
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  return data.map((r: any) => ({
    id: r.id, name: r.name ?? '', company: r.company ?? '', phone: r.phone ?? '',
    stage: r.stage ?? 'new', value: Number(r.value ?? 0), notes: r.notes ?? '',
    createdAt: r.created_at, rowId: r.id, orgId: r.org_id ?? null,
  }));
}

/** The counts on the settings "about" card, counted in the database.
 *  A count taken from a loaded page is a lie the moment the page caps: the
 *  invoices card read 400 for a company with 5,950 invoices. Every number here
 *  is `count(*)` over the table the screen lists, scoped to the active company. */
export async function loadCounts(): Promise<Record<string, number>> {
  const tables: Record<string, string> = {
    products: 'ns_products', partners: 'ns_partners', invoices: 'ns_invoices',
    leads: 'ns_crm_leads', employees: 'ns_hr_employees', tasks: 'ns_biz_tasks',
    journals: 'ns_journals', payments: 'ns_payments', branches: 'ns_op_branches',
  };
  const out: Record<string, number> = {};
  const entries = Object.entries(tables);
  const results = await Promise.all(entries.map(async ([key, table]) => {
    const { count, error } = await hrScope(sb.from(table).select('*', { count: 'exact', head: true }));
    if (error) throw new Error(`${key}: ${error.message}`);
    return [key, count ?? 0] as [string, number];
  }));
  for (const [k, v] of results) out[k] = v;
  return out;
}

/** Company settings, the activity log and work orders, from their ported tables. */
export async function loadCompanySettings(): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_co_company_settings').select('*'));
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({
    id: r.id, poApprovalLimit: r.po_approval_limit == null ? undefined : Number(r.po_approval_limit),
    createdAt: r.created_at, rowId: r.id, orgId: r.org_id ?? null,
  }));
}

/** One record's own history: the rows whose `ref` is that record, newest first.
 *  The scope is the row policy's job — a caller only ever sees their own company —
 *  and the filter is the record's, so a history can never be wider than the record
 *  it belongs to. */
export async function activityForRecord(ref: string, cap = 100): Promise<any[] | null> {
  if (getMode() !== 'cloud') return null;
  const { data, error } = await sb
    .from('ns_aud_activity')
    .select('id,at,actor,kind,ref,text,total,doc,doc_type')
    .eq('ref', ref)
    .order('at', { ascending: false })
    .limit(cap);
  if (error) return null;
  return data ?? [];
}

export async function loadActivity(cap: number): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_aud_activity').select('*').order('at', { ascending: false }).limit(cap));
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({
    id: r.id, at: r.at ?? r.created_at, by: r.actor ?? undefined, kind: r.kind ?? undefined,
    ref: r.ref ?? undefined, text: r.text ?? undefined, month: r.month ?? undefined,
    total: r.total == null ? undefined : Number(r.total), doc: r.doc ?? undefined,
    doc_type: r.doc_type ?? undefined, revision: r.revision ?? undefined,
    client_ip: r.client_ip ?? undefined, user_agent: r.user_agent ?? undefined,
    createdAt: r.created_at, rowId: r.id, orgId: r.org_id ?? null,
  }));
}

export async function loadWorkOrders(): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_wo_work_orders').select('*').order('created_at', { ascending: false }));
  if (error) throw new Error(error.message);
  return (data ?? []).map((r: any) => ({
    id: r.id, number: r.number ?? '', customerId: r.customer_id ?? undefined,
    technician: r.technician ?? undefined, description: r.description ?? undefined,
    status: r.status ?? 'new', dueDate: r.due_date ?? undefined, deliveredAt: r.delivered_at ?? undefined,
    parts: r.parts ?? [], labor: r.labor ?? [], subtotal: Number(r.subtotal ?? 0),
    vat: Number(r.vat ?? 0), total: Number(r.total ?? 0), invoiceId: r.invoice_id ?? undefined,
    createdAt: r.created_at, rowId: r.id, orgId: r.org_id ?? null,
  }));
}

/** The chart of accounts as the app knows it, from ns_led_accounts. The trial
 *  balance already reads the journal columns, so the chart and the report it
 *  feeds come from the same side of the port. Account ids repeat across
 *  companies, so rows are keyed by company and id in the table. */
export async function loadAccounts(): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_led_accounts').select('*').order('code'));
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  return data.map((r: any) => ({
    id: r.id, code: r.code ?? '', name: r.name ?? '', type: r.acct_type ?? 'asset',
    parent: r.parent ?? undefined, isGroup: !!r.is_group, opening: Number(r.opening ?? 0),
    createdAt: r.created_at, rowId: r.id, orgId: r.org_id ?? null,
  }));
}

/** Branches and shifts as the app knows them, from the ported tables. A branch
 *  id is only unique inside a company, so the ported branch row is keyed by the
 *  company and the id. Writes still go through the JSONB path. */
export async function loadBranches(): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_op_branches').select('*').order('name'));
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  return data.map((r: any) => ({
    id: r.id, name: r.name ?? '', address: r.address ?? undefined,
    createdAt: r.created_at, rowId: r.id, orgId: r.org_id ?? null,
  }));
}

export async function loadShifts(cap: number): Promise<any[]> {
  const { data, error } = await hrScope(sb.from('ns_op_shifts').select('*').order('opened_at', { ascending: false }).limit(cap));
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  return data.map((r: any) => ({
    id: r.id, openedAt: r.opened_at ?? undefined, closedAt: r.closed_at ?? undefined,
    openingCash: Number(r.opening_cash ?? 0),
    countedCash: r.counted_cash == null ? undefined : Number(r.counted_cash),
    expectedCash: r.expected_cash == null ? undefined : Number(r.expected_cash),
    diff: r.cash_diff == null ? undefined : Number(r.cash_diff),
    salesCount: r.sales_count == null ? undefined : Number(r.sales_count),
    salesTotal: r.sales_total == null ? undefined : Number(r.sales_total),
    createdAt: r.created_at, rowId: r.id, orgId: r.org_id ?? null,
  }));
}

/** Customers and suppliers as the app knows them, with their totals taken from
 *  the documents rather than added up in the browser. */
export async function loadPartners(): Promise<any[]> {
  const { data, error } = await sb.rpc('ns_partner_list', { p_search: null });
  if (error) throw new Error(error.message);
  if (!Array.isArray(data)) return [];
  return data.map((p: any) => ({
    ...p,
    id: p.id,
    paymentTerms: p.paymentTerms ?? undefined,
    terms: p.paymentTerms ?? undefined,
    salesTotal: Number(p.salesTotal ?? 0),
    outstanding: Number(p.outstanding ?? 0),
    rowId: p.id,
    orgId: activeOrg,
  }));
}

/** The catalogue as the app knows it: the product row plus its stock, with the
 *  total derived from the branch rows instead of stored on the product. */
export async function loadCatalog(): Promise<any[]> {
  const { data, error } = await sb.rpc('ns_catalog', { p_search: null, p_limit: 1000 });
  // A failed read must not look like an empty company: throw, and let loadAll
  // report which collection could not be read.
  if (error) throw new Error(`${'${'}error.message${'}'}`);
  if (!data) return [];
  return (data.rows ?? []).map((r: any) => ({
    ...r,
    id: r.id,
    cost: Number(r.cost ?? 0),
    price: Number(r.price ?? 0),
    minStock: Number(r.minStock ?? 0),
    stock: Number(r.stock ?? 0),
    branchStock: Object.fromEntries(Object.entries(r.branchStock ?? {}).map(([k, v]) => [k, Number(v)])),
    rowId: r.id,
    orgId: activeOrg,
  }));
}

/** The journal as the app knows it, rebuilt from its header and its lines. */
const journalFromRows = (e: any, lines: any[]) => ({
  id: e.id,
  date: e.entry_date ?? '',
  note: e.note ?? undefined,
  source: e.source ?? undefined,
  ref: e.ref ?? undefined,
  lines: (lines ?? []).map((l: any) => ({ code: l.code, debit: Number(l.debit ?? 0), credit: Number(l.credit ?? 0) })),
  rowId: e.id,
  orgId: e.org_id ?? null,
});

/** One window of journal entries with their lines: two queries, not one each. */
export async function loadJournalsWindow(cap: number): Promise<any[]> {
  const { data: heads, error } = await sb.from('ns_journal_entries')
    .select('*')
    .order('entry_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(cap);
  if (error || !heads || !heads.length) return [];
  const ids = heads.map((h: any) => h.id);
  const { data: lines } = await sb.from('ns_journal_lines').select('*').in('entry_id', ids).order('position');
  const byEntry = new Map<string, any[]>();
  for (const l of lines ?? []) {
    const list = byEntry.get(l.entry_id) ?? [];
    list.push(l);
    byEntry.set(l.entry_id, list);
  }
  return heads.map((h: any) => journalFromRows(h, byEntry.get(h.id) ?? []));
}

/** One page of the general journal, newest first, with the total count so the
 *  screen can say what it is a window of. */
export async function journalsPage(offset: number, limit = 200): Promise<{ rows: any[]; total: number }> {
  const { data, error } = await sb.rpc('ns_journal_page', { p_offset: offset, p_limit: limit });
  if (error || !data) return { rows: [], total: 0 };
  const rows = (data.rows ?? []).map((r: any) => ({ ...r.data, id: r.data?.id ?? r.id, rowId: r.id, orgId: r.org_id ?? null }));
  return { rows, total: Number(data.total ?? rows.length) };
}

/** The ageing report, computed by the database over every invoice, not by the
 *  browser over the ones it happens to hold. */
export async function agingReportRemote(asOf?: string): Promise<any | null> {
  const { data, error } = await sb.rpc('ns_aging_report', { p_as_of: asOf ?? new Date().toISOString().slice(0, 10) });
  if (error || !data) return null;
  return data;
}

/** The trial balance, summed in SQL over every journal entry. */
/** The ledger's net per month — the same computation as the income statement, grouped
 *  by month in the database so a browser holding a window cannot answer it. */
export async function netProfitMonthly(months = 6): Promise<any[] | null> {
  const { data, error } = await sb.rpc('ns_net_profit_monthly', { p_months: months });
  if (error || !Array.isArray(data)) return null;
  return data;
}

export async function trialBalanceRemote(from?: string, to?: string): Promise<any | null> {
  const { data, error } = await sb.rpc('ns_trial_balance', { p_from: from || null, p_to: to || null });
  if (error || !data) return null;
  return data;
}

/** A customer's or supplier's own totals, over every document they have. */
export async function partnerTotals(partnerId: string): Promise<any | null> {
  const { data, error } = await sb.rpc('ns_partner_totals', { p_partner_id: partnerId });
  if (error || !data) return null;
  return data;
}

/** Close a shift: the database locks it, counts its documents and refuses a
 *  second close. Returns the record it wrote. */
export async function shiftClose(shiftId: string, countedCash: number | null): Promise<any | null> {
  const { data, error } = await sb.rpc('ns_shift_close', { p_shift_id: shiftId, p_counted_cash: countedCash });
  if (error) return { ok: false, code: 'error', msg: error.message };
  return data;
}

/** What a POS shift sold, counted by the database. */
export async function shiftTotals(shiftId: string): Promise<{ count: number; total: number; cash: number } | null> {
  const { data, error } = await sb.rpc('ns_shift_totals', { p_shift_id: shiftId });
  if (error || !data) return null;
  return { count: Number(data.count ?? 0), total: Number(data.total ?? 0), cash: Number(data.cash ?? 0) };
}

/** The dashboard figures, summed in SQL over every invoice. */
export async function dashboardFigures(months = 6): Promise<any | null> {
  const { data, error } = await sb.rpc('ns_dashboard_figures', { p_months: months });
  if (error || !data) return null;
  return data;
}

/** Unread alerts, counted by the database over every alert. */
export async function notificationsUnreadRemote(): Promise<number | null> {
  const { data, error } = await sb.rpc('ns_notifications_unread');
  if (error || data === null || data === undefined) return null;
  return Number(data);
}

/** Updates only the fields that changed, on a collection that lives in columns.
 *  A full-row upsert is the wrong tool there: it rewrites every column from
 *  whatever the browser happens to hold. */
export async function updateRow(c: Coll, id: string, patch: any): Promise<boolean> {
  const ported = PORTED[c];
  if (!ported) return false;
  const { error } = await sb.from(ported.table).update(patch).eq('id', id);
  return !error;
}

/** Uploads through the one door, which enforces the session, the company and
 *  the 10 MB cap. Returns the stored row, or null if the door refused. */
export async function uploadFile(file: File, orgId: string, ref?: string): Promise<any | null> {
  const { data: sess } = await sb.auth.getSession();
  const token = sess.session?.access_token;
  if (!token) return null;
  const qs = new URLSearchParams({ org: orgId, name: file.name, ...(ref ? { ref } : {}) });
  // in the deployed stack the door is behind the same origin; a local run can
  // point straight at it
  const base = (import.meta as any).env?.VITE_FILES_URL || '';
  const r = await fetch(`${base}/files?${qs.toString()}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': file.type || 'application/octet-stream' },
    body: file,
  });
  if (!r.ok) return null;
  return r.json();
}

/** A quotation is created through the server function, never by a direct
 *  insert: the table's write policy is false on purpose. */
export async function createQuotation(payload: { orgId: string; customer: string; items: any[]; serviceRequest?: string; vat?: number }): Promise<any | null> {
  const { data, error } = await sb.rpc('ns_quotation_create', {
    p_org: payload.orgId, p_customer: payload.customer, p_items: payload.items,
    p_service_request: payload.serviceRequest ?? null, p_vat: payload.vat ?? 14,
  });
  if (error || !data?.ok) return null;
  return data.quotation;
}

async function rawUpsert(c: Coll, e: any): Promise<boolean> {
  const user = await getUser(); if (!user) return false;
  const ported = PORTED[c];
  if (ported) {
    const row = ported.toRow(e, user.id);
    // A ported table keys on a uuid, but an entity made in the app carries a
    // readable id. The row gets the uuid, and the entity is told which row it
    // is, so a later edit or delete finds the row instead of missing it.
    if (!isUuid(row.id) && !ported.keepId) { row.id = crypto.randomUUID(); e.rowId = row.id; }
    const { error } = await sb.from(ported.table).upsert(row);
    lastWriteError = error ? { status: (error as any).status, code: (error as any).code } : null;
    return !error;
  }
  // the journal is an entry plus its lines, written in one transaction
  if (c === 'journals') {
    const { data, error } = await sb.rpc('ns_journal_upsert', { p_e: e, p_org: activeOrg });
    return !error && data?.ok !== false;
  }
  // a product is a catalogue row plus a stock row per branch: one call, one
  // transaction, so the quantity and the facts cannot disagree
  if (c === 'products') {
    const { data, error } = await sb.rpc('ns_product_upsert', {
      p_e: e, p_org: activeOrg, p_branch: (e as any).__branch ?? null,
    });
    if (error) return false;
    if (data?.ok === false) return false;
    if (data?.id) e.rowId = data.id;
    return true;
  }
  // a payroll run is a header plus its lines: one server call, one transaction,
  // and the function refuses a total that does not equal its lines
  if (c === 'payrollRuns') {
    const { data, error } = await sb.rpc('ns_payroll_run_upsert', { p_run: e, p_org: activeOrg });
    if (error) return false;
    if (data?.ok === false) return false;
    if (data?.id) e.rowId = data.id;
    return true;
  }
  // a purchase order is a header plus its lines: one server call, one
  // transaction, and the function refuses a total that is not its lines
  if (c === 'purchaseOrders') {
    const { data, error } = await sb.rpc('ns_purchase_order_upsert', { p_order: e, p_org: activeOrg });
    if (error) return false;
    if (data?.ok === false) return false;
    if (data?.id) e.rowId = data.id;
    return true;
  }
  // the invoice is a document plus its lines: one server call, one transaction
  if (c === 'invoices') {
    const { data, error } = await sb.rpc('ns_invoice_upsert', { p_e: e, p_org: activeOrg });
    return !error && data?.ok !== false;
  }
  const rowId = e.rowId ?? e.id;
  const { error } = await sb.from(tbl(c)).upsert({ id: rowId, user_id: user.id, org_id: activeOrg, data: e });
  lastWriteError = error ? { status: (error as any).status, code: (error as any).code, message: (error as any).message } : null;
  return !error;
}
async function rawDelete(c: Coll, id: string): Promise<boolean> {
  const ported = PORTED[c];
  const { error } = await sb.from(ported ? ported.table : tbl(c)).delete().eq('id', id);
  lastWriteError = error ? { status: (error as any).status, code: (error as any).code } : null;
  return !error;
}

/** One purchase return against one received order: its own document, and the server decides
 *  how much can go back by re-reading the line under a lock. */
export async function savePurchaseReturn(ret: {
  id: string; orderId: string; date: string; returnedByName?: string; note?: string;
  lines: { orderLineId: string; qty: number }[];
}): Promise<{ ok: boolean; status?: string }> {
  if (mode !== 'cloud') return { ok: true };
  const { data, error } = await sb.rpc('ns_purchase_return_save', { p_return: ret, p_org: activeOrg });
  if (error) return { ok: false };
  return { ok: data?.ok !== false, status: data?.status };
}

/** One collection: the payment row, its entry, and the invoice's collected amount and status,
 *  in one server call. The invoice is locked and read for its own balance, so two devices
 *  collecting the same money cannot both succeed; the payment id is the retry key, so the
 *  same collection sent twice collects once. */
export async function savePayment(payment: {
  id: string; invoiceId: string; partnerId?: string; date: string; amount: number;
  method: string; reference?: string; note?: string; takenBy?: string;
}, lines: { code: string; debit: number; credit: number }[]): Promise<{ ok: boolean; duplicate?: boolean; collected?: number; outstanding?: number; status?: string }> {
  if (mode !== 'cloud') return { ok: true };
  const { data, error } = await sb.rpc('ns_payment_save', { p_payment: payment, p_org: activeOrg, p_lines: lines });
  if (error) return { ok: false };
  return {
    ok: data?.ok !== false,
    duplicate: data?.duplicate,
    collected: data?.collected === undefined ? undefined : Number(data.collected),
    outstanding: data?.outstanding === undefined ? undefined : Number(data.outstanding),
    status: data?.status,
  };
}

/** One receipt against one purchase order: its header, its lines, the received quantities and
 *  the order's status, in one server call. The database refuses more than a line still owes
 *  and computes the status itself, so a screen cannot mark an order received while it is short. */
export async function saveReceipt(receipt: {
  id: string; orderId: string; date: string; receivedByName?: string; note?: string;
  lines: { orderLineId: string; qty: number }[];
}): Promise<{ ok: boolean; status?: string }> {
  if (mode !== 'cloud') return { ok: true };
  const { data, error } = await sb.rpc('ns_purchase_receipt_save', { p_receipt: receipt, p_org: activeOrg });
  if (error) return { ok: false };
  return { ok: data?.ok !== false, status: data?.status };
}

/** Upsert a row. Returns true on confirmed save; on failure the op is queued for retry. */
export async function upsert(c: Coll, e: any): Promise<boolean> {
  const ok = await rawUpsert(c, e);
  if (!ok) {
    if (permanentFailure(lastWriteError)) { droppedWrites++; }
    else { queue.push({ coll: c, kind: 'upsert', entity: e }); persistQueue(); }
  }
  return ok;
}

/** Delete a row. Returns true on confirmed delete; queued for retry on failure. */
export async function remove(c: Coll, id: string, rowId?: string): Promise<boolean> {
  const ok = await rawDelete(c, rowId ?? id);
  if (!ok) {
    if (permanentFailure(lastWriteError)) { droppedWrites++; }
    else { queue.push({ coll: c, kind: 'delete', id }); persistQueue(); }
  }
  return ok;
}

/** Settings rows are keyed per user (settings_<uid>) — the old global
 * 'settings' id made every second user's upsert collide with the first
 * owner's row and fail RLS. loadSettings falls back to the legacy row. */
export async function saveSettings(s: Settings | null): Promise<boolean> {
  const user = await getUser(); if (!user || !s) return false;
  const { error } = await sb.from('ns_settings').upsert({ id: `settings_${user.id}`, user_id: user.id, data: s });
  return !error;
}

/** Writes the standard chart of accounts for a brand-new company. */
async function seedChartOfAccounts(orgId: string): Promise<boolean> {
  const now = new Date().toISOString();
  // ids are unique per company: the chart's fixed ids (acc_1101 …) are shared
  // by every company and ns_accounts has a global primary key, so a second
  // company's insert would collide with the first one's rows
  const rows = DEFAULT_COA.map(a => {
    const id = `${orgId}_${a.id}`;
    return { id, org_id: orgId, data: { ...a, id, createdAt: now } };
  });
  const { error } = await sb.from('ns_accounts').insert(rows);
  if (!error) return true;
  // fall back to the retry queue (per-row) if the bulk insert was refused
  let ok = true;
  for (const r of rows) if (!(await upsert('accounts', { ...r.data, orgId }))) ok = false;
  return ok;
}

/** Every company needs a chart of accounts and a main branch. A brand-new
 * cloud workspace starts completely empty, which leaves the trial balance,
 * income statement and balance sheet blank and the account pickers with
 * nothing to pick — the postings are right but the books are unreadable.
 * Seed them once, on the first load of a workspace that has none. */
export async function ensureStructure(data: DBData): Promise<DBData> {
  const now = new Date().toISOString();
  const orgId = activeOrg ?? 'org';
  let accounts = data.accounts ?? [];
  if (!accounts.length) {
    accounts = DEFAULT_COA.map(a => ({ ...a, id: `${orgId}_${a.id}`, createdAt: now }));
    for (const a of accounts) await upsert('accounts', a);
  } else {
    // a newer release can add a default account (1105 سلف الموظفين). An
    // existing company must get it too, or those postings fall out of the
    // trial balance — the exact hole the chart fix closed in December.
    const have = new Set(accounts.map((a: any) => a.code));
    const missing = DEFAULT_COA.filter(a => !have.has(a.code));
    if (missing.length) {
      const added = missing.map(a => ({ ...a, id: `${orgId}_${a.id}`, createdAt: now }));
      for (const a of added) await upsert('accounts', a);
      accounts = [...accounts, ...added];
    }
  }
  let branches = data.branches ?? [];
  if (!branches.length) {
    // the branch's id is 'main' everywhere: stock rows key their quantities by it,
    // a sale names it, and ns_op_branches is unique per company on (org_id, id), so
    // no org prefix is needed. The prefix belonged to the old JSONB table.
    const main = { id: 'main', name: 'الفرع الرئيسي', createdAt: now };
    branches = [main];
    await upsert('branches', main);
  }
  return { ...data, accounts, branches };
}

// ===== cloud backups (ns_backups) =====
const BK_MAX = 7;

/** Create a cloud snapshot for the active org/user; keeps the last BK_MAX. */
export async function createBackup(payload: string): Promise<boolean> {
  const user = await getUser(); if (!user) return false;
  const { error } = await sb.from('ns_backups').insert({
    id: 'bk_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    org_id: activeOrg, user_id: user.id,
    data: JSON.parse(payload), size: payload.length,
  });
  if (error) return false;
  // trim old snapshots beyond BK_MAX
  const { data: all } = await sb.from('ns_backups').select('id').order('created_at', { ascending: false }).limit(BK_MAX + 5);
  if (all && all.length > BK_MAX) {
    const extra = all.slice(BK_MAX).map((r: any) => r.id);
    await sb.from('ns_backups').delete().in('id', extra);
  }
  return true;
}

export interface BackupMeta { id: string; created_at: string; size: number }

export async function listBackups(): Promise<BackupMeta[]> {
  const { data } = await sb.from('ns_backups').select('id, size, created_at').order('created_at', { ascending: false }).limit(20);
  return (data ?? []) as BackupMeta[];
}

export async function fetchBackup(id: string): Promise<any | null> {
  const { data } = await sb.from('ns_backups').select('data').eq('id', id).maybeSingle();
  return data;
}

export async function deleteBackup(id: string): Promise<boolean> {
  const { error } = await sb.from('ns_backups').delete().eq('id', id);
  return !error;
}

export async function latestBackupAt(): Promise<{ created_at: string; size: number } | null> {
  const { data } = await sb.from('ns_backups').select('created_at, size').order('created_at', { ascending: false }).limit(1).maybeSingle();
  return data ?? null;
}

// ===== per-row remote updated_at, captured on each loadAll (conflict detection) =====
let lastMeta: Record<string, Record<string, string>> = {};
export const getLoadMeta = () => lastMeta;

/** Retry all queued ops. Returns the number still failing. */
export async function flushQueue(): Promise<number> {
  const still: Op[] = [];
  for (const op of queue) {
    if (op.kind === 'op') {
      const r = await rawApplyOp(op.entity as Operation);
      // business rejections never succeed later — drop them; local state was
      // already reconciled with the server when the op first failed
      if (r.status === 'unreachable') still.push(op);
    } else {
      const ok = op.kind === 'upsert' ? await rawUpsert(op.coll, op.entity) : await rawDelete(op.coll, op.id!);
      if (!ok) {
        if (permanentFailure(lastWriteError)) droppedWrites++; else still.push(op);
      }
    }
  }
  queue = still;
  persistQueue();
  return still.length;
}
window.addEventListener('online', () => { flushQueue(); });
setInterval(() => { if (queue.length) flushQueue(); }, 60000);

/** Verified, sequential migration of local data. Returns per-item report. */
export async function migrateLocal(local: DBData): Promise<{ ok: number; failed: number }> {
  let ok = 0, failed = 0;
  for (const c of COLLS)
    for (const e of (local as any)[c] ?? []) (await rawUpsert(c, e)) ? ok++ : failed++;
  if (local.settings) (await saveSettings(local.settings)) ? ok++ : failed++;
  return { ok, failed };
}

/** Merge remote data with local-only entities (used after a partially failed migration). */
export function mergeLocal(local: DBData, remote: DBData): DBData {
  const out: any = { ...remote };
  for (const c of COLLS) {
    const ids = new Set(remote[c as keyof DBData] ? (remote as any)[c].map((r: any) => r.id) : []);
    const extra = ((local as any)[c] ?? []).filter((r: any) => !ids.has(r.id));
    (out as any)[c] = [...(remote as any)[c], ...extra];
  }
  out.settings = remote.settings?.companyName ? remote.settings : local.settings;
  return out as DBData;
}


// ---- organizations & roles ----

export async function loadOrgs(): Promise<OrgInfo[]> {
  const user = await getUser(); if (!user) return [];
  // RLS lets us see ALL members of our orgs — keep only OUR OWN memberships,
  // otherwise the first member's role (the owner) leaks as yours.
  const { data: all, error } = await sb.from('ns_members').select('id, org_id, role, user_id');
  const memberships = (all ?? []).filter((m: any) => m.user_id === user.id);
  if (error || !memberships.length) return [];
  const ids = memberships.map((m: any) => m.org_id);
  const { data: orgs } = await sb.from('ns_orgs').select('id, name').in('id', ids);
  return (orgs ?? []).map((o: any) => ({
    id: o.id,
    name: o.name,
    role: (memberships.find((m: any) => m.org_id === o.id)?.role ?? 'sales') as Role,
  }));
}

/** Personal org bootstrap — every cloud user gets one automatically. */
export async function ensureOrg(preferredName: string): Promise<OrgInfo | null> {
  const user = await getUser(); if (!user) return null;
  const orgs = await loadOrgs();
  if (orgs.length) return orgs[0];
  const id = 'org_' + Math.random().toString(36).slice(2, 10);
  const name = preferredName || (user.email ?? 'مؤسستي').split('@')[0];
  const { error: e1 } = await sb.from('ns_orgs').insert({ id, name, owner_id: user.id });
  if (e1) return null;
  const { error: e2 } = await sb.from('ns_members').insert({
    id: 'mem_' + Math.random().toString(36).slice(2, 10),
    org_id: id, user_id: user.id, role: 'owner',
  });
  if (e2) return null;
  // a company is born with its books: without a chart of accounts the trial
  // balance, income statement and balance sheet have nothing to show
  await seedChartOfAccounts(id);
  return { id, name, role: 'owner' };
}

export async function loadMembers(): Promise<any[]> {
  if (!activeOrg) return [];
  const { data } = await sb.from('ns_members').select('id, user_id, role, created_at').eq('org_id', activeOrg);
  return data ?? [];
}

export async function setMemberRole(memberId: string, role: Role): Promise<boolean> {
  const { error } = await sb.from('ns_members').update({ role }).eq('id', memberId);
  return !error;
}

export async function removeMember(memberId: string): Promise<boolean> {
  const { error } = await sb.from('ns_members').delete().eq('id', memberId);
  return !error;
}

export async function renameOrg(name: string): Promise<boolean> {
  if (!activeOrg) return false;
  const { error } = await sb.from('ns_orgs').update({ name }).eq('id', activeOrg);
  return !error;
}

/** An invite code is a bearer token: whoever types it joins the company with that role.
 *
 *  It used Math.random(), which is seeded from the clock and fine for a layout decision and
 *  wrong for a secret — two companies creating invites in the same millisecond drew from the
 *  same stream. It comes from the platform's cryptographic generator now, and so does the row
 *  id, which is a smaller version of the same mistake. */
export async function createInvite(role: Role): Promise<string | null> {
  if (!activeOrg) return null;
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.getRandomValues(new Uint8Array(12));
  const code = Array.from(bytes, b => alphabet[b % alphabet.length]).join('');
  const idBytes = crypto.getRandomValues(new Uint8Array(8));
  const id = 'inv_' + Array.from(idBytes, b => b.toString(16).padStart(2, '0')).join('');
  const { error } = await sb.from('ns_invites').insert({
    id, org_id: activeOrg, code, role,
  });
  return error ? null : code;
}

export async function listInvites(): Promise<any[]> {
  if (!activeOrg) return [];
  const { data } = await sb.from('ns_invites').select('id, code, role, used, expires_at, created_at')
    .eq('org_id', activeOrg).order('created_at', { ascending: false });
  return data ?? [];
}

export async function deleteInvite(id: string): Promise<boolean> {
  const { error } = await sb.from('ns_invites').delete().eq('id', id);
  return !error;
}

/** Join an organization using an invite code (RPC validates + inserts membership). */
export async function joinOrg(code: string): Promise<string | null> {
  const { data, error } = await sb.rpc('ns_join_org', { p_code: code.trim().toUpperCase() });
  if (error || !data) return null;
  return data as string;
}

/** One-time migration: attach org_id to legacy rows so the team can see them. */
export async function migrateOrgIds(data: DBData): Promise<number> {
  let n = 0;
  for (const c of COLLS) {
    // the ported collections always carry their company server-side, and the
    // server owns some of them (reminders are written by the job, not the app):
    // writing them back from here fails and, on a company with history, turns
    // into thousands of doomed requests on every boot
    if (PORTED[c]) continue;
    for (const e of (data as any)[c] ?? [])
      if (!(e as any).orgId && activeOrg) { if (await rawUpsert(c, e)) n++; }
  }
  return n;
}
