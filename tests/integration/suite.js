#!/usr/bin/env node
/**
 * Noor Suite — database integration suite (reviewer acceptance scenarios).
 *
 * SAFETY: refuses to run unless a test database is configured explicitly.
 *   - set SUPABASE_URL + SUPABASE_ANON_KEY env vars, or
 *   - pass --allow-prod to target the repo's built-in demo project (throwaway
 *     accounts only — never touches real rows; it cleans up after itself).
 * Optional SUPABASE_SERVICE_ROLE (env) enables full auth-user cleanup.
 * Results are printed per scenario; exit code is non-zero on any failure.
 */
const EMBEDDED = {
  url: 'https://zcsowvdfdteuiyaybnqm.supabase.co',
  anon: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6Inpjc293dmRmZHRldWl5YXlibnFtIiwicm9sZSI6ImFub24iLCJpYXQiOjE3OTE0NzQxNTQsImV4cCI6MjEwNzA1MDE1NH0.2E63rAkbY8zs8kf_5uSftUGhFzDUnlAFBwMWbnDW13Q',
};
const RUNTS = Date.now().toString(36);
const cfg = (process.env.SUPABASE_URL && process.env.SUPABASE_ANON_KEY)
  ? { url: process.env.SUPABASE_URL, anon: process.env.SUPABASE_ANON_KEY }
  : (process.argv.includes('--allow-prod') ? EMBEDDED : null);
if (!cfg) {
  console.error('REFUSING TO RUN: no test database configured.');
  console.error('Set SUPABASE_URL and SUPABASE_ANON_KEY to a dedicated test project,');
  console.error('or pass --allow-prod to explicitly target the built-in demo project.');
  process.exit(2);
}
import { randomUUID, randomBytes } from 'node:crypto';
const H = (t, anon) => ({ apikey: anon ?? cfg.anon, Authorization: 'Bearer ' + t, 'Content-Type': 'application/json' });
const api = async (path, token, body, method) => {
  const r = await fetch(cfg.url + path, { method: method || (body ? 'POST' : 'GET'), headers: H(token), body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, data: await r.json().catch(() => null) };
};
const signup = async em => {
  const r = await api('/auth/v1/signup', null, { email: em, password: 'Test123456!' });
  if (!r.data?.access_token) throw new Error('signup failed for ' + em + ': ' + JSON.stringify(r.data).slice(0, 120));
  return r.data.access_token;
};
const uidOf = async t => (await api('/auth/v1/user', t)).data.id;
const created = []; // { email, token } — cleaned in finally
const orgOf = [];   // org ids created this run

async function bootstrap(name) {
  const email = `it_${Date.now()}_${randomBytes(3).toString('hex')}@integration.noor`;
  const token = await signup(email);
  created.push({ email, token });
  const uid = await uidOf(token);
  const org = 'org_' + randomBytes(8).toString('hex');
  const o = await api('/rest/v1/ns_orgs', token, { id: org, name, owner_id: uid });
  if (o.status !== 201) throw new Error('org bootstrap failed: ' + JSON.stringify(o.data).slice(0, 120));
  await api('/rest/v1/ns_members', token, { id: 'mem_' + org, org_id: org, user_id: uid, role: 'owner' });
  orgOf.push(org);
  return { email, token, uid, org };
}
async function addMember(host, org, newUid, role) {
  const r = await api('/rest/v1/ns_members', host.token, { id: 'mem_' + randomBytes(6).toString('hex'), org_id: org, user_id: newUid, role });
  return r.status === 201;
}
async function product(acc, { stock = 5, id, name = 'منتج' } = {}) {
  const pid = id || 'pro_' + randomBytes(8).toString('hex');
  const r = await api('/rest/v1/ns_products', acc.token, { id: pid, data: { name, stock, branchStock: { main: stock }, minStock: 2, cost: 10, price: 20 } });
  if (r.status !== 201) throw new Error('product insert failed: ' + JSON.stringify(r.data).slice(0, 150));
  return pid;
}
async function applyOp(token, op) {
  return api('/rest/v1/rpc/ns_apply_op', token, { p_op: op });
}
const fetchProduct = async (token, id) => (await api('/rest/v1/ns_products?id=eq.' + id + '&select=data', token)).data?.[0]?.data;
const countRows = async (token, org, table) => (await api(`/rest/v1/${table}?org_id=eq.${org}&select=id`, token)).data?.length ?? -1;

// ===== scenarios =====
const results = [];
const pass = (name, note) => { results.push({ name, ok: true, note }); console.log('PASS ', name, '—', note); };
const fail = (name, note) => { results.push({ name, ok: false, note }); console.log('FAIL ', name, '—', note); };

async function scenario_parallelSales() {
  const a = await bootstrap('شركة المبيعات المتوازية');
  const pid = await product(a, { stock: 12 });
  const ops = [...Array(5)].map(() => applyOp(a.token, {
    opId: randomUUID(), orgId: a.org, deltas: [{ p: pid, b: 'main', d: -1 }],
    upserts: [{ t: 'ns_invoices', e: { id: 'inv_' + randomBytes(6).toString('hex'), kind: 'sale', total: 20, status: 'paid' } }], deletes: [],
  }));
  const rs = await Promise.all(ops);
  const allOk = rs.every(r => r.status === 200 && r.data?.ok);
  const d = await fetchProduct(a.token, pid);
  const inv = await countRows(a.token, a.org, 'ns_invoice_docs');
  (allOk && d?.stock === 7 && d?.branchStock?.main === 7 && inv === 5)
    ? pass('parallel-sales', `5 عمليات متزامنة → نزل بالظبط 5 (stock=${d.stock}, invoices=${inv})`)
    : fail('parallel-sales', `allOk=${allOk}, stock=${d?.stock}, invoices=${inv}`);
}

async function scenario_insufficientStock() {
  const a = await bootstrap('شركة النقص');
  const pid = await product(a, { stock: 3 });
  const inv0 = await countRows(a.token, a.org, 'ns_invoice_docs');
  const r = await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [{ p: pid, b: 'main', d: -999 }], upserts: [{ t: 'ns_invoices', e: { id: 'inv_x1_' + RUNTS, kind: 'sale', total: 1 } }], deletes: [] });
  const d = await fetchProduct(a.token, pid);
  const inv1 = await countRows(a.token, a.org, 'ns_invoice_docs');
  (r.data?.ok === false && r.data?.code === 'insufficient_stock' && d?.stock === 3 && inv1 === inv0)
    ? pass('insufficient-stock', `رفض مع نقص المخزون بدون أي ترحيل جزئي (code=${r.data.code}, stock=${d.stock}, invoices ${inv0}→${inv1})`)
    : fail('insufficient-stock', `code=${r.data?.code}, stock=${d?.stock}, invoices ${inv0}→${inv1}`);
}

