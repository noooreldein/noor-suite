#!/usr/bin/env node
// Madar Gate — the licensing front door for a sold copy of a Madar system.
//
// It serves the built SPA and refuses to serve anything until this copy holds a
// valid, signed license. Activation talks to the central Madar license service;
// the signed payload is verified locally with an embedded public key, so a
// tampered license file cannot be forged. A periodic heartbeat picks up
// extensions and revocations, with a grace window so a customer is not locked
// out by a temporary internet outage.
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import os from 'node:os';
import { renderActivation } from './activation.js';
import { checkWrite } from './limits.mjs';

const PORT = Number(process.env.PORT || 8080);
const DIST = process.env.DIST_DIR || path.resolve('dist');
const DATA = process.env.DATA_DIR || path.resolve('data');
const API = (process.env.LICENSE_API || 'https://madar-license.madar-tech.workers.dev').replace(/\/+$/, '');
const PRODUCT = process.env.PRODUCT || 'madar-suite';
const PRODUCT_NAME = process.env.PRODUCT_NAME || 'مدار سويت';
const SUPPORT = process.env.SUPPORT_WHATSAPP || '201094708407';
const APP_VERSION = process.env.APP_VERSION || '3.2.0';
const GRACE_DAYS = Number(process.env.OFFLINE_GRACE_DAYS || 7);
const HEARTBEAT_MS = Number(process.env.HEARTBEAT_HOURS || 6) * 3600e3;
// Revocation must not wait for the 6-hour heartbeat: before serving a page the
// gate re-checks with the license service at most once every few minutes.
const CHECK_MS = Number(process.env.CHECK_MINUTES || 1) * 60e3;
let lastCheck = 0;
// Optional upstreams: the gate can sit in front of the data stack (PostgREST)
// and auth (Supabase Auth) so a single origin serves the whole product.
const REST_URL = (process.env.REST_URL || '').replace(/\/+$/, '');
const AUTH_URL = (process.env.AUTH_URL || '').replace(/\/+$/, '');
// Server-rendered systems (HMS, the projects platform) are proxied whole: the
// gate becomes their front door instead of serving a static dist folder.
const UPSTREAM = (process.env.PROXY_TARGET || '').replace(/\/+$/, '');
// Set only for CI/local smoke tests of the stack itself. Never on a sold copy.
const ENFORCE = process.env.LICENSE_ENFORCE !== 'false';
// Provisioning convenience: a stack started with LICENSE_CODE activates itself.
const BOOT_CODE = process.env.LICENSE_CODE || '';
const PUBLIC_KEY = (process.env.LICENSE_PUBLIC_KEY || '').replace(/\\n/g, '\n')
  || fs.readFileSync(new URL('./public.pem', import.meta.url), 'utf8');

fs.mkdirSync(DATA, { recursive: true });
const INSTALL_FILE = path.join(DATA, 'install.json');
const LICENSE_FILE = path.join(DATA, 'license.json');

function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}
function writeJson(file, obj) {
  const tmp = `${file}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(obj, null, 2));
  fs.renameSync(tmp, file);
}

const install = (() => {
  const existing = readJson(INSTALL_FILE);
  if (existing?.install_id) return existing;
  const fresh = { install_id: `${PRODUCT === 'madar-suite' ? 'ms' : 'md'}_${crypto.randomBytes(9).toString('hex')}`, created_at: new Date().toISOString() };
  writeJson(INSTALL_FILE, fresh);
  return fresh;
})();

function todayCairo() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Cairo', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

// Verify the ECDSA signature over the exact bytes the license service signed.
function verifySaved(saved) {
  if (!saved?.payload || !saved?.sig) return null;
  try {
    const data = Buffer.from(saved.payload, 'base64url');
    const sig = Buffer.from(saved.sig, 'base64url');
    const ok = crypto.verify('sha256', data, { key: PUBLIC_KEY, dsaEncoding: 'ieee-p1363' }, sig);
    if (!ok) return null;
    const lic = JSON.parse(data.toString('utf8'));
    if (lic.product !== PRODUCT) return null;
    return lic;
  } catch { return null; }
}

function status() {
  const saved = readJson(LICENSE_FILE);
  const lic = verifySaved(saved);
  if (!lic) return { activated: false, valid: false, reason: install.last_error || 'none', install_id: install.install_id, license: null };
  if (saved.revoked) return { activated: true, valid: false, reason: 'revoked', install_id: install.install_id, license: lic, saved };
  if (lic.expires_on < todayCairo()) return { activated: true, valid: false, reason: 'expired', install_id: install.install_id, license: lic, saved };
  const lastOk = saved.last_ok_at ? Date.parse(saved.last_ok_at) : Date.now();
  const offlineDays = Math.floor((Date.now() - lastOk) / 86400000);
  return {
    activated: true, valid: true, reason: 'ok', install_id: install.install_id, license: lic, saved,
    offline: offlineDays >= GRACE_DAYS, offline_days: offlineDays,
  };
}

async function callApi(route, payload) {
  const res = await fetch(`${API}/api/v1/${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(8000),
  });
  const body = await res.json().catch(() => ({}));
  return { status: res.status, body };
}

