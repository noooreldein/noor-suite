/**
 * HR reads from the ported tables, and the numbers are the same numbers.
 *   BASE=... node tests/e2e/hr-from-sql.mjs
 *
 * Employees, advances and leaves moved out of the JSONB blob into ns_hr_*.
 * This checks the screen against psql on both sides at once: the ported table
 * must equal the JSONB it was backfilled from, and the page must show the
 * ported numbers. It also adds and deletes an employee through the UI, because
 * a read switch that keeps deleted staff on the roster is worse than no switch.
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
const dig = (t) => String(t).replace(/[,\s]/g, '');

let fails = 0;
const check = (ok, label, shown) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${shown ? '  (' + shown + ')' : ''}`);
};

const org = q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id = m.user_id
  WHERE u.email = '${EMAIL}' ORDER BY m.org_id LIMIT 1`);
if (!org) { console.log(`SKIP  no company for ${EMAIL}`); process.exit(0); }

const [empN, empSum] = q(`SELECT count(*), COALESCE(SUM(salary),0) FROM ns_hr_employees WHERE org_id = '${org}'`).split('|');
const [jN, jSum] = q(`SELECT count(*), COALESCE(SUM((data->>'salary')::numeric),0) FROM ns_employees WHERE org_id = '${org}' AND data ? 'id'`).split('|');
const [advT, advJ] = q(`SELECT (SELECT count(*) FROM ns_hr_advances WHERE org_id='${org}'),
  (SELECT count(*) FROM ns_advances WHERE org_id='${org}' AND data ? 'id')`).split('|');
const [lvT, lvJ] = q(`SELECT (SELECT count(*) FROM ns_hr_leaves WHERE org_id='${org}'),
  (SELECT count(*) FROM ns_leaves WHERE org_id='${org}' AND data ? 'id')`).split('|');
check(empN === jN, 'employees: ported table = JSONB (rows)', `${empN} / ${jN}`);
check(Number(empSum) === Number(jSum), 'employees: ported table = JSONB (salary total)', `${num(empSum)} / ${num(jSum)}`);
check(advT === advJ, 'advances: ported table = JSONB', `${advT} / ${advJ}`);
check(lvT === lvJ, 'leaves: ported table = JSONB', `${lvT} / ${lvJ}`);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1400, height: 950 });
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await page.evaluate(() => localStorage.clear());
await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('button.onb-cta', { timeout: 30000 });
const inputs = await page.$$('input');
await inputs[0].type(EMAIL);
await inputs[1].type(PASS);
await page.click('button.onb-cta');
await page.waitForFunction(() => document.body.innerText.includes('لوحة التحكم'), { timeout: 90000, polling: 500 });
await new Promise(r => setTimeout(r, 3000));

await page.evaluate(() => { location.hash = '#/hr'; });
await new Promise(r => setTimeout(r, 3000));
const readKpi = () => page.evaluate(() => {
  const tiles = [...document.querySelectorAll('.kpis > *')].map(e => e.innerText.replace(/\n/g, ' '));
  const pick = (label) => tiles.find(t => t.includes(label)) ?? '';
  const count = Number((pick('الموظفين').match(/\d+/) ?? [0])[0]);
  const payroll = Number((pick('إجمالي الرواتب').match(/[\d,]+\.?\d*/) ?? ['0'])[0].replace(/,/g, ''));
  return { count, payroll, tiles };
});
const kpi = await readKpi();
check(kpi.count === Number(empN), 'HR page shows every employee', `${kpi.count} on screen / ${empN} in the table`);
check(kpi.payroll === Number(empSum), 'HR page payroll total = ported salary total', `${num(kpi.payroll)} / ${num(empSum)}`);
const roster = await page.evaluate(() => document.querySelectorAll('table tbody tr').length);
check(roster === Number(empN), 'roster rows = employees in the table', `${roster} / ${empN}`);
await page.screenshot({ path: 'tests/e2e/shots/93-hr-from-sql.png' });