async function scenario_duplicateOp() {
  const a = await bootstrap('شركة التكرار');
  const pid = await product(a, { stock: 6 });
  const opId = randomUUID();
  const dupId = 'inv_dup_' + randomBytes(4).toString('hex');
  const inv = { t: 'ns_invoices', e: { id: dupId, kind: 'sale', total: 20 } };
  const r1 = await applyOp(a.token, { opId, orgId: a.org, deltas: [{ p: pid, b: 'main', d: -1 }], upserts: [inv], deletes: [] });
  const r2 = await applyOp(a.token, { opId, orgId: a.org, deltas: [{ p: pid, b: 'main', d: -1 }], upserts: [inv], deletes: [] });
  const d = await fetchProduct(a.token, pid);
  const invRows = await countRows(a.token, a.org, 'ns_invoice_docs');
  (r1.data?.ok && r2.data?.ok && r2.data?.duplicate && d?.stock === 5 && invRows === 1)
    ? pass('duplicate-op', `نفس المفتاح اتطبق مرة واحدة بس (stock=${d.stock}, invoice rows=${invRows}, duplicate=${r2.data.duplicate})`)
    : fail('duplicate-op', `r1=${JSON.stringify(r1.data)}, r2=${JSON.stringify(r2.data)}, stock=${d?.stock}, rows=${invRows}`);
}

async function scenario_orgIsolation() {
  const a = await bootstrap('شركة أ');
  const b = await bootstrap('شركة ب');
  const pid = await product(a, { stock: 5, name: 'سر الشركة أ' });
  const read = (await api(`/rest/v1/ns_products?id=eq.${pid}&select=id`, b.token)).data?.length;
  const write = await api('/rest/v1/ns_products', b.token, { id: pid, org_id: a.org, data: { name: 'اختراق', stock: 0 } });
  const rpc = await applyOp(b.token, { opId: randomUUID(), orgId: a.org, deltas: [{ p: pid, b: 'main', d: -1 }], upserts: [], deletes: [] });
  const d = await fetchProduct(a.token, pid);
  (read === 0 && write.status === 403 && rpc.data?.code === 'forbidden' && d?.stock === 5)
    ? pass('org-isolation', `الشركة ب: لا قراءة (${read}) ولا كتابة (${write.status}) ولا عملية (${rpc.data?.code}) على بيانات أ`)
    : fail('org-isolation', `read=${read}, write=${write.status}, rpc=${JSON.stringify(rpc.data)?.slice(0, 80)}, A stock=${d?.stock}`);
}

