#!/usr/bin/env node
/**
 * Three measurements a browser has to make, per route and per width.
 *
 *   node scripts/affordance-audit.mjs [base-url]
 *
 * 1. overflow — does a container's in-flow content stick out of its own box, on either edge?
 *    Inside an <svg> is excluded: the outer svg clips its own geometry by spec.
 *    `scrollWidth - clientWidth` is not the test: in RTL the inline-start edge is the right
 *    edge, and that edge is not scrollable, so the difference reports 0 while a row overflows
 *    by tens of pixels. The check here measures the children's own rects against the parent's
 *    content box, both sides, which works in either direction.
 * 2. filled danger in a row — the destructive action that must never be a *filled* button inside
 *    a row. Filled means its background differs from the row's own background, so an outline
 *    delete is not counted. Counted per route, so "we swept it" is a number and not a memory.
 * 3. pointer-only controls — anything that shows a pointer cursor and answers a click but is
 *    not in the tab order. A control only a mouse can reach is not reachable.
 * 4. value labels that overlap each other. Two money labels on top of each other read as one
 *    number, which is worse than no number: it looks like data.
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
  const results = { overflow: [], danger: [], clippedNumbers: [], pointerOnly: 0, pointerSamples: [], collisions: [], textOverlaps: [], neutralFilled: 0 };
  const px = (v) => Math.round(v);

  // 1. overflow. Children's own rects against the parent's content box, both edges - not
  //    scrollWidth, which reports 0 for the RTL inline-start edge. Three things this measures
  //    that the first version did not:
  //      - every element in main, not just div/section/table/ul: a nav, an article or a p can
  //        overflow too, and only counting four tag names is a check that misses by shape
  //      - the page itself: documentElement scrolling wider than the window is an overflow that
  //        no container check would ever report
  //      - in-flow children only: an absolutely positioned child is meant to leave its box
  //        (a tooltip, a menu), and counting it is noise rather than a finding
  const inFlow = (el) => {
    const p = getComputedStyle(el).position;
    return p !== 'absolute' && p !== 'fixed';
  };
  const pageEl = document.documentElement;
  if (pageEl.scrollWidth > pageEl.clientWidth + 2) {
    results.overflow.push({ cls: 'document', start: pageEl.scrollWidth - pageEl.clientWidth, end: 0, tag: 'HTML' });
  }
  for (const box of document.querySelectorAll('main *')) {
    if (!box.children.length) continue;
    const cs = getComputedStyle(box);
    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
    if (cs.position === 'absolute' || cs.position === 'fixed') continue;
    // Inside an <svg> is not CSS layout: an outer svg clips its own geometry at its viewport by
    // spec, so a line chart's first and last marker sticking half a radius out of the viewBox is
    // chart geometry, not a container overflowing. Counting it made bi and reports red for a
    // dot's edge and buried the one real overflow in the list.
    if (box.closest('svg')) continue;
    const r = box.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const padL = parseFloat(cs.paddingLeft) || 0;
    const padR = parseFloat(cs.paddingRight) || 0;
    const left = r.left + padL + (parseFloat(cs.borderLeftWidth) || 0);
    const right = r.right - padR - (parseFloat(cs.borderRightWidth) || 0);
    let minLeft = Infinity;
    let maxRight = -Infinity;
    for (const c of box.children) {
      if (!inFlow(c)) continue;
      const cr = c.getBoundingClientRect();
      if (cr.width === 0 && cr.height === 0) continue;
      minLeft = Math.min(minLeft, cr.left);
      maxRight = Math.max(maxRight, cr.right);
    }
    if (!Number.isFinite(minLeft)) continue;
    const overStart = px(left - minLeft);
    const overEnd = px(maxRight - right);
    const worst = Math.max(overStart, overEnd);
    if (worst > 2) {
      // A box that scrolls its own content and says so is not the defect this measures: the
      // defect is content cut off with nothing telling the reader it can be dragged. The signal
      // is the table component's own - it renders `.tbl-hint` and adds `.is-scrollable` only
      // when it has itself detected a wide table - so requiring one of them also proves that
      // detection fired rather than assuming it.
      const scrolls = ['auto', 'scroll'].includes(cs.overflowX) && box.scrollWidth > box.clientWidth + 1;
      const signposted = scrolls && !!box.closest('.tbl-scroll') &&
        (!!document.querySelector('.tbl-hint') || !!document.querySelector('.tbl-scroll.is-scrollable'));
      results.overflow.push({ cls: String(box.className).slice(0, 34) || box.tagName.toLowerCase(), start: Math.max(0, overStart), end: Math.max(0, overEnd), tag: box.tagName, scrolls, signposted });
    }
  }

  // 2. a destructive action painted as a filled button inside a row. Rows are not only table
  //    rows: the POS cart is a list of div.row, which is exactly where the first version of this
  //    check - `tbody .btn-danger` - was blind, and where a filled red delete survived the sweep.
  const isRow = (el) => !!el.closest('tr, li, .row');
  // Painted red, not merely styled. Two wrong tests came before this one, in opposite directions:
  //   - "any non-transparent background" flagged `.btn-outline`, which sets background: var(--card)
  //     - nine white outline deletes in the quotations table.
  //   - "background differs from the row's background" flagged `.btn-danger-quiet`, whose
  //     background is `transparent` - which differs from the white row it sits on. Twenty of them
  //     in inventory alone.
  // The defect the sweep was about is a destructive row action carrying the danger fill, so the
  // test is the paint itself: a red-family background. A neutral solid fill is counted and printed
  // as its own number rather than failed, so the boundary of this check is visible and not implied.
  const channels = (bg) => (bg.match(/[\d.]+/g) || []).map(Number);
  const redFill = (bg) => {
    const [r, g, b, a] = channels(bg);
    if (r === undefined || a === 0) return false;
    return r >= 150 && r - Math.max(g, b) >= 8;
  };
  const opaque = (bg) => {
    const [, , , a] = channels(bg);
    return !!bg && bg !== 'transparent' && a !== 0;
  };
  const effectiveBg = (el) => {
    for (let n = el; n; n = n.parentElement) {
      const bg = getComputedStyle(n).backgroundColor;
      if (opaque(bg)) return bg;
    }
    return 'rgb(255, 255, 255)';
  };
  const filled = (el) => redFill(getComputedStyle(el).backgroundColor);
  const paintedNeutral = (el) => {
    const bg = getComputedStyle(el).backgroundColor;
    return opaque(bg) && bg !== effectiveBg(el.parentElement || el);
  };
  for (const el of document.querySelectorAll('button, a')) {
    if (!isRow(el)) continue;
    if (el.getClientRects().length === 0) continue;
    const dangerous = /btn-danger\b/.test(el.className) || /^(حذف|إزالة|مسح)$/.test((el.innerText || '').trim());
    if (!dangerous) continue;
    if (!filled(el)) {
      if (paintedNeutral(el)) results.neutralFilled = (results.neutralFilled || 0) + 1;
      continue;
    }
    results.danger.push({ label: (el.innerText || el.getAttribute('aria-label') || '').trim().slice(0, 20), cls: String(el.className).slice(0, 26) });
  }

  // 3. a field that clips its own value. scrollWidth on an input is not a reliable text width,
  //    so the value is measured with the field's own font on a canvas and compared against the
  //    content box. Every visible field with a value is checked, not only type=number: a price
  //    that is a text input clips exactly the same way.
  const canvas = document.createElement('canvas');
  const ctx = canvas.getContext('2d');
  for (const el of document.querySelectorAll('input, textarea')) {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (['hidden', 'checkbox', 'radio', 'file', 'range', 'color', 'submit', 'button'].includes(type)) continue;
    if (el.getClientRects().length === 0) continue;
    if (!el.value) continue;
    const cs = getComputedStyle(el);
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
    const textWidth = ctx.measureText(el.value).width;
    const contentBox = el.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    if (contentBox > 0 && textWidth > contentBox + 1) {
      results.clippedNumbers.push({ v: el.value.slice(0, 12), box: Math.round(contentBox), need: Math.round(textWidth), type });
    }
  }

  // 4. pointer-only controls: a click cursor on something outside the tab order
  const focusable = (el) => el.tabIndex >= 0 || /^(BUTTON|A|INPUT|SELECT|TEXTAREA)$/.test(el.tagName);
  for (const el of document.querySelectorAll('main *')) {
    const cs = getComputedStyle(el);
    if (cs.cursor !== 'pointer') continue;
    if (focusable(el)) continue;
    if (el.getClientRects().length === 0) continue;
    if (el.closest('button, a[href], [tabindex], label, select, summary')) continue;
    results.pointerOnly++;
    if (results.pointerSamples.length < 3) results.pointerSamples.push(el.tagName.toLowerCase() + '.' + String(el.className).slice(0, 22));
  }
  // 5. value labels that collide. Two money labels printed over each other read as one number:
  //    dashboard@1280 showed 312,078.9796,464.9184,236.85 for three bars, and bi@1280 put eight
  //    labels on one line. The component drops a label that does not fit, so this measures the
  //    outcome rather than the intention - no two rendered value labels may share a pixel.
  const labels = [...document.querySelectorAll('[data-value-label]')].map((el) => el.getBoundingClientRect());
  for (let i = 0; i < labels.length; i++) {
    for (let j = i + 1; j < labels.length; j++) {
      const w = Math.min(labels[i].right, labels[j].right) - Math.max(labels[i].left, labels[j].left);
      const h = Math.min(labels[i].bottom, labels[j].bottom) - Math.max(labels[i].top, labels[j].top);
      if (w > 0.5 && h > 0.5) results.collisions.push(`${Math.round(w)}x${Math.round(h)}px`);
    }
  }

  // 6. one text label drawn over another. The value-label check above only covers elements that
  //    were marked for it, so the same collision in a table header or a KPI row would have passed.
  //    This one looks at layout instead of at markup: two in-flow siblings that both paint text and
  //    whose boxes intersect. In-flow is the line - an absolutely positioned child is meant to sit
  //    over something, which is why the value labels needed their own check and why a tooltip is
  //    not a finding here.
  const paintsText = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return false;
    if (cs.position === 'absolute' || cs.position === 'fixed') return false;
    return [...el.childNodes].some((n) => n.nodeType === 3 && (n.textContent ?? '').trim().length > 0);
  };
  for (const parent of document.querySelectorAll('main *')) {
    const kids = [...parent.children].filter((el) => {
      if (!paintsText(el)) return false;
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    for (let i = 0; i < kids.length; i++) {
      for (let k = i + 1; k < kids.length; k++) {
        const a = kids[i].getBoundingClientRect();
        const b = kids[k].getBoundingClientRect();
        const w = Math.min(a.right, b.right) - Math.max(a.left, b.left);
        const h = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        if (w > 4 && h > 4) {
          results.textOverlaps.push(`«${(kids[i].textContent ?? '').trim().slice(0, 14)}» over «${(kids[k].textContent ?? '').trim().slice(0, 14)}» (${Math.round(w)}x${Math.round(h)}px)`);
        }
      }
    }
  }

  return results;
});


// A check that cannot fail is not a check. Before measuring a single route, prove these
// measurements still catch what they exist for, using probe elements this script puts in the page
// and takes out again: a filled danger button in a row has to be flagged, the quiet variant has
// to be left alone, and a scroll with nothing saying it scrolls has to be flagged. If any of the
// three stops failing, every green below is green about nothing.
await page.evaluate(() => {
  const host = document.createElement('div');
  host.id = '__affordance_probe';
  host.innerHTML = '<table><tbody><tr><td id="__probe_filled"></td><td id="__probe_quiet"></td></tr></tbody></table>' +
    '<div style="width:120px;overflow-x:auto;display:block"><table><tbody><tr><td>' +
    '<span style="display:inline-block;width:300px;height:10px;background:#000"></span></td></tr></tbody></table></div>' +
    // two in-flow labels, one pulled onto the other: the shape measurement 6 exists for
    '<div style="width:120px"><span style="display:block">تداخل</span><span style="display:block;margin-top:-10px">تاني</span></div>';
  document.querySelector('main').appendChild(host);
  const mk = (cls) => { const b = document.createElement('button'); b.className = cls; b.textContent = 'حذف'; return b; };
  document.getElementById('__probe_filled').appendChild(mk('btn btn-danger btn-sm'));
  document.getElementById('__probe_quiet').appendChild(mk('btn btn-danger-quiet btn-sm'));
});
const probe = await measure();
await page.evaluate(() => document.getElementById('__affordance_probe')?.remove());
const probeFilled = probe.danger.some((d) => /^btn btn-danger btn-sm/.test(d.cls));
const probeQuiet = probe.danger.some((d) => /btn-danger-quiet/.test(d.cls));
const probeScroll = probe.overflow.some((o) => o.scrolls && !o.signposted);
const probeText = probe.textOverlaps.length > 0;
if (!probeFilled || probeQuiet || !probeScroll || !probeText) {
  console.error(`affordance-audit SELFTEST FAILED: filled danger flagged=${probeFilled} (want true), quiet variant flagged=${probeQuiet} (want false), unsignposted scroll flagged=${probeScroll} (want true), overlapping text labels flagged=${probeText} (want true)`);
  process.exit(1);
}
console.log('self-test: a filled danger button in a row is flagged, the quiet variant is not, an unsignposted scroll is flagged, two in-flow labels drawn over each other are flagged');

const problems = [];
const rows = [];
const scrolls = [];
for (const width of WIDTHS) {
  await page.setViewport({ width, height: 900 });
  for (const route of routes) {
    await page.evaluate((r) => { location.hash = '/' + r; }, route);
    await sleep(650);
    const m = await measure();
    const worst = m.overflow.sort((a, b) => (b.start + b.end) - (a.start + a.end))[0];
    const signposted = !!worst && worst.signposted;
    rows.push({ width, route, overflow: worst ? worst.start + worst.end : 0, worst, signposted, danger: m.danger.length, dangerSample: m.danger[0], neutral: m.neutralFilled || 0, pointer: m.pointerOnly, samples: m.pointerSamples, clipped: m.clippedNumbers });
    if (worst && !signposted) problems.push(`${route}@${width}: overflows by ${worst.start + worst.end}px (start ${worst.start}, end ${worst.end}) on .${worst.cls} with nothing saying it scrolls`);
    if (worst && signposted) scrolls.push(`${route}@${width}: ${worst.start + worst.end}px, signposted`);
    if (m.collisions.length) problems.push(`${route}@${width}: ${m.collisions.length} pair(s) of value labels overlap (${m.collisions[0]})`);
    if (m.textOverlaps.length) problems.push(`${route}@${width}: ${m.textOverlaps.length} pair(s) of text labels overlap - ${m.textOverlaps.slice(0, 2).join('; ')}`);
    if (m.danger.length) problems.push(`${route}@${width}: ${m.danger.length} filled destructive button(s) inside a row — e.g. «${m.danger[0].label}» ${m.danger[0].cls}`);
  }
}

console.log('route            ' + WIDTHS.map(w => `${w}`.padStart(9)).join('') + '   danger  pointer-only');
for (const route of routes) {
  const cells = WIDTHS.map(w => {
    const r = rows.find(x => x.width === w && x.route === route);
    return `${r.overflow ? r.overflow + 'px' + (r.signposted ? '*' : '') : 'ok'}`.padStart(9);
  }).join('');
  const any = rows.filter(x => x.route === route);
  console.log(`${route.padEnd(16)}${cells}  ${String(any.reduce((s, x) => s + x.danger, 0)).padStart(6)}  ${String(Math.max(...any.map(x => x.pointer))).padStart(12)}`);
}

await browser.close();
const pointerTotal = rows.reduce((s, r) => s + r.pointer, 0);
// The boundary of the filled-danger check, as a number rather than as a sentence in a comment: a
// destructive control in a row painted a neutral solid colour is counted here and not failed. If
// this number is ever large, the check's definition of "filled" is the thing to look at, not the
// screens - and a reader can see that from the output alone.
const neutralTotal = rows.reduce((s, r) => s + r.neutral, 0);
const clipped = rows.filter((r) => r.clipped.length);
const worstPointer = rows.slice().sort((a, b) => b.pointer - a.pointer)[0];
console.log(`number fields clipping their value: ${clipped.length} route-width(s)` + (clipped.length ? ` — ${clipped.map((r) => `${r.route}@${r.width}: ${r.clipped.length} (e.g. «${r.clipped[0].v}» needs ${r.clipped[0].need}px in ${r.clipped[0].box}px)`).join('; ')}` : ''));
if (worstPointer && worstPointer.pointer > 3) console.log(`most pointer-only controls: ${worstPointer.route}@${worstPointer.width} = ${worstPointer.pointer} — e.g. ${worstPointer.samples.join(', ')}`);
if (scrolls.length) console.log(`\nscrolls, signposted (* above): ${scrolls.join('; ')}`);
if (problems.length) {
  console.error(`\naffordance-audit: ${problems.length} problem(s) across ${rows.length} route-widths`);
  for (const p of problems) console.error(`  ${p}`);
  process.exit(1);
}
console.log(`\naffordance-audit: ${rows.length} route-widths, no container overflows its own box unannounced on either edge, no filled destructive button in a row`);
const neutralWhere = rows.filter((r) => r.neutral > 0).map((r) => `${r.route}@${r.width}=${r.neutral}`);
console.log(`destructive controls in a row painted a neutral solid colour: ${neutralTotal} (counted, not failed - the check fails a red-family fill)${neutralWhere.length ? ` - ${neutralWhere.join(', ')}` : ''}`);
console.log(`pointer-only controls seen across all route-widths: ${pointerTotal} (printed per route above; not failed - a pointer cursor on a wrapper is not a defect, and the number is what a reader needs first)`);
