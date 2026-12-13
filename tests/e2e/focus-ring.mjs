/**
 * Keyboard focus is visible, or it is not.
 *
 *   node tests/e2e/focus-ring.mjs http://127.0.0.1:8099/ [light|dark] [outdir]
 *
 * Walks the tab order from the top of the dashboard and, at every stop, reads the
 * element and its computed outline, then measures the ring against the surface it
 * actually sits on. WCAG 2.1 non-text contrast wants 3:1 for a focus indicator; this
 * fails below that, and it fails if a stop has no ring at all.
 *
 * A stop that is invisible to the keyboard (outline none, width 0, transparent colour)
 * is the defect this exists to catch: the Suite had no :focus-visible rule at all, and
 * the one ring it did have was 2px of #eef2ff on a white input.
 */
import puppeteer from 'puppeteer-core';
import { mkdirSync } from 'node:fs';

const BASE = process.argv[2] || 'http://127.0.0.1:8099/';
const THEME = process.argv[3] || 'light';
const OUTDIR = process.argv[4] || '/tmp/focus';
const STOPS = Number(process.env.STOPS || 45);
mkdirSync(OUTDIR, { recursive: true });

const browser = await puppeteer.launch({
  executablePath: process.env.CHROME || '/usr/bin/google-chrome',
  headless: 'new',
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
await page.goto(BASE, { waitUntil: 'networkidle2', timeout: 60000 });
await new Promise((r) => setTimeout(r, 2500));
if (THEME === 'dark') {
  // through the app, not the attribute: the store re-applies settings.theme on every
  // change, so setting data-theme by hand survives exactly until the next render.
  const clicked = await page.evaluate(() => {
    const b = [...document.querySelectorAll('button')].find((x) => (x.textContent || '').includes('الوضع الليلي'));
    if (!b) return false;
    b.click();
    return true;
  });
  if (!clicked) { console.error('FAIL focus: could not find the theme toggle'); process.exit(1); }
  await new Promise((r) => setTimeout(r, 600));
}

await page.evaluate(() => {
  // a place to start tabbing that is not the address bar
  document.body.setAttribute('tabindex', '-1');
  document.body.focus();
});

const read = () => page.evaluate(() => {
  const el = document.activeElement;
  if (!el || el === document.body) return null;
  const cs = getComputedStyle(el);
  const rgb = (s) => (s.match(/[\d.]+/g) || []).slice(0, 3).map(Number);
  const lum = ([r, g, b]) => {
    const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  };
  // the surface under the ring. With outline-offset the ring sits outside the border
  // box, so the surface it lands on is the parent's, not the element's own fill: a
  // white pill inside the dark sidebar takes the ring on the sidebar, not on itself.
  let surface = [255, 255, 255];
  const start = parseFloat(cs.outlineOffset) > 0 ? el.parentElement : el;
  for (let n = start; n; n = n.parentElement) {
    const bg = getComputedStyle(n).backgroundColor;
    if (bg && !bg.includes('rgba(0, 0, 0, 0)') && !bg.includes('transparent')) { surface = rgb(bg); break; }
  }
  const ring = rgb(cs.outlineColor);
  const la = lum(ring), lb = lum(surface);
  const ratio = (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
  return {
    tag: el.tagName.toLowerCase(),
    cls: (typeof el.className === 'string' ? el.className : '').trim().split(/\s+/).slice(0, 3).join('.'),
    text: (el.textContent || el.getAttribute('placeholder') || el.getAttribute('aria-label') || '').trim().slice(0, 24),
    style: cs.outlineStyle, width: parseFloat(cs.outlineWidth), offset: cs.outlineOffset,
    ring: cs.outlineColor, surface: `rgb(${surface.join(',')})`,
    ratio: Math.round(ratio * 100) / 100,
    inSidebar: !!el.closest('.sidebar'),
  };
});

const rows = [];
const seen = new Map();
for (let i = 0; i < STOPS; i++) {
  await page.keyboard.press('Tab');
  // .btn carries transition:.15s, which animates outline-color: read after it settles
  await new Promise((r) => setTimeout(r, 220));
  const r = await read();
  if (!r) continue;
  const sig = `${r.tag}.${r.cls}|${r.text}`;
  seen.set(sig, (seen.get(sig) || 0) + 1);
  if (seen.get(sig) > 1) break; // the tab order wrapped: there is nothing new past here
  rows.push(r);
  if (rows.length <= 6) await page.screenshot({ path: `${OUTDIR}/${THEME}-${String(rows.length - 1).padStart(2, '0')}.png` });
}

let fails = 0;
for (const r of rows) {
  const visible = r.style === 'solid' && r.width >= 2 && r.ratio >= 3;
  if (!visible) fails++;
  console.log(`${visible ? 'PASS' : 'FAIL'}  ${r.tag}${r.cls ? '.' + r.cls : ''} "${r.text}"  ring ${r.width}px ${r.style} ${r.ring} on ${r.surface} = ${r.ratio}:1${r.inSidebar ? ' (sidebar)' : ''}`);
}
console.log(`${THEME}: ${rows.length} focus stops, ${rows.length - fails} visible, ${fails} not`);
await browser.close();
process.exit(fails ? 1 : 0);