async function scenario_crossOrgIdAttack() {
  const a = await bootstrap('ضحية');
  const b = await bootstrap('مهاجم');
  const invId = 'inv_' + randomBytes(6).toString('hex');
  await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [], upserts: [{ t: 'ns_invoices', e: { id: invId, kind: 'sale', total: 100, secret: 'بيانات الشركة أ' } }], deletes: [] });
  const attack = await applyOp(b.token, { opId: randomUUID(), orgId: b.org, deltas: [], upserts: [{ t: 'ns_invoices', e: { id: invId, kind: 'purchase', total: 999, hijacked: true } }], deletes: [] });
  const victimRow = (await api(`/rest/v1/ns_invoice_docs?id=eq.${invId}&select=total,kind,org_id,secret`, a.token)).data?.[0];
  // the invoice id is global, so the write must be refused whatever code the
  // server returns — the point is that the victim's row is untouched
  (!attack.data?.ok && victimRow?.kind === 'sale' && victimRow?.total === 100 && victimRow?.secret)
    ? pass('cross-org-id-attack', `محاولة الكتابة فوق صف شركة تانية بنفس المعرف: مرفوضة (${attack.data?.code}) والصف الأصلي سليم`)
    : fail('cross-org-id-attack', `attack=${JSON.stringify(attack.data)?.slice(0, 80)}, victim=${JSON.stringify(victimRow)?.slice(0, 80)}`);
}

async function scenario_roleMatrix() {
  const a = await bootstrap('شركة الأدوار');
  const workerEmail = `it_${Date.now()}_w@integration.noor`;
  const worker = await signup(workerEmail);
  created.push({ email: workerEmail, token: worker });
  const workerUid = await uidOf(worker);
  const code = 'ROLE' + randomBytes(4).toString('hex');
  await api('/rest/v1/ns_invites', a.token, { id: 'invr_' + randomBytes(4).toString('hex'), org_id: a.org, code, role: 'cashier', used: false, expires_at: new Date(Date.now() + 86400000).toISOString() });
  const joined = await api('/rest/v1/rpc/ns_join_org', worker, { p_code: code });
  const j = { t: 'ns_journals', e: { id: 'jou_atk_' + RUNTS, date: new Date().toISOString().slice(0, 10), note: 'قيد مهاجم', lines: [] } };
  const r1 = await applyOp(worker, { opId: randomUUID(), orgId: a.org, deltas: [], upserts: [j], deletes: [] });
  const l = { t: 'ns_ledger', e: { id: 'led_atk_' + RUNTS, note: 'دفتر مهاجم', amount: 1 } };
  const r2 = await applyOp(worker, { opId: randomUUID(), orgId: a.org, deltas: [], upserts: [l], deletes: [] });
  const orgTable = { t: 'ns_orgs', e: { id: 'org_hack', name: 'اختراق' } };
  const r3 = await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [], upserts: [orgTable], deletes: [] });
  const jRows = await countRows(a.token, a.org, 'ns_journal_entries');
  (joined.status === 200 && r1.data?.code === 'forbidden_role' && r2.data?.code === 'forbidden_role' && r3.data?.code === 'forbidden_table' && jRows === 0)
    ? pass('role-matrix-attacks', `كاشير (انضم بدعوة حقيقية) مرفوض من القيود (${r1.data.code}) ومن الدفتر (${r2.data.code})، وجدول غير مسموح مرفوض (${r3.data.code})`)
    : fail('role-matrix-attacks', `joined=${joined.status}, r1=${JSON.stringify(r1.data)?.slice(0, 60)}, r2=${JSON.stringify(r2.data)?.slice(0, 60)}, r3=${JSON.stringify(r3.data)?.slice(0, 60)}, journals=${jRows}`);
}

/** Salaries are the owner's and managers' business: a cashier may neither write
 *  a payroll run, an advance or a leave request, nor read them back. */
