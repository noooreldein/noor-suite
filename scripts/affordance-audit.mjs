#!/usr/bin/env node
/**
 * Three measurements a browser has to make, per route and per width.
 *
 *   node scripts/affordance-audit.mjs [base-url]
 *
 * 1. overflow — does a row container's content stick out of its own box, on either edge?
 *    `scrollWidth - clientWidth` is not the test: in RTL the inline-start edge is the right
 *    edge, and that edge is not scrollable, so the difference reports 0 while a row overflows
 *    by tens of pixels. The check here measures the children's own rects against the parent's
 *    content box, both sides, which works in either direction.
 * 2. filled danger in a row — the destructive action that must never be a filled button inside
 *    a table row. Counted per route, so "we swept it" is a number and not a memory.
 * 3. pointer-only controls — anything that shows a pointer cursor and answers a click but is
 *    not in the tab order. A control only a mouse can reach is not reachable.
 *
 * Exit 1 when a route overflows or carries a filled row-destructive button. Pointer-only
 * controls are printed but not failed here: some are legitimate wrappers, and the number is
 * what a reader needs first.
 */
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';

const BASE = process.argv[2] || process.env.BASE || 'http://localhost:5199/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const WIDTHS = [1440, 1366, 1280];
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const routes = [...readFileSync(new URL('../src/router/router.ts', import.meta.url), 'utf8')
  .matchAll(/\{ path: '([A-Za-z]+)'/g)].map(m => m[1]);

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
page.on('pageerror', () => {});
await page.setViewport({ width: 1440, height: 900 });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
try {
  await page.waitForSelector('.onb-guest', { timeout: 15000 });
  await page.click('.onb-guest'); await sleep(900);
  await page.click('.onb-seed');
} catch { /* already inside */ }
for (let i = 0; i < 30; i++) { await sleep(400); if (await page.evaluate(() => !!document.querySelector('.dash'))) break; }

const measure = () => page.evaluate(() => {
  const results = { overflow: [], danger: 0, pointerOnly: 0, pointerSamples: [] };
  const px = (v) => Math.round(v);

  // 1. overflow, measured on the children's rects against the parent's content box
  const containers = [...document.querySelectorAll('main div, main section, main table, main ul')];
  for (const box of containers) {
    if (box.children.length === 0) continue;
    const cs = getComputedStyle(box);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (!/^(auto|scroll)$/.test(cs.overflowX) && box.scrollWidth > box.clientWidth + 2) {
      // a scroller that is meant to scroll is not an overflow defect; this branch only skips
      // the wrappers that already declare themselves
    }
    const r = box.getBoundingClientRect();
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const left = r.left + padL + (parseFloat(cs.borderLeftWidth) || 0);
    const right = r.right - padR - (parseFloat(cs.borderRightWidth) || 0);
    let minLeft = Infinity;
    let maxRight = -Infinity;
    for (const c of box.children) {
      const cr = c.getBoundingClientRect();
      if (cr.width === 0 && cr.height === 0) continue;
      minLeft = Math.min(minLeft, cr.left);
      maxRight = Math.max(maxRight, cr.right);
    }
    if (!Number.isFinite(minLeft)) continue;
    const overStart = px(left - minLeft);   // inline-start edge (right in RTL)
    const overEnd = px(maxRight - right);
    const worst = Math.max(overStart, overEnd);
    if (worst > 2) {
      results.overflow.push({ cls: String(box.className).slice(0, 34) || box.tagName.toLowerCase(), start: Math.max(0, overStart), end: Math.max(0, overEnd) });
    }
  }

  // 2. a filled destructive button inside a table row
  results.danger = document.querySelectorAll('tbody .btn-danger, tr .btn-danger, tr button.btn-danger').length;

  // 3. a number field that clips its own value. A type=number input reserves room for the
  //    spinner, and in a tight column that reserve eats the first glyph: the restaurant's price
  //    field read «٢20» for 220 with scrollWidth 40 in a 36px content box. A number that reads
  //    wrong on a till is worse than a blank one, because nothing looks broken.
  results.clippedNumbers = [];
  for (const el of document.querySelectorAll('input[type="number"]')) {
    if (el.getClientRects().length === 0) continue;
    if (el.scrollWidth > el.clientWidth + 1 && el.value !== '') {
      results.clippedNumbers.push({ v: el.value, box: el.clientWidth, need: el.scrollWidth });
    }
  }

  // 4. pointer-only controls: a click cursor on something outside the tab order
  const focusable = (el) => el.tabIndex >= 0 || /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
  for (const el of document.querySelectorAll('main *')) {
    const cs = getComputedStyle(el);
    if (cs.cursor !== 'pointer') continue;
    if (focusable(el)) continue;
    if (el.getClientRects().length === 0) continue;
    // a span with a pointer cursor inside a button is the button's own decoration, not a
    // control of its own: only count something no focusable ancestor answers for
    if (el.closest('button, a[href], [tabindex], label, select, summary')) continue;
    results.pointerOnly++;
    if (results.pointerSamples.length < 3) results.pointerSamples.push(el.tagName.toLowerCase() + '.' + String(el.className).slice(0, 22));
  }
  return results;
});

const problems = [];
const rows = [];
for (const width of WIDTHS) {
  await page.setViewport({ width, height: 900 });
  for (const route of routes) {
    await page.evaluate((r) => { location.hash = '/' + r; }, route);
    await sleep(650);
    const m = await measure();
    const worst = m.overflow.sort((a, b) => (b.start + b.end) - (a.start + a.end))[0];
    rows.push({ width, route, overflow: worst ? worst.start + worst.end : 0, worst, danger: m.danger, pointer: m.pointerOnly, samples: m.pointerSamples, clipped: m.clippedNumbers });
    if (worst) problems.push(`${route}@${width}: overflows by ${worst.start + worst.end}px (start ${worst.start}, end ${worst.end}) on .${worst.cls}`);
    if (m.danger) problems.push(`${route}@${width}: ${m.danger} filled destructive button(s) inside a row`);
  }
}

console.log('route            ' + WIDTHS.map(w => `${w}`.padStart(9)).join('') + '   danger  pointer-only');
for (const route of routes) {
  const cells = WIDTHS.map(w => {
    const r = rows.find(x => x.width === w && x.route === route);
    return `${r.overflow ? r.overflow + 'px' : 'ok'}`.padStart(9);
  }).join('');
  const any = rows.filter(x => x.route === route);
  console.log(`${route.padEnd(16)}${cells}  ${String(any.reduce((s, x) => s + x.danger, 0)).padStart(6)}  ${String(Math.max(...any.map(x => x.pointer))).padStart(12)}`);
}

await browser.close();
const pointerTotal = rows.reduce((s, r) => s + r.pointer, 0);
const clipped = rows.filter((r) => r.clipped.length);
const worstPointer = rows.slice().sort((a, b) => b.pointer - a.pointer)[0];
console.log(`number fields clipping their value: ${clipped.length} route-width(s)` + (clipped.length ? ` — ${clipped.map((r) => `${r.route}@${r.width}: ${r.clipped.length} (e.g. «${r.clipped[0].v}» needs ${r.clipped[0].need}px in ${r.clipped[0].box}px)`).join('; ')}` : ''));
if (worstPointer && worstPointer.pointer > 3) console.log(`most pointer-only controls: ${worstPointer.route}@${worstPointer.width} = ${worstPointer.pointer} — e.g. ${worstPointer.samples.join(', ')}`);
if (problems.length) {
  console.error(`\naffordance-audit: ${problems.length} problem(s) across ${rows.length} route-widths`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`\naffordance-audit: ${rows.length} route-widths, no container overflows its own box on either edge, no filled destructive button in a row`);
console.log(`pointer-only controls seen across all route-widths: ${pointerTotal} (printed per route above; not failed - a pointer cursor on a wrapper is not a defect, and the number is what a reader needs first)`);
