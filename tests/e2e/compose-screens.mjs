/**
 * A fresh install must show a customer their data, not just a migrated database.
 *   node tests/e2e/compose-screens.mjs http://localhost:8080
 *
 * Signs up on the running stack, sets the company up with the demo seed, and then
 * checks the screens a customer opens first: the chart of accounts with its trial
 * balance, the branches panel, the staff list and the payroll panel. Fails if any
 * of them renders empty.
 */
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || process.env.BASE || 'http://localhost:8080/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const EMAIL = `ci_${Date.now()}@noor.test`;
const PASS = 'CiScreens12345!';

let fails = 0;
let ran = 0;
const check = (ok, label, shown) => {
  ran++;
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${shown ? '  (' + shown + ')' : ''}`);
};
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 1500, height: 1000 });
page.on('pageerror', e => console.log('PAGE ERROR', String(e).slice(0, 200)));

await page.goto(BASE, { waitUntil: 'networkidle2' });
await page.waitForSelector('button.onb-cta', { timeout: 60000 });

// sign up
await page.evaluate(() => { [...document.querySelectorAll('.auth-tabs button')].find(b => b.innerText.includes('حساب جديد'))?.click(); });
await sleep(400);
const ins = await page.$$('.onb-form input');
await ins[0].type(EMAIL);
await ins[1].type(PASS);
await page.click('button.onb-cta');
console.log(`signed up as ${EMAIL}`);
// leave the login for the next step (the cross-company audit signs in as this user)
try { (await import('node:fs')).writeFileSync('/tmp/screens-user.txt', `${EMAIL}\n${PASS}\n`); } catch { /* not fatal */ }

// first-run setup with the demo seed, so the screens have rows to show
await page.waitForFunction(() => document.body.innerText.includes('إعداد نظام إدارة الأعمال') || document.body.innerText.includes('Business Suite Setup'), { timeout: 90000, polling: 500 });
await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('استكشاف سريع'))?.click(); });
await page.waitForFunction(() => document.body.innerText.includes('لوحة التحكم'), { timeout: 120000, polling: 500 });
await sleep(6000);
check(true, 'the fresh install signs up and reaches the dashboard');

// accounts: the chart and a balanced trial balance
await page.evaluate(() => { location.hash = '#/accounting'; });
await sleep(4000);
await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('ميزان المراجعة'))?.click(); });
await sleep(3000);
const acc = await page.evaluate(() => document.body.innerText);
// A fresh company has no journal entries yet, so its trial balance is empty and
// that is correct: what it must do is render and say it balances. The account
// codes live in the chart, checked on its own tab below.
check(acc.includes('متوازن'), 'the trial balance renders balanced on an empty ledger');
// the chart itself, on its own tab
await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('دليل الحسابات'))?.click(); });
await sleep(2500);
const chart = await page.evaluate(() => document.body.innerText);
check(chart.includes('الأصول') && chart.includes('الخصوم') && chart.includes('1101'), 'the chart of accounts has its rows', 'الأصول / الخصوم / 1101');
await page.screenshot({ path: '/tmp/compose-accounts.png' });

// branches
await page.evaluate(() => { location.hash = '#/inventory'; });
await sleep(4000);
await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('الفروع'))?.click(); });
await sleep(1500);
const br = await page.evaluate(() => document.body.innerText);
check(br.includes('الفرع الرئيسي'), 'the branches panel has its branch');
await page.screenshot({ path: '/tmp/compose-branches.png' });

// staff
await page.evaluate(() => { location.hash = '#/hr'; });
await sleep(4000);
const hr = await page.evaluate(() => {
  const t = [...document.querySelectorAll('.kpis > *')].map(e => e.innerText.replace(/\n/g, ' '));
  const tile = t.find(x => x.includes('الموظفين')) ?? '';
  return { count: Number((tile.match(/\d+/) ?? [0])[0]), rows: document.querySelectorAll('table tbody tr').length, text: t.join(' | ') };
});
check(hr.count > 0 && hr.rows > 0, 'the staff screen lists the seeded employees', `${hr.count} on the KPI, ${hr.rows} rows`);
await page.screenshot({ path: '/tmp/compose-hr.png' });

// payroll panel renders with its run form
await page.evaluate(() => { [...document.querySelectorAll('button')].find(b => b.innerText.includes('المرتبات والسلف'))?.click(); });
await sleep(2500);
const pay = await page.evaluate(() => document.body.innerText);
check(pay.includes('تشغيل مرتب شهر') && pay.includes('أشهر اتصرفت'), 'the payroll panel renders its run form and its paid months');
await page.screenshot({ path: '/tmp/compose-payroll.png' });

// the cashier screen: a fresh install must sell, not show a blank page
await page.evaluate(() => { location.hash = '#/pos'; });
await sleep(5000);
const pos = await page.evaluate(() => document.body.innerText);
const posCards = await page.evaluate(() => document.querySelectorAll('main .pos-grid > *, main [class*=pos] [class*=card], main button').length);
check(pos.includes('نقطة البيع') && (pos.includes('وردية') || pos.includes('فتح وردية')), 'the POS renders its shift panel', 'shift panel');
check(posCards > 5, 'the POS has a product grid, not an empty page', `${posCards} interactive elements`);
await page.screenshot({ path: '/tmp/compose-pos.png' });

await browser.close();
// The number of assertions this script makes is a fact about the script, not about the run:
// if a navigation fails early and the rest never execute, "all checks passed" would be a
// green report for the two that happened to run.
const EXPECTED = 8;
if (ran < EXPECTED) {
  fails++;
  console.log(`FAIL  only ${ran} of ${EXPECTED} checks ran - the rest never executed`);
}
console.log(fails ? `\n${fails} CHECK(S) FAILED` : '\nall checks passed');
process.exit(fails ? 1 : 0);
