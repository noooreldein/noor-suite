#!/usr/bin/env node
/**
 * The nav pill, measured rather than looked at.
 *
 * The number that matters is not "does it move" but "do the two edges move at different
 * speeds": the leading edge is 0.36s power3.out and the trailing edge 0.55s power3.inOut, so
 * part way through a move the two clipped elements must disagree. A single transition would
 * show identical insets at every sample, which looks fine in a screenshot and is the wrong
 * motion.
 *
 *   BASE=http://127.0.0.1:8099/ node tests/e2e/pill-probe.mjs
 * Needs puppeteer-core and Chrome (CHROME=/usr/bin/google-chrome).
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
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900 });
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
await new Promise((r) => setTimeout(r, 2500));

const atRest = await page.evaluate(() => {
  const lead = document.querySelector('.nav-pill-lead');
  const trail = document.querySelector('.nav-pill-trail');
  return {
    lead: lead ? getComputedStyle(lead).clipPath : null,
    trail: trail ? getComputedStyle(trail).clipPath : null,
    leadDur: lead ? getComputedStyle(lead).transitionDuration : null,
    trailDur: trail ? getComputedStyle(trail).transitionDuration : null,
    active: document.querySelector('.side-link.active')?.textContent ?? null,
  };
});
check(!!atRest.lead, 'the nav renders a pill', atRest.lead ?? 'none');
check(atRest.leadDur === '0.36s' && atRest.trailDur === '0.55s',
  'the two edges carry the tokens: 0.36s leading, 0.55s trailing',
  `${atRest.leadDur} / ${atRest.trailDur}`);
check(atRest.lead === atRest.trail, 'at rest both edges are clipped to the same band', atRest.lead);

// Move the pill: click a link four rows below the active one, then sample both edges.
await page.evaluate(() => {
  const links = [...document.querySelectorAll('.side-link')];
  const active = links.findIndex((l) => l.classList.contains('active'));
  const target = links[Math.min(links.length - 1, active + 4)];
  window.__pill = [];
  const t0 = performance.now();
  target.click();
  const tick = () => {
    const lead = document.querySelector('.nav-pill-lead');
    const trail = document.querySelector('.nav-pill-trail');
    if (lead && trail) {
      window.__pill.push({
        t: Math.round(performance.now() - t0),
        lead: getComputedStyle(lead).clipPath,
        trail: getComputedStyle(trail).clipPath,
      });
    }
    if (performance.now() - t0 < 800) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
});
await new Promise((r) => setTimeout(r, 1200));
const samples = await page.evaluate(() => window.__pill);

const insetTop = (s) => {
  const m = s.match(/inset\(([-0-9.]+)px/);
  return m ? Number(m[1]) : null;
};
const disagree = samples.filter((s) => insetTop(s.lead) !== insetTop(s.trail));
check(samples.length > 10, 'the move was sampled', `${samples.length} frames`);
check(disagree.length > 0, 'the two edges move at different speeds rather than as one block',
  `${disagree.length} frames disagree`);
const mid = disagree[0];
check(!!mid, 'with the leading edge ahead of the trailing one',
  mid ? `at ${mid.t}ms lead ${insetTop(mid.lead)}px, trail ${insetTop(mid.trail)}px` : 'none');
const last = samples[samples.length - 1];
check(insetTop(last.lead) === insetTop(last.trail), 'and they settle on the same band',
  `lead ${insetTop(last.lead)}px, trail ${insetTop(last.trail)}px`);

await page.screenshot({ path: path.join(SHOTS, 'pill-1440.png') });
await browser.close();

const failed = results.filter((r) => !r.ok).length;
console.log(`\npill-probe: ${failed ? `FAILED — ${failed} check(s) failed` : 'all checks passed'}`);
process.exit(failed ? 1 : 0);
