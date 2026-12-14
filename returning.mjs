import puppeteer from 'puppeteer-core';
import { execSync } from 'node:child_process';
const PROF = '/tmp/prof-r2';
execSync('rm -rf /tmp/prof-r2 /tmp/swap && mkdir -p /tmp/swap && cp -r /tmp/old/dist/. /tmp/swap/');
const grab = async (b, tag) => {
  const c = await b.newPage();
  const errs = []; c.on('pageerror', e => errs.push(String(e.message).slice(0,80)));
  await c.setViewport({ width: 1440, height: 1200 });
  await c.goto('http://127.0.0.1:8094/', { waitUntil: 'domcontentloaded', timeout: 30000 });
  await new Promise(r => setTimeout(r, 4000));
  const seeded = await c.evaluate(() => {
    const btn = [...document.querySelectorAll('button,a')].find(e => /استكشاف|تجريب/.test(e.textContent||'') && !/Ctrl/.test(e.textContent||''));
    if (btn) { btn.click(); return (btn.textContent||'').trim(); } return null;
  });
  if (seeded) await new Promise(r => setTimeout(r, 8000));
  const dash = await c.evaluate(() => {
    const t = document.body.innerText.replace(/\s+/g,' ');
    const nums = [...t.matchAll(/([\u0600-\u06FF][^0-9]{3,40}?)\s*([\d,]+\.\d\d)/g)].map(m => `${m[1].trim()} = ${m[2]}`);
    return { numbers: [...new Set(nums)].slice(0, 10), snippet: t.slice(0, 160) };
  });
  await c.goto('http://127.0.0.1:8094/#/sales', { waitUntil: 'domcontentloaded' });
  await new Promise(r => setTimeout(r, 2500));
  const sales = await c.evaluate(() => ({ rows: document.querySelectorAll('tbody tr').length, firstRow: (document.querySelector('tbody tr')?.innerText||'').replace(/\s+/g,' ').slice(0,80) }));
  await c.close();
  return { tag, seededBy: seeded, dash, sales, errors: errs.slice(0,3) };
};
const b1 = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', userDataDir: PROF, args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
console.log(JSON.stringify(await grab(b1, 'old-build-fresh-profile')));
// swap the served files to the new build, keep the same profile (localStorage + old SW)
execSync('rm -rf /tmp/swap/* && cp -r /tmp/noor-suite/dist/. /tmp/swap/');
console.log(JSON.stringify(await grab(b1, 'new-build-same-profile')));
await b1.close();
const b2 = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', userDataDir: '/tmp/prof-r3', args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
execSync('rm -rf /tmp/prof-r3');
console.log(JSON.stringify(await grab(b2, 'new-build-fresh-profile')));
await b2.close();
