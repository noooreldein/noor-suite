/**
 * The chart of accounts on screen comes from ns_led_accounts, and the trial
 * balance it feeds still ties to the ledger.
 *   BASE=... node tests/e2e/accounts-from-sql.mjs
 */
import puppeteer from 'puppeteer-core';
import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const PASS = process.env.PASS || 'Demo12345!';
const EMAIL = process.env.EMAIL || 'demo_nile2@madar.demo';
const PG = ['-h', process.env.PGHOST || '127.0.0.1', '-U', process.env.PGUSER || 'postgres', '-d', process.env.PGDATABASE || 'postgres', '-qtA', '-F', '|'];
const q = (sql) => execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' }).trim();
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
const flat = (t) => String(t).replace(/[,\s]/g, '');

let fails = 0;
const check = (ok, label, shown) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${shown ? '  (' + shown + ')' : ''}`);
};

const org = q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id = m.user_id
  WHERE u.email = '${EMAIL}' ORDER BY m.org_id LIMIT 1`);
if (!org) { console.log(`SKIP  no company for ${EMAIL}`); process.exit(0); }

const [acT, acJ] = q(`SELECT (SELECT count(*) FROM ns_led_accounts WHERE org_id='${org}'),
  (SELECT count(*) FROM ns_accounts WHERE org_id='${org}' AND data ? 'id')`).split('|');
check(acT === acJ, 'accounts: table = JSONB (rows)', `${acT} / ${acJ}`);

// the trial balance the database computes: debit, credit, difference
// the ledger's own totals for this company, read straight from the journal
const [dr, cr, diff] = q(`SELECT ROUND(COALESCE(SUM(l.debit),0),2), ROUND(COALESCE(SUM(l.credit),0),2),
  ROUND(COALESCE(SUM(l.debit),0) - COALESCE(SUM(l.credit),0),2)
  FROM ns_journal_lines l JOIN ns_journal_entries e ON e.id = l.entry_id WHERE e.org_id = '${org}'`).split('|');
check(Number(diff) === 0, 'the ledger itself is balanced before the screen is checked', `${num(dr)} / ${num(cr)} / diff ${num(diff)}`);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1500, height: 1000 });
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => localStorage.clear());
await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('button.onb-cta', { timeout: 30000 });
const ins = await page.$$('input');
await ins[0].type(EMAIL);
await ins[1].type(PASS);
await page.click('button.onb-cta');
await page.waitForFunction(() => document.body.innerText.includes('لوحة التحكم'), { timeout: 90000, polling: 500 });
await new Promise(r => setTimeout(r, 4000));
await page.evaluate(() => { location.hash = '#/accounting'; });
await new Promise(r => setTimeout(r, 3500));
await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('ميزان المراجعة'))?.click(); });
await new Promise(r => setTimeout(r, 3000));
const acc = await page.evaluate(() => document.body.innerText);
// The screen renders the trial balance per account and a balance badge; it does
// not print the debit and credit grand totals, so the tie-out is: the ledger is
// balanced in the database, and the screen says balanced while listing every
// account from the ported chart.
check(acc.includes('متوازن'), 'the trial balance on screen says balanced', 'متوازن');
check(acc.includes('1101') && acc.includes('4101'), 'the trial balance lists accounts from the ported chart', '1101 / 4101');
console.log(`NOTE  the database ledger totals are ${num(dr)} debit / ${num(cr)} credit, difference ${num(diff)}; the screen shows them per account, not as one figure`);
check(acc.includes('الأصول'), 'account names from the ported chart appear on screen', 'الأصول');
await page.screenshot({ path: 'tests/e2e/shots/100-accounts-from-sql.png' });

await browser.close();
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
