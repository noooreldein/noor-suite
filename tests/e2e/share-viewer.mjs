/**
 * The public viewer for a share link, in a browser, as an outsider sees it.
 *   BASE=http://127.0.0.1:8088/ SUPABASE_ANON_KEY=... node tests/e2e/share-viewer.mjs
 *
 * Proves: a link shows the frozen document, the viewer must give a name before
 * reading it, the approval is recorded, and after revoking the same link the
 * page refuses.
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
await page.setViewport({ width: 1200, height: 1000 });
const note = (s, ok, d = '') => { results.push({ s, ok }); console.log(`${ok ? 'PASS' : 'FAIL'}  ${s}${d ? ' — ' + d : ''}`); };
const bodyHas = (p, t) => p.evaluate(x => document.body.innerText.includes(x), t);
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
const go = async r => { await page.evaluate(x => { location.hash = '#/' + x; }, r); await sleep(1100); };

await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('.onb-card', { timeout: 20000 });
await clickText('حساب جديد');
const ins = await page.$$('.onb-form input');
await ins[0].type(`share_${stamp}@clinic.test`); await ins[1].type('Clinic12345!');
await clickText('إنشاء الحساب');
await sleep(4500);
if (await bodyHas(page, 'إعداد نظام إدارة الأعمال')) {
  await (await page.$$('.onb-form input'))[0].type('شركة المشاركة');
  await clickText('إنشاء النظام والبدء'); await sleep(2500);
}
await go('inventory'); await clickText('+ منتج جديد'); await sleep(500);
await fillLabel('الاسم', 'خدمة استشارة'); await fillLabel('سعر البيع', '2500'); await fillLabel('سعر التكلفة', '0'); await fillLabel('المخزون', '3');
await clickText('حفظ'); await sleep(900);
await go('partners'); await clickText('+ جهة جديدة'); await sleep(500);
await fillLabel('الاسم', 'مؤسسة الدلتا'); await clickText('حفظ'); await sleep(1000);
await go('sales'); await clickText('+ فاتورة'); await sleep(700); await clickText('+ صنف'); await sleep(400);
await page.evaluate(() => {
  const sel = [...document.querySelectorAll('.modal select')].find(s => [...s.options].some(o => o.textContent.includes('غير مدفوعة')));
  if (sel) { Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(sel, 'unpaid'); sel.dispatchEvent(new Event('change', { bubbles: true })); }
});
await sleep(300); await clickText('إصدار الفاتورة'); await sleep(1500);

const made = await page.evaluate(async (anon) => {
  const key = Object.keys(localStorage).find(k => k.includes('auth-token'));
  const sess = JSON.parse(localStorage.getItem(key) || '{}');
  const token = sess?.access_token || sess?.currentSession?.access_token;
  const h = { 'content-type': 'application/json', apikey: anon, authorization: 'Bearer ' + token };
  const inv = await (await fetch('/rest/v1/ns_invoices?select=id,data', { headers: h })).json();
  const id = inv[0]?.id;
  const r = await fetch('/rest/v1/rpc/ns_share_create', { method: 'POST', headers: h, body: JSON.stringify({ p_doc_type: 'invoice', p_doc_id: id, p_days: 7 }) });
  return { id, status: r.status, body: await r.text() };
}, ANON);
const created = JSON.parse(made.body);
note('a share link is created for the invoice', made.status === 200 && !!created.token, made.body.slice(0, 100));

// an outsider: a fresh browser with no session at all
const out = await browser.createBrowserContext();
const vp = await out.newPage();
await vp.setViewport({ width: 1000, height: 1000 });
const url = `${BASE}share.html?t=${created.token}`;
await vp.goto(url, { waitUntil: 'networkidle2' });
await sleep(1200);
const promptText = await vp.evaluate(() => document.body.innerText);
note('the outsider is asked for a name before seeing the document',
  promptText.includes('اسمك') && !promptText.includes('مؤسسة الدلتا'), promptText.replace(/\s+/g, ' ').slice(0, 80));
await vp.screenshot({ path: path.join(SHOTS, '70-share-name-prompt.png') });

await vp.type('#viewer-name', 'سمير عبد الله');
await vp.click('#view-doc');
await sleep(1800);
const shown = await vp.evaluate(() => document.body.innerText);
await vp.screenshot({ path: path.join(SHOTS, '71-share-document.png') });
note('after giving the name the frozen document is shown',
  shown.includes('مؤسسة الدلتا') && shown.includes('2,500'), shown.replace(/\s+/g, ' ').slice(0, 90));
note('the page says who approved this revision', shown.includes('سمير عبد الله'));

// revoke, then the same link must refuse
const rev = await page.evaluate(async (anon, linkId) => {
  const key = Object.keys(localStorage).find(k => k.includes('auth-token'));
  const sess = JSON.parse(localStorage.getItem(key) || '{}');
  const token = sess?.access_token || sess?.currentSession?.access_token;
  const r = await fetch('/rest/v1/rpc/ns_share_revoke', { method: 'POST', headers: { 'content-type': 'application/json', apikey: anon, authorization: 'Bearer ' + token }, body: JSON.stringify({ p_link_id: linkId }) });
  return { status: r.status, body: await r.text() };
}, ANON, created.linkId ?? created.id ?? null);
note('the link is revoked', rev.status === 200, rev.body.slice(0, 80));

await vp.reload({ waitUntil: 'networkidle2' });
await sleep(1200);
const after = await vp.evaluate(() => document.body.innerText);
await vp.screenshot({ path: path.join(SHOTS, '72-share-refused.png') });
note('the revoked link refuses in the same browser', after.includes('تم إلغاؤه') || after.includes('غير صالح'), after.replace(/\s+/g, ' ').slice(0, 80));

await browser.close();
const failed = results.filter(r => !r.ok);
console.log(`\nRESULT: ${results.length - failed.length}/${results.length} steps passed`);
if (failed.length) { console.log('failed: ' + failed.map(f => f.s).join(', ')); process.exit(1); }