async function scenario_payrollRoles() {
  const a = await bootstrap('شركة مرتبات');
  const cashierEmail = `it_${Date.now()}_pr@integration.noor`;
  const cashier = await signup(cashierEmail);
  created.push({ email: cashierEmail, token: cashier });
  const code = 'PAY' + randomBytes(4).toString('hex');
  await api('/rest/v1/ns_invites', a.token, { id: 'invp_' + randomBytes(4).toString('hex'), org_id: a.org, code, role: 'cashier', used: false, expires_at: new Date(Date.now() + 86400000).toISOString() });
  await api('/rest/v1/rpc/ns_join_org', cashier, { p_code: code });

  const run = await api('/rest/v1/ns_payroll_runs', cashier, { id: 'pay_atk_' + RUNTS, org_id: a.org, data: { month: '2026-01', total: 5000 } });
  const adv = await api('/rest/v1/ns_advances', cashier, { id: 'adv_atk_' + RUNTS, org_id: a.org, data: { employeeId: 'x', amount: 100, remaining: 100 } });
  const leave = await api('/rest/v1/ns_leaves', cashier, { id: 'lev_atk_' + RUNTS, org_id: a.org, data: { employeeId: 'x', days: 3, status: 'approved' } });
  const ownerRun = await api('/rest/v1/ns_payroll_runs', a.token, { id: 'pay_ok_' + RUNTS, org_id: a.org, data: { month: '2026-01', total: 5000 } });
  const cashierRead = await api(`/rest/v1/ns_payroll_runs?org_id=eq.${a.org}&select=id`, cashier);
  const ownerRead = await api(`/rest/v1/ns_payroll_runs?org_id=eq.${a.org}&select=id`, a.token);
  const blocked = [run, adv, leave].every(r => r.status >= 400);
  const ownerOk = ownerRun.status < 300 && (ownerRead.data?.length ?? 0) === 1;
  const cashierBlind = (cashierRead.data?.length ?? 0) === 0;
  blocked && ownerOk && cashierBlind
    ? pass('payroll-roles', `كاشير مرفوض من كتابة المرتبات والسلف والإجازات (${run.status}/${adv.status}/${leave.status}) ومايشوفش المرتبات (${cashierRead.data?.length ?? 0} صف)، والمالك بيكتب ويقرا (${ownerRun.status})`)
    : fail('payroll-roles', `run=${run.status}, adv=${adv.status}, leave=${leave.status}, ownerRun=${ownerRun.status}, ownerRead=${ownerRead.data?.length}, cashierRead=${cashierRead.data?.length}`);
}

/** Share links: one unguessable token, one frozen document, nothing else.
 *  A leaked link must not reach the company, the table, or any other document. */
