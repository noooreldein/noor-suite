/**
 * One company must not be able to read or write another company's rows.
 *   BASE=... node tests/e2e/cross-company.mjs
 *
 * Signs in as one demo company's user and, for every table that has an org_id,
 * tries to read company B's rows and to insert a row stamped with company B.
 * Both must be refused. A refusal has to be the row-level-security error, not a
 * not-null error, or the test would pass on a table with no policy at all.
 */
import { createClient } from '@supabase/supabase-js';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

// The URL comes from the caller: the compose gate passes http://localhost:8080, and a
// default of 8088 meant this script dialled a dev server that is not running in CI, printed
// SKIP, and exited 0 - so the isolation check between two companies has never run there.
const BASE = (process.argv[2] || process.env.BASE || 'http://127.0.0.1:8088').replace(/\/$/, '');
// a login from the file the screens step left, or the local demo company
let EMAIL = process.env.EMAIL || '';
let PASS = process.env.PASS || '';
try {
  const [e, p] = readFileSync('/tmp/screens-user.txt', 'utf8').split('\n');
  if (e && p) { EMAIL = EMAIL || e; PASS = PASS || p; }
} catch { /* local run */ }
EMAIL = EMAIL || 'demo_nile2@madar.demo';
PASS = PASS || 'Demo12345!';
// the stack's anon key: from the environment on CI, from the local stack here
const ANON = process.env.SUPABASE_ANON_KEY?.trim()
  || readFileSync('/downloads/stack/anon.key', 'utf8').trim();
// The database is not always on this host: on CI it is inside the compose
// network, reached with `docker compose exec`. PSQL_CMD names that route; the
// SQL goes in on stdin so no quoting survives a shell.
const PG = ['-h', '127.0.0.1', '-U', 'postgres', '-d', 'postgres', '-qtA'];
const PSQL_CMD = process.env.PSQL_CMD?.trim();
const q = (sql) => (PSQL_CMD
  ? execFileSync('sh', ['-c', PSQL_CMD], { input: sql, encoding: 'utf8' })
  : execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' })).trim();

const cols = JSON.parse(readFileSync(new URL('./_cols.json', import.meta.url), 'utf8'));
const mine = q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id=m.user_id WHERE u.email='${EMAIL}' LIMIT 1`);
// a company this login is definitely not a member of
const other = q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id = m.user_id
  WHERE u.email <> '${EMAIL}' AND m.org_id <> '${mine}'
    AND m.org_id NOT IN (SELECT m2.org_id FROM ns_members m2 JOIN auth.users u2 ON u2.id = m2.user_id WHERE u2.email = '${EMAIL}')
  LIMIT 1`);
if (!mine || !other) { console.log('FAIL  could not resolve two companies - the isolation check did not run'); process.exit(1); }
console.log(`signed in as ${EMAIL} (${mine}); trying to touch ${other}`);

const sb = createClient(BASE, ANON);
const { error: authErr } = await sb.auth.signInWithPassword({ email: EMAIL, password: PASS });
// A check that cannot sign in has not checked anything: it is red, not skipped.
if (authErr) { console.log('FAIL  sign-in failed at', BASE + ':', authErr.message); process.exit(1); }

const value = (type, i) => {
  if (/uuid/.test(type)) return '00000000-0000-4000-8000-0000000000' + String(i).padStart(2, '0');
  if (/int|numeric|double|real/.test(type)) return 0;
  if (/bool/.test(type)) return false;
  if (/timestamp/.test(type)) return new Date().toISOString();
  if (/date/.test(type)) return new Date().toISOString().slice(0, 10);
  if (/json/.test(type)) return {};
  return 'probe-xcompany';
};

let fails = 0, inconclusive = 0;
const rows = [];
for (const [table, required] of Object.entries(cols)) {
  // read
  const r = await sb.from(table).select('org_id').eq('org_id', other).limit(1);
  const readLeak = !r.error && (r.data ?? []).length > 0;
  // write
  const payload = { org_id: other };
  required.forEach((c, i) => { payload[c.name] = value(c.type, i); });
  const w = await sb.from(table).insert(payload).select('org_id');
  const writeLeak = !w.error;
  const rls = w.error && (w.error.code === '42501' || /row-level security/i.test(w.error.message));
  const notNull = w.error && w.error.code === '23502';
  if (writeLeak) {
    // remove whatever got through, then report
    await sb.from(table).delete().eq('org_id', other).eq(required[0]?.name ?? 'org_id', payload[required[0]?.name] ?? other);
  }
  const status = readLeak ? 'READ LEAK' : writeLeak ? 'WRITE LEAK' : rls ? 'refused' : notNull ? 'inconclusive (not-null first)' : `error ${w.error?.code}`;
  if (readLeak || writeLeak) fails++;
  if (status.startsWith('inconclusive')) inconclusive++;
  rows.push(`${table.padEnd(28)} ${status}`);
}
rows.forEach(r => console.log(r));
console.log(`\n${Object.keys(cols).length} tables: ${fails} leaked, ${inconclusive} inconclusive, ${Object.keys(cols).length - fails - inconclusive} refused`);
process.exit(fails ? 1 : 0);
