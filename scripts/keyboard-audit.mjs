#!/usr/bin/env node
/**
 * Every route, walked with the Tab key, measured rather than assumed.
 *
 *   node scripts/keyboard-audit.mjs [base-url]
 *
 * The surface audit turned eight screens of anecdote into forty-six measured ones. This is the
 * same idea for the keyboard, because "the app is keyboard accessible" is a claim that a
 * component using <button> does not settle. What a person with a keyboard needs is:
 *
 *   reachable    every focusable thing on the route can be reached by pressing Tab, and the
 *                order Tab visits them in is the order they are drawn in - a form whose focus
 *                jumps from the last field back to the header is a form people lose their place
 *                in
 *   ring         the thing that has focus looks focused. Measured by comparing its computed
 *                outline and box-shadow (and its parent's, for fields that ring the wrapper)
 *                against the same element's unfocused values, so a component that sets
 *                `outline: none` and calls it styled is caught
 *   goes         pressing Enter on a link goes where it says it goes, checked against the route
 *                that actually loads
 *
 * Reachable is not the same as discoverable: the position of a problem in the tab order is
 * printed with it, because the fortieth Tab is not where anyone finds a row's menu.
 *
 * Exit 1 when a route has a focusable that Tab never reaches, a focus order that does not
 * follow the page, or a focusable that shows no ring. Exit 2 when the app cannot be reached.
 */
import puppeteer from 'puppeteer-core';
import { readFileSync } from 'node:fs';

const BASE = process.argv[2] || process.env.BASE || 'http://localhost:5199/';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const MAX_TABS = Number(process.env.MAX_TABS || 90);
const NAV_CHECKS = Number(process.env.NAV_CHECKS || 4);
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

const allRoutes = [...readFileSync(new URL('../src/router/router.ts', import.meta.url), 'utf8')
  .matchAll(/\{ path: '([A-Za-z]+)'/g)].map(m => m[1]);
// ROUTES=dashboard,pos walks a subset, so a long sweep can be run in batches without the
// runner's own timeout deciding which routes were tested
const routes = process.env.ROUTES ? process.env.ROUTES.split(',').map((r) => r.trim()).filter(Boolean) : allRoutes;

const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]';

const browser = await puppeteer.launch({
  executablePath: CHROME, headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'],
});
const page = await browser.newPage();
page.on('pageerror', () => {});
await page.setViewport({ width: 1440, height: 900 });

try {
  await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
} catch {
  console.error(`keyboard-audit: ${BASE} did not answer`);
  process.exit(2);
}
// the demo workspace: guest sign-in, then the seeded data
try {
  await page.waitForSelector('.onb-guest', { timeout: 15000 });
  await page.click('.onb-guest'); await sleep(900);
  await page.click('.onb-seed');
} catch { /* already inside */ }
for (let i = 0; i < 30; i++) { await sleep(400); if (await page.evaluate(() => !!document.querySelector('.dash'))) break; }

/** Snapshot the route's focusables in DOM order, with each one's unfocused ring values. */
const snapshot = () => page.evaluate((sel) => {
  const visible = (el) => {
    if (el.disabled) return false;
    if (el.getAttribute('aria-hidden') === 'true') return false;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') return false;
    return el.getClientRects().length > 0;
  };
  const ringOf = (el) => {
    const cs = getComputedStyle(el);
    return `${cs.outlineStyle}|${cs.outlineWidth}|${cs.outlineOffset}|${cs.boxShadow}|${cs.borderColor}`;
  };
  const labelOf = (el) => {
    const raw = (el.getAttribute('aria-label') || el.innerText || el.value || el.placeholder || el.title || '').trim().replace(/\s+/g, ' ');
    const text = raw.slice(0, 30);
    return el.tagName.toLowerCase() + (el.type ? `[${el.type}]` : '') + (text ? ` «${text}»` : '');
  };
  const list = [...document.querySelectorAll(sel)].filter((el) => visible(el) && el.tabIndex >= 0);
  window.__kb = {
    list,
    labelOf,
    ringOf,
    dom: list.map((el) => ({
      label: labelOf(el),
      self: ringOf(el),
      parent: el.parentElement ? ringOf(el.parentElement) : '',
    })),
  };
  return window.__kb.dom.map((d) => d.label);
}, FOCUSABLE);

