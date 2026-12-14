import puppeteer from 'puppeteer-core';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', userDataDir: '/tmp/prof-proof', args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
const c = await b.newPage();
await c.setViewport({ width: 1440, height: 1200 });
await c.goto('http://127.0.0.1:8096/', { waitUntil: 'domcontentloaded' });
await new Promise(r => setTimeout(r, 4000));
// the toast, captured on the page that mounts the notice
const out = {};
out.pageText = await c.evaluate(() => document.body.innerText.replace(/\s+/g,' ').slice(0, 400));
await c.goto('http://127.0.0.1:8096/#/inventory', { waitUntil: 'domcontentloaded' });
await new Promise(r => setTimeout(r, 2500));
await c.evaluate(() => { const b = [...document.querySelectorAll('button')].find(e => /منتج جديد/.test(e.textContent||'')); b && b.click(); });
await new Promise(r => setTimeout(r, 1200));
out.inputs = await c.evaluate(() => [...document.querySelectorAll('input')].map((i, idx) => ({ idx, ph: i.placeholder || '', name: i.name || '', type: i.type, label: (i.closest('label')?.innerText || '').replace(/\s+/g,' ').slice(0, 30) })));
console.log(JSON.stringify(out, null, 1));
await b.close();
