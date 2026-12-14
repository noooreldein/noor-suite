/** Client projects on the ported ns_projects table, in the browser. */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const ANON = process.env.SUPABASE_ANON_KEY || '';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const SHOTS = path.join(path.dirname(new URL(import.meta.url).pathname), 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now().toString(36);
const results = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));
const note = (s, ok, d = '') => { results.push({ s, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 950 });
const bodyHas = t => page.evaluate(x => document.body.innerText.includes(x), t);
const go = async r => { await page.evaluate(x => { location.hash = '#/' + x; }, r); await sleep(1200); };
async function clickText(t) {
  const ok = await page.evaluate(x => {
    const el = [...document.querySelectorAll('button')].find(e => e.textContent.replace(/\s+/g, ' ').trim().includes(x) && e.offsetParent !== null && !e.disabled);
    if (!el) return false; el.click(); return true;
  }, t); await sleep(700); return ok;
}
async function fillLabel(labelText, value) {
  return page.evaluate((labelText, value) => {
    for (const l of [...document.querySelectorAll('label')].filter(x => x.textContent.replace(/\s+/g, ' ').trim() === labelText)) {
      const f = l.parentElement?.querySelector('input, select, textarea');
      if (!f) continue;
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(f, value);
      f.dispatchEvent(new Event('input', { bubbles: true })); f.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    return false;
  }, labelText, value);
}

await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('.onb-card', { timeout: 20000 });
await clickText('حساب جديد');
const ins = await page.$$('.onb-form input');
await ins[0].type(`proj_${stamp}@clinic.test`); await ins[1].type('Clinic12345!');
await clickText('إنشاء الحساب'); await sleep(4500);
if (await bodyHas('إعداد نظام إدارة الأعمال')) {
  await (await page.$$('.onb-form input'))[0].type('شركة المشاريع');
  await clickText('إنشاء النظام والبدء'); await sleep(2500);
}

await go('pipeline');
note('the client-projects screen opens empty', await bodyHas('لا مشاريع بعد'));
await clickText('+ مشروع جديد'); await sleep(500);
// the modal's fields in order: name, idea, industry, (select), budget
await page.evaluate(() => {
  const ins = [...document.querySelectorAll('.modal input')];
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  set(ins[0], 'منصة النيل'); set(ins[1], 'متجر إلكتروني للمستلزمات الزراعية'); set(ins[2], 'زراعة'); set(ins[ins.length - 1], '250000');
});
await clickText('حفظ'); await sleep(1500);
await page.screenshot({ path: path.join(SHOTS, '82-client-project.png') });
note('the project appears in the list', await bodyHas('منصة النيل') && await bodyHas('مسودة'));

await clickText('تقديم'); await sleep(1200);
const row = await page.evaluate(async (anon) => {
  const key = Object.keys(localStorage).find(k => k.includes('auth-token'));
  const sess = JSON.parse(localStorage.getItem(key) || '{}');
  const token = sess?.access_token || sess?.currentSession?.access_token;
  const r = await fetch('/rest/v1/ns_projects?select=name,stage,status,progress,industry,budget,org_id', { headers: { apikey: anon, authorization: 'Bearer ' + token } });
  return { status: r.status, rows: await r.json() };
}, ANON);
const p = (row.rows || [])[0] || {};
note('it is a row in the ported table and submitting moved its status',
  row.status === 200 && p.name === 'منصة النيل' && p.status === 'submitted' && !!p.org_id,
  JSON.stringify({ name: p.name, stage: p.stage, status: p.status, industry: p.industry }).slice(0, 110));

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) process.exit(1);