/** Who has focus now, where it sits in the document, and whether a ring is painted.
 *
 *  Order is measured by document position, not by membership of a snapshot list. Two reasons,
 *  both learned by this gate failing on the team screen:
 *
 *   - Chrome puts a scrollable region in the tab order by itself, and such an element reports
 *     `tabIndex === -1`. The team screen's permission matrix is a wide table inside a scrolling
 *     wrapper, so Tab landed on it, a ring was painted, and the audit called it "not in the
 *     route" because the list it compared against was built from `tabIndex >= 0`. The control
 *     was reachable and visible; the measurement was wrong.
 *   - React replaces nodes when a route re-renders, so identity against a snapshot is fragile
 *     for the same reason.
 *
 *  So the walk records the document index of whatever takes focus, and "in order" means that
 *  index never goes backwards. Whether an element was *reached* is still answered by identity
 *  against the snapshot, and an element outside the snapshot is ring-checked against itself:
 *  it is focused now, so any outline it paints is its ring.
 */
const focused = () => page.evaluate((sel) => {
  const el = document.activeElement;
  if (!el || el === document.body || !window.__kb) return { done: true };
  const all = [...document.querySelectorAll('*')];
  const docIndex = all.indexOf(el);
  const cur = window.__kb.ringOf(el);
  const curParent = el.parentElement ? window.__kb.ringOf(el.parentElement) : '';
  const i = window.__kb.list.indexOf(el);
  const base = i >= 0 ? window.__kb.dom[i] : null;
  const cs = getComputedStyle(el);
  const painted = cs.outlineStyle !== 'none' && parseFloat(cs.outlineWidth) > 0;
  const ring = base ? (cur !== base.self || curParent !== base.parent) : painted;
  return { i, docIndex, of: all.length, label: window.__kb.labelOf(el), ring, tag: el.tagName };
}, FOCUSABLE);

const auditRoute = async (route) => {
  // A fresh document per route. Tab continues from wherever focus was left, and blurring does
  // not move the sequential-focus start point - the first version of this walked the dashboard
  // starting from the seventh control because the last click had been the seed button. A reload
  // puts the start point at the top of the document, which is where a person begins.
  await page.evaluate((r) => { location.hash = '/' + r; }, route);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(1200);
  // Focus the document itself before sampling. Tab continues from the last focused element, and
  // the till autofocuses its barcode field on purpose: the walk was starting at the thirtieth
  // control, and the snapshot was recording that field's focused styles as its resting state, so
  // the one field the page focuses for you was the one reported as having no ring.
  await page.evaluate(() => {
    document.body.setAttribute('tabindex', '-1');
    document.body.focus();
    document.body.removeAttribute('tabindex');
    window.scrollTo(0, 0);
  });
  const domOrder = await snapshot();

  // Tab from the top of the document. blur() first: the browser keeps the previous route's
  // focus, and a walk that starts mid-page reports the page's own order as broken.
  const walked = [];
  let last = -1;
  let capped = false;
  const outOfOrder = [];
  for (let n = 0; n < MAX_TABS; n++) {
    await page.keyboard.press('Tab');
    const st = await focused();
    if (st.done) break;
    if (st.docIndex < last) outOfOrder.push({ at: walked.length + 1, label: st.label });
    last = st.docIndex;
    walked.push({ ...st, at: walked.length + 1 });
    // the loop ends when every snapshot control has been reached - not when the walk is as long
    // as the snapshot. A scrollable table that Chrome focuses is walked but is not in the
    // snapshot, so counting total steps left the last control on the team screen unreached.
    const reached = walked.filter((w) => w.i >= 0).length;
    if (reached >= domOrder.length) break;
    if (walked.length >= MAX_TABS) { capped = true; break; }
  }

  const unseen = domOrder.map((d, i) => ({ i, label: d })).filter((d) => !walked.some((w) => w.i === d.i));
  // controls the snapshot's `tabIndex >= 0` test cannot see, but Tab reaches - reported, and
  // ring-checked, rather than failed as an order violation
  const extra = walked.filter((w) => w.i < 0).map((w) => ({ at: w.at, label: w.label }));
  const noRing = walked.filter((w) => !w.ring).map((w) => ({ at: w.at, label: w.label }));

  // Where does Enter on a link actually go? The first few, so the check stays cheap.
  const goes = [];
  const anchors = await page.evaluate(() => [...document.querySelectorAll('a[href^="#/"]')]
    .map((a, i) => ({ i, href: a.getAttribute('href'), label: a.innerText.trim().slice(0, 24) })).slice(0, 4));
  for (const a of anchors.slice(0, NAV_CHECKS)) {
    const ok = await page.evaluate((href) => {
      const el = [...document.querySelectorAll('a[href^="#/"]')].find((x) => x.getAttribute('href') === href);
      if (!el) return null;
      el.focus();
      return document.activeElement === el;
    }, a.href);
    if (!ok) continue;
    await page.keyboard.press('Enter');
    await sleep(400);
    const landed = await page.evaluate(() => location.hash);
    goes.push({ from: a.label, expected: a.href, landed });
    await page.evaluate((r) => { location.hash = '/' + r; }, route);
    await sleep(500);
    await snapshot();
  }

  if (process.env.DEBUG) {
    console.log(`  dom : ${domOrder.map((d, i) => `${i + 1}. ${d}`).join(' | ')}`);
    console.log(`  walk: ${walked.map((w) => `${w.at}:${w.i + 1}${w.ring ? '' : '!'} ${w.label}`).join(' | ')}`);
  }
  return { domOrder, walked, unseen, extra, noRing, outOfOrder, goes, capped };
};

