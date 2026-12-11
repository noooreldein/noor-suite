/**
 * The statements and the dashboard must say what the ledger says.
 *   BASE=... node tests/e2e/figures-from-sql.mjs
 *
 * The browser only ever holds a window of invoices and journals, so any figure
 * added up in the page is a figure about the window. This test reads the true
 * numbers straight out of Postgres with psql and then checks the screen against
 * them, on two companies of different size (30 months / 1,258 invoices and
 * 120 months / 4,985 invoices).
 */
import puppeteer from 'puppeteer-core';
import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const PASS = process.env.PASS || 'Demo12345!';
const PG = ['-h', process.env.PGHOST || '127.0.0.1', '-U', process.env.PGUSER || 'postgres', '-d', process.env.PGDATABASE || 'postgres', '-qtA', '-F', '|'];

const COMPANIES = ['demo_nile2@madar.demo', 'demo_big@madar.demo'];

const q = (sql) => execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' }).trim();
const orgOf = (email) => q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id = m.user_id
  WHERE u.email = '${email}' ORDER BY m.org_id LIMIT 1`);
const num = (n) => Number(n).toLocaleString('en-US', { maximumFractionDigits: 3 });
const dig = (t) => String(t).replace(/[,\s]/g, '');

function ledger(org) {
  const [rev, exp, net, assets] = q(`
    WITH acct AS (
      SELECT a.org_id, (a.data->>'code') AS code, (a.data->>'type') AS type,
             COALESCE((a.data->>'opening')::numeric,0) AS opening
      FROM ns_accounts a WHERE a.org_id = '${org}'
    ), mv AS (
      SELECT l->>'code' AS code,
             SUM(COALESCE((l->>'debit')::numeric,0)) AS debit,
             SUM(COALESCE((l->>'credit')::numeric,0)) AS credit
      FROM ns_journals j, jsonb_array_elements(j.data->'lines') l
      WHERE j.org_id = '${org}' GROUP BY 1
    ), per AS (
      SELECT acct.type, acct.opening, COALESCE(mv.debit,0) AS debit, COALESCE(mv.credit,0) AS credit
      FROM acct LEFT JOIN mv ON mv.code = acct.code
    )
    SELECT ROUND(SUM(CASE WHEN type='revenue' THEN credit-debit ELSE 0 END),2),
           ROUND(SUM(CASE WHEN type='expense' THEN debit-credit ELSE 0 END),2),
           ROUND(SUM(CASE WHEN type='revenue' THEN credit-debit ELSE 0 END)
               - SUM(CASE WHEN type='expense' THEN debit-credit ELSE 0 END),2),
           ROUND(SUM(CASE WHEN type='asset' THEN opening+debit-credit ELSE 0 END),2)
    FROM per`).split('|');
  return { revenue: +rev, expense: +exp, net: +net, assets: +assets };
}

function invoices(org) {
  const [rev, spend, unpaid] = q(`
    SELECT ROUND(SUM(CASE WHEN data->>'kind'='sale' THEN COALESCE((data->>'total')::numeric,0) ELSE 0 END),2),
           ROUND(SUM(CASE WHEN data->>'kind'='purchase' THEN COALESCE((data->>'total')::numeric,0) ELSE 0 END),2),
           count(*) FILTER (WHERE data->>'status'='unpaid')
    FROM ns_invoices WHERE org_id = '${org}'`).split('|');
  return { revenue: +rev, spend: +spend, unpaid: +unpaid };
}

let fails = 0;
const check = (ok, who, label, shown) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${who}  ${label}${shown ? '  (' + shown + ')' : ''}`);
};

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
for (const email of COMPANIES) {
  const c = { email, org: orgOf(email) };
  if (!c.org) { console.log(`SKIP  ${email}  no company for this login`); continue; }
  const led = ledger(c.org);
  const inv = invoices(c.org);
  const page = await browser.newPage();
  await page.setViewport({ width: 1400, height: 950 });
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE, { waitUntil: 'networkidle2' });
  await page.waitForSelector('button.onb-cta', { timeout: 30000 });
  const inputs = await page.$$('input');
  await inputs[0].type(c.email);
  await inputs[1].type(PASS);
  await page.click('button.onb-cta');
  await page.waitForFunction(() => document.body.innerText.includes('لوحة التحكم'), { timeout: 90000, polling: 500 });
  await new Promise(r => setTimeout(r, 4000));

  const kpi = await page.evaluate(() => [...document.querySelectorAll('.kpis > *')].map(e => e.innerText.replace(/\n/g, ' ')).join(' | '));
  const has = (v) => dig(kpi).includes(dig(num(v)));
  check(has(inv.revenue), c.email, 'dashboard revenue = every sale invoice', num(inv.revenue));
  check(has(inv.spend), c.email, 'dashboard purchases = every purchase invoice', num(inv.spend));
  check(has(inv.revenue - inv.spend), c.email, 'dashboard profit = revenue - purchases', num(inv.revenue - inv.spend));
  check(has(inv.unpaid), c.email, 'dashboard unpaid = every unpaid invoice', String(inv.unpaid));
  await page.screenshot({ path: `tests/e2e/shots/88-dashboard-${c.email.split('@')[0]}.png` });

  await page.evaluate(() => { location.hash = '#/accounting'; });
  await new Promise(r => setTimeout(r, 3500));
  const acc = await page.evaluate(() => [...document.querySelectorAll('.kpis > *')].map(e => e.innerText.replace(/\n/g, ' ')).join(' | '));
  check(dig(acc).includes(dig(num(led.net))), c.email, 'income statement net = ledger net', num(led.net));
  check(dig(acc).includes(dig(num(led.assets))), c.email, 'balance sheet assets = ledger assets', num(led.assets));
  const diff = await page.evaluate(() => { const m = document.body.innerText.match(/فرق غير مطبوع[^\n]*/); return m ? m[0] : ''; });
  check(!diff, c.email, 'balance sheet shows no unpasted difference', diff);
  await page.screenshot({ path: `tests/e2e/shots/89-statements-${c.email.split('@')[0]}.png` });
  await page.close();
}
await browser.close();
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