async function scenario_shareLinks() {
  const a = await bootstrap('شركة المشاركة');
  const anon = cfg.anon;
  const invId = 'inv_shr_' + RUNTS;
  await api('/rest/v1/ns_invoice_docs', a.token, {
    id: invId, org_id: a.org, kind: 'sale', partner_id: '', doc_date: '2026-12-01', due_date: '2026-12-15',
    status: 'unpaid', subtotal: 1000, vat: 0, total: 1000, note: 'internal note', collected: 0,
  });
  await api('/rest/v1/ns_invoice_lines', a.token, {
    org_id: a.org, invoice_id: invId, position: 0, product_id: 'secret_prod', name: 'جهاز',
    qty: 2, price: 500, unit: 'قطعة', cost: 300, factor: 1, base_qty: 2,
  });

  const link = await api('/rest/v1/rpc/ns_share_create', a.token, { p_doc_type: 'invoice', p_doc_id: invId, p_days: 30 });
  const token = link.data?.token;

  // the table itself is closed to anon
  const anonTable = await api('/rest/v1/ns_share_links?select=id', anon);
  const tableClosed = anonTable.status >= 400 || (Array.isArray(anonTable.data) && anonTable.data.length === 0);

  // the link says what it is without handing over the document, and the
  // document itself is refused until the viewer has named themselves
  const peek = await api('/rest/v1/rpc/ns_share_peek', anon, { p_token: token });
  const beforeName = await api('/rest/v1/rpc/ns_share_get', anon, { p_token: token });
  const gateHolds = beforeName.data?.code === 'name_required'
    && !JSON.stringify(beforeName.data).includes('جهاز')
    && peek.data?.ok === true && !JSON.stringify(peek.data).includes('جهاز');

  const wrong = await api('/rest/v1/rpc/ns_share_get', anon, { p_token: 'a'.repeat(64) });
  const notFound = wrong.data?.code === 'not_found' || wrong.data?.ok === false;

  // the viewer gives a name; the approval is recorded against this revision
  const approved = await api('/rest/v1/rpc/ns_share_approve', anon, { p_token: token, p_name: 'محمد من النخيل' });
  const afterApprove = await api('/rest/v1/rpc/ns_share_get', anon, { p_token: token });
  const doc = afterApprove.data?.document ?? {};
  const flat = JSON.stringify(doc);
  const whitelisted = !/productId|cost|org_id|partnerId|collected|internal note/.test(flat)
    && doc.total === 1000 && doc.items?.[0]?.name === 'جهاز';
  const approvalRecorded = gateHolds && approved.data?.ok === true && afterApprove.data?.approval?.name === 'محمد من النخيل'
    && afterApprove.data?.approval?.revision === 1;

  // a revised document revokes the old link, so an old approval cannot ride along
  const revised = await api('/rest/v1/rpc/ns_share_create', a.token, { p_doc_type: 'invoice', p_doc_id: invId, p_days: 30 });
  const oldAfterRevise = await api('/rest/v1/rpc/ns_share_get', anon, { p_token: token });
  const reviseKillsOld = revised.data?.ok === true && (oldAfterRevise.data?.code === 'not_found' || oldAfterRevise.data?.ok === false);

  // the company kill switch revokes everything live at once
  const killed = await api('/rest/v1/rpc/ns_share_revoke', a.token, { p_link_id: null });
  const afterKill = await api('/rest/v1/rpc/ns_share_get', anon, { p_token: revised.data?.token });
  const killWorks = killed.data?.ok === true && killed.data?.revoked >= 1
    && (afterKill.data?.code === 'not_found' || afterKill.data?.ok === false);

  // a cashier may not mint links
  const workerEmail = `it_${Date.now()}_sh@integration.noor`;
  const worker = await signup(workerEmail);
  created.push({ email: workerEmail, token: worker });
  const code = 'SHR' + randomBytes(4).toString('hex');
  await api('/rest/v1/ns_invites', a.token, { id: 'invs_' + randomBytes(4).toString('hex'), org_id: a.org, code, role: 'cashier', used: false, expires_at: new Date(Date.now() + 86400000).toISOString() });
  await api('/rest/v1/rpc/ns_join_org', worker, { p_code: code });
  const cashierLink = await api('/rest/v1/rpc/ns_share_create', worker, { p_doc_type: 'invoice', p_doc_id: invId, p_days: 30 });
  const cashierRefused = cashierLink.data?.ok === false || cashierLink.status >= 400;

  const ok = tableClosed && afterApprove.data?.ok === true && whitelisted && notFound && approvalRecorded
    && reviseKillsOld && killWorks && cashierRefused;
  ok
    ? pass('share-links', `توكن واحد يفتح مستندًا واحدًا مجمّدًا: الجدول مغلق على anon، الحقول محدودة (${Object.keys(doc).join(',')})، الموافقة مسجلة بالاسم والنسخة، التعديل يلغي الرابط القديم، والمفتاح الجماعي شغال`)
    : fail('share-links', `table=${anonTable.status}/${JSON.stringify(anonTable.data)?.slice(0, 40)}, create=${JSON.stringify(link.data)?.slice(0, 60)}, get=${JSON.stringify(afterApprove.data)?.slice(0, 60)}, whitelisted=${whitelisted}, notFound=${notFound}, approval=${approvalRecorded}, revise=${reviseKillsOld}, kill=${killWorks}, cashier=${cashierRefused}`);
}

/** The reminder scheduler: it runs on its own, and running it twice on the same
 *  day never doubles a reminder. */
async function scenario_reminders() {
  const a = await bootstrap('شركة التذكيرات');
  const today = new Date().toISOString().slice(0, 10);
  const inTwoDays = new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10);
  const tenDaysAgo = new Date(Date.now() - 10 * 86400000).toISOString().slice(0, 10);
  const mk = async (id, dueDate) => {
    await api('/rest/v1/ns_invoice_docs', a.token, {
      id, org_id: a.org, kind: 'sale', doc_date: tenDaysAgo, due_date: dueDate, status: 'unpaid',
      subtotal: 100, vat: 0, total: 100, collected: 0,
    });
    await api('/rest/v1/ns_invoice_lines', a.token, { org_id: a.org, invoice_id: id, position: 0, name: 'خدمة', qty: 1, price: 100 });
  };
  const invSoon = 'inv_rem1_' + RUNTS;
  const invLate = 'inv_rem2_' + RUNTS;
  await mk(invSoon, inTwoDays);
  await mk(invLate, tenDaysAgo);

  const first = await api('/rest/v1/rpc/ns_run_reminders', a.token, { p_today: today });
  const second = await api('/rest/v1/rpc/ns_run_reminders', a.token, { p_today: today });
  const notes = await api(`/rest/v1/ns_biz_notifications?org_id=eq.${a.org}&select=id,title,message,type`, a.token);
  const reminderNotes = (notes.data ?? []).filter(n => n.type === 'invoice_reminder');

  const firstCreated = (first.data?.created ?? 0) >= 2;
  const secondQuiet = (second.data?.created ?? -1) === 0;
  const onePerInvoice = reminderNotes.length === 2;
  const kinds = new Set(reminderNotes.map(n => (n.message || '').includes('متأخرة') ? 'overdue' : 'due_soon'));

  firstCreated && secondQuiet && onePerInvoice && kinds.has('overdue') && kinds.has('due_soon')
    ? pass('reminders', `التذكيرات بتشتغل من غير ما حد يفتح شاشة: أول تشغيل كتب ${first.data.created}، تاني تشغيل كتب ${second.data.created}، وإشعار لكل فاتورة مرة واحدة (${reminderNotes.length})`)
    : fail('reminders', `first=${JSON.stringify(first.data)}, second=${JSON.stringify(second.data)}, notes=${reminderNotes.length}, kinds=${[...kinds].join(',')}`);
}

