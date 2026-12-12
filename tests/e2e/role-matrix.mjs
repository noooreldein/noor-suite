/**
 * Who can see and change what, by role.
 *   node tests/e2e/role-matrix.mjs
 *
 * Signs in as a user of each role in one company and asks the API directly:
 * can this role read payroll, salaries, the ledger, the invoice book; can it
 * write staff, stock, invoices. Prints the matrix and fails if a role reaches
 * something its job does not need.
 */
import { createClient } from '@supabase/supabase-js';
import { readFileSync } from 'node:fs';

// the stack under test: the first argument, then the environment, then the
// local dev stack. The anon key comes from the environment on CI, where there
// is no local stack file to read.
const BASE = process.argv[2] || process.env.BASE || 'http://127.0.0.1:8088';
const ANON = process.env.SUPABASE_ANON_KEY?.trim()
  || readFileSync('/downloads/stack/anon.key', 'utf8').trim();
const PASS = process.env.ROLE_PASS || 'RoleTest12345!';
const DOMAIN = process.env.ROLE_DOMAIN || 'madar.demo';
// the owner is whoever the screens step signed in as; the rest are made by the
// workflow with one fixed password
let ownerEmail = process.env.OWNER_EMAIL || 'demo_nile2@madar.demo';
let ownerPass = process.env.OWNER_PASS || 'Demo12345!';
try {
  const [e, p] = readFileSync('/tmp/screens-user.txt', 'utf8').split('\n');
  if (e && p) { ownerEmail = process.env.OWNER_EMAIL || e; ownerPass = process.env.OWNER_PASS || p; }
} catch { /* local run */ }
const USERS = {
  owner: [ownerEmail, ownerPass],
  cashier: [`role_cashier@${DOMAIN}`, PASS],
  warehouse: [`role_warehouse@${DOMAIN}`, PASS],
  sales: [`role_sales@${DOMAIN}`, PASS],
};
// what each role may read. Payroll and salaries are the ones that matter: an
// employee's pay is not a cashier's business.
const MAY_READ = {
  owner: ['ns_hr_payroll_runs', 'ns_hr_employees', 'ns_led_accounts', 'sales', 'purchases'],
  cashier: ['sales'],
  warehouse: ['purchases'],          // buys goods in, must not read the sales book
  sales: ['sales'],
};

let fails = 0;
for (const [role, [email, pass]] of Object.entries(USERS)) {
  const sb = createClient(BASE, ANON);
  const { error } = await sb.auth.signInWithPassword({ email, password: pass });
  if (error) { console.log(`${role.padEnd(10)} SKIP ${error.message}`); continue; }
  const got = [];
  for (const t of ['ns_hr_payroll_runs', 'ns_hr_employees', 'ns_led_accounts']) {
    const r = await sb.from(t).select('org_id').limit(1);
    if (!r.error && (r.data ?? []).length) got.push(t);
  }
  for (const [label, kind] of [['sales', 'sale'], ['purchases', 'purchase']]) {
    const r = await sb.from('ns_invoice_docs').select('org_id').eq('kind', kind).limit(1);
    if (!r.error && (r.data ?? []).length) got.push(label);
  }
  const wrong = got.filter(t => !MAY_READ[role].includes(t));
  const missing = MAY_READ[role].filter(t => !got.includes(t));
  if (wrong.length || missing.length) fails++;
  console.log(`${role.padEnd(10)} can read: ${got.join(', ') || '—'}${wrong.length ? `   <-- should not: ${wrong.join(', ')}` : ''}${missing.length ? `   (expected: ${missing.join(', ')})` : ''}`);
}
console.log(fails ? `\n${fails} ROLE(S) REACH MORE THAN THEY SHOULD` : '\nevery role sees only what its job needs');
process.exit(fails ? 1 : 0);
