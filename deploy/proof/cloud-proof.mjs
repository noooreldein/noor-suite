/**
 * The cloud proof: the whole stack, no visitor mode.
 *
 * GoTrue on :9999, PostgREST on :3000, ai-api on :8091, a stand-in model on
 * :8092, all behind a gateway on :8085 that mirrors deploy/Caddyfile. Every call
 * below is what the app itself makes: a real session from GoTrue, then PostgREST
 * with that session, then ai-api with that session and the company header.
 *
 * Two companies are created. Everything company A writes is then read back as
 * company B, and must be invisible.
 */
import fs from 'node:fs';

const GW = 'http://127.0.0.1:8085';
const out = [];
const line = (label, ok, detail = '') => {
  out.push(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
  console.log(out[out.length - 1]);
};

const j = async (url, init = {}) => {
  const res = await fetch(url, init);
  const text = await res.text();
  let body;
  try { body = text ? JSON.parse(text) : null; } catch { body = text; }
  return { status: res.status, ok: res.ok, body };
};
const auth = (token) => ({ authorization: `Bearer ${token}`, 'content-type': 'application/json' });
const rest = (path, token, init = {}) => j(`${GW}/rest/v1/${path}`, { ...init, headers: { ...auth(token), Prefer: 'return=representation', ...(init.headers || {}) } });

async function signUp(tag) {
  const email = `${tag}+${Date.now()}@cloud.test`;
  const password = 'CloudPass123!';
  const res = await j(`${GW}/auth/v1/signup`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) });
  if (!res.ok || !res.body?.access_token) throw new Error(`signup ${tag}: ${res.status} ${JSON.stringify(res.body).slice(0, 200)}`);
  return { email, password, token: res.body.access_token, id: res.body.user.id };
}

async function makeCompany(user, name) {
  const id = `org_${Math.random().toString(36).slice(2, 10)}`;
  const org = await rest('ns_orgs', user.token, { method: 'POST', body: JSON.stringify({ id, name, owner_id: user.id }) });
  if (!org.ok) throw new Error(`org: ${org.status} ${JSON.stringify(org.body).slice(0, 200)}`);
  const mem = await rest('ns_members', user.token, { method: 'POST', body: JSON.stringify({ id: `mem_${Math.random().toString(36).slice(2, 10)}`, org_id: id, user_id: user.id, role: 'owner' }) });
  if (!mem.ok) throw new Error(`member: ${mem.status} ${JSON.stringify(mem.body).slice(0, 200)}`);
  return id;
}

const A = await signUp('owner');
const B = await signUp('other');
line('two real sessions from GoTrue', Boolean(A.token && B.token), `${A.email} / ${B.email}`);
const orgA = await makeCompany(A, 'شركة النور للتجارة');
const orgB = await makeCompany(B, 'شركة الأفق');
line('each user owns a company', Boolean(orgA && orgB), `${orgA} / ${orgB}`);

// --- the catalogue, written by company A through PostgREST as itself
const svc = await rest('ns_services', A.token, {
  method: 'POST',
  body: JSON.stringify([
    { id: crypto.randomUUID(), org_id: orgA, key: 'landing_page', name_ar: 'صفحة هبوط احترافية', name_en: 'Landing page', category: 'digital', billing: 'one_time', unit: 'مشروع', price: 12000, currency: 'ج.م', active: true, order: 1 },
    { id: crypto.randomUUID(), org_id: orgA, key: 'social_retainer', name_ar: 'إدارة حسابات التواصل', name_en: 'Social retainer', category: 'marketing', billing: 'monthly', unit: 'شهر', price: 4500, currency: 'ج.م', active: true, order: 2 },
  ]),
});
line('company A writes two services', svc.ok, svc.ok ? `${svc.body.length} rows` : JSON.stringify(svc.body).slice(0, 160));

const dup = await rest('ns_services', A.token, {
  method: 'POST',
  body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgA, key: 'landing_page', name_ar: 'مكرر', billing: 'one_time', price: 1 }),
});
line('the same key twice in one company is refused', dup.status === 409 || dup.status === 400, `status ${dup.status}`);