async function activate(rawCode) {
  const code = String(rawCode || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!code) return { ok: false, error: 'bad_request', message_ar: 'اكتب كود التفعيل.' };
  let r;
  try {
    r = await callApi('activate', {
      code, install_id: install.install_id, hostname: os.hostname(),
      app_version: APP_VERSION, product: PRODUCT,
    });
  } catch {
    return { ok: false, error: 'offline', message_ar: 'تعذر الاتصال بسيرفر الترخيص. راجع الإنترنت وحاول تاني.' };
  }
  if (!r.body?.ok) {
    return {
      ok: false,
      error: r.body?.error || 'activation_failed',
      message_ar: r.body?.message_ar || 'الكود غير صحيح. راجع الكود مع الدعم.',
    };
  }
  const saved = { payload: r.body.payload, sig: r.body.sig, saved_at: new Date().toISOString(), last_ok_at: new Date().toISOString() };
  if (!verifySaved(saved)) {
    return { ok: false, error: 'bad_signature', message_ar: 'رد سيرفر الترخيص غير موثوق. كلم الدعم.' };
  }
  writeJson(LICENSE_FILE, saved);
  console.log(`[gate] activated: ${r.body.license.code} → ${r.body.license.customer.company || r.body.license.customer.name}, ${r.body.license.days_remaining} days left`);
  return { ok: true, license: r.body.license };
}

async function heartbeat() {
  lastCheck = Date.now();
  const saved = readJson(LICENSE_FILE);
  const lic = verifySaved(saved);
  if (!lic) return;
  let r;
  try {
    r = await callApi('heartbeat', { code: lic.code, install_id: install.install_id, product: PRODUCT });
  } catch {
    console.log('[gate] heartbeat skipped (license service unreachable)');
    return;
  }
  if (r.body?.ok) {
    writeJson(LICENSE_FILE, { payload: r.body.payload, sig: r.body.sig, saved_at: saved.saved_at, last_ok_at: new Date().toISOString() });
    return;
  }
  if (r.status === 410 || r.body?.error === 'revoked') {
    writeJson(LICENSE_FILE, { ...saved, revoked: r.body?.error === 'revoked', last_ok_at: new Date().toISOString() });
    console.log(`[gate] license ${lic.code} is ${r.body?.error || 'expired'} — app locked`);
  }
}

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.webp': 'image/webp', '.ico': 'image/x-icon', '.woff2': 'font/woff2', '.woff': 'font/woff',
  '.webmanifest': 'application/manifest+json', '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8', '.pdf': 'application/pdf',
};

