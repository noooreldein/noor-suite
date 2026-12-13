/**
 * The model runner, exercised against fakes.
 *
 *   node tests/ai/runner.mjs
 *
 * There is no key here and nothing is spent: a fake provider stands in for the model
 * and a fake PostgREST stands in for the membership check. What is proven is the
 * contract the app depends on, which no screen can show:
 *
 *   1. no session            → 401, and no provider call is made
 *   2. a session, not a member → 403
 *   3. a member, no provider  → 503 code no_provider (the app runs its stub)
 *   4. a member, configured   → 200 with parsed JSON, stub false
 *   5. the provider is the only place the key appears: the request the browser sends
 *      carries no key, and the provider receives it in its own Authorization header
 */
import http from 'node:http';
import crypto from 'node:crypto';
import { spawn } from 'node:child_process';

const SECRET = 'test-secret-not-a-real-one';
const MEMBER_ORG = 'org_member';
const MEMBER_ORG2 = 'org_member_2'; // the same user's second company, for the failing provider
const OTHER_ORG = 'org_other';
const KEY = 'sk-test-key-never-real';

let fails = 0;
const check = (ok, label) => { console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}`); if (!ok) fails++; };

function listen(handler) {
  return new Promise(resolve => {
    const s = http.createServer(handler);
    s.listen(0, '127.0.0.1', () => resolve(s));
  });
}
const portOf = s => s.address().port;

// --- fake provider: answers one JSON object, records what it was sent ---------
let providerHits = 0;
let providerAuth = null;
let providerBody = null;
const provider = await listen((req, res) => {
  let raw = '';
  req.on('data', c => { raw += c; });
  req.on('end', () => {
    providerHits++;
    providerAuth = req.headers.authorization || null;
    providerBody = raw;
    const content = JSON.stringify({ summary: 'ok', findings: [] });
    const body = JSON.stringify({ choices: [{ message: { content } }] });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(body);
  });
});

// --- a provider that always fails, for the other word ------------------------
let failingHits = 0;
const failing = await listen((req, res) => {
  req.resume();
  req.on('end', () => {
    failingHits++;
    res.writeHead(500, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ error: 'upstream is down' }));
  });
});

// --- fake PostgREST: membership, and the daily budget it counts ---------------
// The budget here allows exactly one call for the day, so the second call must be
// refused before the provider is reached.
const BUDGET = 1;
const budgets = new Map(); // per company, so one company's day does not spend another's
let budgetUsed = 0;
let budgetHits = 0;
const rest = await listen((req, res) => {
  const url = new URL(req.url, 'http://x');
  res.writeHead(200, { 'content-type': 'application/json' });
  if (url.pathname === '/rpc/ns_ai_budget_take') {
    let raw = '';
    req.on('data', c => { raw += c; });
    req.on('end', () => {
      budgetHits++;
      let body = {};
      try { body = JSON.parse(raw); } catch {}
      const org = String(body.p_org || '');
      if (org !== MEMBER_ORG && org !== MEMBER_ORG2) return res.end(JSON.stringify({ ok: false, code: 'not_a_member' }));
      const used = budgets.get(org) || 0;
      if (used < BUDGET) {
        budgets.set(org, used + 1);
        if (org === MEMBER_ORG) budgetUsed = used + 1;
        return res.end(JSON.stringify({ ok: true, limit: BUDGET, used: used + 1 }));
      }
      return res.end(JSON.stringify({ ok: false, code: 'budget_exhausted', limit: BUDGET, used }));
    });
    return;
  }
  const org = url.searchParams.get('org_id') || '';
  const rows = (org === `eq.${MEMBER_ORG}` || org === `eq.${MEMBER_ORG2}`) ? [{ org_id: org.replace('eq.', ''), role: 'owner' }] : [];
  res.end(JSON.stringify(rows));
});

function token(sub = 'user-1') {
  const h = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const p = Buffer.from(JSON.stringify({ sub, exp: Math.floor(Date.now() / 1000) + 600 })).toString('base64url');
  const s = crypto.createHmac('sha256', SECRET).update(`${h}.${p}`).digest('base64url');
  return `${h}.${p}.${s}`;
}

/** A free port, taken by binding one and letting it go. */
async function freePort() {
  const s = await listen(() => {});
  const p = portOf(s);
  await new Promise(r => s.close(r));
  return p;
}

async function startRunner(env) {
  const port = await freePort();
  const child = spawn(process.execPath, ['deploy/ai-api/server.mjs'], {
    env: { ...process.env, PORT: String(port), JWT_SECRET: SECRET, POSTGREST_URL: `http://127.0.0.1:${portOf(rest)}`, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  const base = `http://127.0.0.1:${port}`;
  // wait for it to answer rather than parsing its banner
  for (let i = 0; i < 100; i++) {
    try { const r = await fetch(`${base}/ai/health`); if (r.ok) return { child, base }; } catch {}
    await new Promise(r => setTimeout(r, 100));
  }
  child.kill();
  throw new Error('runner did not start');
}

