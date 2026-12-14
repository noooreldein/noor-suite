/**
 * Measures what the app actually pays to open a real company.
 *   BASE=... ANON_KEY=... DEMO_EMAIL=... node scripts/measure.mjs
 * Prints the numbers the volume question is about: the sequential load the app
 * does on boot, how much of it is payload, and what the two heaviest reports
 * cost when they are computed in the browser the way the app computes them.
 */
const BASE = process.env.BASE || 'http://127.0.0.1:8088';
const ANON = process.env.ANON_KEY || '';
const EMAIL = process.env.DEMO_EMAIL || 'demo_nile2@madar.demo';
const PASSWORD = process.env.DEMO_PASSWORD || 'Demo12345!';

const t = () => Number(process.hrtime.bigint() / 1000n) / 1000;
const TABLES = ['products','partners','invoices','leads','employees','attendance','ledger','purchase_orders','stock_moves','shifts','accounts','journals','branches','company_settings','payroll_runs','advances','leaves','activity','work_orders'];

const si = await (await fetch(`${BASE}/auth/v1/token?grant_type=password`, {
  method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON },
  body: JSON.stringify({ email: EMAIL, password: PASSWORD }),
})).json();
const token = si.access_token;
if (!token) { console.error('no session:', JSON.stringify(si).slice(0, 200)); process.exit(1); }
const H = { apikey: ANON, authorization: `Bearer ${token}` };

// ---- the boot load: one request per collection, in sequence, like loadAll
const rows = {};
let bytes = 0;
const started = t();
// the same bounds the app uses on boot (LOAD_LIMITS in src/lib/backend.ts)
const LIMITS = { invoices: 400, journals: 400, stock_moves: 300, activity: 200, ledger: 300, attendance: 300 };
for (const tbl of TABLES) {
  const cap = LIMITS[tbl];
  const qs = `select=id,data,org_id,updated_at${cap ? `&order=created_at.desc&limit=${cap}` : ''}`;
  const r = await fetch(`${BASE}/rest/v1/ns_${tbl}?${qs}`, { headers: H });
  const text = await r.text();
  bytes += Buffer.byteLength(text);
  try { rows[tbl] = JSON.parse(text); } catch { rows[tbl] = []; }
}
// the collections that live in columns now, read the way the app reads them
// (newest-first, capped), so the payload is the payload the app actually pays
for (const [table, cap, orderCol] of [['ns_biz_notifications', 200, 'created_date'], ['ns_biz_tasks', null, 'created_date']]) {
  const r = await fetch(`${BASE}/rest/v1/${table}?select=*${cap ? `&order=${orderCol}.desc&limit=${cap}` : ''}`, { headers: H });
  const text = await r.text();
  bytes += Buffer.byteLength(text);
  try { rows[table] = JSON.parse(text); } catch { rows[table] = []; }
}
const loadMs = t() - started;

const counts = Object.fromEntries(Object.entries(rows).map(([k, v]) => [k, Array.isArray(v) ? v.length : 0]));
const invoices = (rows.invoices || []).map(r => r.data).filter(Boolean);
const journals = (rows.journals || []).map(r => r.data).filter(Boolean);

// ---- the aging report, computed in the browser over every invoice
const agingStart = t();
const today = new Date().toISOString().slice(0, 10);
const buckets = { current: 0, d30: 0, d60: 0, d90: 0 };
let outstanding = 0;
for (const inv of invoices) {
  if (inv.kind !== 'sale' || inv.status === 'paid' || inv.status === 'returned') continue;
  const left = (inv.total || 0) - (inv.collected || 0);
  if (left <= 0) continue;
  outstanding += left;
  const due = inv.dueDate || inv.date;
  const days = Math.floor((new Date(today) - new Date(due)) / 86400000);
  if (days <= 0) buckets.current += left;
  else if (days <= 30) buckets.d30 += left;
  else if (days <= 60) buckets.d60 += left;
  else buckets.d90 += left;
}
const agingMs = t() - agingStart;

// ---- the trial balance, also in the browser
const tbStart = t();
const bal = new Map();
for (const j of journals) for (const l of (j.lines || [])) {
  const cur = bal.get(l.code) || 0;
  bal.set(l.code, cur + (l.debit || 0) - (l.credit || 0));
}
const tbMs = t() - tbStart;
const tbSum = [...bal.values()].reduce((s, v) => s + v, 0);

console.log(JSON.stringify({
  load: { ms: Math.round(loadMs), requests: TABLES.length, payloadKB: Math.round(bytes / 1024), counts },
  aging: { ms: Math.round(agingMs), invoices: invoices.length, outstanding: Math.round(outstanding * 100) / 100, buckets: Object.fromEntries(Object.entries(buckets).map(([k, v]) => [k, Math.round(v * 100) / 100])) },
  trialBalance: { ms: Math.round(tbMs), journals: journals.length, accounts: bal.size, sum: Math.round(tbSum * 100) / 100 },
}, null, 2));
