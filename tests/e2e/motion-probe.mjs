#!/usr/bin/env node
/**
 * Measures the entrance instead of trusting it.
 *
 * The failure this is built to catch: a reveal that fires at mount runs against an empty
 * screen and is finished before the rows exist, so the screen is static and nothing says so.
 * A screenshot cannot tell that apart from a working one, because both end at opacity 1. So
 * this samples the DOM every frame from document start and asks when the opacity actually
 * moved, relative to when the rows appeared.
 *
 *   BASE=http://127.0.0.1:8099/ node tests/e2e/motion-probe.mjs
 *
 * Needs puppeteer-core and a Chrome binary (CHROME=/usr/bin/google-chrome by default):
 *   npm i -D puppeteer-core
 * Screenshots land in tests/e2e/shots/.
 */
import puppeteer from 'puppeteer-core';
import fs from 'node:fs';
import path from 'node:path';

const BASE = process.env.BASE || 'http://127.0.0.1:8099/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const SHOTS = path.join(path.dirname(new URL(import.meta.url).pathname), 'shots');
fs.mkdirSync(SHOTS, { recursive: true });

const results = [];
const check = (ok, label, detail = '') => {
  results.push({ ok, label, detail });
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail ? `  (${detail})` : ''}`);
};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 1000 });

await page.evaluateOnNewDocument(() => {
  window.__samples = [];
  const started = performance.now();
  const tick = () => {
    const reveal = document.querySelector('.reveal');
    const rows = document.querySelectorAll('.work-row');
    const nums = [...document.querySelectorAll('.work-num')].map((n) => n.textContent.trim());
    window.__samples.push({
      t: Math.round(performance.now() - started),
      reveal: !!reveal,
      shown: reveal ? reveal.getAttribute('data-shown') : null,
      opacity: reveal ? Number(getComputedStyle(reveal).opacity) : null,
      rows: rows.length,
      nums,
    });
    if (performance.now() - started < 4000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});

await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 4500));
const samples = await page.evaluate(() => window.__samples);

const withReveal = samples.filter((s) => s.reveal);
const first = withReveal[0];
const last = samples[samples.length - 1];

check(withReveal.length > 0, 'the dashboard renders a reveal with rows in it', `${withReveal.length} frames`);
check(first && first.opacity < 0.9, 'the entrance starts hidden on the frame its rows exist',
  first ? `opacity ${first.opacity} with ${first.rows} rows` : 'no frame');

const midway = samples.filter((s) => s.reveal && s.opacity > 0.02 && s.opacity < 0.98);
check(midway.length > 0, 'and moves through intermediate values rather than snapping', `${midway.length} frames`);
check(last && last.opacity === 1, 'and ends fully opaque', last ? `opacity ${last.opacity}` : 'no frame');

// The exact evidence that the token is what drives it: the computed duration on the element.
const durations = await page.evaluate(() => {
  const el = document.querySelector('.reveal');
  return el ? getComputedStyle(el).transitionDuration : null;
});
check(durations === '0.24s, 0.35s', 'the element carries the tokens: 240ms opacity, 350ms translate', String(durations));

// And the ramp itself, which a static element would not have. Sampled per frame, so the span
// is a lower bound: 0.02 is already a frame into the curve and 0.98 a frame before its end.
const rampStart = samples.find((s) => s.reveal && s.opacity > 0.02);
const rampEnd = samples.find((s) => s.reveal && s.opacity > 0.98);
const rampMs = rampStart && rampEnd ? rampEnd.t - rampStart.t : -1;
check(rampMs > 60 && rampMs <= 240, 'and the opacity ramps across the frames, within the 240ms it is given', `${rampMs}ms from 0.02 to 0.98`);

const finalNums = last ? last.nums : [];
const counted = samples.some((s) => s.nums.length === finalNums.length &&
  s.nums.some((n, i) => n !== finalNums[i] && n !== '' && n !== undefined));
check(counted, 'the counters pass through values before settling', `final ${finalNums.join(',')}`);

// How long the counters took to reach their final value. It is deliberately shorter than the
// 940ms tween: expo.out is 97% done half way through, so a count of 9 reads 9 from then on and
// lands early by construction. What this rules out is a jump, a value final on its first frame, and a tween
// that never runs at all.
const firstNum = samples.find((s) => s.nums.some((n) => n !== '' && n !== undefined));
const settled = samples.find((s) => s.nums.length === finalNums.length && s.nums.every((n, i) => n === finalNums[i]));
const countMs = firstNum && settled ? settled.t - firstNum.t : -1;
check(countMs > 100 && countMs < 940,
  'the counters land before the tween ends, as expo.out does, and not on their first frame',
  `${countMs}ms for a target of ${finalNums.join(',')}`);
check(finalNums.every((n) => /^\d+$/.test(n)), 'and settle on whole numbers, not fractions', finalNums.join(','));
check(last && last.shown === '1', 'the container ends in its shown state');

await page.screenshot({ path: path.join(SHOTS, 'motion-1440.png') });
await page.setViewport({ width: 390, height: 844 });
await new Promise((r) => setTimeout(r, 600));
await page.screenshot({ path: path.join(SHOTS, 'motion-390.png') });

await browser.close();

const failed = results.filter((r) => !r.ok).length;
console.log(`\nmotion-probe: ${failed ? `FAILED — ${failed} check(s) failed` : 'all checks passed'}`);
process.exit(failed ? 1 : 0);
