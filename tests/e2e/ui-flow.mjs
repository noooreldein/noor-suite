#!/usr/bin/env node
/**
 * Noor Suite — end-to-end UI flow against a real running instance.
 *
 * Drives the actual screens in headless Chrome: signup, onboarding, a product,
 * a customer and a supplier, a sales invoice, a POS shift with a cash sale, a
 * purchase order received into stock, a manual journal entry, a CRM lead, an
 * employee and a project task — then reads the accounting reports.
 *
 * Usage:
 *   BASE=http://127.0.0.1:8088 node tests/e2e/ui-flow.mjs
 * Requires puppeteer-core and a Chrome binary:
 *   npm i -D puppeteer-core   (CHROME=/usr/bin/google-chrome by default)
 * Screenshots land in tests/e2e/shots/.
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const SHOTS = path.join(path.dirname(new URL(import.meta.url).pathname), 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const stamp = Date.now().toString(36);
const email = process.env.E2E_EMAIL || `e2e_${stamp}@clinic.test`;
const password = process.env.E2E_PASSWORD || 'Clinic12345!';
const company = 'عيادة النور التجريبية';
const results = [];
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 200)));

const shot = async name => page.screenshot({ path: path.join(SHOTS, `${name}.png`) });
const note = (step, ok, detail = '') => {
  results.push({ step, ok, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${step}${detail ? ' — ' + detail : ''}`);
};

async function clickText(text, tag = 'button') {
  const ok = await page.evaluate((text, tag) => {
    const els = [...document.querySelectorAll(tag)];
    const el = els.find(e => e.textContent.replace(/\s+/g, ' ').trim().includes(text) && e.offsetParent !== null && !e.disabled);
    if (!el) return false;
    el.click();
    return true;
  }, text, tag);
  await sleep(500);
  return ok;
}

/** Fill the input/select that follows the label with this text. */
async function fillLabel(labelText, value) {
  return page.evaluate((labelText, value) => {
    const labels = [...document.querySelectorAll('label')].filter(l => l.textContent.replace(/\s+/g, ' ').trim() === labelText);
    for (const l of labels) {
      const scope = l.parentElement;
      const field = scope && scope.querySelector('input, select, textarea');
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

const bodyHas = async text => page.evaluate(t => document.body.innerText.includes(t), text);

// ---------------------------------------------------------------- signup
await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('.onb-card', { timeout: 20000 });
await clickText('حساب جديد');
const authInputs = await page.$$('.onb-form input');
await authInputs[0].type(email);
await authInputs[1].type(password);
await clickText('إنشاء الحساب');
await sleep(4500);
note('signup creates a cloud account', !(await bodyHas('بيانات الدخول غير صحيحة')) && !(await bodyHas('Failed to fetch')), email);

if (await bodyHas('إعداد نظام إدارة الأعمال')) {
  const nameInput = (await page.$$('.onb-form input'))[0];
  await nameInput.type(company);
  await clickText('إنشاء النظام والبدء');
  await sleep(2500);
}
note('onboarding names the company', await bodyHas('لوحة التحكم'));
await shot('01-dashboard');

// the app occasionally reloads itself (service worker claim); a detached frame
// must not end the run, so navigation retries once the page is back
async function resync() {
  for (let i = 0; i < 5; i++) {
    try {
      await page.goto(BASE, { waitUntil: 'networkidle2' });
      await sleep(1200);
      return;
    } catch { await sleep(800); }
  }
}
const go = async route => {
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      await page.evaluate(r => { location.hash = '#/' + r; }, route);
      await sleep(900);
      return;
    } catch (e) {
      console.log(`  (page went away, resyncing before ${route})`);
      await resync();
    }
  }
};

// ---------------------------------------------------------------- inventory
await go('inventory');
await clickText('+ منتج جديد');
await fillLabel('الاسم', 'باراسيتامول 500 مجم');
await fillLabel('سعر البيع', '25');
await fillLabel('سعر التكلفة', '12');
await fillLabel('المخزون', '40');
await fillLabel('حد إعادة الطلب', '10');
await clickText('حفظ');
await sleep(900);
await clickText('+ منتج جديد');
await fillLabel('الاسم', 'شراب فيتامين د');
await fillLabel('سعر البيع', '60');
await fillLabel('سعر التكلفة', '30');
await fillLabel('المخزون', '20');
await clickText('حفظ');
await sleep(900);
note('inventory: two products added', (await bodyHas('باراسيتامول 500 مجم')) && (await bodyHas('شراب فيتامين د')));
await shot('02-inventory');

// ---------------------------------------------------------------- partners
await go('partners');
await clickText('+ جهة جديدة');
await fillLabel('الاسم', 'صيدلية الشفاء');
await fillLabel('الهاتف', '01000000001');
await clickText('حفظ');
await sleep(900);
await clickText('+ جهة جديدة');
await fillLabel('الاسم', 'شركة النيل للأدوية');
await page.evaluate(() => {
  const sels = [...document.querySelectorAll('select')];
  const s = sels.find(x => [...x.options].some(o => o.textContent.includes('مورد')));
  if (s) {
    const v = [...s.options].find(o => o.textContent.includes('مورد')).value;
    s.value = v; s.dispatchEvent(new Event('change', { bubbles: true }));
  }
});
await sleep(300);
await clickText('حفظ');
await sleep(900);
note('partners: customer and supplier added', (await bodyHas('صيدلية الشفاء')) && (await bodyHas('شركة النيل للأدوية')));
await shot('03-partners');

// ---------------------------------------------------------------- sales invoice
await go('sales');
await clickText('+ فاتورة');
await sleep(600);
await clickText('+ صنف');   // the line editor starts empty
await sleep(400);
await page.evaluate(() => {
  const qty = [...document.querySelectorAll('.row input[type=number]')][0];
  if (qty) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(qty, '2'); qty.dispatchEvent(new Event('input', { bubbles: true })); }
});
await sleep(300);
await clickText('إصدار الفاتورة');
await sleep(900);
const invoiceRow = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('صيدلية الشفاء'));
  return row ? row.textContent.replace(/\s+/g, ' ').trim() : '';
});
note('sales: invoice issued', invoiceRow.length > 0 && /مدفوعة/.test(invoiceRow), invoiceRow.slice(0, 90));
await shot('04-sales');