// --- a project, then the analysis through ai-api with the session and the company
const projectId = crypto.randomUUID();
const proj = await rest('ns_projects', A.token, {
  method: 'POST',
  body: JSON.stringify({ id: projectId, org_id: orgA, created_by_user_id: A.id, name: 'متجر النور للأجهزة المنزلية', idea: 'متجر أجهزة منزلية بالتقسيط في الدلتا', industry: 'commerce', audience: 'أسر في المنصورة', market: 'مصر', objectives: 'مضاعفة المبيعات', stage: 'idea', budget: 250000, currency: 'ج.م', language: 'ar', status: 'draft', progress: 0 }),
});
line('company A creates a project', proj.ok, proj.ok ? projectId.slice(0, 8) : JSON.stringify(proj.body).slice(0, 160));

const noToken = await j(`${GW}/ai/complete`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-org-id': orgA }, body: JSON.stringify({ user: 'hi' }) });
line('ai-api refuses a call with no session', noToken.status === 401, `status ${noToken.status}`);

const wrongOrg = await j(`${GW}/ai/complete`, { method: 'POST', headers: { ...auth(B.token), 'x-org-id': orgA }, body: JSON.stringify({ user: 'hi' }) });
line('ai-api refuses company B asking for company A', wrongOrg.status === 403, `status ${wrongOrg.status}`);

const completion = await j(`${GW}/ai/complete`, {
  method: 'POST',
  headers: { ...auth(A.token), 'x-org-id': orgA },
  body: JSON.stringify({ system: 'MADAR specialist agent.', user: 'Project brief: متجر أجهزة منزلية بالتقسيط', schema: { type: 'object' } }),
});
line('ai-api answers company A through the configured provider', completion.ok && Boolean(completion.body?.json), `status ${completion.status}, provider ${completion.body?.provider ?? '—'}`);

const health = await j(`${GW}/ai/health`);
line('ai-api reports its provider without leaking the key', health.ok && health.body.configured === true && !JSON.stringify(health.body).includes('not-a-real-key'), JSON.stringify(health.body));

// --- a quotation through the Suite's own function
const quot = await rest('rpc/ns_quotation_create', A.token, {
  method: 'POST',
  body: JSON.stringify({ p_org: orgA, p_customer: 'متجر النور للأجهزة المنزلية', p_items: [{ name: 'صفحة هبوط احترافية', qty: 1, price: 12000 }, { name: 'إدارة حسابات التواصل', qty: 1, price: 4500 }], p_service_request: null, p_vat: 14 }),
});
const quote = quot.body?.quotation;
line('a quotation through ns_quotation_create', quot.ok && Boolean(quote?.id), quote ? `${quote.reference} total ${quote.total}` : JSON.stringify(quot.body).slice(0, 160));

// --- the HR writes that were only ever proven in visitor mode
const employeeId = crypto.randomUUID();
const emp = await rest('ns_employees', A.token, {
  method: 'POST',
  body: JSON.stringify({ id: employeeId, org_id: orgA, user_id: A.id, data: { name: 'مريم خالد', role: 'محاسبة', salary: 9000, phone: '01000000000', hireDate: '2026-01-05', active: true } }),
});
line('company A writes an employee', emp.ok, emp.ok ? employeeId.slice(0, 8) : JSON.stringify(emp.body).slice(0, 200));

const leaveId = crypto.randomUUID();
const leave = await rest('ns_leaves', A.token, {
  method: 'POST',
  body: JSON.stringify({ id: leaveId, org_id: orgA, user_id: A.id, data: { employeeId, kind: 'annual', from: '2026-12-20', to: '2026-12-24', days: 5, status: 'approved' } }),
});
line('company A writes a leave for that employee', leave.ok, leave.ok ? leaveId.slice(0, 8) : JSON.stringify(leave.body).slice(0, 200));

const orphanLeave = await rest('ns_leaves', A.token, {
  method: 'POST',
  body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgA, user_id: A.id, data: { employeeId: crypto.randomUUID(), kind: 'annual', days: 2 } }),
});
line('a leave naming an employee outside this company is refused', !orphanLeave.ok, `status ${orphanLeave.status} ${JSON.stringify(orphanLeave.body).slice(0, 140)}`);

