#!/usr/bin/env node
/**
 * Proves that a customer on a package gets exactly that package's limits, by
 * trying to go over each one over real HTTP against a running copy:
 *
 *   seats    the member after the last allowed one is refused
 *   branches the branch after the last allowed one is refused
 *   invoices the invoice after the month's cap is refused
 *
 * Everything goes through the gate, which is the only door to the data, so this
 * is the same path the browser takes — not a UI check.
 *
 *   node tests/limits/live-limits.mjs            # reads deploy/.env
 *   BASE_URL=http://127.0.0.1:8080 ANON_KEY=... SEATS=5 BRANCHES=1 INVOICES=150 \
 *     node tests/limits/live-limits.mjs
 */
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');

function readEnv() {
  const out = {};
  for (const file of ['deploy/.env', '.env']) {
    const p = path.join(ROOT, file);
    if (!fs.existsSync(p)) continue;
    for (const line of fs.readFileSync(p, 'utf8').split('\n')) {
      const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/);
      if (m) out[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  }
  return out;
}

const env = { ...readEnv(), ...process.env };
const BASE = (process.env.BASE_URL || env.SITE_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const ANON = process.env.ANON_KEY || env.ANON_KEY || env.VITE_SUPABASE_ANON_KEY || '';
const CAPS = {
  seats: Number(process.env.SEATS || env.LIMIT_SEATS || 5),
  branches: Number(process.env.BRANCHES || env.LIMIT_BRANCHES || 1),
  invoices: Number(process.env.INVOICES || env.LIMIT_INVOICES || 150),
};

const results = [];
function check(name, ok, detail = '') {
  results.push({ name, ok });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? `  — ${detail}` : ''}`);
}

let token = '';
let userId = '';
const orgId = 'org_' + Math.random().toString(36).slice(2, 10);

async function call(pathname, { method = 'GET', body, headers = {}, expect } = {}) {
  const res = await fetch(`${BASE}${pathname}`, {
    method,
    headers: {
      apikey: ANON,
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { 'content-type': 'application/json' } : {}),
      prefer: method === 'POST' ? 'return=representation' : 'count=exact',
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try { json = text ? JSON.parse(text) : null; } catch { json = null; }
  return { status: res.status, json, text };
}

const applyOp = (upserts, deletes = []) => call('/rest/v1/rpc/ns_apply_op', {
  method: 'POST',
  body: { p_op: { opId: 'op_' + Math.random().toString(36).slice(2, 12), orgId, upserts, deltas: [], deletes } },
});

async function main() {
  console.log(`limits under test: ${JSON.stringify(CAPS)} at ${BASE}`);

  const email = `limits-${Date.now()}@example.com`;
  const signup = await call('/auth/v1/signup', { method: 'POST', body: { email, password: 'Limits!Proof123' } });
  if (signup.status >= 300 || !signup.json?.access_token) {
    console.log('signup response:', signup.status, signup.text.slice(0, 300));
    throw new Error('could not sign up');
  }
  token = signup.json.access_token;
  userId = signup.json.user.id;
  check('a customer can sign up and get a session', true);

  const org = await call('/rest/v1/ns_orgs', { method: 'POST', body: { id: orgId, name: 'حدود الباقة', owner_id: userId } });
  check('the company is created', org.status < 300, `status ${org.status}`);
  const member = await call('/rest/v1/ns_members', { method: 'POST', body: { id: 'mem_owner', org_id: orgId, user_id: userId, role: 'owner' } });
  check('the owner is the first member', member.status < 300, `status ${member.status}`);

  // ---- seats -------------------------------------------------------------
  // a seat is held by a member and by a pending invite, so the owner takes one
  // and the invites take the rest of the package.
  let invitesMade = 0;
  for (let i = 1; i < CAPS.seats; i++) {
    const r = await call('/rest/v1/ns_invites', {
      method: 'POST',
      body: { id: `inv_${i}`, org_id: orgId, code: `code-${i}-${Math.random().toString(36).slice(2, 8)}`, role: 'sales', used: false },
    });
    if (r.status >= 300) { console.log('unexpected refusal inside the cap:', r.status, r.text.slice(0, 200)); break; }
    invitesMade++;
  }
  check(`${CAPS.seats - 1} invites fill a ${CAPS.seats}-seat plan with the owner`, invitesMade === CAPS.seats - 1, `${invitesMade} invites`);

  const overSeat = await call('/rest/v1/ns_invites', {
    method: 'POST',
    body: { id: 'inv_over', org_id: orgId, code: `code-over-${Math.random().toString(36).slice(2, 8)}`, role: 'sales', used: false },
  });
  const seatRefused = overSeat.status === 402 && overSeat.json?.limit === 'seats';
  check(`the invite after seat ${CAPS.seats} is refused with 402`, seatRefused, `${overSeat.status} ${overSeat.json?.message_ar || overSeat.text.slice(0, 160)}`);

  // ---- branches ----------------------------------------------------------
  for (let i = 1; i <= CAPS.branches; i++) {
    const r = await applyOp([{ t: 'ns_branches', e: { id: `br_${i}`, name: `فرع ${i}` } }]);
    const applied = r.status < 300 && (r.json?.ok !== false);
    check(`branch ${i} of ${CAPS.branches} is allowed`, applied, `${r.status} ${r.text.slice(0, 160)}`);
  }
  const overBranch = await applyOp([{ t: 'ns_branches', e: { id: 'br_over', name: 'فرع زيادة' } }]);
  const branchRefused = overBranch.status === 402 && overBranch.json?.limit === 'branches';
  check(`branch ${CAPS.branches + 1} is refused with 402`, branchRefused, `${overBranch.status} ${overBranch.json?.message_ar || overBranch.text.slice(0, 160)}`);

  // ---- invoices ----------------------------------------------------------
  // one bulk write up to the cap, then one more
  const batch = [];
  for (let i = 1; i <= CAPS.invoices; i++) batch.push({ t: 'ns_invoices', e: { id: `inv_${i}`, number: i, total: 100 } });
  const bulk = await applyOp(batch);
  check(`${CAPS.invoices} invoices in one write are allowed`, bulk.status < 300 && bulk.json?.ok !== false, `${bulk.status} ${bulk.text.slice(0, 160)}`);

  const overInvoice = await applyOp([{ t: 'ns_invoices', e: { id: 'inv_over', number: CAPS.invoices + 1, total: 100 } }]);
  const invoiceRefused = overInvoice.status === 402 && overInvoice.json?.limit === 'invoices';
  check(`invoice ${CAPS.invoices + 1} in the same month is refused with 402`, invoiceRefused, `${overInvoice.status} ${overInvoice.json?.message_ar || overInvoice.text.slice(0, 160)}`);

  // editing an invoice that already exists must still work at the cap
  const edit = await applyOp([{ t: 'ns_invoices', e: { id: `inv_${CAPS.invoices}`, number: CAPS.invoices, total: 250 } }]);
  check('editing the last invoice at the cap still works', edit.status < 300 && edit.json?.ok !== false, `${edit.status} ${edit.text.slice(0, 160)}`);

  const failed = results.filter((r) => !r.ok);
  console.log(`\n${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    console.log('failed: ' + failed.map((f) => f.name).join(' | '));
    process.exit(1);
  }
}

main().catch((err) => {
  console.error('ERROR', err && err.message);
  process.exit(1);
});
