/**
 * Quotations, in the browser: staff only, QTN- reference, a real 14% tax line,
 * stored in the ported table as columns.
 *   BASE=... SUPABASE_ANON_KEY=... node tests/e2e/quotations.mjs
 */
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
await ins[0].type(`qtn_${stamp}@clinic.test`); await ins[1].type('Clinic12345!');
await clickText('إنشاء الحساب');
await sleep(4500);
if (await bodyHas('إعداد نظام إدارة الأعمال')) {
  await (await page.$$('.onb-form input'))[0].type('شركة العروض');
  await clickText('إنشاء النظام والبدء'); await sleep(2500);
}

await go('quotations');
await sleep(800);
note('the quotations screen opens with its empty state', await bodyHas('لا عروض أسعار بعد'));

await clickText('+ عرض سعر');
await sleep(600);
await fillLabel('العميل', 'شركة الواحة');
const itemInputs = await page.$$('.modal input');
// item name, qty, price are the last three inputs in the modal
await itemInputs[itemInputs.length - 3].type('تصميم هوية');
await page.evaluate(() => {
  const inputs = [...document.querySelectorAll('.modal input')];
  const qty = inputs[inputs.length - 2], price = inputs[inputs.length - 1];
  const set = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  set(qty, '2'); set(price, '5000');
});
await sleep(400);
const modalText = await page.evaluate(() => document.querySelector('.modal')?.innerText || '');
note('the 14% tax line is computed in the form', /1,400/.test(modalText) && /11,400/.test(modalText), modalText.replace(/\s+/g, ' ').slice(-90));
await clickText('حفظ');
await sleep(1600);
await page.screenshot({ path: path.join(SHOTS, '81-quotation.png') });
note('the quotation appears with its reference', await bodyHas('QTN-') && await bodyHas('شركة الواحة'));

const row = await page.evaluate(async (anon) => {
  const key = Object.keys(localStorage).find(k => k.includes('auth-token'));
  const sess = JSON.parse(localStorage.getItem(key) || '{}');
  const token = sess?.access_token || sess?.currentSession?.access_token;
  const r = await fetch('/rest/v1/ns_quotations?select=reference,subtotal,tax_rate,tax_amount,total,status,org_id,items', { headers: { apikey: anon, authorization: 'Bearer ' + token } });
  return { status: r.status, rows: await r.json() };
}, ANON);
const q = (row.rows || [])[0] || {};
note('it is stored in the ported table with a real tax line',
  row.status === 200 && /^QTN-[A-Z0-9]{6}$/.test(q.reference || '') && Number(q.tax_amount) === 1400 && Number(q.total) === 11400,
  JSON.stringify({ ref: q.reference, sub: q.subtotal, tax: q.tax_amount, total: q.total, status: q.status }));

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) process.exit(1);
