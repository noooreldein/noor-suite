/**
 * The ported tables are tenant-isolated by the same rules as the rest of the
 * Suite. Two real accounts, two companies, and the checks that matter:
 * company A's rows are invisible to B, and B cannot write into A's company.
 */
import crypto from 'node:crypto';

const BASE = process.env.SUPABASE_URL || 'http://127.0.0.1:8088';
const ANON = process.env.SUPABASE_ANON_KEY || '';
const results = [];
const note = (s, ok, d = '') => { results.push({ s, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };

async function req(path, token, body, method) {
  const r = await fetch(`${BASE}${path}`, {
    method: method || (body ? 'POST' : 'GET'),
    headers: { 'content-type': 'application/json', apikey: ANON, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  let data = null; try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  return { status: r.status, data };
}

async function company(tag) {
  const email = `port_${tag}_${Date.now()}@integration.noor`;
  const s = await req('/auth/v1/signup', '', { email, password: 'Clinic12345!' });
  const token = s.data.access_token, uid = s.data.user.id;
  const org = 'org_' + crypto.randomBytes(8).toString('hex');
  await req('/rest/v1/ns_orgs', token, { id: org, name: 'شركة ' + tag, owner_id: uid });
  await req('/rest/v1/ns_members', token, { id: 'mem_' + org, org_id: org, user_id: uid, role: 'owner' });
  return { token, uid, org };
}

const A = await company('a');
const B = await company('b');

// the write policy also requires the row to name its creator
const noOwner = await req('/rest/v1/ns_projects', A.token, { org_id: A.org, name: 'بلا منشئ', status: 'draft' });
note('a row that does not name its creator is refused', noOwner.status === 403, `status ${noOwner.status}`);

const proj = await req('/rest/v1/ns_projects', A.token, { org_id: A.org, name: 'مشروع أ', status: 'draft', created_by_user_id: A.uid });
note('company A writes a project into the ported table', proj.status === 201, `status ${proj.status} ${JSON.stringify(proj.data).slice(0, 80)}`);

const task = await req('/rest/v1/ns_biz_tasks', A.token, { org_id: A.org, title: 'مهمة أ', status: 'todo' });
note('company A writes a task', task.status === 201, `status ${task.status} ${JSON.stringify(task.data).slice(0, 80)}`);

const aSees = await req(`/rest/v1/ns_projects?org_id=eq.${A.org}&select=id,name`, A.token);
note('A sees its own project', Array.isArray(aSees.data) && aSees.data.length === 1, JSON.stringify(aSees.data).slice(0, 80));

const bSees = await req(`/rest/v1/ns_projects?org_id=eq.${A.org}&select=id,name`, B.token);
note('B sees nothing of A, even asking for A\'s org id', Array.isArray(bSees.data) && bSees.data.length === 0, JSON.stringify(bSees.data).slice(0, 60));

const bTasks = await req(`/rest/v1/ns_biz_tasks?org_id=eq.${A.org}&select=id`, B.token);
note('B sees none of A\'s tasks', Array.isArray(bTasks.data) && bTasks.data.length === 0, JSON.stringify(bTasks.data).slice(0, 60));

const bWrite = await req('/rest/v1/ns_projects', B.token, { org_id: A.org, name: 'دخيل', status: 'draft' });
note('B cannot write into A\'s company', bWrite.status >= 400, `status ${bWrite.status} ${JSON.stringify(bWrite.data).slice(0, 90)}`);

const anon = await req(`/rest/v1/ns_projects?select=id`, '');
note('no session reads nothing', anon.status >= 400 || (Array.isArray(anon.data) && anon.data.length === 0), `status ${anon.status}`);

const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
process.exit(failed.length ? 1 : 0);
