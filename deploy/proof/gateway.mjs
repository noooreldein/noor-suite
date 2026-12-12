// A stand-in for deploy/Caddyfile, plus a stand-in model, so the whole stack can
// run natively in this sandbox (there is no docker here).
//
//  :8080  one origin: /auth/v1/* -> GoTrue :9999, /rest/v1/* -> PostgREST :3000,
//         /ai/* -> ai-api :8091, everything else -> the built app in dist/
//  :8092  an OpenAI-compatible /v1/chat/completions that answers with fixed JSON
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';

const DIST = process.env.APP_DIST || new URL('../../dist', import.meta.url).pathname;
const UP = {
  '/auth/v1': 'http://127.0.0.1:9999',
  '/rest/v1': 'http://127.0.0.1:3000',
  '/ai': 'http://127.0.0.1:8091',
};

const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

function proxy(req, res, prefix, target) {
  const url = new URL(req.url, 'http://localhost');
  // Caddy's /ai/* block forwards the path unchanged; the other two strip it.
  const rest = prefix === '/ai' ? url.pathname : (url.pathname.slice(prefix.length) || '/');
  const dest = new URL(target + rest + (url.search || ''));
  const headers = { ...req.headers, host: new URL(target).host };
  const up = http.request(dest, { method: req.method, headers }, (upRes) => {
    res.writeHead(upRes.statusCode || 502, upRes.headers);
    upRes.pipe(res);
  });
  up.on('error', (e) => { res.writeHead(502, { 'content-type': 'application/json' }); res.end(JSON.stringify({ error: String(e.message) })); });
  req.pipe(up);
}

http.createServer((req, res) => {
  for (const [prefix, target] of Object.entries(UP)) {
    if (req.url.startsWith(prefix)) return proxy(req, res, prefix, target);
  }
  const url = new URL(req.url, 'http://localhost');
  let file = path.join(DIST, decodeURIComponent(url.pathname));
  if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(DIST, 'index.html');
  const body = fs.readFileSync(file);
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream', 'content-length': body.length });
  res.end(body);
}).listen(Number(process.env.GATEWAY_PORT || 8085), '127.0.0.1', () => console.log('gateway on :8080'));

const agent = {
  summary: 'طلب حقيقي على التقسيط في الدلتا، وأول ما يحتاجه المشروع صفحة هبوط واحدة.',
  findings: [{ title: 'التقسيط هو المحرك', detail: 'الطلب في المنصورة والمحلة يقبل الدفع على أقساط.', confidence: 'medium', basis: 'brief' }],
  assumptions: ['الميزانية 250 ألف كافية لأول ستة أشهر'],
  missing_information: ['تكلفة الشحن لكل محافظة'],
  recommendations: ['صفحة هبوط واحدة أولًا', 'حملة محلية على فيسبوك'],
};
const blueprint = {
  title: 'متجر النور للأجهزة المنزلية — Business Blueprint',
  executive_summary: 'متجر متخصص في الأجهزة المنزلية بالتقسيط في الدلتا.',
  confidence: 'medium',
  limitations: 'لا تتوفر بيانات عن أسعار المنافسين.',
  assumptions: ['الميزانية كافية لأول ستة أشهر'],
  sources: [{ label: 'بريف العميل', note: 'المصدر الوحيد' }],
  sections: [{ key: 'executive_summary', title: 'الملخص التنفيذي', body: 'متجر متخصص يبيع الأجهزة المنزلية بالتقسيط.', bullets: [] }],
  financial_scenarios: [{ label: 'متحفظ', amount: 400000, note: 'بدون توسع' }],
  roadmap: [{ phase: 'المرحلة الأولى', timeframe: '٦ أسابيع', focus: 'الإطلاق', deliverables: 'صفحة هبوط + حملة' }],
  recommended_services: [
    { service_key: 'landing_page', reason: 'لا يوجد موقع حالي.' },
    { service_key: 'social_retainer', reason: 'الحملة تحتاج إدارة شهرية.' },
  ],
};

http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', () => {
    let parsed = {};
    try { parsed = JSON.parse(body || '{}'); } catch { /* keep empty */ }
    const prompt = (parsed.messages || []).map((m) => m.content).join('\n');
    const isBlueprint = prompt.includes('report editor');
    const answer = isBlueprint ? blueprint : agent;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(answer) } }], usage: { prompt_tokens: 900, completion_tokens: 400 } }));
  });
}).listen(8092, '127.0.0.1', () => console.log('stand-in model on :8092'));
