/**
 * A printed invoice renders in the face the app ships, not in Tahoma.
 *
 *   node tests/e2e/print-fonts.mjs http://127.0.0.1:8099/ [/tmp/print.png]
 *
 * The print documents are written into a window that inherits nothing from the app, so
 * naming the family there was a wish: every printed invoice and receipt has rendered in
 * Tahoma while the screen rendered in Plex. This opens a window the way printHTML does,
 * writes a document with the same faces and the same body text, and asks the window
 * whether it actually got the font.
 *
 * The window must be opened by the page, not by the driver: a window opened from the app
 * inherits its origin and may fetch the woff2 same-origin, while a driver-opened page is
 * a different origin and is refused by CORS. That difference is the whole test.
 */
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || 'http://127.0.0.1:8099/';
const SHOT = process.argv[3] || '';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-popup-blocking'],
});
const page = await browser.newPage();
await page.setViewport({ width: 900, height: 700 });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await page.evaluate(() => document.fonts.ready);

const opened = new Promise((res) => browser.once('targetcreated', (t) => res(t)));
await page.evaluate(async () => {
  const base = new URL('fonts/', document.baseURI).href;
  const css = await fetch(`${base}fonts.css`).then((r) => r.text())
    .then((t) => t.replace(/url\(([^)]+)\)/g, (_m, f) => `url(${base}${f})`));
  const w = window.open('', '_blank', 'width=800,height=600');
  w.document.write(`<!DOCTYPE html><html dir="rtl" lang="ar"><head><meta charset="UTF-8"><style>${css}
    body{font-family:'IBM Plex Sans Arabic',Tahoma,sans-serif;font-size:15px;padding:24px}</style></head>
    <body><h1>فاتورة مبيعات</h1><p>خدمة صالة — الكاشير ١٢٣٤٥٦ — الإجمالي 56,487,945.16 ج.م</p></body></html>`);
  w.document.close();
});

const target = await opened;
const popup = await target.page();
await new Promise((r) => setTimeout(r, 1200));
await popup.evaluate(() => document.fonts.ready);

const got = await popup.evaluate(() => ({
  plex: document.fonts.check('15px "IBM Plex Sans Arabic"'),
  family: getComputedStyle(document.body).fontFamily,
  loaded: [...document.fonts].filter((f) => f.status === 'loaded').map((f) => `${f.family} ${f.weight}`),
}));

let fails = 0;
const check = (ok, label, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`);
};
check(got.plex, 'the print window has IBM Plex Sans Arabic loaded', got.loaded.join(', '));
check(/IBM Plex Sans Arabic/.test(got.family), 'the document asks for it first', got.family);

if (SHOT) await popup.screenshot({ path: SHOT });
console.log(`${fails === 0 ? 'ok' : 'FAILED'}: ${fails} of 2 checks failed`);
await browser.close();
process.exit(fails ? 1 : 0);
