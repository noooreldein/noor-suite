#!/usr/bin/env node
/**
 * E-invoice flow, in a real browser against the real app:
 * guest mode -> readiness tab (issuer registration) -> issue a sales invoice
 * as an ETA document -> frozen status, QR, detail trail.
 * Screenshots land in tests/e2e/shots/.
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const SHOTS = path.join(path.dirname(new URL(import.meta.url).pathname), 'shots');
fs.mkdirSync(SHOTS, { recursive: true });
const sleep = ms => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });
const errors = [];
page.on('pageerror', e => errors.push(String(e).slice(0, 300)));

const shot = async name => { await sleep(350); await page.screenshot({ path: path.join(SHOTS, `${name}.png`) }); console.log('shot', name); };
const note = (s, ok, d = '') => console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`);

async function clickText(text, tag = 'button') {
  const ok = await page.evaluate((text, tag) => {
    const el = [...document.querySelectorAll(tag)].find(b => (b.textContent || '').trim().includes(text));
    if (!el) return false;
    el.click();
    return true;
  }, text, tag);
  if (!ok) throw new Error(`no ${tag} with text «${text}»`);
  await sleep(500);
}

async function typeInto(labelText, value) {
  const ok = await page.evaluate((labelText, v) => {
    const set = (el) => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
      setter.call(el, v);
      el.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const label = [...document.querySelectorAll('label')].find(l => (l.innerText || '').trim().includes(labelText));
    const byLabel = label?.querySelector('input');
    if (byLabel) { set(byLabel); return true; }
    const byPlaceholder = [...document.querySelectorAll('input')].find(i => (i.placeholder || '').includes(labelText));
    if (byPlaceholder) { set(byPlaceholder); return true; }
    return false;
  }, labelText, value);
  if (!ok) throw new Error(`no field «${labelText}»`);
  await sleep(120);
}

await page.goto(BASE, { waitUntil: 'networkidle2' });
await sleep(1200);

// guest mode -> onboarding -> demo seed (brings sample invoices with it)
await clickText('وضع الزائر');
await sleep(800);
const seeded = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find(x => (x.textContent || '').includes('بيانات تجريبية') || (x.textContent || '').includes('جرّب'));
  if (b) { b.click(); return true; }
  return false;
});
if (!seeded) {
  await typeInto('مؤسسة', 'شركة النور للتجارة');
  await clickText('ابدأ');
}
await sleep(1500);

// e-invoice page
await page.goto(BASE + '#/etax', { waitUntil: 'networkidle2' });
await sleep(1200);
await shot('etax-1-before');

// readiness: issuer registration
await clickText('التجهيز والتسجيل');
await sleep(500);
await typeInto('اسم الممول', 'شركة النور للتجارة');
await typeInto('رقم التسجيل الضريبي', '674859545');
await typeInto('المحافظة', 'الدقهلية');
await typeInto('المدينة', 'المنصورة');
await typeInto('الشارع', 'شارع الجيش');
await typeInto('كود الفرع', '0');
await typeInto('رقم المبنى', '17');
await sleep(300);
// tick the first two registration steps
await page.evaluate(() => {
  const boxes = [...document.querySelectorAll('input[type=checkbox]')].filter(b => !b.disabled);
  boxes.slice(0, 2).forEach(b => b.click());
});
await sleep(300);
await shot('etax-2-setup');

// issue the first sales invoice as an ETA document
await clickText('الفواتير');
await sleep(600);
await clickText('إصدار إلكتروني');
await sleep(600);
await typeInto('رقم التسجيل الضريبي للعميل', '10201020102');
await shot('etax-3-issue-form');
await clickText('إصدار وقفل الفاتورة');
await sleep(1500);
await shot('etax-4-issued');

const state = await page.evaluate(() => {
  const raw = localStorage.getItem('noor-suite-db-v1');
  const db = raw ? JSON.parse(raw) : null;
  const rec = db?.invoices?.find(i => i.etax)?.etax ?? null;
  return { rec, settings: db?.settings?.etax ?? null };
});
note('an e-invoice exists', !!state.rec, state.rec ? state.rec.serial : '');
note('status is issued (frozen)', state.rec?.status === 'issued');
note('content hash present', /^[0-9a-f]{64}$/.test(state.rec?.contentHash ?? ''));
fs.writeFileSync('/tmp/etax-state.json', JSON.stringify(state, null, 2));

await clickText('تفاصيل');
await sleep(700);
await shot('etax-5-detail');
const detailText = await page.evaluate(() => document.body.innerText);
note('detail shows the event trail', detailText.includes('سجل الحالة'));
note('detail renders a QR', await page.evaluate(() => !!document.querySelector('svg rect')));

const errText = errors.length ? errors.join(' | ') : '';
note('no page errors', errors.length === 0, errText);
await browser.close();
console.log('done');
