/**
 * What a phone actually feels: the same company, on a throttled connection.
 *   BASE=... EMAIL=... PASS=... node tests/e2e/phone-load.mjs
 * Emulates a mid-range phone on a slow 4G / fast 3G link and reports the time
 * until the dashboard is usable, plus how many bytes crossed the wire.
 */
import puppeteer from 'puppeteer-core';

const BASE = process.env.BASE || 'http://127.0.0.1:8088/';
const EMAIL = process.env.EMAIL || 'demo_big@madar.demo';
const PASS = process.env.PASS || 'Demo12345!';
const CHROME = process.env.CHROME || '/usr/bin/google-chrome';
const DOWN = Number(process.env.DOWN_BPS || 1_600_000); // ~2 Mbps
const UP = 750_000;
const LAT = 150;

const browser = await puppeteer.launch({ executablePath: CHROME, headless: 'new', args: ['--no-sandbox', '--disable-dev-shm-usage', '--lang=ar-EG'] });
const page = await browser.newPage();
await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
const cdp = await page.target().createCDPSession();
await cdp.send('Network.enable');
await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: LAT, downloadThroughput: DOWN / 8, uploadThroughput: UP / 8 });

let bytes = 0;
page.on('response', async r => {
  const len = r.headers()['content-length'];
  if (len) bytes += Number(len);
});

const t0 = Date.now();
await page.goto(BASE, { waitUntil: 'domcontentloaded' });
console.log('shell in', Math.round((Date.now() - t0) / 100) / 10, 's');
// sign in
await page.waitForSelector('.onb-card, input[type=email]', { timeout: 120000 });
console.log('login form in', Math.round((Date.now() - t0) / 100) / 10, 's');
const inputs = await page.$$('input');
await inputs[0].type(EMAIL);
await inputs[1].type(PASS);
await page.evaluate(() => {
  // the submit button, not the tab above it
  const b = document.querySelector('button.onb-cta') || [...document.querySelectorAll('button')].find(x => /دخول|تسجيل الدخول|Login/.test(x.textContent));
  if (b) b.click();
});
// the dashboard is usable when the sidebar and the first numbers are there
console.log('signed in, waiting for the dashboard');
await page.waitForFunction(() => document.body.innerText.includes('لوحة التحكم') && document.body.innerText.length > 400, { timeout: 90000, polling: 500 });
const ms = Date.now() - t0;
console.log(JSON.stringify({ company: EMAIL, msToUsable: ms, seconds: Math.round(ms / 100) / 10, kbOverWire: Math.round(bytes / 1024), downKbps: Math.round(DOWN / 1000), latencyMs: LAT }, null, 2));
await browser.close();
