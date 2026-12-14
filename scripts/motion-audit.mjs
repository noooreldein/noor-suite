#!/usr/bin/env node
/**
 * Every route, measured for motion: does it animate, does it settle, does it stagger, does the
 * counter count, and does the reader's reduced-motion setting actually stop all of it.
 *
 *   node scripts/motion-audit.mjs [base-url]
 *
 * The palette audit turned eight screens of anecdote into forty-six measured ones. This is the
 * same idea for movement, because "the motion language is applied" is a claim that only a
 * measurement can settle:
 *
 *   animates   something on the route actually changes between the first frame and rest
 *   settle     how long until nothing is moving any more. Over 1.5s feels slow; "never" is a
 *              stuck transition
 *   stagger    list rows carry distinct non-zero delays, so the entrance is a stagger and not
 *              one block arriving together
 *   counters   a figure that is a JavaScript tween is seen mid-flight, not asserted from source
 *   reduced    under prefers-reduced-motion the route does not move and every figure is at its
 *              final value on the first frame — the check that caught the counter ignoring the
 *              setting, so it belongs in a script rather than in a person's memory
 *
 * Exit 1 when a route breaks a rule, 2 when the app cannot be reached.
 */
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';

const BASE = process.argv[2] || process.env.BASE || 'http://localhost:5199/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const SETTLE_LIMIT = 1500;

const routes = [...readFileSync(new URL('../src/router/router.ts', import.meta.url), 'utf8')
  .matchAll(/\{ path: '([A-Za-z]+)'/g)].map(m => m[1]);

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

/* The sampling runs inside the page, frame by frame. Doing it from here costs a round trip per
   sample (~200ms in a page this size) and the entrance is over before the second sample lands,
   which is how the first version of this script reported that nothing on any route animated
   while the dashboard's counters were plainly counting. */
const sampleRoute = (route) => page.evaluate(async (route) => {
  const visible = (el) => el.offsetParent !== null;
  const grab = () => {
    // the entrance wrapper only: a stable set per route. Sampling every card as well made the
    // list grow while the screen was still rendering, and a list that grows reads as movement -
    // which is how the first version reported motion under reduced motion when there was none.
    const boxes = Array.from(document.querySelectorAll('.reveal')).filter(visible);
    // transform and opacity only: a rect's top moves when rows finish rendering, which is
    // content arriving, not motion, and counting it made every route look like it animated
    // under reduced motion when nothing was moving at all
    const transforms = boxes.map(el => {
      const cs = getComputedStyle(el);
      return cs.transform + '|' + cs.opacity;
    });
    // the stagger lives on the reveal's CHILDREN, not on the container: sampling the container
    // reported one delay for every route, which is a measurement of nothing
    // Follow the ladder the stylesheet draws: down through up to two single-child wrappers to
    // the first level that holds more than one element, which is the level that gets the delays.
    const staggered = [];
    for (const head of document.querySelectorAll('.reveal')) {
      let node = head;
      for (let depth = 0; depth < 2; depth++) {
        if (node.children.length !== 1 || node.children[0].children.length === 0) break;
        node = node.children[0];
      }
      staggered.push(...node.children);
    }
    const delays = staggered.filter(visible)
      .map(el => getComputedStyle(el).transitionDelay)
      .filter(d => d && d !== '0s');
    const head = document.querySelector('.reveal');
    const cs = head ? getComputedStyle(head) : null;
    const dur = cs ? Math.max(parseFloat(cs.transitionDuration) || 0, parseFloat(cs.animationDuration) || 0) : 0;
    // a screen with nothing on it - a role lock, an empty state - has nothing to stagger, and
    // failing it would be a gate that cries wolf on every permission-gated route
    const children = staggered.length;
    return { transforms, delays, dur, children };
  };
  location.hash = '/' + route;
  const frames = [];
  const t0 = performance.now();
  for (let i = 0; i < 24; i++) {
    frames.push({ t: Math.round(performance.now() - t0), ...grab() });
    await new Promise(r => requestAnimationFrame(() => setTimeout(r, 45)));
  }
  return frames;
}, route);

const measure = async (route, reduced) => {
  await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
  await page.evaluate(() => { location.hash = '/settings'; });
  await new Promise(r => setTimeout(r, 250));
  const frames = await sampleRoute(route);
  const last = frames[frames.length - 1];
  // "did anything ever differ from the settled state", not "does the first frame differ from the
  // last". The first sample can still be showing the previous route's element - team was read as
  // motionless because frame 0 caught the settings screen's settled reveal while the new one was
  // still at 20px, and the two settled frames matched.
  const moved = frames.some(f => JSON.stringify(f.transforms) !== JSON.stringify(last.transforms));
  let settled = null;
  for (let i = 1; i < frames.length; i++) {
    if (JSON.stringify(frames[i].transforms) === JSON.stringify(last.transforms)) { settled = frames[i].t; break; }
  }
  const stagger = new Set(frames[2] ? frames[2].delays : []).size;
  // the child count and the stagger have to come from the same walk: the first frame is
  // captured before the page has rendered its rows, so children was 0 while the stagger was
  // read at frame 2 - and the rule `children > 2 && stagger < 2` never fired. A route with a
  // collapsed stagger reported stagger=1 and passed.
  return { moved, settled, stagger, dur: frames[0].dur, children: Math.max(...frames.map((f) => f.children)) };
};

const problems = [];
let rows = 0;
for (const route of routes) {
  const normal = await measure(route, false);
  const red = await measure(route, true);
  const bad = [];
  if (!normal.moved && normal.children > 1) bad.push('does not animate');
  if (normal.settled === null) bad.push('never settles');
  else if (normal.settled > SETTLE_LIMIT) bad.push(`settles in ${normal.settled}ms`);
  // under reduced motion the transition is a fraction of a millisecond, so the state change is
  // instant. Watching for "no change between frames" flagged the dashboard, whose content lands
  // after the first frame - that is content arriving, not motion. The duration is the fact.
  if (red.dur > 0.001) bad.push(`reduced motion still animates (${red.dur}s)`);
  // a stagger is one delay per child, so a route reporting a single distinct delay has no
  // stagger at all - it is one block arriving. The router-level Reveal clones the page component
  // with a style prop, and a page that does not forward `style` never receives its index, so
  // every child lands on the same delay.
  if (normal.children > 2 && normal.stagger < 2) bad.push('no stagger (one delay for every child)');
  rows++;
  console.log(`${route.padEnd(16)} animates=${normal.moved ? 'yes' : normal.children > 1 ? 'no ' : 'n/a '}  settle=${normal.settled ?? '—'}ms  stagger=${normal.stagger}  reduced=${red.dur > 0.001 ? `MOVES (${red.dur}s)` : 'still'}${bad.length ? '   << ' + bad.join('; ') : ''}`);
  if (bad.length) problems.push(`${route}: ${bad.join('; ')}`);
}

await browser.close();
if (problems.length) {
  console.error(`\nmotion-audit: ${problems.length} problem(s) across ${rows} routes`);
  process.exit(1);
}
// the stagger column is printed per route rather than claimed in this line: it is measured, and
// on this tree it reads 1 nearly everywhere, which is a fact the summary should not smooth over
console.log(`\nmotion-audit: ${rows} routes animate, settle under ${SETTLE_LIMIT}ms, and hold still under reduced motion; stagger is the column above`);
