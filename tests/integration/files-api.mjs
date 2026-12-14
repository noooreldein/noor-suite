/**
 * The upload door, end to end against the real database and a stand-in bucket.
 *   node tests/integration/files-api.mjs
 * Needs the local stack (PostgREST on 3000, Auth on 9999) and starts its own
 * mock S3, so it proves the door: session, membership, size cap, and that
 * another company's file is not there.
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';

const REST = process.env.SUPABASE_URL || 'http://127.0.0.1:8088';
const ANON = process.env.SUPABASE_ANON_KEY || '';
const JWT_SECRET = process.env.JWT_SECRET || '';
const MOCK_PORT = 9100;
const API_PORT = 8099;
const results = [];
const note = (s, ok, d = '') => { results.push({ s, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const sleep = ms => new Promise(r => setTimeout(r, ms));

// ---- stand-in bucket
const store = new Map();
const mock = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', c => chunks.push(c));
  req.on('end', () => {
    const key = decodeURIComponent(req.url.replace(/^\/noor-files\//, '').split('?')[0]);
    if (req.method === 'PUT') { store.set(key, Buffer.concat(chunks)); res.writeHead(200); return res.end(); }
    if (req.method === 'GET') {
      const b = store.get(key);
      if (!b) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'content-length': b.length }); return res.end(b);
    }
    res.writeHead(400); res.end();
  });
}).listen(MOCK_PORT);

const api = spawn(process.execPath, ['deploy/files-api/server.mjs'], {
  env: { ...process.env, PORT: String(API_PORT), S3_ENDPOINT: `http://127.0.0.1:${MOCK_PORT}`, BUCKET: 'noor-files',
    FILES_ACCESS_KEY: 'testkey', FILES_SECRET_KEY: 'testsecret', JWT_SECRET, POSTGREST_URL: 'http://127.0.0.1:3000' },
  stdio: 'inherit',
});
await sleep(1200);

async function signup() {
  const email = `files_${Date.now()}_${crypto.randomBytes(3).toString('hex')}@integration.noor`;
  const r = await fetch(`${REST}/auth/v1/signup`, { method: 'POST', headers: { 'content-type': 'application/json', apikey: ANON }, body: JSON.stringify({ email, password: 'Clinic12345!' }) });
  const j = await r.json();
  const token = j.access_token;
  const uid = j.user?.id;
  const org = 'org_' + crypto.randomBytes(8).toString('hex');
  await fetch(`${REST}/rest/v1/ns_orgs`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ id: org, name: 'شركة ' + org.slice(-4), owner_id: uid }) });
  await fetch(`${REST}/rest/v1/ns_members`, { method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: JSON.stringify({ id: 'mem_' + org, org_id: org, user_id: uid, role: 'owner' }) });
  return { token, uid, org };
}

const A = await signup();
const B = await signup();

const upload = async (acc, bytes, name) => {
  const r = await fetch(`http://127.0.0.1:${API_PORT}/files?org=${acc.org}&name=${encodeURIComponent(name)}`, {
    method: 'POST', headers: { authorization: `Bearer ${acc.token}`, 'content-type': 'application/pdf' }, body: bytes,
  });
  return { status: r.status, body: await r.text() };
};

// 1) a normal file
const small = crypto.randomBytes(1024);
const up = await upload(A, small, 'عقد إيجار.pdf');
const upJson = JSON.parse(up.body || '{}');
note('a file uploads and comes back with an id', up.status === 201 && !!upJson.id, up.body.slice(0, 90));
note('the key is scoped to the company', (upJson.key || '').startsWith(`org/${A.org}/`), upJson.key);

// 2) the same company reads it back, byte for byte
const got = await fetch(`http://127.0.0.1:${API_PORT}/files/${upJson.id}`, { headers: { authorization: `Bearer ${A.token}` } });
const gotBytes = Buffer.from(await got.arrayBuffer());
note('the owner gets the exact bytes back', got.status === 200 && Buffer.compare(gotBytes, small) === 0, `${gotBytes.length} bytes`);

// 3) another company, with the id in hand, gets nothing
const other = await fetch(`http://127.0.0.1:${API_PORT}/files/${upJson.id}`, { headers: { authorization: `Bearer ${B.token}` } });
note('another company gets 404 even with the real id', other.status === 404, `status ${other.status}`);

// 4) no session at all
const anon = await fetch(`http://127.0.0.1:${API_PORT}/files/${upJson.id}`);
note('no session is refused', anon.status === 401, `status ${anon.status}`);

// 5) the cap: 9.9 MB in, 10.1 MB out
const justUnder = crypto.randomBytes(Math.floor(9.9 * 1024 * 1024));
const okBig = await upload(A, justUnder, 'big-under.pdf');
note('9.9 MB is accepted', okBig.status === 201, `status ${okBig.status}`);
const over = crypto.randomBytes(10 * 1024 * 1024 + 100 * 1024);
const tooBig = await upload(A, over, 'too-big.pdf');
note('10.1 MB is refused by the server', tooBig.status === 413 && tooBig.body.includes('too_large'), tooBig.body.slice(0, 80));

// 6) the database refuses an oversized row too, in case anything ever writes one
const row = await fetch(`${REST}/rest/v1/ns_files`, {
  method: 'POST',
  headers: { 'content-type': 'application/json', authorization: `Bearer ${A.token}` },
  body: JSON.stringify({ id: 'fil_' + crypto.randomBytes(6).toString('hex'), org_id: A.org, user_id: A.uid, key: `org/${A.org}/x/x.pdf`, filename: 'x.pdf', mime: 'application/pdf', size: 20 * 1024 * 1024 }),
});
note('a 20 MB row cannot be written even directly', row.status >= 400, `status ${row.status}`);

api.kill(); mock.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
process.exit(failed.length ? 1 : 0);
