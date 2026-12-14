/**
 * The screens that post or summarise money must not add up a window.
 *   BASE=... node tests/e2e/ledger-windows.mjs
 *
 * The journal says how many entries exist and pages through them, and the
 * customer profile takes its totals from the database. psql is the judge on
 * both, on the 120-month company.
 */
import puppeteer from 'puppeteer-core';
import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const EMAIL = process.env.EMAIL || 'demo_big@madar.demo';
const PASS = process.env.PASS || 'Demo12345!';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const PG = ['-h', process.env.PGHOST || '127.0.0.1', '-U', process.env.PGUSER || 'postgres',
  '-d', process.env.PGDATABASE || 'postgres', '-qtA', '-F', '|'];
const q = (sql) => execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
const dig = (t) => String(t).replace(/[,\s]/g, '');

let fails = 0;
const check = (ok, label, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`); };

const org = q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id = m.user_id WHERE u.email = '${EMAIL}' ORDER BY m.org_id LIMIT 1`);
const journalTotal = Number(q(`SELECT count(*) FROM ns_journals WHERE org_id = '${org}'`));
const partner = q(`SELECT partner_id FROM ns_invoice_docs WHERE org_id = '${org}' AND kind = 'sale' AND partner_id IS NOT NULL GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`);
const pTotals = q(`SELECT ROUND(SUM(CASE WHEN kind='sale' THEN total ELSE 0 END),2), count(*) FILTER (WHERE kind='sale') FROM ns_invoice_docs
  WHERE org_id = '${org}' AND partner_id = '${partner}' AND COALESCE(status,'') <> 'cancelled'`).split('|');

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

// ---- journal: count in the header, paging asks the server ------------------
await page.evaluate(() => { location.hash = '#/accounting'; });
await sleep(4500);
const head = await page.evaluate(() => (document.body.innerText.match(/اليومية العامة \([^\n]*/) ?? [''])[0]);
check(dig(head).includes(dig(num(journalTotal))), 'the journal header states the real number of entries', head);
const pageSize = (t) => Number((t.match(/آخر ([\d,]+) من/) ?? [0, '0'])[1].replace(/,/g, ''));
const before = pageSize(head);
await page.evaluate(() => { const b = [...document.querySelectorAll('button')].find(b => b.textContent.includes('قيود أقدم')); if (b) b.click(); });
await sleep(4000);
const head2 = await page.evaluate(() => (document.body.innerText.match(/اليومية العامة \([^\n]*/) ?? [''])[0]);
const after = pageSize(head2);
check(after > before, 'older entries load from the server', `${before} -> ${after} entries on screen`);

// ---- customer profile: totals from the database ---------------------------
await page.evaluate(() => { location.hash = '#/partners'; });
await sleep(3500);
const partnerName = q(`SELECT data->>'name' FROM ns_partners WHERE org_id = '${org}' AND data->>'id' = '${partner}'`);
await page.evaluate((name) => {
  const row = [...document.querySelectorAll('tr')].find(r => r.innerText.includes(name));
  const btn = row ? [...row.querySelectorAll('button')].find(b => b.textContent.includes('ملف 360')) : null;
  if (btn) btn.click();
}, partnerName);
await sleep(3500);
const modal = await page.evaluate(() => document.body.innerText);
check(dig(modal).includes(dig(num(pTotals[0]))), 'the customer profile shows the database total for that customer', `${num(pTotals[0])} over ${pTotals[1]} invoices`);
check(dig(modal).includes(dig(num(pTotals[1]))), 'and the real invoice count', pTotals[1]);
await page.screenshot({ path: 'tests/e2e/shots/93-ledger-windows.png' });
await browser.close();
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
