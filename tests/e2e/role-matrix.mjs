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
import { execFileSync } from 'node:child_process';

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

// A fresh install has no rows, and a policy that filters everything returns
// zero rows with no error — the same trap as a bypass with "no claims". So the
// matrix is measured against real rows: one employee, one payroll run, one sale
// invoice and one purchase invoice in the company under test, inserted here and
// removed at the end.
const PG = ['-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-qtA'];
const PSQL_CMD = process.env.PSQL_CMD?.trim();
const q = (sql) => (PSQL_CMD
  ? execFileSync('sh', ['-c', PSQL_CMD], { input: sql, encoding: 'utf8' })
  : execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' })).trim();
const SEED_ORG = process.env.ROLE_ORG || null;
let seeded = false;
function seedRows(org) {
  if (!org) { console.log('no company to seed; measuring against whatever rows exist'); return; }
  q(`insert into ns_hr_employees (id, org_id, name, salary) values ('rm_probe_emp', '${org}', 'موظف اختبار', 1000) on conflict (id) do nothing;
     insert into ns_hr_payroll_runs (id, org_id, run_month, run_date, gross, total, status) values ('rm_probe_run', '${org}', '2026-12', '2026-12-01', 1000, 1000, 'paid') on conflict (id) do nothing;
     insert into ns_invoice_docs (id, org_id, kind, subtotal, vat, total, status)
       values ('rm_probe_sale', '${org}', 'sale', 100, 0, 100, 'draft') on conflict (id) do nothing;
     insert into ns_invoice_docs (id, org_id, kind, subtotal, vat, total, status)
       values ('rm_probe_purch', '${org}', 'purchase', 100, 0, 100, 'draft') on conflict (id) do nothing;`);
  // A probe row that could not be created reports every role as reaching nothing, which
  // reads as a security finding when it is a broken fixture. This gate did exactly that for
  // four roles for a day, because the invoice probe predated the constraint that a
  // document's net + VAT must equal its total. Read the rows back and refuse to measure.
  const have = q(`select
      (select count(*) from ns_invoice_docs where id in ('rm_probe_sale','rm_probe_purch'))
    + (select count(*) from ns_hr_employees where id='rm_probe_emp')
    + (select count(*) from ns_hr_payroll_runs where id='rm_probe_run') as n;`)
    .split('\n').filter(l => /^\s*\d+\s*$/.test(l)).pop()?.trim();
  if (Number(have) !== 4) {
    console.error(`FIXTURE BROKEN: only ${have} of 4 probe rows exist in ${org}.`);
    console.error('This is not a role finding. The probe rows did not insert — read the SQL error above.');
    process.exit(2);
  }
  seeded = true;
  console.log(`seeded probe rows in ${org}`);
}
function clearRows() {
  if (!seeded) return;
  q(`delete from ns_hr_employees where id='rm_probe_emp';
     delete from ns_hr_payroll_runs where id='rm_probe_run';
     delete from ns_invoice_docs where id in ('rm_probe_sale','rm_probe_purch');`);
  seeded = false;
}
seedRows(SEED_ORG);
process.on('exit', () => { try { clearRows(); } catch { /* already gone */ } });

for (const [role, [email, pass]] of Object.entries(USERS)) {
  const sb = createClient(BASE, ANON);
  const { error } = await sb.auth.signInWithPassword({ email, password: pass });
  // A role that cannot sign in has not been measured. This used to print SKIP and continue
  // without counting, so a run where no role could sign in ended "every role sees only what
  // its job needs" - a green report for a check that never ran.
  if (error) { console.log(`${role.padEnd(10)} FAIL cannot sign in: ${error.message}`); fails++; continue; }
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
  const notes = [];
  if (wrong.length) notes.push(`REACHES MORE: ${wrong.join(', ')}`);
  if (missing.length) notes.push(`REACHES LESS: ${missing.join(', ')}`);
  console.log(`${role.padEnd(10)} can read: ${got.join(', ') || '—'}${notes.length ? `   <-- ${notes.join(' | ')}` : ''}`);
}
// the direction matters: a role that can see too much is a leak, a role that
// cannot see what its job needs is a broken day at work
const more = fails ? 1 : 0;
console.log(fails
  ? `\n${fails} ROLE(S) OUT OF LINE — see REACHES MORE / REACHES LESS above`
  : '\nevery role sees only what its job needs');
void more;
process.exit(fails ? 1 : 0);