const configured = await startRunner({
  AI_PROVIDER: 'openai-compatible',
  AI_BASE_URL: `http://127.0.0.1:${portOf(provider)}`,
  AI_MODEL: 'fake-model',
  AI_API_KEY: KEY,
});
const bare = await startRunner({ AI_PROVIDER: 'none' });
const broken = await startRunner({
  AI_PROVIDER: 'openai-compatible',
  AI_BASE_URL: `http://127.0.0.1:${portOf(failing)}`,
  AI_MODEL: 'fake-model',
  AI_API_KEY: KEY,
  AI_DAILY_CALL_BUDGET: '100',
});

try {
  const health = await (await fetch(`${configured.base}/ai/health`)).json();
  check(health.configured === true && health.provider === 'openai-compatible', 'health says a provider is configured');
  check(!JSON.stringify(health).includes(KEY), 'health never echoes the key');

  // 1. no session
  let r = await fetch(`${configured.base}/ai/complete`, { method: 'POST', body: JSON.stringify({ user: 'hi' }) });
  check(r.status === 401, 'no session is refused with 401');
  check(providerHits === 0, 'a refused call never reaches the provider');

  // 2. a session that is not a member of the company
  r = await fetch(`${configured.base}/ai/complete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ org_id: OTHER_ORG, user: 'hi' }),
  });
  check(r.status === 403, 'a caller outside the company is refused with 403');
  check(providerHits === 0, 'a non-member never reaches the provider');

  // 3. a member, but this deployment has no provider
  r = await fetch(`${bare.base}/ai/complete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ org_id: MEMBER_ORG, user: 'hi' }),
  });
  const noProv = await r.json();
  check(r.status === 503 && noProv.code === 'no_provider', 'no provider is 503 code no_provider, not a fake answer');

  // 4. a member with a provider: one completion, parsed
  r = await fetch(`${configured.base}/ai/complete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ org_id: MEMBER_ORG, system: 'be brief', user: 'answer', schema: { type: 'object' } }),
  });
  const done = await r.json();
  check(r.status === 200 && done.ok === true, 'a member gets one completion');
  check(done.json?.summary === 'ok' && done.stub === false, 'the JSON the model returned is parsed and it is not marked stub');
  check(providerHits === 1, 'exactly one provider call');

  // 4b. the day's budget is spent: the next call is refused BEFORE the provider
  const before = providerHits;
  r = await fetch(`${configured.base}/ai/complete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ org_id: MEMBER_ORG, user: 'answer again' }),
  });
  const refused = await r.json();
  check(r.status === 429 && refused.code === 'budget_exhausted', 'a spent budget is refused with 429 budget_exhausted');
  check(providerHits === before, 'the refusal happens before the provider call, not after it');
  check(refused.limit === 1 && refused.used === 1, 'the refusal says how much was allowed and how much was used');
  check(budgetHits === 2, 'the budget is taken once per call, in the database');

  // 4c. a provider that fails is provider_failed, never budget_exhausted
  const usedBefore = budgets.get(MEMBER_ORG2) || 0;
  r = await fetch(`${broken.base}/ai/complete`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ org_id: MEMBER_ORG2, user: 'answer' }),
  });
  const failed = await r.json();
  check(r.status === 502 && failed.code === 'provider_failed', 'a failing provider answers provider_failed, not budget_exhausted');
  check(failingHits === 1, 'the failing provider was reached once');
  check((budgets.get(MEMBER_ORG2) || 0) === usedBefore + 1, 'and that failed call stays spent');

  // 5. the key travels on the server side only
  check(providerAuth === `Bearer ${KEY}`, 'the provider received the key in its own header');
  check(!providerBody.includes(KEY), 'the completion body never contains the key');

  // a malformed schema answer still comes back as text rather than throwing
  check(typeof done.raw === 'string' && done.raw.length > 0, 'the raw answer is returned beside the parsed one');
} finally {
  configured.child.kill();
  bare.child.kill();
  broken.child.kill();
  failing.close();
  provider.close();
  rest.close();
}

console.log('');
if (fails) { console.log(`${fails} check(s) failed`); process.exit(1); }
console.log('ai runner: all checks passed');
