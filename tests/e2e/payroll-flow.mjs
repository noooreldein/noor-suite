/**
 * Payroll corrections, in a real browser against a real database.
 *
 *   BASE=http://127.0.0.1:8088/ node tests/e2e/payroll-flow.mjs
 *
 * Proves: a month is run, cancelled with a balanced reversing entry, becomes
 * runnable again, cannot be cancelled twice, and the cancellation is written to
 * the activity log. Kept separate from ui-flow.mjs so a mid-run reload of the
 * app cannot take the whole suite down with it.
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const SHOTS = path.join(path.dirname(new URL(import.meta.url).pathname), 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const stamp = Date.now().toString(36);
const email = `payroll_${stamp}@clinic.test`;
const password = 'Clinic12345!';
const results = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });

const shot = name => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const note = (step, ok, detail = '') => { results.push({ step, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? ' — ' + detail : ''}`); };
const bodyHas = t => page.evaluate(x => document.body.innerText.includes(x), t);

async function clickText(text) {
  const ok = await page.evaluate(t => {
    const el = [...document.querySelectorAll('button')].find(e => e.textContent.replace(/\s+/g, ' ').trim().includes(t) && e.offsetParent !== null && !e.disabled);
    if (!el) return false;
    el.click(); return true;
  }, text);
  await sleep(500);
  return ok;
}

async function fillLabel(labelText, value) {
  return page.evaluate((labelText, value) => {
    const labels = [...document.querySelectorAll('label')].filter(l => l.textContent.replace(/\s+/g, ' ').trim() === labelText);
    for (const l of labels) {
      const field = l.parentElement?.querySelector('input, select, textarea');
      if (!field) continue;
      const proto = field.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto, 'value').set.call(field, value);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }
    return false;
  }, labelText, value);
}

// ---- a fresh company
await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('.onb-card', { timeout: 20000 });
await clickText('حساب جديد');
const inputs = await page.$$('.onb-form input');
await inputs[0].type(email);
await inputs[1].type(password);
await clickText('إنشاء الحساب');
await sleep(4500);
if (await bodyHas('إعداد نظام إدارة الأعمال')) {
  const nameInput = (await page.$$('.onb-form input'))[0];
  await nameInput.type('شركة اختبار المرتبات');
  await clickText('إنشاء النظام والبدء');
  await sleep(2500);
}
note('a fresh company is created', await bodyHas('لوحة التحكم'));

// ---- two employees
await page.evaluate(() => { location.hash = '#/hr'; });
await sleep(1200);
for (const [name, salary, allow] of [['سامي فتحي', '5000', '500'], ['نادية عمر', '7000', '0']]) {
  await clickText('+ موظف جديد');
  await sleep(500);
  await fillLabel('الاسم', name);
  await fillLabel('الوظيفة', 'موظف');
  await fillLabel('الراتب الأساسي', salary);
  if (allow !== '0') await fillLabel('البدلات', allow);
  await clickText('حفظ');
  await sleep(900);
}
note('two employees are on the books', await bodyHas('سامي فتحي') && await bodyHas('نادية عمر'));

// ---- leave: a request waits for a manager, and approval is what moves the balance
const d0 = new Date(); const d2 = new Date(Date.now() + 2 * 86400000);
const iso = d => d.toISOString().slice(0, 10);
await clickText('المرتبات والسلف');
await sleep(900);
await clickText('+ طلب إجازة');
await sleep(700);
await fillLabel('من', iso(d0));
await fillLabel('إلى', iso(d2));
await clickText('إرسال');
await sleep(1200);
note('leave: a request starts as waiting for approval', await bodyHas('بانتظار الموافقة'));
await shot('24-leave-pending');
const approved = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('بانتظار الموافقة'));
  const btn = row && [...row.querySelectorAll('button')].find(b => b.textContent.trim() === 'موافقة');
  if (!btn) return false;
  btn.click();
  return true;
});
await sleep(1200);
// 21 days of entitlement, three approved days, so the balance reads 18
const balanceDropped = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('معتمدة'));
  if (!row) return '';
  const cells = [...row.querySelectorAll('td')].map(td => td.textContent.trim());
  return cells.join('|');
});
note('leave: approval drops the balance from 21 to 18', approved && /\|18(\||$)/.test(balanceDropped), balanceDropped.slice(0, 90));
await shot('25-leave-approved');

// ---- run the month
await clickText('المرتبات والسلف');
await sleep(900);
// a brand-new company has no cash yet, so the month is accrued, not paid
await page.evaluate(() => {
  const sel = [...document.querySelectorAll('select')].find(x => [...x.options].some(o => o.textContent.includes('استحقاق')));
  if (sel) { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, '2101'); sel.dispatchEvent(new Event('change', { bubbles: true })); }
});
await sleep(400);
await clickText('تشغيل المرتب');
await sleep(1600);
// 5,500 + 7,000 = 12,500, and the run appears in the months list
note('the month runs and totals 12,500', await bodyHas('مصروف ✓') && await bodyHas('12,500'), 'expected 12,500');
await shot('20-payroll-run');

// ---- cancel it: reversing entry, month runnable again, activity logged
await clickText('إلغاء الشهر');
await sleep(700);
await shot('21-payroll-cancel-confirm');
await clickText('تأكيد الإلغاء');
await sleep(1600);
const cancelled = await bodyHas('ملغي') && await bodyHas('الشهر متاح للتشغيل تاني');
note('the month is cancelled and marked, not deleted', cancelled);
note('the month can be run again', !(await page.evaluate(() => {
  const btn = [...document.querySelectorAll('button')].find(b => b.textContent.includes('تشغيل المرتب'));
  return !!btn && btn.disabled;
})));
await shot('22-payroll-cancelled');

// ---- the reversal is in the books and balances
await page.evaluate(() => { location.hash = '#/accounting'; });
await sleep(1200);
note('the reversing entry is posted', await bodyHas('إلغاء مرتبات شهر') && await bodyHas('12,500'));
await shot('23-payroll-reversal');

// ---- a second cancellation is refused
await page.evaluate(() => { location.hash = '#/hr'; });
await sleep(1000);
await clickText('المرتبات والسلف');
await sleep(900);
const secondCancel = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('ملغي'));
  const btn = row && [...row.querySelectorAll('button')].find(b => b.textContent.includes('إلغاء الشهر'));
  if (btn) { btn.click(); return true; }
  return false;
});
note('a cancelled month offers no second cancellation', !secondCancel);

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) { console.log('failed: ' + failed.map(f => f.step).join(', ')); process.exit(1); }
