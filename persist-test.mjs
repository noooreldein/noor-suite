import puppeteer from 'puppeteer-core';
const TAG = process.argv[2];
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new',
  userDataDir: '/tmp/prof-returning', args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
const c = await b.newPage();
const errs = [];
c.on('pageerror', e => errs.push(String(e.message).slice(0,90)));
await c.setViewport({ width: 1440, height: 1000 });
await c.goto('http://127.0.0.1:8093/', { waitUntil: 'domcontentloaded', timeout: 30000 });
await new Promise(r => setTimeout(r, 4000));
const seeded = await c.evaluate(() => {
  const btn = [...document.querySelectorAll('button,a')].find(e => /استكشاف|تجريب/.test(e.textContent||'') && !/Ctrl/.test(e.textContent||''));
  if (btn) { btn.click(); return (btn.textContent||'').trim(); } return null;
});
if (seeded) await new Promise(r => setTimeout(r, 9000));
const out = await c.evaluate(() => ({
  h1: (document.querySelector('h1')?.textContent||'').trim().slice(0,40),
  kpi: [...document.querySelectorAll('*')].filter(e=>e.childElementCount===0 && /^[\d,]+\.\d\d$/.test((e.textContent||'').trim())).map(e=>(e.textContent||'').trim()).slice(0,4),
  dbKeys: Object.keys(localStorage).slice(0,6),
  dbVersion: (() => { try { const raw = localStorage.getItem('noor-suite-db-v1'); const j = JSON.parse(raw||'{}'); return { version: j.version ?? j.schemaVersion ?? null, collections: Object.keys(j).slice(0,10), bytes: (raw||'').length }; } catch(e) { return String(e).slice(0,60); } })(),
  wizard: /إعداد نظام إدارة الأعمال/.test(document.body.innerText.slice(0,600)),
}));
console.log(JSON.stringify({ tag: TAG, seededBy: seeded, ...out, errors: errs.slice(0,4) }));
await b.close();
