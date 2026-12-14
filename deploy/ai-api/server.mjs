/**
 * The model runner: the only process that holds a provider key.
 *
 * The browser never talks to a model. It posts one completion to `/ai/complete`
 * on this service, which checks the caller's Supabase session, resolves the
 * company, and then makes the call with the key from its own environment. A key
 * in the browser bundle, in localStorage, or in a request the browser makes to a
 * third party is exactly what this exists to prevent.
 *
 * One config value decides the provider: AI_PROVIDER.
 *   none               → refuses every call with 503 (the app then runs its local
 *                        stub and says so), which is the default.
 *   openai-compatible  → any /chat/completions endpoint: a hosted API, or a local
 *                        model behind an OpenAI-compatible server. Only
 *                        AI_BASE_URL / AI_MODEL / AI_API_KEY change.
 *
 * Swapping a hosted API for a local model is therefore a change to this file's
 * environment, not to the engine. No dependencies: node:http and node:crypto.
 */
import http from 'node:http';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 8091);
const JWT_SECRET = process.env.JWT_SECRET || '';
const REST = process.env.POSTGREST_URL || 'http://rest:3000';

const AI_PROVIDER = (process.env.AI_PROVIDER || 'none').trim();
const AI_BASE_URL = (process.env.AI_BASE_URL || '').trim();
const AI_MODEL = (process.env.AI_MODEL || '').trim();
const AI_API_KEY = process.env.AI_API_KEY || '';
const AI_TIMEOUT_MS = Number(process.env.AI_TIMEOUT_MS || 120000);
const AI_MAX_INPUT_CHARS = Number(process.env.AI_MAX_INPUT_CHARS || 60000);
const AI_MAX_OUTPUT_TOKENS = Number(process.env.AI_MAX_OUTPUT_TOKENS || 4000);
// Our own cap, not the provider's. A count of model calls per company per day, held in
// the database so a restart does not reset it, taken before the call rather than counted
// after it. 0 or unset-ish means no cap, which is only sane on a local model.
const AI_DAILY_CALL_BUDGET = Number(process.env.AI_DAILY_CALL_BUDGET ?? 100);

const configured = AI_PROVIDER === 'openai-compatible' && Boolean(AI_BASE_URL) && Boolean(AI_MODEL);

function verifyJwt(token) {
  const parts = (token || '').split('.');
  if (parts.length !== 3) return null;
  const [h, p, s] = parts;
  const want = crypto.createHmac('sha256', JWT_SECRET).update(`${h}.${p}`).digest('base64url');
  const a = Buffer.from(s);
  const b = Buffer.from(want);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  let claims;
  try {
    claims = JSON.parse(Buffer.from(p, 'base64url').toString());
  } catch {
    return null;
  }
  if (claims.exp && Date.now() / 1000 > claims.exp + 30) return null;
  return claims;
}

/** The caller must be a member of the company the work belongs to. */
async function memberOf(token, sub, orgId) {
  if (!orgId || !sub) return null;
  const r = await fetch(`${REST}/ns_members?user_id=eq.${encodeURIComponent(sub)}&org_id=eq.${encodeURIComponent(orgId)}&select=org_id,role`, {
    headers: { authorization: `Bearer ${token}` },
  });
  if (!r.ok) return null;
  const rows = await r.json().catch(() => []);
  return Array.isArray(rows) && rows[0] ? rows[0] : null;
}

function json(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'content-length': Buffer.byteLength(payload) });
  res.end(payload);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size > limit) {
        reject(new Error('too large'));
        req.destroy();
        return;
      }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/** Spends one call from the company's day. Atomic in the database, so two runners
 *  cannot both see the last call as available. Fails closed: if the budget cannot be
 *  checked, nothing is spent. */
async function takeBudget(token, orgId) {
  try {
    const r = await fetch(`${REST}/rpc/ns_ai_budget_take`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ p_org: orgId, p_limit: AI_DAILY_CALL_BUDGET }),
    });
    if (!r.ok) return { ok: false, code: 'budget_unavailable' };
    const body = await r.json().catch(() => null);
    if (!body || typeof body !== 'object') return { ok: false, code: 'budget_unavailable' };
    return body;
  } catch {
    return { ok: false, code: 'budget_unavailable' };
  }
}