// ---------------------------------------------------------------- purchase order
await go('purchaseOrders');
await clickText('+ أمر شراء جديد');
await sleep(800);
await clickText('+ صنف');   // the line editor starts empty
await sleep(400);
const poFilled = await page.evaluate(() => {
  const scope = document.querySelector('.modal') || document;
  const qty = [...scope.querySelectorAll('input[type=number]')].filter(i => i.offsetParent !== null)[0];
  if (!qty) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(qty, '10');
  qty.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
});
await shot('05a-po-form');
await clickText('حفظ');
await sleep(900);
await shot('05b-po-list');
const poCreated = await page.evaluate(() => document.body.innerText.includes('PO-') || document.body.innerText.includes('أمر شراء'));
note('purchases: purchase order created', poCreated, poFilled ? '' : 'no qty field found');
const received = await clickText('استلام');
if (received) { await sleep(900); await shot('05c-po-received'); }
note('purchases: order received into stock', received);

// ---- purchase approval by amount: the company sets a limit, and an order
// above it may not go to the supplier until a manager approves it
await go('purchaseOrders');
await sleep(900);
const limitSet = await page.evaluate(() => {
  const card = [...document.querySelectorAll('.card')].find(c => c.textContent.includes('موافقة المشتريات'));
  if (!card) return false;
  const input = card.querySelector('input[type=number]');
  if (!input) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '5');
  input.dispatchEvent(new Event('input', { bubbles: true }));
  const btn = [...card.querySelectorAll('button')].find(b => b.textContent.includes('تطبيق الحد'));
  if (!btn) return false;
  btn.click();
  return true;
});
await sleep(1000);
await shot('05d-approval-limit');
await clickText('+ أمر شراء جديد');
await sleep(800);
await clickText('+ صنف');
await sleep(400);
await page.evaluate(() => {
  const scope = document.querySelector('.modal') || document;
  const qty = [...scope.querySelectorAll('input[type=number]')].filter(i => i.offsetParent !== null)[0];
  if (qty) { Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(qty, '10'); qty.dispatchEvent(new Event('input', { bubbles: true })); }
});
await sleep(300);
await clickText('حفظ');
await sleep(900);
const held = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('بانتظار موافقة'));
  return row ? row.textContent.replace(/\s+/g, ' ').trim() : '';
});
note('purchases: an order above the limit is held for approval', limitSet && held.length > 0, held.slice(0, 90));
await shot('05e-awaiting-approval');
const approved = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('بانتظار موافقة'));
  const btn = row && [...row.querySelectorAll('button')].find(b => b.textContent.trim() === 'موافقة');
  if (!btn) return false;
  btn.click();
  return true;
});
await sleep(900);
const ordered = await page.evaluate(() => [...document.querySelectorAll('tbody tr')].filter(r => r.textContent.includes('تم الطلب')).length);
note('purchases: a manager approves it and it becomes ordered', approved && ordered > 0, `${ordered} ordered`);
await shot('05f-approved');
await go('inventory');
const stockRow = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('باراسيتامول'));
  return row ? row.textContent.replace(/\s+/g, ' ').trim() : '';
});
// 40 on hand + 10 received = 50; the sale of 2 leaves 48
note('inventory: stock reflects the receipt and the sale', /48 قطعة/.test(stockRow), stockRow.slice(0, 120));