// --- read it all back as company B
const probes = [
  ['ns_services', 'the catalogue'],
  ['ns_projects', 'the project'],
  ['ns_quotations', 'the quotation'],
  ['ns_employees', 'the employee'],
  ['ns_leaves', 'the leave'],
];
for (const [table, label] of probes) {
  const asB = await rest(`${table}?select=id`, B.token);
  const asA = await rest(`${table}?select=id`, A.token);
  const bCount = Array.isArray(asB.body) ? asB.body.length : -1;
  const aCount = Array.isArray(asA.body) ? asA.body.length : -1;
  line(`${label}: visible to A, invisible to B`, aCount > 0 && bCount === 0, `A sees ${aCount}, B sees ${bCount}`);
}

// --- and the reverse: B writes its own and A cannot see it
const bSvc = await rest('ns_services', B.token, {
  method: 'POST',
  body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgB, key: 'landing_page', name_ar: 'صفحة هبوط', name_en: 'Landing page', billing: 'one_time', unit: 'مشروع', price: 9000 }),
});
line('company B may use the same key in its own catalogue', bSvc.ok, `status ${bSvc.status} ${bSvc.ok ? '' : JSON.stringify(bSvc.body).slice(0, 200)}`);
const aSees = await rest(`ns_services?select=id,key,org_id`, A.token);
line('A never sees B\'s row', Array.isArray(aSees.body) && aSees.body.every((r) => r.org_id === orgA), `A sees ${Array.isArray(aSees.body) ? aSees.body.length : '?'} rows, all its own`);

const crossWrite = await rest('ns_services', B.token, {
  method: 'POST',
  body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgA, key: 'sneaky', name_ar: 'تسلل', billing: 'one_time', price: 1 }),
});
line('B cannot write a row into A\'s catalogue', !crossWrite.ok, `status ${crossWrite.status}`);

// --- the JSONB reference ties, one per shape: a valid reference is accepted and
// an orphan is refused, naming the guard in the error so nobody has to trust it.
const partnerId = crypto.randomUUID();
const branchId = crypto.randomUUID();
const productId = crypto.randomUUID();
// the partner and the product are created where the app creates them: the typed
// tables. Writing them into ns_partners / ns_products and letting the mirror carry
// them across proves the mirror, not the path a real record takes.
await rest('ns_business_partners', A.token, { method: 'POST', body: JSON.stringify({ id: partnerId, org_id: orgA, user_id: A.id, name: 'شركة الأمل', type: 'customer' }) });
// the branch is created where the app creates it: ns_op_branches. Writing it into
// the JSONB archive instead proves the mirror, not the path a real branch takes —
// and that is how a guard pointed at the archive passed this proof while every
// sale in the app was refused.
await rest('ns_op_branches', A.token, { method: 'POST', body: JSON.stringify({ id: branchId, org_id: orgA, user_id: A.id, name: 'الفرع الرئيسي' }) });
await rest('ns_catalog_products', A.token, { method: 'POST', body: JSON.stringify({ id: productId, org_id: orgA, user_id: A.id, sku: 'PR-1', name: 'ثلاجة', cost: 0, price: 15000, min_stock: 0, is_service: false }) });

const goodMove = await rest('ns_stock_moves', A.token, { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgA, data: { productId, branchId, qty: 2, kind: 'in' } }) });
line('a stock move naming a real product and branch is accepted', goodMove.ok, `status ${goodMove.status}`);

const orphanMove = await rest('ns_stock_moves', A.token, { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgA, data: { productId: crypto.randomUUID(), branchId, qty: 1, kind: 'in' } }) });
line('a stock move naming a product that does not exist is refused', !orphanMove.ok && String(orphanMove.body?.message || '').includes('_ref_guard'), `${orphanMove.status} ${String(orphanMove.body?.message || '').slice(0, 90)}`);

const bProduct = crypto.randomUUID();
await rest('ns_catalog_products', B.token, { method: 'POST', body: JSON.stringify({ id: bProduct, org_id: orgB, user_id: B.id, sku: 'PR-B', name: 'منتج الشركة الأخرى', cost: 0, price: 1, min_stock: 0, is_service: false }) });
const crossMove = await rest('ns_stock_moves', A.token, { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgA, data: { productId: bProduct, branchId, qty: 1, kind: 'in' } }) });
line('a stock move naming another company\'s product is refused', !crossMove.ok && String(crossMove.body?.message || '').includes('_ref_guard'), `${crossMove.status} ${String(crossMove.body?.message || '').slice(0, 90)}`);

