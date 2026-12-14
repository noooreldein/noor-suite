#!/usr/bin/env node
/**
 * Every route, measured: fills, figure inks, the accent, and indigo.
 *
 *   node scripts/surface-audit.mjs [base-url]
 *
 * A measurement of eight screens is an anecdote. The list the work is judged by is "one
 * palette across every interface and one filled accent per screen", and the only honest way to
 * say whether that is true is to walk every route the router knows and print a line for each.
 *
 * For each route, at 1440 and at 390:
 *   fills    buttons whose computed background is the petrol fill. One is the rule; more than
 *            one means a second element is competing for the same signal.
 *   inks     figure values whose computed colour is neither the ordinary ink nor one of the
 *            three state colours. Colour means work to do, so a figure in a decorative hue is
 *            a figure claiming to be a job.
 *   petrol   the accent is actually on the screen (a route that renders nothing would otherwise
 *            pass every rule by being empty).
 *   indigo   the old palette. Any pixel of it is a surface that was missed.
 *
 * Exit 1 when any route breaks a rule, 2 when the app cannot be reached.
 */
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';

const BASE = process.argv[2] || process.env.BASE || 'http://localhost:5199/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const routes = [...readFileSync(new URL('../src/router/router.ts', import.meta.url), 'utf8')
  .matchAll(/\{ path: '([A-Za-z]+)'/g)].map(m => m[1]);

const PETROL = 'rgb(13, 90, 107)';
const INK = ['rgb(17, 24, 39)', 'rgb(107, 114, 128)'];   // --ink and --soft: both are ink
const STATE = ['rgb(22, 163, 74)', 'rgb(217, 119, 6)', 'rgb(220, 38, 38)',
  'rgb(22, 101, 52)', 'rgb(146, 64, 14)', 'rgb(185, 28, 28)'];

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
page.on('pageerror', () => {});

await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
try {
  await page.waitForSelector('.onb-guest', { timeout: 20000 });
  await page.click('.onb-guest'); await sleep(900);
  await page.click('.onb-seed');
} catch { /* already inside */ }
for (let i = 0; i < 30; i++) { await sleep(400); if (await page.evaluate(() => !!document.querySelector('.dash'))) break; }

const problems = [];
let rows = 0;
for (const width of [1440, 390]) {
  await page.setViewport({ width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1 });
  for (const route of routes) {
    await page.evaluate(r => { location.hash = '/' + r; }, route);
    await sleep(1100);
    const m = await page.evaluate((petrol, ink, state) => {
      const visible = (el) => el.offsetParent !== null && getComputedStyle(el).display !== 'none';
      const fills = Array.from(document.querySelectorAll('button, .btn, [role="button"]'))
        .filter(el => visible(el) && getComputedStyle(el).backgroundColor === petrol)
        .map(el => (el.textContent || '').trim().slice(0, 20));
      const figures = Array.from(document.querySelectorAll('.stat-value, .kpi-value, .mono, .big, strong, b'))
        .filter(el => visible(el) && /\d/.test(el.textContent || ''))
        .map(el => getComputedStyle(el).color);
      const decorative = [...new Set(figures.filter(c => !ink.includes(c) && !state.includes(c)))];
      return { fills, decorative, hasText: (document.body.innerText || '').trim().length > 40 };
    }, PETROL, INK, STATE);
    const px = await page.evaluate(() => {
      // sample the live DOM instead of the screenshot: cheap and enough for two colours
      const near = (r, g, b, t, tol = 26) => Math.abs(r - t[0]) <= tol && Math.abs(g - t[1]) <= tol && Math.abs(b - t[2]) <= tol;
      const INDIGO = [[79,70,229],[99,102,241],[129,140,248],[67,56,202]];
      let petrol = 0, indigo = 0;
      for (const el of document.querySelectorAll('*')) {
        const s = getComputedStyle(el);
        for (const prop of ['backgroundColor', 'color', 'borderTopColor']) {
          const v = s[prop];
          const mm = /rgba?\((\d+), (\d+), (\d+)/.exec(v);
          if (!mm) continue;
          const c = [+mm[1], +mm[2], +mm[3]];
          if (near(c[0], c[1], c[2], [13, 90, 107])) petrol++;
          else if (INDIGO.some(t => near(c[0], c[1], c[2], t))) indigo++;
        }
      }
      return { petrol, indigo };
    });

    rows++;
    const bad = [];
    if (m.fills.length > 1) bad.push(`${m.fills.length} fills (${m.fills.join(' | ')})`);
    if (m.decorative.length) bad.push(`decorative ink ${m.decorative.join(',')}`);
    if (!m.hasText) bad.push('empty screen');
    if (px.indigo > 0) bad.push(`${px.indigo} indigo declarations`);
    if (px.petrol === 0) bad.push('no accent on screen');
    console.log(`${route.padEnd(16)} ${String(width).padStart(4)}  fills=${m.fills.length}  accent=${px.petrol}  indigo=${px.indigo}${bad.length ? '   << ' + bad.join('; ') : ''}`);
    if (bad.length) problems.push(`${route}@${width}: ${bad.join('; ')}`);
  }
}

await browser.close();
if (problems.length) {
  console.error(`\nsurface-audit: ${problems.length} problem(s) across ${rows} route-widths`);
  process.exit(1);
}
console.log(`\nsurface-audit: ${rows} route-widths, one accent, one fill, no decorative figure inks, no indigo`);
