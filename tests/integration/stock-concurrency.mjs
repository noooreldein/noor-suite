/**
 * Two cashiers, one unit. The stock table and the product row must agree, and
 * neither may go below zero or lose a movement.
 *   BASE=... node tests/integration/stock-concurrency.mjs
 */
import { readFileSync } from 'node:fs';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:8088';
const ANON = process.env.ANON_KEY || readFileSync('/downloads/stack/anon.key', 'utf8').trim();
const PG = ['-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-qtA', '-F', '|'];
const q = (sql) => execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' }).trim();

let fails = 0;
const check = (ok, label, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`); };

const email = `it_stock_${Date.now()}@integration.noor`;
const su = await (await fetch(`${BASE}/auth/v1/signup`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON }, body: JSON.stringify({ email, password: 'Test123456!' }) })).json();
const token = su.access_token, uid = su.user.id;
const H = { 'content-type': 'application/json', apikey: ANON, authorization: `Bearer ${token}` };
const org = 'org_' + crypto.randomBytes(8).toString('hex');
await fetch(`${BASE}/rest/v1/ns_orgs`, { method: 'POST', headers: H, body: JSON.stringify({ id: org, name: 'stock test', owner_id: uid }) });
await fetch(`${BASE}/rest/v1/ns_members`, { method: 'POST', headers: H, body: JSON.stringify({ id: 'mem_' + org, org_id: org, user_id: uid, role: 'owner' }) });

const pid = 'pro_' + crypto.randomBytes(5).toString('hex');
await fetch(`${BASE}/rest/v1/ns_products`, { method: 'POST', headers: H, body: JSON.stringify({ id: pid, org_id: org, user_id: uid, data: { id: pid, name: 'صنف واحد', stock: 1, branchStock: { main: 1 }, price: 100, cost: 60 } }) });
await fetch(`${BASE}/rest/v1/ns_product_stock`, { method: 'POST', headers: H, body: JSON.stringify({ org_id: org, product_id: pid, branch_id: 'main', qty: 1 }) });

const sale = (n) => fetch(`${BASE}/rest/v1/rpc/ns_apply_op`, {
  method: 'POST', headers: H,
  body: JSON.stringify({ p_op: {
    opId: crypto.randomUUID(), orgId: org, deletes: [],
    deltas: [{ p: pid, b: 'main', d: -1 }],
    upserts: [
      { t: 'ns_invoices', e: { id: `inv_cc_${n}_${Date.now().toString(36)}`, kind: 'sale', total: 100, status: 'paid', date: new Date().toISOString().slice(0, 10) } },
      { t: 'ns_stock_moves', e: { id: `sto_cc_${n}_${Date.now().toString(36)}`, type: 'sale', delta: -1 } },
    ],
  } }),
}).then(r => r.json());

const results = await Promise.all([1, 2, 3, 4, 5].map(sale));
const ok = results.filter(r => r.ok === true).length;
const refused = results.filter(r => r.ok === false && r.code === 'insufficient_stock').length;
check(ok === 1, 'exactly one of five simultaneous sales of the last unit succeeds', `${ok} succeeded`);
check(refused === 4, 'the other four are refused for stock, not lost', `${refused} refused`);

const docStock = Number(q(`SELECT COALESCE(SUM(qty),0) FROM ns_product_stock WHERE org_id = '${org}'`));
const jsonbStock = Number(q(`SELECT COALESCE((data->>'stock')::numeric,0) FROM ns_products WHERE id = '${pid}'`));
const mainRow = Number(q(`SELECT COALESCE(SUM(qty),0) FROM ns_product_stock WHERE org_id = '${org}' AND branch_id = 'main'`));
check(docStock === 0 && mainRow === 0, 'the stock table is at zero, not below', `${docStock}`);
check(jsonbStock === 0, 'the product row is at zero too', `${jsonbStock}`);
check(docStock === jsonbStock, 'the table and the product agree', `${docStock} vs ${jsonbStock}`);

const moves = Number(q(`SELECT count(*) FROM ns_stock_moves WHERE org_id = '${org}'`));
check(moves === 1, 'exactly one stock movement was written', `${moves} movements`);
const invoices = Number(q(`SELECT count(*) FROM ns_invoice_docs WHERE org_id = '${org}'`));
check(invoices === 1, 'exactly one invoice exists', `${invoices} invoices`);

// clean up the company this test made
// a numbered invoice refuses deletion by design: clear the number for the
// cleanup only, then remove the company this test made
try { q(`UPDATE ns_invoice_docs SET doc_no = NULL WHERE org_id = '${org}'`); } catch {}
for (const t of ['ns_product_stock', 'ns_invoice_lines', 'ns_invoice_docs', 'ns_stock_moves', 'ns_products', 'ns_journal_lines', 'ns_journal_entries', 'ns_journals']) {
  try { q(`DELETE FROM ${t} WHERE org_id = '${org}'`); } catch {}
}
try { q(`DELETE FROM ns_members WHERE org_id = '${org}'; DELETE FROM ns_orgs WHERE id = '${org}'`); } catch {}

console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
