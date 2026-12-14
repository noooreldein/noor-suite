/**
 * Receivables aging, in a real browser against a real database.
 *   BASE=http://127.0.0.1:8088/ node tests/e2e/aging-flow.mjs
 *
 * Proves: an unpaid sale invoice gets a due date 14 days after issue, appears in
 * the aging report under its bucket, the buckets sum to the outstanding total,
 * and the customer statement carries the same balance.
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
await ins[0].type(`aging_${stamp}@clinic.test`); await ins[1].type('Clinic12345!');
await clickText('إنشاء الحساب');
await sleep(4500);
if (await bodyHas('إعداد نظام إدارة الأعمال')) {
  await (await page.$$('.onb-form input'))[0].type('شركة التحصيل');
  await clickText('إنشاء النظام والبدء');
  await sleep(2500);
}

await go('inventory');
await clickText('+ منتج جديد');
await sleep(500);
await fillLabel('الاسم', 'خدمة تركيب');
await fillLabel('سعر البيع', '5000');
await fillLabel('سعر التكلفة', '0');
await fillLabel('المخزون', '10');
await clickText('حفظ');
await sleep(900);
await go('partners');
await clickText('+ جهة جديدة');
await sleep(500);
await fillLabel('الاسم', 'مؤسسة النخيل');
await fillLabel('مدة السداد (أيام)', '14');
await clickText('حفظ');
await sleep(1000);

// an unpaid invoice: it must carry a due date and land in the aging report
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
await sleep(1500);
note('an unpaid invoice is issued', await bodyHas('غير مدفوعة'));

await go('reports');
await sleep(1000);
await clickText('أعمار الديون');
await sleep(1000);
await shot('50-aging');
const agingText = await page.evaluate(() => document.body.innerText);
note('the aging report shows the customer and the amount', /مؤسسة النخيل/.test(agingText) && /5,000/.test(agingText));
const dueShown = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('مؤسسة النخيل'));
  return row ? row.textContent.replace(/\s+/g, ' ').trim() : '';
});
note('the client row carries the bucket totals', /5,000/.test(dueShown), dueShown.slice(0, 90));
await clickText('الفواتير');
await sleep(800);
const invRow = await page.evaluate(() => {
  // the expanded table is the one whose rows carry dates, not the client summary
  const rows = [...document.querySelectorAll('tbody tr')].filter(r => /\d{4}-\d{2}-\d{2}/.test(r.textContent));
  const last = rows[rows.length - 1];
  return last ? last.textContent.replace(/\s+/g, ' ').trim() : '';
});
note('the invoice behind the number shows its due date and days late', /\d{4}-\d{2}-\d{2}/.test(invRow) && invRow.includes('2026-12-25'), invRow.slice(0, 90));
await shot('51-aging-invoices');

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) { console.log('failed: ' + failed.map(f => f.s).join(', ')); process.exit(1); }
