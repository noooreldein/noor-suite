/**
 * Photographs of the product, for the site.
 *
 *   node tests/e2e/site-shots.mjs http://127.0.0.1:8099/ /tmp/shots [shot-name...]
 *
 * Each shot is a state, not a page: the point is that the screen is showing something a
 * customer would recognise as their own business, so the script drives the app into that
 * state rather than trusting whatever the demo happened to seed.
 *
 * Rules for these images: no browser chrome, no devtools, no empty widget in frame, and
 * the sidebar is not part of the story — the dashboard crop starts at the top bar.
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] || 'http://127.0.0.1:8099/';
const OUT = process.argv[3] || '/tmp/shots';
const ONLY = process.argv.slice(4);
mkdirSync(OUT, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const go = async (width, height) => {
  await page.setViewport({ width, height, deviceScaleFactor: 2 });
  await wait(500);
};

const clickText = async (text, selector = 'button, a, [role=button], .side-link, .chip') => {
  const ok = await page.evaluate((t, sel) => {
    const el = [...document.querySelectorAll(sel)].find((e) => (e.textContent || '').trim().includes(t));
    if (!el) return false;
    el.click();
    return true;
  }, text, selector);
  await wait(600);
  return ok;
};

const shot = async (name, opts = {}) => {
  if (ONLY.length && !ONLY.includes(name)) return;
  // a toast in a marketing shot is a screenshot of the app, not of the product
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await wait(opts.settle ?? 3200);
  const target = opts.selector ? await page.$(opts.selector) : page;
  if (!target) { console.log(`MISS ${name}: no ${opts.selector}`); return; }
  const path = `${OUT}/${name}.png`;
  await target.screenshot({ path });
  console.log(`shot ${name} -> ${path}`);
};

await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 2 });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await wait(2600);

/* 1. Dashboard: the flagship. Top bar down to the tasks and stock cards, no sidebar. */
if (!ONLY.length || ONLY.includes('dashboard-1440')) {
  await go(1440, 900);
  const box = await page.evaluate(() => {
    const area = document.querySelector('.main-area');
    const kids = [...area.querySelectorAll(':scope > *')];
    const bottom = Math.max(...kids.map((k) => k.getBoundingClientRect().bottom));
    const top = area.getBoundingClientRect().top;
    return { x: area.getBoundingClientRect().left, y: 0, width: area.getBoundingClientRect().width, height: Math.ceil(bottom - top + 24) };
  });
  await page.screenshot({ path: `${OUT}/dashboard-1440.png`, clip: { x: box.x, y: box.y, width: box.width, height: Math.min(box.height, 900) } });
  console.log('shot dashboard-1440 (clipped to content)');
}
if (!ONLY.length || ONLY.includes('dashboard-390')) {
  await go(390, 844);
  await shot('dashboard-390');
}

/* 2. Point of sale: shift open, three lines in the cart, cash payment. */
const openShift = async (cash) => {
  await clickText('فتح وردية');
  const input = await page.$('.modal input[type=number]');
  if (input) { await input.click({ clickCount: 3 }); await input.type(String(cash)); }
  await clickText('فتح الوردية', '.modal button');
  await wait(600);
};

if (!ONLY.length || ONLY.includes('pos-1440')) {
  await go(1440, 900);
  await clickText('نقطة البيع', '.side-link');
  await wait(900);
  // "لا توجد وردية مفتوحة" contains "وردية مفتوحة": match the empty state, not the phrase
  const hasShift = await page.evaluate(() => !document.body.innerText.includes('لا توجد وردية مفتوحة'));
  if (!hasShift) await openShift(500);
  // three lines in the cart, by product tile: the tiles are the buttons carrying a price
  const added = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('button')].filter((b) => /ج\.م/.test(b.textContent || '') && (b.textContent || '').length > 10);
    tiles.slice(0, 3).forEach((t) => t.click());
    return tiles.length;
  });
  await wait(700);
  console.log(`pos: shift ${hasShift ? 'already open' : 'opened'}, ${added} tiles found`);
  // no focus ring in a marketing shot
  await page.evaluate(() => document.activeElement && document.activeElement.blur());
  await shot('pos-1440');
}

/* 3. Shift close: expected 1,850, counted 1,830, difference minus 20 in the problem colour. */
if (!ONLY.length || ONLY.includes('close-1440')) {
  await go(1440, 900);
  // finish the first shift, then open one at exactly the figure the close dialog needs
  const closeFirst = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'إغلاق الوردية');
    if (!b) return false; b.click(); return true;
  });
  if (closeFirst) {
    await wait(500);
    const inp = await page.$('.modal input[type=number]');
    if (inp) { await inp.click({ clickCount: 3 }); await inp.type('500'); }
    await clickText('إغلاق الوردية', '.modal button');
    await wait(800);
  }
  await openShift(1850);
  await clickText('إغلاق الوردية');
  const counted = await page.$('.modal input[type=number]');
  if (counted) { await counted.click({ clickCount: 3 }); await counted.type('1830'); }
  await wait(400);
  await shot('close-1440', { selector: '.modal' });
}

/* 4. General journal: the invoice writes its own entry and the trial balance closes. */
if (!ONLY.length || ONLY.includes('journal-1440')) {
  await go(1440, 980);
  await clickText('المحاسبة', '.side-link');
  await wait(1200);
  await clickText('اليومية العامة', '.chip, button');
  await wait(900);
  const rows = await page.evaluate(() => document.querySelectorAll('tbody tr').length);
  console.log(`journal: ${rows} rows`);
  await shot('journal-1440', { selector: '.main-area' });
}

/* 5. Branches: two branches, a transfer with a quantity typed, the movement log below. */
if (!ONLY.length || ONLY.includes('transfer-1440')) {
  await go(1440, 1000);
  await clickText('المخازن', '.side-link');
  await wait(1200);
  const opened = await clickText('تحويل بين الفروع', 'button');
  await wait(700);
  const qty = await page.$('.modal input[type=number]');
  if (qty) { await qty.click({ clickCount: 3 }); await qty.type('4'); }
  await wait(400);
  console.log(`transfer: dialog ${opened ? 'open' : 'NOT FOUND'}`);
  await shot('transfer-1440');
}

/* 6. A sales invoice as the customer receives it: the A4 page only, no app around it. */
if (!ONLY.length || ONLY.includes('invoice-a4')) {
  await go(1440, 900);
  await clickText('فواتير المبيعات', '.side-link');
  await wait(1200);
  const opened = new Promise((res) => browser.once('targetcreated', (t) => res(t)));
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').trim() === 'طباعة');
    if (!b) return false; b.click(); return true;
  });
  if (clicked) {
    const target = await opened;
    const popup = await target.page();
    await wait(1500);
    await popup.setViewport({ width: 794, height: 1123, deviceScaleFactor: 2 });
    await wait(800);
    await popup.screenshot({ path: `${OUT}/invoice-a4.png`, fullPage: true });
    console.log('shot invoice-a4');
  } else console.log('MISS invoice-a4: no print button');
}

console.log('done');
await browser.close();
