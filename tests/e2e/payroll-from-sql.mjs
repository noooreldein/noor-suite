/**
 * The payroll months on screen come from the ported payroll tables.
 *   BASE=... node tests/e2e/payroll-from-sql.mjs
 *
 * Same proof as the HR switch: the paid months and their totals must equal
 * psql, and a run that exists only in ns_hr_payroll_runs (nothing in the
 * JSONB) must appear on screen. Nothing but a read of the table can do that.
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

let fails = 0;
const check = (ok, label, shown) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${shown ? '  (' + shown + ')' : ''}`);
};

const org = q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id = m.user_id
  WHERE u.email = '${EMAIL}' ORDER BY m.org_id LIMIT 1`);
if (!org) { console.log(`SKIP  no company for ${EMAIL}`); process.exit(0); }

const [runs, jsonRuns] = q(`SELECT (SELECT count(*) FROM ns_hr_payroll_runs WHERE org_id='${org}'),
  (SELECT count(*) FROM ns_payroll_runs WHERE org_id='${org}' AND data ? 'id')`).split('|');
const [lines, jsonLines] = q(`SELECT (SELECT count(*) FROM ns_hr_payroll_lines WHERE org_id='${org}'),
  (SELECT COALESCE(SUM(jsonb_array_length(COALESCE(data->'lines','[]'::jsonb))),0) FROM ns_payroll_runs WHERE org_id='${org}' AND data ? 'id')`).split('|');
const [net, jsonNet] = q(`SELECT (SELECT ROUND(COALESCE(SUM(net),0),2) FROM ns_hr_payroll_lines WHERE org_id='${org}'),
  (SELECT ROUND(COALESCE(SUM((l->>'net')::numeric),0),2) FROM ns_payroll_runs r,
     jsonb_array_elements(COALESCE(r.data->'lines','[]'::jsonb)) l WHERE r.org_id='${org}')`).split('|');
check(runs === jsonRuns, 'payroll runs: table = JSONB (rows)', `${runs} / ${jsonRuns}`);
check(lines === jsonLines, 'payroll lines: table = JSONB (rows)', `${lines} / ${jsonLines}`);
check(Number(net) === Number(jsonNet), 'payroll lines: table = JSONB (net total)', `${num(net)} / ${num(jsonNet)}`);

const latest = q(`SELECT run_month || '|' || ROUND(total,2) FROM ns_hr_payroll_runs
  WHERE org_id='${org}' AND run_month IS NOT NULL ORDER BY run_date DESC NULLS LAST LIMIT 1`).split('|');

async function openPayroll(page) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE, { waitUntil: 'networkidle2' });
  await page.waitForSelector('button.onb-cta', { timeout: 30000 });
  const ins = await page.$$('input');
  await ins[0].type(EMAIL);
  await ins[1].type(PASS);
  await page.click('button.onb-cta');
  await page.waitForFunction(() => document.body.innerText.includes('لوحة التحكم'), { timeout: 90000, polling: 500 });
  await new Promise(r => setTimeout(r, 3000));
  await page.evaluate(() => { location.hash = '#/hr'; });
  await new Promise(r => setTimeout(r, 2500));
  await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('المرتبات والسلف'))?.click(); });
  await new Promise(r => setTimeout(r, 2500));
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 950 });
await openPayroll(page);
const paidCard = await page.evaluate(() => {
  const card = [...document.querySelectorAll('.card')].find(c => c.innerText.includes('أشهر اتصرفت'));
  return card ? card.innerText.replace(/\n/g, ' | ') : '';
});
check(paidCard.includes(latest[0]), 'the paid months card lists the newest run month', latest[0]);
const flat = (t) => String(t).replace(/[,\s]/g, '');
check(flat(paidCard).includes(flat(latest[1])), 'its total matches the table', num(latest[1]));
await page.evaluate(() => {
  const card = [...document.querySelectorAll('.card')].find(c => c.innerText.includes('أشهر اتصرفت'));
  card?.scrollIntoView({ block: 'center' });
});
await new Promise(r => setTimeout(r, 500));
const paidCardEl = await page.evaluateHandle(() => [...document.querySelectorAll('.card')].find(c => c.innerText.includes('أشهر اتصرفت')));
await paidCardEl.asElement().screenshot({ path: 'tests/e2e/shots/95-payroll-from-sql.png' });
await page.screenshot({ path: 'tests/e2e/shots/95b-payroll-page.png' });

// table-only proof
q(`INSERT INTO ns_hr_payroll_runs (id, org_id, user_id, run_month, run_date, total, status)
   VALUES ('hr_payroll_probe', '${org}', (SELECT user_id FROM ns_members WHERE org_id='${org}' LIMIT 1),
           '2099-01', '2099-01-31', 12345.67, 'paid') ON CONFLICT (id) DO NOTHING`);
q(`INSERT INTO ns_hr_payroll_lines (id, run_id, org_id, employee_id, name, net, position)
   VALUES ('hr_payroll_probe:0', 'hr_payroll_probe', '${org}', 'x', 'PROBE-LINE', 12345.67, 0) ON CONFLICT (id) DO NOTHING`);

const b2 = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const p3 = await b2.newPage();
await p3.setViewport({ width: 1400, height: 950 });
await openPayroll(p3);
let seen = false;
for (let i = 0; i < 12; i++) {
  seen = await p3.evaluate(() => {
    const card = [...document.querySelectorAll('.card')].find(c => c.innerText.includes('أشهر اتصرفت'));
    return !!card && card.innerText.includes('2099-01') && card.innerText.replace(/[,\s]/g, '').includes('12345.67');
  });
  if (seen) break;
  await new Promise(r => setTimeout(r, 2000));
}
check(seen, 'a run that exists only in the ported tables appears on screen', '2099-01 / 12,345.67');
await p3.evaluate(() => {
  const card = [...document.querySelectorAll('.card')].find(c => c.innerText.includes('أشهر اتصرفت'));
  card?.scrollIntoView({ block: 'center' });
});
await new Promise(r => setTimeout(r, 500));
const probeCardEl = await p3.evaluateHandle(() => [...document.querySelectorAll('.card')].find(c => c.innerText.includes('أشهر اتصرفت')));
await probeCardEl.asElement().screenshot({ path: 'tests/e2e/shots/96-payroll-table-only-run.png' });
await p3.screenshot({ path: 'tests/e2e/shots/96b-payroll-page.png' });
await b2.close();
q(`DELETE FROM ns_hr_payroll_runs WHERE id='hr_payroll_probe'`);
const left = q(`SELECT count(*) FROM ns_hr_payroll_runs WHERE id='hr_payroll_probe'`);
const leftLines = q(`SELECT count(*) FROM ns_hr_payroll_lines WHERE run_id='hr_payroll_probe'`);
check(left === '0' && leftLines === '0', 'the probe run and its lines are gone (delete cascades to the lines)', `${left} / ${leftLines}`);

await browser.close();
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
