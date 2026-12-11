/**
 * Tasks and notifications now live in columns, not in a JSONB blob.
 *   BASE=... node tests/e2e/ported-tables.mjs
 * Proves it where the customer sees it: create a task in the UI, find it in the
 * ported table with real columns, reload, and see it still there.
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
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
const go = async r => { await page.evaluate(x => { location.hash = '#/' + x; }, r); await sleep(1100); };
async function clickText(t) {
  const ok = await page.evaluate(x => {
    const el = [...document.querySelectorAll('button')].find(e => e.textContent.replace(/\s+/g, ' ').trim().includes(x) && e.offsetParent !== null && !e.disabled);
    if (!el) return false; el.click(); return true;
  }, t); await sleep(600); return ok;
}
async function fillLabel(labelText, value) {
  return page.evaluate((labelText, value) => {
    for (const l of [...document.querySelectorAll('label')].filter(x => x.textContent.replace(/\s+/g, ' ').trim() === labelText)) {
      const f = l.parentElement?.querySelector('input, select, textarea');
      if (!f) continue;
      const proto = f.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(f, value);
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
await ins[0].type(`ported_${stamp}@clinic.test`); await ins[1].type('Clinic12345!');
await clickText('إنشاء الحساب');
await sleep(4500);
if (await bodyHas('إعداد نظام إدارة الأعمال')) {
  await (await page.$$('.onb-form input'))[0].type('شركة الجداول');
  await clickText('إنشاء النظام والبدء'); await sleep(2500);
}

const TITLE = 'مهمة في الجدول ' + stamp;
await go('projects');
await clickText('+ مهمة جديدة'); await sleep(500);
await fillLabel('العنوان', TITLE);
await clickText('حفظ'); await sleep(1500);
note('a task is created from the screen', await bodyHas(TITLE));

const row = await page.evaluate(async (anon, title) => {
  const key = Object.keys(localStorage).find(k => k.includes('auth-token'));
  const sess = JSON.parse(localStorage.getItem(key) || '{}');
  const token = sess?.access_token || sess?.currentSession?.access_token;
  const r = await fetch(`/rest/v1/ns_biz_tasks?title=eq.${encodeURIComponent(title)}&select=id,title,status,priority,org_id,due_date`, { headers: { apikey: anon, authorization: 'Bearer ' + token } });
  return { status: r.status, rows: await r.json() };
}, process.env.SUPABASE_ANON_KEY || '', TITLE);
note('the row is in the ported table, in columns',
  row.status === 200 && row.rows.length === 1 && !!row.rows[0].org_id,
  JSON.stringify(row.rows[0] || {}).slice(0, 110));

await page.reload({ waitUntil: 'networkidle2' });
for (let i = 0; i < 15; i++) { await sleep(1000); if (!(await bodyHas('إعداد نظام إدارة الأعمال'))) break; }
await sleep(1500);
await go('projects');
await sleep(1200);
await page.screenshot({ path: path.join(SHOTS, '80-ported-task.png') });
note('after a reload the task is still on the screen', await bodyHas(TITLE));

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) process.exit(1);