function send(res, statusCode, body, headers = {}) {
  res.writeHead(statusCode, { 'x-frame-options': 'SAMEORIGIN', 'x-content-type-options': 'nosniff', ...headers });
  res.end(body);
}
function sendJson(res, statusCode, obj) {
  send(res, statusCode, JSON.stringify(obj), { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
}
function sendActivation(res, state, statusCode = 200) {
  send(res, statusCode, renderActivation({
    product_name: PRODUCT_NAME, install_id: install.install_id, support: SUPPORT,
    reason: state.reason, license: state.license,
  }), { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
}

function readRaw(req) {
  return new Promise((resolve) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', () => resolve(Buffer.concat(chunks)));
  });
}

/** The caller's own credentials, so the count is scoped by RLS to their org. */
function restHeaders(req) {
  const out = {};
  if (req.headers.authorization) out.authorization = req.headers.authorization;
  if (req.headers.apikey) out.apikey = req.headers.apikey;
  return out;
}

function readBody(req) {
  return new Promise((resolve) => {
    let raw = '';
    req.on('data', (c) => { raw += c; if (raw.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(raw || '{}')); } catch { resolve({}); } });
  });
}

async function proxy(req, res, base, prefix, preBody) {
  const target = new URL(req.url.slice(prefix.length) || '/', base);
  let body = preBody;
  if (!body) {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    body = Buffer.concat(chunks);
  }
  const headers = {};
  for (const [k, v] of Object.entries(req.headers)) {
    if (['host', 'connection', 'content-length', 'accept-encoding'].includes(k)) continue;
    headers[k] = v;
  }
  // A proxied app reads its package, limits and expiry from this header.
  if (!prefix && status().valid) {
    const saved = readJson(LICENSE_FILE);
    if (saved?.payload) headers['x-madar-license'] = saved.payload;
    if (saved?.sig) headers['x-madar-license-sig'] = saved.sig;
    headers['x-madar-install'] = install.install_id;
  }
  try {
    const upstream = await fetch(target, { method: req.method, headers, body: body.length ? body : undefined, redirect: 'manual' });
    const buf = Buffer.from(await upstream.arrayBuffer());
    const out = {};
    upstream.headers.forEach((v, k) => {
      if (!['content-encoding', 'transfer-encoding', 'connection', 'content-length'].includes(k)) out[k] = v;
    });
    send(res, upstream.status, buf, out);
  } catch (err) {
    sendJson(res, 502, { ok: false, error: 'upstream_unreachable', message: String(err?.message || err) });
  }
}

// The app reads its package, limits and expiry from this object.
function serveAppIndex(res) {
  const file = path.join(DIST, 'index.html');
  if (!fs.existsSync(file)) return send(res, 404, 'not built');
  const st = status();
  const inject = `<script>window.__MADAR_LICENSE__=${JSON.stringify(st.license || null)};</script>`;
  const html = fs.readFileSync(file, 'utf8').replace('</head>', `${inject}</head>`);
  send(res, 200, html, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  let file = path.join(DIST, rel);
  if (!file.startsWith(DIST)) return send(res, 403, 'forbidden');
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory() || path.basename(file) === 'index.html') return serveAppIndex(res);
  if (!fs.existsSync(file)) return send(res, 404, 'not built');
  const ext = path.extname(file).toLowerCase();
  const immutable = file.includes(`${path.sep}assets${path.sep}`);
  send(res, 200, fs.readFileSync(file), {
    'content-type': MIME[ext] || 'application/octet-stream',
    'cache-control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const p = url.pathname;

  if (p === '/__madar/state') return sendJson(res, 200, status());
  if (p === '/__madar/health') return sendJson(res, 200, { ok: true, api: API, product: PRODUCT, install_id: install.install_id });
  if (p === '/__madar/activate' && req.method === 'POST') {
    const body = await readBody(req);
    const out = await activate(body.code);
    return sendJson(res, out.ok ? 200 : 400, out);
  }
  if (p === '/__madar/refresh' && req.method === 'POST') {
    await heartbeat();
    return sendJson(res, 200, status());
  }

  let st = status();
  // A page request is the moment a stale license would be visible, so refresh
  // it here when the last check is old. Assets and state calls stay cheap.
  const isPage = req.method === 'GET' && (p === '/' || !path.extname(p));
  if (ENFORCE && st.valid && isPage && Date.now() - lastCheck > CHECK_MS) {
    await heartbeat();
    st = status();
  }
  if (ENFORCE && !st.valid) {
    const wantsHtml = req.method === 'GET' && (req.headers.accept || '').includes('text/html');
    if (wantsHtml) return sendActivation(res, st, 200);
    return sendJson(res, 402, { ok: false, error: 'license_required', reason: st.reason, message_ar: 'النسخة محتاجة تفعيل.' });
  }
  if (REST_URL && p.startsWith('/rest/v1/')) {
    // Package limits are checked here, on the way to the data, not in the
    // browser: PostgREST is only reachable through this door.
    const body = await readRaw(req);
    if (req.method !== 'GET' && req.method !== 'HEAD' && body.length) {
      let parsed = null;
      try { parsed = JSON.parse(body.toString('utf8')); } catch { parsed = null; }
      const refusal = await checkWrite({
        base: REST_URL, headers: restHeaders(req), license: st.license,
        method: req.method, pathname: p, body: parsed,
      }).catch((err) => {
        console.log(`[gate] limit check failed, allowing the write: ${err && err.message}`);
        return null;
      });
      if (refusal) {
        console.log(`[gate] refused a write: ${refusal.body.limit} cap ${refusal.body.cap}, used ${refusal.body.used}`);
        return sendJson(res, refusal.status, refusal.body);
      }
    }
    return proxy(req, res, REST_URL, '/rest/v1', body);
  }
  if (AUTH_URL && p.startsWith('/auth/v1/')) return proxy(req, res, AUTH_URL, '/auth/v1');
  if (UPSTREAM) return proxy(req, res, UPSTREAM, '');
  serveStatic(req, res, p);
});

server.listen(PORT, async () => {
  if (BOOT_CODE && !status().activated) {
    const out = await activate(BOOT_CODE);
    console.log(`[gate] boot activation with LICENSE_CODE: ${out.ok ? 'ok' : out.error}`);
    // remember why the code was refused, so the activation page can say
    // "your subscription ended" instead of a generic "needs activation"
    install.last_error = out.ok ? null : (out.error || null);
    writeJson(INSTALL_FILE, install);
  }
  const st = status();
  console.log(`[gate] ${PRODUCT_NAME} on :${PORT} — ${st.valid ? 'licensed' : 'not activated (' + st.reason + ')'} — license api ${API}${UPSTREAM ? ' — proxying ' + UPSTREAM : ''}`);
  if (!ENFORCE) console.log('[gate] WARNING: LICENSE_ENFORCE=false — activation is NOT enforced (CI/smoke tests only)');
  if (st.valid) heartbeat();
  setInterval(heartbeat, HEARTBEAT_MS).unref();
});