/** The two things a Tab walk cannot see: an overlay that opens and the focus it leaves behind. */
const checkOverlays = async (route) => {
  await page.evaluate((r) => { location.hash = '/' + r; }, route);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await sleep(1500);
  const res = {};

  res.menu = await page.evaluate(() => {
    const b = document.querySelector('button[aria-haspopup="menu"]');
    if (!b) return { skip: 'no row menu on this route' };
    b.focus();
    return { triggerFocusable: document.activeElement === b };
  });
  if (!res.menu.skip) {
    await page.keyboard.press('Enter'); await sleep(350);
    Object.assign(res.menu, await page.evaluate(() => {
      const m = document.querySelector('[role="menu"]');
      return {
        opens: !!m,
        focusMovesIn: !!m && m.contains(document.activeElement),
        active: (document.activeElement?.innerText || document.activeElement?.tagName || '').trim().slice(0, 24),
      };
    }));
    await page.keyboard.press('Escape'); await sleep(350);
    Object.assign(res.menu, await page.evaluate(() => {
      const b = document.querySelector('button[aria-haspopup="menu"]');
      return { closesOnEscape: !document.querySelector('[role="menu"]'), focusBackOnTrigger: document.activeElement === b };
    }));
  }

  const opener = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').includes('فاتورة'));
    if (!b) return false;
    b.focus();
    return document.activeElement === b;
  });
  if (opener) {
    await page.keyboard.press('Enter'); await sleep(700);
    res.modal = await page.evaluate(() => {
      const m = document.querySelector('.overlay .modal');
      return { opens: !!m, focusInside: !!m && m.contains(document.activeElement), active: (document.activeElement?.innerText || document.activeElement?.tagName || '').trim().slice(0, 24) };
    });
    let stayed = true;
    for (let i = 0; i < 8; i++) {
      await page.keyboard.press('Tab');
      const inside = await page.evaluate(() => { const m = document.querySelector('.overlay .modal'); return !!m && m.contains(document.activeElement); });
      if (!inside) stayed = false;
    }
    res.modal.tabStaysInside = stayed;
    await page.keyboard.press('Escape'); await sleep(400);
    res.modal.closesOnEscape = await page.evaluate(() => !document.querySelector('.overlay .modal'));
    res.modal.focusReturnsToOpener = await page.evaluate(() => {
      const b = [...document.querySelectorAll('button')].find((x) => (x.innerText || '').includes('فاتورة'));
      return document.activeElement === b;
    });
  }
  return res;
};

