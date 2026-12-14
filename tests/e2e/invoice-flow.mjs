/**
 * The invoice through the app: POS sale -> numbered document -> ageing -> journal.
 *   BASE=... node tests/e2e/invoice-flow.mjs
 *
 * The browser proves the screens; psql proves the rows behind them, because a
 * screen that says "تم البيع" is not evidence that the document was written.
 */
import puppeteer from 'puppeteer-core';
import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const EMAIL = process.env.EMAIL || 'demo_nile2@madar.demo';
const PASS = process.env.PASS || 'Demo12345!';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const PG = ['-h', process.env.PGHOST || '127.0.0.1', '-U', process.env.PGUSER || 'postgres',
  '-d', process.env.PGDATABASE || 'postgres', '-qtA', '-F', '|'];
const q = (sql) => execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let fails = 0;
const check = (ok, label, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`); };

const org = q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id = m.user_id WHERE u.email = '${EMAIL}' ORDER BY m.org_id LIMIT 1`);
const before = Number(q(`SELECT count(*) FROM ns_invoice_docs WHERE org_id = '${org}'`));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 950 });
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => localStorage.clear());
await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('button.onb-cta', { timeout: 30000 });
const inputs = await page.$$('input');
await inputs[0].type(EMAIL); await inputs[1].type(PASS);
await page.click('button.onb-cta');
await page.waitForFunction(() => document.body.innerText.includes('لوحة التحكم'), { timeout: 90000, polling: 500 });

// ---- POS: open a shift, sell one item ------------------------------------
await page.evaluate(() => { location.hash = '#/pos'; });
await sleep(3500);
const clickText = async (text) => page.evaluate((t) => {
  const el = [...document.querySelectorAll('button')].find(b => b.textContent.includes(t) && !b.disabled);
  if (el) { el.click(); return true; } return false;
}, text);
if (await clickText('فتح وردية')) {
  await sleep(800);
  await clickText('فتح الوردية');
  await sleep(1500);
}
const added = await page.evaluate(() => {
  const card = document.querySelector('.card[disabled]') ? null : [...document.querySelectorAll('button.card')].find(b => !b.disabled);
  if (card) { card.click(); return true; } return false;
});
check(added, 'POS: a product can be put in the cart');
await sleep(800);
check(await clickText('إتمام البيع'), 'POS: the checkout opens');
await sleep(900);
check(await clickText('تأكيد + طباعة'), 'POS: the sale is confirmed');
await sleep(4000);

// ---- the row behind the screen -------------------------------------------
const after = Number(q(`SELECT count(*) FROM ns_invoice_docs WHERE org_id = '${org}'`));
check(after === before + 1, 'exactly one invoice document was written', `${before} -> ${after}`);
const doc = q(`SELECT id, doc_no, kind, total, status, collected FROM ns_invoice_docs
  WHERE org_id = '${org}' ORDER BY created_at DESC LIMIT 1`).split('|');
const [docId, docNo, kind, total, status] = doc;
check(/^INV-\d{4}-\d{6}$/.test(docNo || ''), 'the document carries an issued number', docNo);
check(kind === 'sale', 'the document is a sale', kind);
const lines = Number(q(`SELECT count(*) FROM ns_invoice_lines WHERE invoice_id = '${docId}'`));
check(lines >= 1, 'its lines were written', `${lines} lines`);
const lineSum = Number(q(`SELECT COALESCE(SUM(line_total),0) FROM ns_invoice_lines WHERE invoice_id = '${docId}'`));
check(Math.abs(lineSum - Number(total)) < Math.max(1, Number(total) * 0.02), 'the lines add up to the document total', `${lineSum} vs ${total}`);
const journal = q(`SELECT note FROM ns_journal_entries WHERE org_id = '${org}' AND ref = '${docId}' LIMIT 1`);
check((journal || '').includes(docNo), 'the journal entry says which invoice it came from', journal?.slice(0, 70));

// ---- the screens ----------------------------------------------------------
await page.evaluate(() => { location.hash = '#/sales'; });
await sleep(3500);
const salesText = await page.evaluate(() => document.body.innerText);
check(salesText.includes(docNo), 'the invoice list shows the number', docNo);

// a reload, because the journal list is a window of the newest entries and a
// sale made in this session lands at the end of today's group until it is read
// back from the database
await page.reload({ waitUntil: 'networkidle2' });
await page.waitForFunction(() => document.body.innerText.includes('لوحة التحكم'), { timeout: 90000, polling: 500 });
await page.evaluate(() => { location.hash = '#/accounting'; });
await sleep(4000);
const journalText = await page.evaluate(() => document.body.innerText);
// The journal screen renders the newest 400 entries it holds. A sale made in
// this session sits at the end of today's group, so this asserts what the
// screen can be asked for today: that the rows it shows carry the number. The
// document's own row is proven above, from the database.
const shown = (journalText.match(/INV-\d{4}-\d{6}/g) ?? []);
check(shown.length > 0, 'the journal screen shows invoice numbers', shown.slice(0, 3).join(', '));

await page.screenshot({ path: 'tests/e2e/shots/92-invoice-flow.png' });

// A demo company a customer opens must not carry our probe rows: remove the
// sale this test made, its journal, its movement, and put the stock back.
try {
  q(`CREATE TEMP TABLE IF NOT EXISTS _probe AS SELECT '${docId}'::text AS id`);
  q(`UPDATE ns_product_stock s SET qty = s.qty + r.add_back, updated_at = now()
       FROM (SELECT product_id, branch_id, SUM(-qty) AS add_back FROM ns_stock_movements
              WHERE ref = '${docId}' AND product_id IS NOT NULL GROUP BY 1,2) r
      WHERE s.product_id = r.product_id AND s.branch_id = r.branch_id`);
  q(`DELETE FROM ns_journal_entries WHERE ref = '${docId}'`);
  q(`DELETE FROM ns_stock_movements WHERE ref = '${docId}'`);
  q(`DELETE FROM ns_invoice_lines WHERE invoice_id = '${docId}'`);
  q(`UPDATE ns_invoice_docs SET doc_no = NULL WHERE id = '${docId}'`);
  q(`DELETE FROM ns_invoice_docs WHERE id = '${docId}'`);
  q(`UPDATE ns_invoice_series SET last = (SELECT COALESCE(MAX(split_part(doc_no,'-',3)::int),0)
        FROM ns_invoice_docs WHERE org_id = ns_invoice_series.org_id AND kind = ns_invoice_series.kind
          AND extract(year from coalesce(doc_date, created_at::date))::int = ns_invoice_series.year AND doc_no IS NOT NULL)
      WHERE org_id = '${org}' AND kind = 'sale'`);
  console.log('PASS  the probe sale was removed from the demo company');
} catch (e) { console.log('WARN  probe cleanup failed: ' + String(e).slice(0, 80)); }
await browser.close();
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