/** One completion against the configured provider. The only place the key is read. */
async function complete({ system, user, schema }) {
  const messages = [];
  if (system) messages.push({ role: 'system', content: String(system) });
  messages.push({ role: 'user', content: String(user) });
  const body = {
    model: AI_MODEL,
    messages,
    temperature: 0.2,
    max_tokens: AI_MAX_OUTPUT_TOKENS,
  };
  // Ask for JSON when the provider supports the OpenAI-compatible field. A model
  // that ignores it still answers text, and the engine normalises that.
  if (schema) body.response_format = { type: 'json_object' };

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetch(`${AI_BASE_URL.replace(/\/$/, '')}/chat/completions`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(AI_API_KEY ? { authorization: `Bearer ${AI_API_KEY}` } : {}),
      },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // The provider's message may echo the request; it never contains the key,
      // but keep it short so a large error body does not reach the browser.
      throw Object.assign(new Error(`provider ${res.status}: ${text.slice(0, 200)}`), { status: 502 });
    }
    const payload = await res.json();
    const raw = payload?.choices?.[0]?.message?.content ?? '';
    let parsed = {};
    try {
      parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    } catch {
      parsed = { text: String(raw).slice(0, 4000) };
    }
    return { json: parsed, raw: typeof raw === 'string' ? raw : JSON.stringify(raw), provider: AI_PROVIDER, model: AI_MODEL };
  } finally {
    clearTimeout(timer);
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url || '/', 'http://localhost');

  if (url.pathname === '/ai/health' || url.pathname === '/health') {
    // Deliberately says whether a provider is configured, and never what it is keyed with.
    return json(res, 200, { ok: true, provider: configured ? AI_PROVIDER : 'none', model: configured ? AI_MODEL : null, configured });
  }

  if (url.pathname !== '/ai/complete' || req.method !== 'POST') {
    return json(res, 404, { ok: false, error: 'not found' });
  }

  const token = (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
  const claims = verifyJwt(token);
  if (!claims) return json(res, 401, { ok: false, code: 'unauthorized' });

  let body;
  try {
    body = JSON.parse(await readBody(req));
  } catch {
    return json(res, 400, { ok: false, error: 'invalid json' });
  }

  const orgId = String(body.org_id || req.headers['x-org-id'] || '');
  const member = await memberOf(token, claims.sub, orgId);
  if (!member) return json(res, 403, { ok: false, code: 'not_a_member' });

  if (!configured) {
    return json(res, 503, { ok: false, code: 'no_provider', error: 'AI_PROVIDER is not configured on this deployment' });
  }

  // Before the call, never after: a cap that is checked afterwards has already spent
  // the money it was meant to stop.
  const budget = await takeBudget(token, orgId);
  if (!budget.ok) {
    if (budget.code === 'budget_exhausted') {
      return json(res, 429, { ok: false, code: 'budget_exhausted', limit: budget.limit, used: budget.used,
        error: `daily model budget spent (${budget.used}/${budget.limit})` });
    }
    // an unreachable budget is a refusal too: no count, no spend
    return json(res, 503, { ok: false, code: budget.code || 'budget_unavailable' });
  }
  const user = String(body.user || '');
  if (!user) return json(res, 400, { ok: false, error: 'user prompt is required' });
  if (user.length > AI_MAX_INPUT_CHARS) return json(res, 413, { ok: false, error: 'prompt too large' });

  try {
    const result = await complete({ system: body.system, user, schema: body.schema });
    // stub is explicit and false: a caller can tell a real answer from the app's local stub
    return json(res, 200, { ok: true, ...result, stub: false });
  } catch (error) {
    // The call was already counted as spent, and it stays spent: a cap that refunds a
    // failed call can be farmed by failing. But the reason must not be the budget's
    // word — the owner would go looking at their quota instead of their key.
    const message = error?.name === 'AbortError' ? 'provider timed out' : String(error?.message || 'provider failed');
    return json(res, error?.status || 502, { ok: false, code: 'provider_failed', error: message.slice(0, 300) });
  }
});

server.listen(PORT, () => {
  console.log(`ai-api on :${PORT} — provider ${configured ? `${AI_PROVIDER} (${AI_MODEL})` : 'none (the app will run its local stub)'}`);
});