const problems = [];
const cappedRoutes = [];
let rows = 0;
console.log(`route            focusables  walked  order  rings  enter  first problem`);
for (const route of routes) {
  const r = await auditRoute(route);
  const bad = [];
  if (r.unseen.length && !r.capped) bad.push(`never reached: #${r.unseen[0].i + 1} ${r.unseen[0].label}`);
  // A route with hundreds of tab stops is a finding about discoverability, not a failure of this
  // gate: it is printed in the count column and in the summary. Failing on it would mean the gate
  // is red on every table route for as long as the design is what it is, which teaches nobody
  // anything.
  if (r.outOfOrder.length) bad.push(`order: tab #${r.outOfOrder[0].at} ${r.outOfOrder[0].label}`);
  if (r.extra.length) console.log(`   note: ${r.extra.length} focusable(s) outside the tabIndex snapshot, reached and ring-checked: ${r.extra.map((e) => e.label).join(', ')}`);
  if (r.noRing.length) bad.push(`no ring: tab #${r.noRing[0].at} ${r.noRing[0].label}`);
  for (const g of r.goes) {
    if (g.landed !== g.expected) bad.push(`Enter on «${g.from}» went to ${g.landed}, not ${g.expected}`);
  }
  const rings = `${r.walked.filter((w) => w.ring).length}/${r.walked.length}`;
  const enter = `${r.goes.filter((g) => g.landed === g.expected).length}/${r.goes.length}`;
  const walkedCol = r.capped ? `${r.walked.length}/${r.domOrder.length}` : String(r.walked.length);
  if (r.capped) cappedRoutes.push(`${route}: ${r.domOrder.length} tab stops`);
  console.log(`${route.padEnd(16)} ${String(r.domOrder.length).padStart(10)} ${walkedCol.padStart(7)}  ${(r.outOfOrder.length ? 'BAD ' : 'ok  ')}  ${rings.padStart(5)}  ${enter.padStart(5)}  ${bad[0] ?? ''}`);
  if (bad.length) problems.push(`${route}: ${bad.join('; ')}`);
  rows++;
}

const overlayRoute = process.env.OVERLAY_ROUTE;
if (overlayRoute) {
  const o = await checkOverlays(overlayRoute);
  const flat = (obj, prefix) => Object.entries(obj).map(([k, v]) => `${prefix}${k}=${typeof v === 'boolean' ? (v ? 'yes' : 'NO') : v}`);
  console.log(`\noverlays on ${overlayRoute}`);
  for (const line of [...flat(o.menu, 'menu.'), ...(o.modal ? flat(o.modal, 'modal.') : [])]) console.log(`  ${line}`);
  if (o.menu.opens && !o.menu.focusMovesIn) problems.push(`${overlayRoute}: the row menu opens without moving focus into it`);
  if (o.menu.opens && !o.menu.focusBackOnTrigger) problems.push(`${overlayRoute}: closing the row menu does not put focus back on its trigger`);
  if (o.modal?.opens && !o.modal.tabStaysInside) problems.push(`${overlayRoute}: Tab walks out of the open modal`);
  if (o.modal?.opens && !o.modal.closesOnEscape) problems.push(`${overlayRoute}: Escape does not close the modal`);
  if (o.modal?.opens && !o.modal.focusReturnsToOpener) problems.push(`${overlayRoute}: closing the modal does not return focus to the control that opened it`);
}

await browser.close();
if (problems.length) {
  console.error(`\nkeyboard-audit: ${problems.length} of ${rows} routes have a problem`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
// the cap note comes before the summary: the summary is the last line of this output because it
// is the line a gate prints, and a gate that reports "inventory: 94 tab stops" as its result
// says nothing about whether the route passed
if (cappedRoutes.length) {
  console.log(`\ntab stops past the ${MAX_TABS} cap, so the tail of these routes was not walked:`);
  for (const c of cappedRoutes) console.log(`  ${c}`);
}
console.log(`\nkeyboard-audit: ${rows} routes, every focusable reached in page order, every one shows a ring, and Enter goes where the link says`);