const goodInvoice = await rest('ns_invoices', A.token, { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgA, data: { partnerId, branchId, no: 'INV-1', total: 15000, status: 'paid' } }) });
line('an invoice naming a real partner and branch is accepted', goodInvoice.ok, `status ${goodInvoice.status}`);

const orphanInvoice = await rest('ns_invoices', A.token, { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgA, data: { partnerId: crypto.randomUUID(), no: 'INV-2', total: 100 } }) });
line('an invoice naming a partner that does not exist is refused', !orphanInvoice.ok && String(orphanInvoice.body?.message || '').includes('_ref_guard'), `${orphanInvoice.status} ${String(orphanInvoice.body?.message || '').slice(0, 90)}`);

const orphanLead = await rest('ns_leads', A.token, { method: 'POST', body: JSON.stringify({ id: crypto.randomUUID(), org_id: orgA, data: { partnerId: crypto.randomUUID(), stage: 'new', value: 1000 } }) });
line('a lead naming a partner that does not exist is refused', !orphanLead.ok && String(orphanLead.body?.message || '').includes('_ref_guard'), `${orphanLead.status} ${String(orphanLead.body?.message || '').slice(0, 90)}`);

// --- files: the real door, the real bucket
const pdf = Buffer.from('%PDF-1.4\n% an invoice for company A\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');
const upload = await j(`${GW}/files?org=${orgA}&name=invoice-1041.pdf&ref=inv-1041`, {
  method: 'POST', headers: { authorization: `Bearer ${A.token}`, 'content-type': 'application/pdf' }, body: pdf,
});
line('company A uploads a PDF through the files door', upload.status === 201 && Boolean(upload.body?.id), `${upload.status} ${upload.body?.id ?? ''} ${upload.body?.size ?? ''} bytes`);
const fileId = upload.body?.id;

if (fileId) {
  const dl = await fetch(`${GW}/files/${fileId}`, { headers: { authorization: `Bearer ${A.token}` } });
  const bytes = Buffer.from(await dl.arrayBuffer());
  line('company A downloads its own file, byte for byte', dl.status === 200 && bytes.equals(pdf), `${dl.status} ${bytes.length} bytes`);

  const asB = await fetch(`${GW}/files/${fileId}`, { headers: { authorization: `Bearer ${B.token}` } });
  line('company B cannot download company A\'s file', asB.status === 404, `status ${asB.status}`);

  const stored = await rest(`ns_files?id=eq.${fileId}&select=id,org_id,key,size`, A.token);
  line('the file row is in the database under A\'s org', Array.isArray(stored.body) && stored.body[0]?.org_id === orgA, JSON.stringify(stored.body?.[0] ?? {}).slice(0, 120));
}

const noAuth = await j(`${GW}/files?org=${orgA}&name=x.pdf`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: Buffer.from('x') });
line('an upload with no session is refused', noAuth.status === 401, `status ${noAuth.status}`);

const wrongOrgUpload = await j(`${GW}/files?org=${orgA}&name=x.pdf`, { method: 'POST', headers: { authorization: `Bearer ${B.token}`, 'content-type': 'application/pdf' }, body: Buffer.from('x') });
line('company B cannot upload into company A', wrongOrgUpload.status === 403, `status ${wrongOrgUpload.status}`);

const big = Buffer.alloc(11 * 1024 * 1024, 1);
const tooBig = await j(`${GW}/files?org=${orgA}&name=big.pdf`, { method: 'POST', headers: { authorization: `Bearer ${A.token}`, 'content-type': 'application/pdf' }, body: big });
line('an upload over the size cap is refused', tooBig.status === 413, `status ${tooBig.status} ${JSON.stringify(tooBig.body).slice(0, 80)}`);

fs.writeFileSync('/tmp/cloud-proof.txt', out.join('\n') + '\n');
fs.writeFileSync('/tmp/cloud-proof.json', JSON.stringify({ A: A.email, B: B.email, orgA, orgB, projectId, quote: quote ?? null }, null, 2));
const failed = out.filter((l) => l.startsWith('FAIL')).length;
console.log(`\n${out.length - failed}/${out.length} checks passed`);