// ---- units of measure: bought by the carton (12), sold by the piece
await go('inventory');
await sleep(600);
await clickText('+ منتج جديد');
await fillLabel('الاسم', 'باراسيتامول أقراص');
await fillLabel('سعر البيع', '2');
await fillLabel('سعر التكلفة', '1');
await fillLabel('المخزون', '0');
await fillLabel('باركود الوحدة الأساسية', '100100');
await fillLabel('اسم الوحدة الكبيرة', 'كرتونة');
await fillLabel('عدد الوحدات الأساسية في الوحدة الكبيرة', '12');
await fillLabel('سعر الوحدة الكبيرة', '20');
await fillLabel('باركود الوحدة الكبيرة', '900900');
await clickText('حفظ');
await sleep(900);
note('units: a product with a carton of 12 is saved', await bodyHas('باراسيتامول أقراص'));
await shot('02b-units-product');

// buy 5 cartons: stock must land as 60 pieces
await go('purchaseOrders');
await sleep(600);
await clickText('+ أمر شراء جديد');
await sleep(800);
await clickText('+ صنف');
await sleep(400);
const bought = await page.evaluate(() => {
  const modal = document.querySelector('.modal');
  if (!modal) return false;
  const row = modal.querySelector('tbody tr');
  const sel = row.querySelector('select');
  const opt = [...sel.options].find(o => o.textContent.includes('باراسيتامول أقراص'));
  if (!opt) return false;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, opt.value);
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
});
await sleep(500);
const unitPicked = await page.evaluate(() => {
  const modal = document.querySelector('.modal');
  const row = modal.querySelector('tbody tr');
  const sel = [...row.querySelectorAll('select')].find(x => [...x.options].some(o => o.textContent.includes('كرتونة')));
  if (!sel) return false;
  Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'pack');
  sel.dispatchEvent(new Event('change', { bubbles: true }));
  return true;
});
await sleep(500);
await page.evaluate(() => {
  const modal = document.querySelector('.modal');
  const row = modal.querySelector('tbody tr');
  const qty = row.querySelectorAll('input[type=number]')[0];
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(qty, '5');
  qty.dispatchEvent(new Event('input', { bubbles: true }));
});
await sleep(400);
await shot('02c-units-po');
await clickText('حفظ');
await sleep(900);
// the approval limit set earlier in this run is small, so this order is held
const approvedUnits = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('بانتظار موافقة'));
  const btn = row && [...row.querySelectorAll('button')].find(b => b.textContent.trim() === 'موافقة');
  if (!btn) return false;
  btn.click();
  return true;
});
await sleep(1000);
const receivedCartons = await clickText('استلام');
await sleep(1000);
await go('inventory');
await sleep(800);
const afterBuy = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('باراسيتامول أقراص'));
  return row ? row.textContent.replace(/\s+/g, ' ').trim() : '';
});
note('units: 5 cartons at 12 land as 60 pieces in stock', bought && unitPicked && receivedCartons && /60/.test(afterBuy), afterBuy.slice(0, 90));
await shot('02d-units-stock-60');

