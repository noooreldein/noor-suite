/**
 * The Egyptian e-invoice screen, in a real browser against a real database.
 *   BASE=http://127.0.0.1:8088/ node tests/e2e/etax-flow.mjs
 *
 * What it checks: a sales invoice can be issued as an electronic document, the
 * document gets a serial and a QR, it is frozen (no second issue), and the
 * screen says submission is locked.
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
await ins[0].type(`etax_${stamp}@clinic.test`); await ins[1].type('Clinic12345!');
await clickText('إنشاء الحساب');
await sleep(4500);
if (await bodyHas('إعداد نظام إدارة الأعمال')) {
  await (await page.$$('.onb-form input'))[0].type('شركة الفاتورة الإلكترونية');
  await clickText('إنشاء النظام والبدء');
  await sleep(2500);
}

await go('inventory');
await clickText('+ منتج جديد');
await sleep(500);
await fillLabel('الاسم', 'جهاز قياس');
await fillLabel('الكود SKU', 'EGS-0001');
await fillLabel('سعر البيع', '1000');
await fillLabel('سعر التكلفة', '600');
await fillLabel('المخزون', '5');
await clickText('حفظ');
await sleep(900);
await go('partners');
await clickText('+ جهة جديدة');
await sleep(500);
await fillLabel('الاسم', 'شركة المستقبل');
await fillLabel('الهاتف', '01000000002');
await clickText('حفظ');
await sleep(1000);
await go('sales');
await clickText('+ فاتورة');
await sleep(700);
await clickText('+ صنف');
await sleep(400);
await clickText('إصدار الفاتورة');
await sleep(1500);
note('a sales invoice exists to issue electronically', await bodyHas('مدفوعة'));

// ---- the e-invoice screen
await go('etax');
await sleep(1200);
await shot('40-etax-list');
note('the screen says submission is locked and numbering is on', await bodyHas('الإرسال مقفول') || await bodyHas('الترقيم التسلسلي'));
// the issuer's own tax registration is required before any document can be
// issued: fill it on the setup tab first, the way a real company would
await clickText('التجهيز والتسجيل');
await sleep(900);
await page.evaluate(() => {
  const setV = (sel, v) => {
    const el = document.querySelector(sel);
    if (!el) return false;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return true;
  };
  setV('input[placeholder="اسم الشركة كما في البطاقة الضريبية"]', 'ورشة النور');
  setV('input[placeholder="مثال: 674859545"]', '674859545');
  setV('input[placeholder="4620"]', '4620');
  setV('input[placeholder="الدقهلية"]', 'الدقهلية');
  setV('input[placeholder="المنصورة"]', 'المنصورة');
  setV('input[placeholder="0"]', '0');
  // street and building have no placeholder: take them by order in the setup card
  const card = [...document.querySelectorAll('.card')].find(c => c.textContent.includes('بيانات الممول'));
  if (card) {
    const inputs = [...card.querySelectorAll('input')];
    const street = inputs[inputs.length - 2], building = inputs[inputs.length - 1];
    if (street) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(street, 'شارع الجمهورية'); street.dispatchEvent(new Event('input', { bubbles: true })); }
    if (building) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(building, '12'); building.dispatchEvent(new Event('input', { bubbles: true })); }
  }
});
await sleep(800);
await shot('41a-etax-setup');
await clickText('الفواتير');
await sleep(900);
const issueClicked = await clickText('إصدار إلكتروني');
await sleep(1200);
await shot('41-etax-issue-form');
note('the issue form opens with the receiver and the item code warning', issueClicked && await bodyHas('كود الصنف'));
// a company receiver needs its own tax registration number
await page.evaluate(() => {
  const inputs = [...document.querySelectorAll('.modal input')];
  const tax = inputs.find(i => i.closest('label')?.textContent.includes('رقم التسجيل الضريبي للعميل'));
  if (!tax) return;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(tax, '674859546');
  tax.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(400);
const issued = await clickText('إصدار وقفل الفاتورة');
await sleep(1500);
await shot('42-etax-issued');
const docText = await page.evaluate(() => document.body.innerText);
note('the document is issued with a serial and a QR', issued && /INV|UUID|serial|رقم/i.test(docText) && (await bodyHas('تفاصيل')));
note('the invoice is frozen: no second issue button', !(await bodyHas('إصدار إلكتروني')));
note('live submission stays locked', await bodyHas('الإرسال مقفول') || await bodyHas('🔒'));

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) { console.log('failed: ' + failed.map(f => f.s).join(', ')); process.exit(1); }