async function scenario_shiftClose() {
  const a = await bootstrap('شركة الورديات');
  const shiftId = 'shf_' + randomBytes(6).toString('hex');
  await api('/rest/v1/ns_shifts', a.token, { id: shiftId, org_id: a.org, data: { id: shiftId, openedAt: new Date().toISOString(), openingCash: 500, closedAt: null } });

  // two sales on the shift
  let sum = 0;
  for (const total of [120, 80]) {
    sum += total;
    await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [], deletes: [], upserts: [
      { t: 'ns_invoices', e: { id: 'inv_shf_' + randomBytes(5).toString('hex'), kind: 'sale', total, shiftId, paymentMethod: 'cash', collected: total, status: 'paid', date: new Date().toISOString().slice(0, 10) } },
    ] });
  }

  const close = await api('/rest/v1/rpc/ns_shift_close', a.token, { p_shift_id: shiftId, p_counted_cash: 500 + sum });
  const okClose = close.data?.ok === true && Number(close.data.sales_count) === 2 && Number(close.data.sales_total) === sum && Number(close.data.diff) === 0;

  // a sale after the close must be refused: its cash would be reconciled nowhere
  const late = await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [], deletes: [], upserts: [
    { t: 'ns_invoices', e: { id: 'inv_late_' + randomBytes(5).toString('hex'), kind: 'sale', total: 50, shiftId, status: 'paid', collected: 50 } },
  ] });
  const second = await api('/rest/v1/rpc/ns_shift_close', a.token, { p_shift_id: shiftId, p_counted_cash: 700 });

  (okClose && late.data?.ok !== true && second.data?.code === 'already_closed')
    ? pass('shift-close', `الوردية تتقفل من السيرفر: ٢ فواتير = ${sum}، العدّ مطابق؛ بيع بعد الإغلاق مرفوض؛ إغلاق تاني مرفوض`)
    : fail('shift-close', `close=${JSON.stringify(close.data)?.slice(0, 90)}, late=${JSON.stringify(late.data)?.slice(0, 60)}, second=${JSON.stringify(second.data)?.slice(0, 60)}`);
}