// ---------------------------------------------------------------- POS
await go('pos');
await clickText('فتح وردية');
await sleep(600);
await fillLabel('النقدية في بداية الوردية (الدرج)', '500');
await clickText('فتح الوردية');
await sleep(900);
const added = await page.evaluate(() => {
  const card = [...document.querySelectorAll('button.card')].find(b => !b.disabled && b.textContent.includes('باراسيتامول'));
  if (!card) return false;
  card.click();
  return true;
});
await sleep(500);
await clickText('إتمام البيع');
await sleep(600);
await clickText('تأكيد + طباعة');
await sleep(900);
note('pos: shift opened and a cash sale completed', added && (await bodyHas('وردية مفتوحة')));
await shot('06-pos');

// ---- units at the counter: scan the carton barcode (12 pieces), then 3 pieces
const scanned = await page.evaluate(() => {
  const inp = [...document.querySelectorAll('input')].find(i => i.placeholder && i.placeholder.includes('باركود'));
  if (!inp) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, '900900');
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  inp.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  inp.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }));
  return true;
});
await sleep(900);
const cartHasCarton = await page.evaluate(() => document.body.innerText.includes('كرتونة'));
await shot('06b-units-carton-scan');
await clickText('إتمام البيع');
await sleep(700);
await clickText('تأكيد + طباعة');
await sleep(1000);
await go('inventory');
await sleep(800);
const afterCarton = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('باراسيتامول أقراص'));
  return row ? row.textContent.replace(/\s+/g, ' ').trim() : '';
});
note('units: scanning the carton barcode sells 12 pieces (60 -> 48)', scanned && cartHasCarton && /48/.test(afterCarton), afterCarton.slice(0, 90));
await go('pos');
await sleep(800);
const threePieces = await page.evaluate(() => {
  const card = [...document.querySelectorAll('button.card')].find(b => !b.disabled && b.textContent.includes('باراسيتامول أقراص'));
  if (!card) return false;
  card.click(); card.click(); card.click();
  return true;
});
await sleep(700);
await clickText('إتمام البيع');
await sleep(700);
await clickText('تأكيد + طباعة');
await sleep(1000);
await go('inventory');
await sleep(800);
const afterPieces = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => r.textContent.includes('باراسيتامول أقراص'));
  return row ? row.textContent.replace(/\s+/g, ' ').trim() : '';
});
note('units: three single pieces sell (48 -> 45)', threePieces && /45/.test(afterPieces), afterPieces.slice(0, 90));
await shot('06c-units-45');

// ---------------------------------------------------------------- accounting
await go('accounting');
await sleep(1000);
await shot('07a-accounting-journal');
const journalRows = await page.evaluate(() => document.querySelectorAll('tbody tr').length);
note('accounting: postings from the invoice and the sale are listed', journalRows >= 2, `${journalRows} rows`);

// ---- cash must never go below zero: an expense bigger than the cash in the
// box is refused, and the message says what is actually available
await clickText('+ مصروف سريع');
await sleep(600);
await fillLabel('المبلغ', '999999');
await clickText('تسجيل');
await sleep(900);
note('guard: an expense bigger than the cash balance is refused', await bodyHas('لا يكفي'), 'error toast with the available balance');
await shot('07b0-cash-guard');
await clickText('إلغاء');
await sleep(400);

