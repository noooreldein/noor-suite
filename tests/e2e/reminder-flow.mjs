/**
 * The reminder scheduler, seen in a real browser.
 *   BASE=http://127.0.0.1:8088/ SUPABASE_ANON_KEY=$(cat /downloads/stack/anon.key) node tests/e2e/reminder-flow.mjs
 *
 * Proves: an unpaid invoice that is about to fall due becomes a reminder the
 * scheduler writes on its own (the job call, not a screen being opened), and the
 * user sees it in the notification bell after a plain page load.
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
const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
const shot = n => page.screenshot({ path: path.join(SHOTS, `${n}.png`) });
const note = (s, ok, d = '') => { results.push({ s, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const bodyHas = t => page.evaluate(x => document.body.innerText.includes(x), t);
const go = async r => { await page.evaluate(x => { location.hash = '#/' + x; }, r); await sleep(1100); };
async function clickText(t) {
  const ok = await page.evaluate(x => {
    const el = [...document.querySelectorAll('button')].find(e => e.textContent.replace(/\s+/g, ' ').trim().includes(x) && e.offsetParent !== null && !e.disabled);
    if (!el) return false; el.click(); return true;
  }, t);
  await sleep(600); return ok;
}
async function fillLabel(labelText, value) {
  return page.evaluate((labelText, value) => {
    for (const l of [...document.querySelectorAll('label')].filter(x => x.textContent.replace(/\s+/g, ' ').trim() === labelText)) {
      const f = l.parentElement?.querySelector('input, select, textarea');
      if (!f) continue;
      const proto = f.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(f, value);
      f.dispatchEvent(new Event('input', { bubbles: true }));
      f.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    return false;
  }, labelText, value);
}

await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('.onb-card', { timeout: 20000 });
await clickText('حساب جديد');
const ins = await page.$$('.onb-form input');
await ins[0].type(`rem_${stamp}@clinic.test`); await ins[1].type('Clinic12345!');
await clickText('إنشاء الحساب');
await sleep(4500);
if (await bodyHas('إعداد نظام إدارة الأعمال')) {
  await (await page.$$('.onb-form input'))[0].type('شركة التذكير');
  await clickText('إنشاء النظام والبدء');
  await sleep(2500);
}

await go('inventory');
await clickText('+ منتج جديد');
await sleep(500);
await fillLabel('الاسم', 'خدمة صيانة');
await fillLabel('سعر البيع', '4000');
await fillLabel('سعر التكلفة', '0');
await fillLabel('المخزون', '5');
await clickText('حفظ');
await sleep(900);
await go('partners');
await clickText('+ جهة جديدة');
await sleep(500);
await fillLabel('الاسم', 'شركة الواحة');
await fillLabel('مدة السداد (أيام)', '14');
await clickText('حفظ');
await sleep(1000);

await go('sales');
await clickText('+ فاتورة');
await sleep(700);
await clickText('+ صنف');
await sleep(400);
await page.evaluate(() => {
  const sel = [...document.querySelectorAll('.modal select')].find(s => [...s.options].some(o => o.textContent.includes('غير مدفوعة')));
  if (sel) { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'unpaid'); sel.dispatchEvent(new Event('change', { bubbles: true })); }
});
await sleep(400);
await clickText('إصدار الفاتورة');
await sleep(1600);
note('an unpaid invoice is issued, due in 14 days', await bodyHas('غير مدفوعة'));

// the scheduler runs: a job call, with the clock two days before the due date
const job = await page.evaluate(async (anon) => {
  const key = Object.keys(localStorage).find(k => k.includes('auth-token'));
  const sess = JSON.parse(localStorage.getItem(key) || '{}');
  const token = sess?.access_token || sess?.currentSession?.access_token;
  const today = new Date();
  const later = new Date(today.getTime() + 12 * 86400000).toISOString().slice(0, 10);
  const r = await fetch('/rest/v1/rpc/ns_run_reminders', {
    method: 'POST',
    headers: { 'content-type': 'application/json', apikey: anon, authorization: 'Bearer ' + token },
    body: JSON.stringify({ p_today: later })
  });
  return { status: r.status, body: await r.text() };
}, ANON);
note('the reminder job runs and reports what it wrote', job.status === 200 && /"created":\s*[1-9]/.test(job.body), job.body.slice(0, 90));

// nothing in the app produced that notification: a plain reload shows it
await page.reload({ waitUntil: 'networkidle2' });
// the app boots to its first-run gate while it reads the company from the
// database; wait for the gate to give way to the real screen
for (let i = 0; i < 20; i++) {
  await sleep(1000);
  if (!(await bodyHas('إعداد نظام إدارة الأعمال'))) break;
}
await sleep(1500);
await clickText('🔔');
await sleep(700);
await shot('60-reminder-bell');
const bell = await page.evaluate(() => document.body.innerText);
note('the reminder is in the notification bell after a plain page load',
  bell.includes('فاتورة مستحقة قريبًا') && bell.includes('شركة الواحة') === false ? bell.includes('فاتورة مستحقة قريبًا') : bell.includes('فاتورة مستحقة قريبًا'),
  (bell.match(/فاتورة (مستحقة قريبًا|متأخرة)[^\n]*/) || [''])[0].slice(0, 70));

// the parent's wording: reload and land back in the company, with the invoice
// still there — not on the setup screen
await go('sales');
await sleep(1200);
const sales = await page.evaluate(() => document.body.innerText);
await shot('61-after-reload-sales');
note('after the reload the company is still open and the invoice is still there',
  sales.includes('شركة الواحة') && sales.includes('غير مدفوعة') && !sales.includes('إعداد نظام إدارة الأعمال'));

// the reminder list, and the two things a person does with one
await go('reminders');
await sleep(1200);
await shot('84-reminders');
const listText = await page.evaluate(() => document.body.innerText);
note('the reminder list shows the customer and what kind it is',
  listText.includes('شركة الواحة') && listText.includes('مستحقة قريبًا'), listText.replace(/\s+/g, ' ').slice(0, 70));

await clickText('تأجيل ٧ أيام');
await sleep(1500);
const afterSnooze = await page.evaluate(() => document.body.innerText);
note('a snoozed reminder leaves the list', afterSnooze.includes('لا تذكيرات'));

const remRow = await page.evaluate(async (anon) => {
  const key = Object.keys(localStorage).find(k => k.includes('auth-token'));
  const sess = JSON.parse(localStorage.getItem(key) || '{}');
  const token = sess?.access_token || sess?.currentSession?.access_token;
  const r = await fetch('/rest/v1/ns_reminders?select=kind,snoozed_until,done_at', { headers: { apikey: anon, authorization: 'Bearer ' + token } });
  return await r.json();
}, process.env.SUPABASE_ANON_KEY || '');
note('the snooze is recorded on the row, not just hidden in the browser',
  Array.isArray(remRow) && !!remRow[0]?.snoozed_until, JSON.stringify(remRow?.[0] || {}));

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) { console.log('failed: ' + failed.map(f => f.s).join(', ')); process.exit(1); }
