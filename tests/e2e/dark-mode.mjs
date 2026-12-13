/**
 * Dark mode is a rendering fact, not a selector.
 *
 *   node tests/e2e/dark-mode.mjs http://127.0.0.1:8099/
 *
 * A stylesheet can carry a [data-theme='dark'] block that never applies, and a grep for
 * the selector passes it. This switches the theme the way a user does and reads the
 * computed background, so a dark block that is never reached fails here. It exists
 * because a canonical token block that carried only the state pairs silently stripped
 * the surfaces out of dark mode, and nothing caught it but a test reading a surface.
 */
import puppeteer from 'puppeteer-core';

const BASE = process.argv[2] || 'http://127.0.0.1:8099/';
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 2000));

const read = () => page.evaluate(() => ({
  theme: document.documentElement.dataset.theme,
  body: getComputedStyle(document.body).backgroundColor,
  card: (() => { const c = document.querySelector('.card'); return c ? getComputedStyle(c).backgroundColor : 'none'; })(),
  ink: getComputedStyle(document.body).color,
}));

const light = await read();
const toggled = await page.evaluate(() => {
  const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('الوضع الليلي'));
  if (!b) return false;
  b.click(); return true;
});
await new Promise((r) => setTimeout(r, 700));
const dark = await read();

let fails = 0;
const check = (ok, label, detail = '') => { if (!ok) fails++; console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? '  (' + detail + ')' : ''}`); };
check(toggled, 'the theme toggle exists and was clicked');
check(dark.theme === 'dark', 'the app switched to dark', `${light.theme} -> ${dark.theme}`);
check(dark.body !== light.body, 'the page background changed', `${light.body} -> ${dark.body}`);
check(dark.card !== light.card && dark.card !== 'none', 'cards have a dark surface', `${light.card} -> ${dark.card}`);
check(dark.ink !== light.ink, 'the ink changed', `${light.ink} -> ${dark.ink}`);
// the surface must actually be dark, not merely different
const lum = (rgb) => { const [r, g, b] = rgb.match(/\d+/g).map(Number); return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255; };
check(lum(dark.body) < 0.2, 'the dark background is dark', `luminance ${lum(dark.body).toFixed(2)}`);
check(lum(light.body) > 0.8, 'the light background is light', `luminance ${lum(light.body).toFixed(2)}`);

console.log(`${fails === 0 ? 'ok' : 'FAILED'}: ${fails} of 7 checks failed`);
await browser.close();
process.exit(fails ? 1 : 0);