// fund the cash box the way a real business does — capital paid in
await clickText('+ قيد يومية');
await sleep(700);
const capitalPosted = await page.evaluate(() => {
  const modal = document.querySelector('.modal');
  if (!modal) return false;
  const setSel = (el, v) => {
    Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const setNum = (el, v) => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(el, v);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  };
  const sels = [...modal.querySelectorAll('select')];
  const rows = [...modal.querySelectorAll('tbody tr')];
  if (sels.length < 2 || rows.length < 2) return false;
  setSel(sels[0], '1101'); setNum(rows[0].querySelectorAll('input')[0], '5000');   // debit cash
  setSel(sels[1], '3101'); setNum(rows[1].querySelectorAll('input')[1], '5000');   // credit capital
  return true;
});
await sleep(400);
await shot('07b1-capital-journal');
await clickText('حفظ القيد');
await sleep(900);
note('accounting: capital journal posted (cash 5000 / capital 5000)', capitalPosted && await bodyHas('تم تسجيل القيد'), '');

// a real expense: debit an expense account, credit cash — the everyday entry
await clickText('+ مصروف سريع');
await sleep(600);
await fillLabel('المبلغ', '500');
await page.evaluate(() => {
  const note = document.querySelector('input[placeholder="وصف المصروف"]');
  if (!note) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(note, 'سداد إيجار شهر ديسمبر');
  note.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
});
await sleep(300);
await shot('07b-quick-expense');
await clickText('تسجيل');
await sleep(1000);
const expenseRow = await page.evaluate(() => {
  const row = [...document.querySelectorAll('tbody tr')].find(r => /مصروف/.test(r.textContent) && /500/.test(r.textContent));
  return row ? row.textContent.replace(/\s+/g, ' ').trim() : '';
});
note('accounting: quick expense posted to a real account', expenseRow.length > 0, expenseRow.slice(0, 90));
await shot('07c-expense-posted');

const reports = {};
for (const tab of ['ميزان المراجعة', 'قائمة الدخل', 'الميزانية العمومية']) {
  await clickText(tab);
  await sleep(900);
  reports[tab] = await page.evaluate(() => document.body.innerText.slice(0, 4000));
  await shot('08-' + tab.replace(/\s/g, '-'));
}
const tb = reports['ميزان المراجعة'] || '';
const tbRows = await page.evaluate(() => document.querySelectorAll('tbody tr').length);
const tbText = await page.evaluate(() => document.body.innerText);
const booksReadable = tbRows >= 3 && /المبيعات|4101/.test(tbText);
note('accounting: trial balance shows the posted accounts', booksReadable, `${tbRows} rows, sales line ${/المبيعات/.test(tbText) ? 'present' : 'missing'}`);

// ---------------------------------------------------------------- CRM / HR / projects
await go('crm');
await clickText('+ فرصة جديدة');
await sleep(500);
await fillLabel('الاسم', 'صيدلية النور');
await fillLabel('القيمة (ج.م)', '15000');
await clickText('حفظ');
await sleep(900);
note('crm: lead added', await bodyHas('صيدلية النور'));
await shot('09-crm');

await go('hr');
await clickText('+ موظف جديد');
await sleep(500);
await fillLabel('الاسم', 'محمود عبد الله');
await fillLabel('الوظيفة', 'صيدلي');
await fillLabel('الراتب الأساسي', '9000');
await clickText('حفظ');
await sleep(900);
// three employees, three different structures
await clickText('+ موظف جديد');
await sleep(500);
await fillLabel('الاسم', 'هدى سالم');
await fillLabel('الوظيفة', 'محاسب');
await fillLabel('الراتب الأساسي', '6000');
await fillLabel('البدلات', '500');
await fillLabel('خصم ثابت', '250');
await clickText('حفظ');
await sleep(900);
await clickText('+ موظف جديد');
await sleep(500);
await fillLabel('الاسم', 'كريم فؤاد');
await fillLabel('الوظيفة', 'مساعد');
await fillLabel('الراتب الأساسي', '4000');
await fillLabel('البدلات', '300');
await fillLabel('خصم ثابت', '100');
await clickText('حفظ');
await sleep(900);
note('hr: three employees with different structures', await bodyHas('محمود عبد الله') && await bodyHas('هدى سالم') && await bodyHas('كريم فؤاد'));
await shot('10-hr');

