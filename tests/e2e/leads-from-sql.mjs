/**
 * Leads on screen come from ns_crm_leads.
 *   BASE=... node tests/e2e/leads-from-sql.mjs
 * Counts on both sides, the pipeline value, and a lead that exists only in the
 * ported table must appear in the CRM screen.
 */
import puppeteer from 'puppeteer-core';
import { execFileSync } from 'node:child_process';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const PASS = process.env.PASS || 'Demo12345!';
const EMAIL = process.env.EMAIL || 'demo_nile2@madar.demo';
const PG = ['-h', process.env.PGHOST || '127.0.0.1', '-U', process.env.PGUSER || 'postgres', '-d', process.env.PGDATABASE || 'postgres', '-qtA', '-F', '|'];
const q = (sql) => execFileSync('psql', [...PG, '-c', sql], { encoding: 'utf8' }).trim();
const flat = (t) => String(t).replace(/[,\s]/g, '');

let fails = 0;
const check = (ok, label, shown) => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${shown ? '  (' + shown + ')' : ''}`);
};

const org = q(`SELECT m.org_id FROM ns_members m JOIN auth.users u ON u.id = m.user_id
  WHERE u.email = '${EMAIL}' ORDER BY m.org_id LIMIT 1`);
if (!org) { console.log(`SKIP  no company for ${EMAIL}`); process.exit(0); }

const [nT, nJ] = q(`SELECT (SELECT count(*) FROM ns_crm_leads WHERE org_id='${org}'),
  (SELECT count(*) FROM ns_leads WHERE org_id='${org}' AND data ? 'id')`).split('|');
const [vT, vJ] = q(`SELECT (SELECT COALESCE(SUM(value),0) FROM ns_crm_leads WHERE org_id='${org}'),
  (SELECT COALESCE(SUM((data->>'value')::numeric),0) FROM ns_leads WHERE org_id='${org}' AND data ? 'id')`).split('|');
check(nT === nJ, 'leads: table = JSONB (rows)', `${nT} / ${nJ}`);
check(Number(vT) === Number(vJ), 'leads: table = JSONB (value total)', `${vT} / ${vJ}`);

async function open(page) {
  await page.goto(BASE, { waitUntil: 'domcontentloaded' });
  await page.evaluate(() => localStorage.clear());
  await page.goto(BASE, { waitUntil: 'networkidle2' });
  await page.waitForSelector('button.onb-cta', { timeout: 30000 });
  const ins = await page.$$('input');
  await ins[0].type(EMAIL);
  await ins[1].type(PASS);
  await page.click('button.onb-cta');
  await page.waitForFunction(() => document.body.innerText.includes('لوحة التحكم'), { timeout: 90000, polling: 500 });
  await new Promise(r => setTimeout(r, 3500));
  await page.evaluate(() => { location.hash = '#/crm'; });
  await new Promise(r => setTimeout(r, 3500));
}

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1500, height: 1000 });
await open(page);
const crm = await page.evaluate(() => document.body.innerText);
const leadNames = q(`SELECT name FROM ns_crm_leads WHERE org_id='${org}' ORDER BY created_at DESC LIMIT 3`).split('\n').filter(Boolean);
if (Number(nT) > 0) {
  check(leadNames.every(n => crm.includes(n)), 'the newest leads from the table are on screen', leadNames.join(' / '));
  check(flat(crm).includes(flat(vT)), 'the pipeline value on screen = the table total', vT);
} else {
  console.log('NOTE  this company has no leads of its own, so the proof is the table-only lead below, not a comparison of existing rows');
}
await page.screenshot({ path: 'tests/e2e/shots/101-leads-from-sql.png' });

q(`INSERT INTO ns_crm_leads (id, org_id, user_id, name, stage, value)
   VALUES ('probe-lead-1', '${org}', (SELECT user_id FROM ns_members WHERE org_id='${org}' LIMIT 1),
           'PROBE-LEAD-1', 'new', 777) ON CONFLICT (org_id, id) DO NOTHING`);
const b2 = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const p3 = await b2.newPage();
await p3.setViewport({ width: 1500, height: 1000 });
await open(p3);
let seen = false;
for (let i = 0; i < 12; i++) {
  seen = await p3.evaluate(() => document.body.innerText.includes('PROBE-LEAD-1'));
  if (seen) break;
  await new Promise(r => setTimeout(r, 2000));
}
const seenValue = await p3.evaluate(() => document.body.innerText.replace(/[,\s]/g, '').includes('777'));
check(seen, 'a lead that exists only in the ported table appears on screen', 'PROBE-LEAD-1');
check(seenValue, 'its value is on screen too', '777');
await p3.screenshot({ path: 'tests/e2e/shots/102-lead-table-only.png' });
await b2.close();
q(`DELETE FROM ns_crm_leads WHERE org_id='${org}' AND id='probe-lead-1'`);
check(q(`SELECT count(*) FROM ns_crm_leads WHERE id='probe-lead-1'`) === '0', 'the probe lead is gone', '0');

await browser.close();
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
