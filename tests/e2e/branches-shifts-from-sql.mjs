/**
 * Branches and shifts on screen come from the ported tables.
 *   BASE=... node tests/e2e/branches-shifts-from-sql.mjs
 *
 * The decisive check is the same one the HR and payroll switches used: a branch
 * that exists only in ns_op_branches (nothing in the JSONB) must appear in the
 * inventory page's per-branch view.
 */
import puppeteer from 'puppeteer-core';
import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const PASS = process.env.PASS || 'Demo12345!';
const EMAIL = process.env.EMAIL || 'demo_nile2@madar.demo';
const PG = ['-h', process.env.PGHOST || '127.0.0.1', '-U', process.env.PGUSER || 'postgres', '-d', process.env.PGDATABASE || 'postgres', '-qtA', '-F', '|'];

const q = (sql) => execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' }).trim();
let fails = 0;
const check = (ok, label, shown) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${shown ? '  (' + shown + ')' : ''}`);
};

const org = q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id = m.user_id
  WHERE u.email = '${EMAIL}' ORDER BY m.org_id LIMIT 1`);
if (!org) { console.log(`SKIP  no company for ${EMAIL}`); process.exit(0); }

const [brT, brJ] = q(`SELECT (SELECT count(*) FROM ns_op_branches WHERE org_id='${org}'),
  (SELECT count(*) FROM ns_branches WHERE org_id='${org}' AND data ? 'id')`).split('|');
const [shT, shJ, shOpen] = q(`SELECT (SELECT count(*) FROM ns_op_shifts WHERE org_id='${org}'),
  (SELECT count(*) FROM ns_shifts WHERE org_id='${org}' AND data ? 'id'),
  (SELECT count(*) FROM ns_op_shifts WHERE org_id='${org}' AND closed_at IS NULL)`).split('|');
check(brT === brJ, 'branches: table = JSONB (rows)', `${brT} / ${brJ}`);
check(shT === shJ, 'shifts: table = JSONB (rows)', `${shT} / ${shJ}`);
const names = q(`SELECT name FROM ns_op_branches WHERE org_id='${org}' ORDER BY name`).split('\n');

async function open(page, hash) {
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
  await page.evaluate((h) => { location.hash = h; }, hash);
  await new Promise(r => setTimeout(r, 3500));
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1500, height: 1000 });
await open(page, '#/inventory');
await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('الفروع'))?.click(); });
await new Promise(r => setTimeout(r, 1200));
const inv = await page.evaluate(() => document.body.innerText);
check(names.every(n => inv.includes(n)), 'every branch from the table appears in the branches panel', names.join(' / '));
await page.screenshot({ path: 'tests/e2e/shots/97-branches-from-sql.png' });

// The shift screen lives in the POS module, which this company's licence locks,
// so the shift read is proven by the counts above and by the loader, not by a
// picture of a cashier screen. Say so rather than implying a visual check.
await open(page, '#/pos');
const pos = await page.evaluate(() => document.body.innerText);
const posLocked = pos.includes('مقفول') || pos.includes('غير مفعّل') || pos.length < 600;
console.log(`${posLocked ? 'NOTE' : 'WARN'}  the POS module is ${posLocked ? 'locked on this company, so no cashier screen to photograph' : 'open but showed no shift text'}  (${shOpen} open shift(s) in the table)`);

// table-only branch
q(`INSERT INTO ns_op_branches (id, org_id, user_id, name) VALUES ('probe-branch-1', '${org}',
   (SELECT user_id FROM ns_members WHERE org_id='${org}' LIMIT 1), 'PROBE-BRANCH-1') ON CONFLICT (org_id, id) DO NOTHING`);
const b2 = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const p3 = await b2.newPage();
await p3.setViewport({ width: 1500, height: 1000 });
await open(p3, '#/inventory');
await p3.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('الفروع'))?.click(); });
let seen = false;
for (let i = 0; i < 12; i++) {
  seen = await p3.evaluate(() => document.body.innerText.includes('PROBE-BRANCH-1'));
  if (seen) break;
  await new Promise(r => setTimeout(r, 2000));
}
check(seen, 'a branch that exists only in the ported table appears on screen', 'PROBE-BRANCH-1');
await p3.screenshot({ path: 'tests/e2e/shots/99-branch-table-only.png' });
await b2.close();
q(`DELETE FROM ns_op_branches WHERE org_id='${org}' AND id='probe-branch-1'`);
check(q(`SELECT count(*) FROM ns_op_branches WHERE id='probe-branch-1'`) === '0', 'the probe branch is gone', '0');

await browser.close();
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
