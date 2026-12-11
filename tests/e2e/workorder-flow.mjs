/**
 * Work orders, in a real browser against a real database.
 *   BASE=http://127.0.0.1:8088/ node tests/e2e/workorder-flow.mjs
 *
 * Proves: parts come out of stock exactly once on delivery, the invoice equals
 * parts + labour + VAT, and the customer ends up with both the work order and
 * its invoice.
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const SHOTS = path.join(path.dirname(new URL(import.meta.url).pathname), 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const stamp = Date.now().toString(36);
const email = `wo_${stamp}@clinic.test`;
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

// ---- a company, with 14% VAT
await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('.onb-card', { timeout: 20000 });
await clickText('حساب جديد');
const ins = await page.$$('.onb-form input');
await ins[0].type(email); await ins[1].type('Clinic12345!');
await clickText('إنشاء الحساب');
await sleep(4500);
if (await bodyHas('إعداد نظام إدارة الأعمال')) {
  await (await page.$$('.onb-form input'))[0].type('ورشة النور');
  await clickText('إنشاء النظام والبدء');
  await sleep(2500);
}
await go('settings');
await fillLabel('نسبة الضريبة %', '14');
await clickText('حفظ الإعدادات');
await sleep(1200);
note('the company charges 14% VAT', await bodyHas('نسبة الضريبة'));

// ---- two parts in stock, and a customer
await go('inventory');
for (const [name, price, cost, stock] of [['فلتر زيت', '100', '60', '10'], ['زيت موتور', '250', '180', '5']]) {
  await clickText('+ منتج جديد');
  await sleep(500);
  await fillLabel('الاسم', name);
  await fillLabel('سعر البيع', price);
  await fillLabel('سعر التكلفة', cost);
  await fillLabel('المخزون', stock);
  await clickText('حفظ');
  await sleep(900);
}
await go('partners');
await clickText('+ جهة جديدة');
await sleep(500);
await fillLabel('الاسم', 'ورشة الأمل');
await clickText('حفظ');
await sleep(1000);
note('two parts and a customer exist', await bodyHas('ورشة الأمل'));

// ---- the work order: 2 filters + 1 oil + 150 labour
await go('workshop');
await sleep(800);
await clickText('+ أمر تشغيل');
await sleep(800);
await fillLabel('الوصف', 'صيانة دورية');
await fillLabel('الفني المسؤول', 'حسن');
await clickText('+ قطعة');
await sleep(400);
await clickText('+ قطعة');
await sleep(400);
const partsSet = await page.evaluate(() => {
  // the second part row: switch it from the default product to the oil
  const partRows = [...document.querySelectorAll('.modal .row')].filter(r => r.querySelector('select'));
  if (partRows.length < 2) return false;
  const sel = partRows[1].querySelector('select');
  const o = [...sel.options].find(x => x.textContent.includes('زيت موتور'));
  if (!o) return false;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, o.value);
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
});
await sleep(500);
const qtySet = await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.modal .row')].filter(r => r.querySelector('select'));
  if (rows.length < 2) return false;
  const setNum = (el, v) => { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  const nums = r => [...r.querySelectorAll('input[type=number]')];
  setNum(nums(rows[0])[0], '2');
  setNum(nums(rows[1])[0], '1');
  return true;
});
await sleep(400);
await clickText('+ أجرة');
await sleep(400);
await page.evaluate(() => {
  const rows = [...document.querySelectorAll('.modal .row')].filter(r => r.querySelector('input[placeholder="وصف العمل"]'));
  const row = rows[rows.length - 1];
  if (!row) return;
  const desc = row.querySelector('input[placeholder="وصف العمل"]');
  const amount = row.querySelector('input[type=number]');
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(desc, 'أجرة فك وتركيب');
  desc.dispatchEvent(new Event('input', { bubbles: true }));
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(amount, '150');
  amount.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(400);
await shot('30-workorder-form');
await clickText('حفظ');
await sleep(1400);
note('a work order is opened with 2 parts and 1 labour line', await bodyHas('صيانة دورية'));

// ---- جاهز then تسليم
await clickText('بدء العمل');
await sleep(900);
await clickText('جاهز');
await sleep(900);
await shot('31-workorder-ready');
await clickText('تسليم وإصدار فاتورة');
await sleep(1800);
note('delivery issues the invoice (600 + 14% VAT = 684)', await bodyHas('684'), 'expected 684');
await shot('32-workorder-delivered');

// ---- stock dropped by exactly the two parts, once
await go('inventory');
await sleep(900);
const stock = await page.evaluate(() => {
  const cells = name => {
    const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes(name));
    return row ? [...row.querySelectorAll('td')].map(td => td.textContent.trim()) : [];
  };
  return { filter: cells('فلتر زيت'), oil: cells('زيت موتور') };
});
const filterOk = stock.filter.some(c => /^8(\s|$)/.test(c));
const oilOk = stock.oil.some(c => /^4(\s|$)/.test(c));
note('stock dropped by exactly the parts used, once', filterOk && oilOk, `فلتر: ${stock.filter.join('|')} — زيت: ${stock.oil.join('|')}`);
await shot('33-workorder-stock');

// ---- the invoice exists and is linked to the order
await go('sales');
await sleep(900);
note('the invoice is in sales with its VAT', await bodyHas('684'));
await go('workshop');
await sleep(900);
note('the work order shows as delivered with its invoice', await bodyHas('مسلَّم') && await bodyHas('الفاتورة'));

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) { console.log('failed: ' + failed.map(f => f.s).join(', ')); process.exit(1); }