// ---- payroll: one open advance, one monthly run, one payslip
await clickText('المرتبات والسلف');
await sleep(900);
await clickText('+ سلفة');
await sleep(700);
const advFilled = await page.evaluate(() => {
  const modal = document.querySelector('.modal');
  if (!modal) return false;
  const inp = modal.querySelector('input[type=number]');
  if (!inp) return false;
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inp, '1000');
  inp.dispatchEvent(new Event('input', { bubbles: true }));
  return true;
});
await sleep(400);
await page.evaluate(() => {
  const modal = document.querySelector('.modal');
  const btn = modal && [...modal.querySelectorAll('button')].find(b => b.textContent.trim() === 'حفظ');
  if (btn) btn.click();
});
await sleep(1100);
const advSaved = await bodyHas('1,000');
await shot('10b-payroll-advance');
await page.evaluate(() => {
  const sel = [...document.querySelectorAll('select')].find(x => [...x.options].some(o => o.textContent.includes('استحقاق')));
  if (sel) { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, '2101'); sel.dispatchEvent(new Event('change', { bubbles: true })); }
});
await sleep(400);
await clickText('تشغيل المرتب');
await sleep(1800);
// 9000 - 1000 advance + (6000+500-250) + (4000+300-100) = 18,450
note('payroll: an advance is recorded and recovered from the month', advFilled && advSaved, 'advance 1,000');
note('payroll: the month runs and the net total matches the hand calculation', await bodyHas('18,450'), 'expected 18,450');
await shot('10c-payroll-run');
await go('accounting');
await sleep(900);
note('payroll: the run posts one entry to salaries', await bodyHas('مرتبات شهر') && await bodyHas('18,450'), '');
await shot('10d-payroll-journal');
await go('hr');
await sleep(900);
await clickText('المرتبات والسلف');
await sleep(900);
await go('projects');
await clickText('+ مهمة جديدة');
await sleep(500);
await fillLabel('العنوان', 'جرد المخزن الشهري');
await clickText('حفظ');
await sleep(900);
note('projects: task added', await bodyHas('جرد المخزن الشهري'));
await shot('11-projects');

// ---------------------------------------------------------------- reports, BI, calendar, settings, team
for (const r of ['reports', 'bi', 'calendar', 'settings', 'team', 'dashboard']) {
  await go(r);
  await sleep(800);
  await shot('12-' + r);
}
note('all screens render without a crash', errors.length === 0, errors.slice(0, 2).join(' | '));


// ---- the payslip, checked last so nothing after it depends on the page
await go('hr');
await sleep(800);
await clickText('المرتبات والسلف');
await sleep(900);
try {
  const slipOpened = await page.evaluate(() => {
    window.__printed = [];
    window.open = () => ({ document: { write: (h) => window.__printed.push(h), close: () => {} } });
    const row = [...document.querySelectorAll('tbody tr')][0];
    const btn = row && [...row.querySelectorAll('button')].find(b => b.textContent.includes('قسيمة'));
    if (!btn) return false;
    btn.click();
    return true;
  });
  await sleep(700);
  const slip = await page.evaluate(() => (window.__printed?.[0] ?? '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' '));
  note('payroll: a payslip prints with the name and the month', slipOpened && /محمود/.test(slip) && /2026-12/.test(slip), slip.slice(0, 100));
} catch (e) {
  note('payroll: a payslip prints with the name and the month', false, String(e).slice(0, 80));
}
await browser.close();

const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) {
  console.log('failed:', failed.map(f => f.step).join(', '));
  process.exitCode = 1;
}
