import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';
const PROF = '/tmp/prof-proof';
execSync('rm -rf /tmp/prof-proof /tmp/swap2 && mkdir -p /tmp/swap2 && cp -r /tmp/old/dist/. /tmp/swap2/');
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', userDataDir: PROF, args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
const read = async (tag) => {
  const c = await b.newPage();
  const errs = []; c.on('pageerror', e => errs.push(String(e.message).slice(0,90)));
  await c.setViewport({ width: 1440, height: 1200 });
  await c.goto('http://127.0.0.1:8096/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await new Promise(r => setTimeout(r, 5000));
  const d = await c.evaluate(() => {
    const t = document.body.innerText.replace(/\s+/g,' ');
    const num = (label) => { const m = t.match(new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g,'\\$&') + '[^0-9\\-]{0,40}([\\d,]+\\.\\d\\d)')); return m ? m[1] : null; };
    const db = JSON.parse(localStorage.getItem('noor-suite-db-v1') || '{}');
    return {
      sales: num('مبيعات الشهر'), cogs: num('تكلفة المبيعات'), profit: num('صافي الربح'), outstanding: num('مستحق على العملاء'),
      invoices: (db.invoices||[]).length, seedVersion: db.meta?.seedVersion ?? null, seededAt: db.meta?.seededAt ?? null,
      toast: ([...document.querySelectorAll('[class*=toast],[role=status]')].map(e=>e.innerText).join(' ')).slice(0,160),
      resetVisible: [...document.querySelectorAll('button')].some(e => /إعادة تعيين/.test(e.textContent||'')),
    };
  });
  d.tag = tag; d.errors = errs.slice(0,2);
  await c.close();
  return d;
};
console.log(JSON.stringify(await read('1. Saturday workspace (50ba2dc), new build NOT yet loaded')));
// swap to the new build, same profile: this is what a returning visitor gets
execSync('rm -rf /tmp/swap2/* && cp -r /tmp/noor-suite/dist/. /tmp/swap2/');
const afterReseed = await read('2. same browser, new build loads against the old workspace');
console.log(JSON.stringify(afterReseed));
// direction 2: the visitor types a product, then reloads
const c = await b.newPage();
await c.setViewport({ width: 1440, height: 1200 });
await c.goto('http://127.0.0.1:8096/#/inventory', { waitUntil: 'domcontentloaded' });
await new Promise(r => setTimeout(r, 3000));
const clicked = await c.evaluate(() => { const b = [...document.querySelectorAll('button')].find(e => /منتج جديد/.test(e.textContent||'')); if (b) { b.click(); return true; } return false; });
await new Promise(r => setTimeout(r, 1200));
const filled = await c.evaluate(() => {
  const ins = [...document.querySelectorAll('input')];
  const set = (el, v) => { const d = Object.getOwnPropertyDescriptor(el.constructor.prototype, 'value'); d.set.call(el, v); el.dispatchEvent(new Event('input', { bubbles: true })); };
  const byLabel = (re) => ins.find(i => re.test((i.closest('label,div')?.innerText||'') + ' ' + (i.placeholder||'') + ' ' + (i.name||'')));
  const name = byLabel(/الاسم|اسم المنتج/); const sku = byLabel(/الكود|SKU/i); const price = byLabel(/السعر/); const stock = byLabel(/المخزون|الكمية/);
  if (name) set(name, 'صنف كتبته أنا'); if (sku) set(sku, 'MINE-1'); if (price) set(price, '125'); if (stock) set(stock, '7');
  return { name: !!name, sku: !!sku, price: !!price, stock: !!stock };
});
await new Promise(r => setTimeout(r, 500));
const saved = await c.evaluate(() => { const b = [...document.querySelectorAll('button')].find(e => /^(حفظ|إضافة|تأكيد)/.test((e.textContent||'').trim())); if (b) { b.click(); return (b.textContent||'').trim(); } return null; });
await new Promise(r => setTimeout(r, 1500));
const beforeReload = await c.evaluate(() => {
  const db = JSON.parse(localStorage.getItem('noor-suite-db-v1') || '{}');
  return { seededAt: db.meta?.seededAt ?? null, seedVersion: db.meta?.seedVersion ?? null, mine: (db.products||[]).filter(p => p.sku === 'MINE-1').length };
});
await c.reload({ waitUntil: 'domcontentloaded' });
await new Promise(r => setTimeout(r, 5000));
const afterReload = await c.evaluate(() => {
  const db = JSON.parse(localStorage.getItem('noor-suite-db-v1') || '{}');
  return { seededAt: db.meta?.seededAt ?? null, seedVersion: db.meta?.seedVersion ?? null, mine: (db.products||[]).filter(p => p.sku === 'MINE-1').length, invoices: (db.invoices||[]).length };
});
console.log(JSON.stringify({ '3. typed a product': { clicked, filled, saved, beforeReload }, '4. after reload': afterReload }));
await b.close();