await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('موظف جديد'))?.click(); });
await new Promise(r => setTimeout(r, 800));
await page.type('.modal input', 'PROBE-EMP-1');
await page.evaluate(() => { [...document.querySelectorAll('.modal-actions button')].find(b => b.innerText.includes('حفظ'))?.click(); });
await new Promise(r => setTimeout(r, 3000));
const inTable = q(`SELECT count(*) FROM ns_hr_employees WHERE org_id='${org}' AND name='PROBE-EMP-1'`);
check(inTable === '1', 'a new employee reaches the ported table', inTable);

const probeId = q(`SELECT id FROM ns_hr_employees WHERE org_id='${org}' AND name='PROBE-EMP-1' LIMIT 1`);
await page.evaluate((name) => {
  const row = [...document.querySelectorAll('table tbody tr')].find(tr => tr.innerText.includes(name));
  [...(row?.querySelectorAll('button') ?? [])].find(b => b.innerText.trim() === 'حذف')?.click();
}, 'PROBE-EMP-1');
await new Promise(r => setTimeout(r, 700));
await page.evaluate(() => {
  const box = document.querySelector('.overlay .modal-actions');
  [...(box?.querySelectorAll('button') ?? [])].find(b => b.innerText.trim() === 'حذف')?.click();
});
await new Promise(r => setTimeout(r, 3000));
const goneTable = q(`SELECT count(*) FROM ns_hr_employees WHERE org_id='${org}' AND id='${probeId}'`);
const goneJson = q(`SELECT count(*) FROM ns_employees WHERE org_id='${org}' AND (data->>'id')='${probeId}'`);
check(goneTable === '0', 'a deleted employee leaves the ported table', goneTable);
check(goneJson === '0', 'a deleted employee leaves the JSONB', goneJson);
const backN = q(`SELECT count(*) FROM ns_hr_employees WHERE org_id='${org}'`);
check(backN === empN, 'the roster is back to where it started', `${backN} / ${empN}`);

// The decisive check: a row that exists ONLY in the ported table (nothing in
// the JSONB) must appear on the screen. Nothing but a read of the table can
// put it there.
q(`INSERT INTO ns_hr_employees (id, org_id, user_id, name, role, department, phone, salary, hired_at)
   VALUES ('hr_tbl_only_probe', '${org}', (SELECT user_id FROM ns_members WHERE org_id='${org}' LIMIT 1),
           'TABLE-ONLY-1', 'x', 'x', '', 0, current_date) ON CONFLICT (id) DO NOTHING`);
const b2 = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const p3 = await b2.newPage();
await p3.setViewport({ width: 1400, height: 950 });
await p3.goto(BASE, { waitUntil: 'domcontentloaded' });
await p3.evaluate(() => localStorage.clear());
await p3.goto(BASE, { waitUntil: 'networkidle2' });
await p3.waitForSelector('button.onb-cta', { timeout: 30000 });
const i3 = await p3.$$('input');
await i3[0].type(EMAIL);
await i3[1].type(PASS);
await p3.click('button.onb-cta');
await p3.waitForFunction(() => document.body.innerText.includes('لوحة التحكم'), { timeout: 90000, polling: 500 });
await new Promise(r => setTimeout(r, 3000));
await p3.evaluate(() => { location.hash = '#/hr'; });
await new Promise(r => setTimeout(r, 3000));
let only = -1;
for (let i = 0; i < 15; i++) {
  only = await p3.evaluate(() => {
    const t = [...document.querySelectorAll('.kpis > *')].map(e => e.innerText.replace(/\n/g, ' '));
    return Number(((t.find(x => x.includes('الموظفين')) ?? '').match(/\d+/) ?? [-1])[0]);
  });
  if (only === Number(empN) + 1) break;
  await new Promise(r => setTimeout(r, 2000));
}
check(only === Number(empN) + 1, 'a row that exists only in the ported table reaches the screen', `${only} / expected ${Number(empN) + 1}`);
await p3.screenshot({ path: 'tests/e2e/shots/94-hr-table-only-row.png' });
await b2.close();
q(`DELETE FROM ns_hr_employees WHERE id='hr_tbl_only_probe'`);

await browser.close();
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