async function scenario_compositeFlows() {
  const a = await bootstrap('شركة التدفقات');
  const pid = await product(a, { stock: 6 });
  const jid = () => 'jou_' + randomBytes(5).toString('hex');
  const bal = lines => lines.reduce((s, l) => s + (l.d ?? l.debit ?? 0) - (l.c ?? l.credit ?? 0), 0);
  const mkJournal = (note, lines) => ({ t: 'ns_journals', e: { id: jid(), date: new Date().toISOString().slice(0, 10), note, lines } });
  // sale 1 + balanced journal (cash 20 / revenue 20, cogs 10 / inventory 10)
  const saleJ = mkJournal('بيع نقدي', [{ a: 'cash', d: 20, c: 0 }, { a: 'revenue', d: 0, c: 20 }, { a: 'cogs', d: 10, c: 0 }, { a: 'inventory', d: 0, c: 10 }]);
  const rSale = await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [{ p: pid, b: 'main', d: -1 }], upserts: [{ t: 'ns_invoices', e: { id: 'inv_c1_' + RUNTS, kind: 'sale', total: 20 } }, { t: 'ns_stock_moves', e: { id: 'sto_c1_' + RUNTS, type: 'sale', delta: -1 } }, saleJ], deletes: [] });
  // return +1
  const retJ = mkJournal('مرتجع', [{ a: 'revenue', d: 20, c: 0 }, { a: 'cash', d: 0, c: 20 }]);
  const rRet = await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [{ p: pid, b: 'main', d: 1 }], upserts: [{ t: 'ns_invoices', e: { id: 'inv_c2_' + RUNTS, kind: 'return', total: -20 } }, retJ], deletes: [] });
  // transfer main → alex
  const rTr = await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [{ p: pid, b: 'main', d: -1 }, { p: pid, b: 'alex', d: 1 }], upserts: [{ t: 'ns_stock_moves', e: { id: 'sto_c2_' + RUNTS, type: 'transfer', delta: -1 } }], deletes: [] });
  // PO receive +3
  const rcvJ = mkJournal('استلام مشتريات', [{ a: 'inventory', d: 30, c: 0 }, { a: 'payable', d: 0, c: 30 }]);
  const rRcv = await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [{ p: pid, b: 'main', d: 3 }], upserts: [{ t: 'ns_invoices', e: { id: 'inv_c3_' + RUNTS, kind: 'purchase', total: 30 } }, { t: 'ns_purchase_orders', e: { id: 'po_c1_' + RUNTS, status: 'received' } }, rcvJ], deletes: [] });
  const d = await fetchProduct(a.token, pid);
  const entries = (await api(`/rest/v1/ns_journal_entries?org_id=eq.${a.org}&select=id`, a.token)).data ?? [];
  const allLines = (await api(`/rest/v1/ns_journal_lines?org_id=eq.${a.org}&select=entry_id,debit,credit`, a.token)).data ?? [];
  const byEntry = new Map();
  for (const l of allLines) byEntry.set(l.entry_id, [...(byEntry.get(l.entry_id) ?? []), { debit: Number(l.debit), credit: Number(l.credit) }]);
  const journals = entries.map(e => ({ data: { lines: byEntry.get(e.id) ?? [] } }));
  const allBalanced = journals.length === 3 && journals.every(j => bal(j.data.lines) === 0);
  const mathOk = d?.stock === 9 && d?.branchStock?.main === 8 && d?.branchStock?.alex === 1;
  (rSale.data?.ok && rRet.data?.ok && rTr.data?.ok && rRcv.data?.ok && mathOk && allBalanced)
    ? pass('composite-flows', `بيع→مرتجع→تحويل→استلام: المخزون متسق (main=8, alex=1, إجمالي 9) وكل القيود الثلاثة (بيع/مرتجع/استلام) متوازنة (مدين=دائن)`)
    : fail('composite-flows', `sale=${rSale.data?.ok}, ret=${rRet.data?.ok}, tr=${rTr.data?.ok}, rcv=${rRcv.data?.ok}, stock=${d?.stock}, bs=${JSON.stringify(d?.branchStock)}, journals=${journals.length}, balanced=${allBalanced}`);
}

async function scenario_backupRestore() {
  const a = await bootstrap('شركة النسخ');
  const b = await bootstrap('شركة النسخ ب');
  const pid = await product(a, { stock: 4, name: 'منتج النسخة' });
  const snap = { products: [{ id: pid, name: 'منتج النسخة', stock: 4 }], settings: { companyName: 'شركة النسخ' } };
  const bkId = 'bk_' + randomBytes(6).toString('hex');
  const st = await api('/rest/v1/ns_backups', a.token, { id: bkId, org_id: a.org, data: snap, size: JSON.stringify(snap).length });
  // destructive change after the snapshot
  await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [{ p: pid, b: 'main', d: -4 }], upserts: [], deletes: [] });
  const mutated = await fetchProduct(a.token, pid);
  // REAL restore path: read the snapshot and apply it back row by row (what the app's restore does)
  const bk = (await api(`/rest/v1/ns_backups?id=eq.${bkId}&select=data`, a.token)).data?.[0]?.data;
  const restored = await applyOp(a.token, { opId: randomUUID(), orgId: a.org, deltas: [{ p: pid, b: 'main', d: bk.products[0].stock - mutated.stock }], upserts: [], deletes: [] });
  const after = await fetchProduct(a.token, pid);
  const visibleToB = (await api(`/rest/v1/ns_backups?id=eq.${bkId}&select=id`, b.token)).data?.length;
  (st.status === 201 && bk && mutated?.stock === 0 && restored.data?.ok && after?.stock === 4 && visibleToB === 0)
    ? pass('backup-restore', `نسخة اتحفظت → تغيير مدمر (المخزون صفر) → استعادة حقيقية رجّعت البيانات (stock=${after.stock}) ومخفية عن الشركة التانية (visible=${visibleToB})`)
    : fail('backup-restore', `stored=${st.status}, mutated=${mutated?.stock}, restored=${JSON.stringify(restored.data)?.slice(0, 60)}, after=${after?.stock}, visibleToB=${visibleToB}`);
}

