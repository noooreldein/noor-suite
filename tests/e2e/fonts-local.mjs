/**
 * The app renders Arabic in a face it ships, not one it hopes for.
 *
 *   node tests/e2e/fonts-local.mjs http://127.0.0.1:8099/
 *
 * Fails if the page reaches a font CDN at all, if the Arabic or mono face is not
 * actually loaded after document.fonts.ready, or if the stylesheet that declares the
 * faces is missing. An offline machine, the desktop build and any network that blocks
 * Google all fall back to system-ui otherwise, and system-ui at 12px is where ة and ه
 * stop being different letters.
 */
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || 'http://127.0.0.1:8099/';
const SHOT = process.argv[3] || '';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });

const requests = [];
page.on('request', (r) => requests.push(r.url()));
page.on('response', (r) => {
  const u = r.url();
  if (/\.woff2(\?|$)/.test(u)) requests.push(`FONT ${r.status()} ${u}`);
});

await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await page.evaluate(() => document.fonts.ready);
await new Promise((r) => setTimeout(r, 1200));

const external = requests.filter((u) => /fonts\.(googleapis|gstatic)\.com/.test(u));
const fontResponses = requests.filter((u) => u.startsWith('FONT '));
const badFonts = fontResponses.filter((u) => !u.startsWith('FONT 200'));

const loaded = await page.evaluate(() => ({
  plex: document.fonts.check('16px "IBM Plex Sans Arabic"'),
  plexBold: document.fonts.check('700 16px "IBM Plex Sans Arabic"'),
  mono: document.fonts.check('16px "JetBrains Mono"'),
  sheet: [...document.querySelectorAll('link[rel=stylesheet]')].map((l) => l.href).filter((h) => h.includes('fonts')),
  bodyFamily: getComputedStyle(document.body).fontFamily,
}));

let fails = 0;
const check = (ok, label, detail = '') => {
  if (!ok) fails++;
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`);
};

check(external.length === 0, 'no request to a font CDN', external.join(' '));
check(loaded.sheet.length > 0, 'the local font stylesheet is linked', loaded.sheet.join(' '));
check(fontResponses.length > 0, 'woff2 files were fetched from the app itself', `${fontResponses.length} responses`);
check(badFonts.length === 0, 'every woff2 came back 200', badFonts.join(' '));
check(loaded.plex, 'IBM Plex Sans Arabic 400 is loaded');
check(loaded.plexBold, 'IBM Plex Sans Arabic 700 is loaded');
check(loaded.mono, 'JetBrains Mono is loaded');
check(/IBM Plex Sans Arabic/.test(loaded.bodyFamily), 'body asks for it first', loaded.bodyFamily);

if (SHOT) await page.screenshot({ path: SHOT });
console.log(`${fails === 0 ? 'ok' : 'FAILED'}: ${fails} of 8 checks failed`);
await browser.close();
process.exit(fails ? 1 : 0);
