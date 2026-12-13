/**
 * Layout snapshot: every visible element's box, keyed by its place in the tree.
 *
 *   node tests/e2e/layout-snapshot.mjs http://127.0.0.1:8099/ /tmp/after.json /tmp/after.png
 *
 * A token substitution has to move no layout. Compare two snapshots with
 * tests/e2e/layout-diff.mjs: anything that moved, grew or shrank is listed with the
 * element that changed. Paint changes (radius, shadow, colour) are not layout and do
 * not appear here; that is the point of the split.
 */
import puppeteer from 'puppeteer-core';
import { writeFileSync } from 'node:fs';

const BASE = process.argv[2] || 'http://127.0.0.1:8099/';
const OUT = process.argv[3] || '/tmp/layout.json';
const SHOT = process.argv[4] || '';
const WIDTH = Number(process.env.W || 1440);
const HEIGHT = Number(process.env.H || 900);
const THEME = process.env.THEME || 'light';

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: WIDTH, height: HEIGHT, deviceScaleFactor: 1 });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 2500));
if (THEME === 'dark') {
  await page.evaluate(() => document.documentElement.setAttribute('data-theme', 'dark'));
  await new Promise((r) => setTimeout(r, 400));
}

const boxes = await page.evaluate(() => {
  const out = {};
  const walk = (el, path) => {
    const r = el.getBoundingClientRect();
    if (r.width > 0 && r.height > 0 && getComputedStyle(el).visibility !== 'hidden') {
      const key = `${path} ${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.trim().split(/\s+/).join('.') : ''}`;
      out[key] = [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height)];
    }
    [...el.children].forEach((c, i) => walk(c, `${path}/${i}`));
  };
  walk(document.body, '');
  return out;
});

writeFileSync(OUT, JSON.stringify({ url: BASE, width: WIDTH, height: HEIGHT, theme: THEME, boxes }, null, 0));
if (SHOT) await page.screenshot({ path: SHOT, fullPage: false });
console.log(`${Object.keys(boxes).length} boxes at ${WIDTH}x${HEIGHT} ${THEME} -> ${OUT}${SHOT ? ' + ' + SHOT : ''}`);
await browser.close();