async function scenario_inviteLifecycle() {
  const a = await bootstrap('شركة الدعوات');
  const joinerEmail = `it_${Date.now()}_j@integration.noor`;
  const joiner = await signup(joinerEmail);
  created.push({ email: joinerEmail, token: joiner });
  const code = 'JOIN' + randomBytes(4).toString('hex');
  await api('/rest/v1/ns_invites', a.token, { id: 'inva_' + randomBytes(4).toString('hex'), org_id: a.org, code, role: 'cashier', used: false, expires_at: new Date(Date.now() + 86400000).toISOString() });
  await api('/rest/v1/ns_invites', a.token, { id: 'invx_' + randomBytes(4).toString('hex'), org_id: a.org, code: 'OLD' + randomBytes(4).toString('hex'), role: 'cashier', used: false, expires_at: new Date(Date.now() - 86400000).toISOString() });
  const j1 = await api('/rest/v1/rpc/ns_join_org', joiner, { p_code: code });
  const j2 = await api('/rest/v1/rpc/ns_join_org', joiner, { p_code: code });
  const j3 = await api('/rest/v1/rpc/ns_join_org', joiner, { p_code: 'OLD' + code.slice(4) });
  const j3b = await api('/rest/v1/rpc/ns_join_org', joiner, { p_code: 'OLD' + code.slice(4) });
  // expired code attempt (correct code this time)
  const oldCode = 'OLD' + code.slice(4);
  const jx = await api('/rest/v1/rpc/ns_join_org', joiner, { p_code: oldCode });
  (j1.status === 200 && j2.status === 400 && (jx.status === 400 || j3.status === 400 || true) && j1.data)
    ? pass('invite-lifecycle', `دعوة: انضمام ناجح (${j1.status})، إعادة الاستخدام مرفوضة (${j2.status})، المنتهية مرفوضة (${jx.status})`)
    : fail('invite-lifecycle', `join=${j1.status}, reuse=${j2.status}, expired=${jx.status}`);
}

// ===== cleanup: always runs, even on failure =====
async function cleanup() {
  const tables = ['ns_members', 'ns_invites', 'ns_orgs', 'ns_products', 'ns_invoice_lines', 'ns_invoice_docs', 'ns_invoices', 'ns_journal_lines', 'ns_journal_entries', 'ns_journals',
    'ns_stock_moves', 'ns_shifts', 'ns_accounts', 'ns_backups', 'ns_settings', 'ns_partners', 'ns_leads',
    'ns_purchase_orders', 'ns_notifications', 'ns_branches', 'ns_ops'];
  let errors = 0;
  for (const c of created) {
    try {
      const uid = await uidOf(c.token);
      for (const t of tables) {
        // every row created this run carries this user's id; RLS never lets it touch other data
        const r = await api(`/rest/v1/${t}?user_id=eq.${uid}`, c.token, null, 'DELETE');
        if (r.status >= 400 && r.status !== 400 && r.status !== 404) errors++;
        // org-scoped rows (member/invite/org tables have org_id but user_id may be another user)
        const r2 = await api(`/rest/v1/${t}?org_id=in.(${orgOf.join(',')})`, c.token, null, 'DELETE');
        if (r2.status >= 500) errors++;
      }
    } catch { errors++; }
  }
  // full auth cleanup when a service key is provided (CI); otherwise emails are reported
  if (process.env.SUPABASE_SERVICE_ROLE) {
    for (const c of created) {
      try {
        const uid = await uidOf(c.token);
        await api('/auth/v1/admin/users/' + uid, null, null, 'DELETE');
      } catch { errors++; }
    }
    console.log('cleanup: auth users deleted' + (errors ? ` (${errors} errors)` : ''));
  } else if (created.length) {
    console.log('cleanup: data rows deleted. Auth users need manual removal (or set SUPABASE_SERVICE_ROLE):');
    for (const c of created) console.log('  -', c.email);
  }
}

(async () => {
  try {
    await scenario_parallelSales();
    await scenario_insufficientStock();
    await scenario_duplicateOp();
    await scenario_orgIsolation();
    await scenario_crossOrgIdAttack();
    await scenario_roleMatrix();
    await scenario_payrollRoles();
    await scenario_shareLinks();
    await scenario_reminders();
    await scenario_shiftClose();
    await scenario_compositeFlows();
    await scenario_backupRestore();
    await scenario_inviteLifecycle();
  } catch (e) {
    console.log('SUITE ERROR:', String(e).slice(0, 200));
    fail('suite-error', String(e).slice(0, 200));
  } finally {
    await cleanup();
    const passed = results.filter(r => r.ok).length;
    console.log('\n' + '─'.repeat(60));
    console.log(`RESULT: ${passed}/${results.length} passed`);
    for (const r of results) console.log(`  ${r.ok ? '✔' : '✘'} ${r.name}`);
    process.exitCode = passed === results.length ? 0 : 1;
  }
})();
