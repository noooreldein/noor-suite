// Throwaway license service for the CI install test.
//
// The real gate verifies an ECDSA signature with the public key baked into the
// image, so a test install needs a keypair of its own. CI generates one, copies
// the public half over deploy/gate/public.pem before the build, and runs this
// stub on the same compose network. It signs the same payload shape the real
// service signs, so the gate's real activation, storage and heartbeat code runs
// unchanged. Nothing here touches the live license service and the code it
// accepts exists only inside the job.
import http from 'node:http';
import fs from 'node:fs';
import crypto from 'node:crypto';

const PORT = Number(process.env.PORT || 9099);
const PRIVATE_KEY_FILE = process.env.PRIVATE_KEY_FILE || '/keys/private.pem';
const KEY = fs.readFileSync(PRIVATE_KEY_FILE, 'utf8');
const CODE = String(process.env.TEST_CODE || 'MS-CI00-TEST-0001').toUpperCase().replace(/[^A-Z0-9]/g, '');
const PRODUCT = process.env.PRODUCT || 'madar-suite';
const DAYS = Number(process.env.DAYS || 30);

// Counters live in a file so they survive the restart half of the test: the
// stub is torn down and recreated with the rest of the stack, and the point is
// to prove the copy did not activate a second time.
const STATS_FILE = process.env.STATS_FILE || '/data/stats.json';
function readStats() {
  try { return JSON.parse(fs.readFileSync(STATS_FILE, 'utf8')); } catch { return { activations: 0, heartbeats: 0, seen: [] }; }
}
const stats = readStats();
let activations = stats.activations || 0;
let heartbeats = stats.heartbeats || 0;
const seen = stats.seen || [];
function saveStats() {
  try { fs.mkdirSync('/data', { recursive: true }); fs.writeFileSync(STATS_FILE, JSON.stringify({ activations, heartbeats, seen: seen.slice(-20) })); } catch {}
}

const day = (offset) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo' }).format(new Date(Date.now() + offset * 86400000));

function licenseFor(code, installId) {
  return {
    code,
    product: PRODUCT,
    plan_id: 'suite-basic',
    plan_name: 'أساسي',
    plan_name_en: 'Basic',
    customer: { name: 'اختبار التثبيت الآلي', company: 'اختبار آلي — مش عميل' },
    starts_on: day(0),
    expires_on: day(DAYS),
    days: DAYS,
    days_remaining: DAYS,
    limits: { users: 5, branches: 1, projects: null },
    modules: ['pos', 'inventory', 'invoices', 'partners', 'reports'],
    install_id: installId,
    issued_at: new Date().toISOString(),
  };
}

function signed(lic) {
  const payload = Buffer.from(JSON.stringify(lic));
  const sig = crypto.sign('sha256', payload, { key: KEY, dsaEncoding: 'ieee-p1363' });
  return { payload: payload.toString('base64url'), sig: sig.toString('base64url') };
}

function json(res, status, obj) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(obj));
}

async function body(req) {
  let raw = '';
  for await (const chunk of req) raw += chunk;
  try { return JSON.parse(raw || '{}'); } catch { return {}; }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');

  if (url.pathname === '/health') return json(res, 200, { ok: true, code_hint: CODE.slice(0, 4), activations, heartbeats });
  if (url.pathname === '/__stats') return json(res, 200, { activations, heartbeats, calls: seen.slice(-20) });

  if (req.method === 'POST' && (url.pathname === '/api/v1/activate' || url.pathname === '/api/v1/heartbeat')) {
    const b = await body(req);
    const code = String(b.code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    const route = url.pathname.endsWith('activate') ? 'activate' : 'heartbeat';
    seen.push({ route, code, install_id: b.install_id || null, at: new Date().toISOString() });
    if (code !== CODE) return json(res, 404, { ok: false, error: 'code_not_found', message_ar: 'الكود غير موجود.' });
    if (b.product && b.product !== PRODUCT) return json(res, 400, { ok: false, error: 'product_mismatch' });
    const lic = licenseFor(code, b.install_id || 'unknown');
    const s = signed(lic);
    if (route === 'activate') activations += 1; else heartbeats += 1;
    saveStats();
    return json(res, 200, { ok: true, ...s, license: lic });
  }

  return json(res, 404, { ok: false, error: 'not_found' });
});

server.listen(PORT, () => console.log(`[stub] license service on :${PORT}, code ${CODE}, product ${PRODUCT}`));
