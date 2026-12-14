import puppeteer from 'puppeteer-core';
const TAG = process.argv[2], PROF = process.argv[3] || '/tmp/prof-returning';
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', userDataDir: PROF, args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
const c = await b.newPage();
const errs = []; c.on('pageerror', e => errs.push(String(e.message).slice(0,80)));
await c.setViewport({ width: 1440, height: 1200 });
await c.goto('http://127.0.0.1:8093/', { waitUntil: 'domcontentloaded', timeout: 30000 });
await new Promise(r => setTimeout(r, 4500));
const dash = await c.evaluate(() => {
  const cards = [...document.querySelectorAll('div,article,section')].filter(e => e.childElementCount <= 3 && /[\d,]+\.\d\d/.test(e.innerText||''));
  const pairs = cards.map(e => e.innerText.replace(/\s+/g,' ').trim().slice(0,70)).filter(t => t.length < 70);
  return { unique: [...new Set(pairs)].slice(0, 14) };
});
// sales list rows
await c.goto('http://127.0.0.1:8093/#/sales', { waitUntil: 'domcontentloaded' });
await new Promise(r => setTimeout(r, 3000));
const sales = await c.evaluate(() => ({ rows: document.querySelectorAll('tbody tr').length, text: document.body.innerText.replace(/\s+/g,' ').slice(0, 240) }));
await c.goto('http://127.0.0.1:8093/#/inventory', { waitUntil: 'domcontentloaded' });
await new Promise(r => setTimeout(r, 3000));
const inv = await c.evaluate(() => ({ rows: document.querySelectorAll('tbody tr').length, text: document.body.innerText.replace(/\s+/g,' ').slice(0, 200) }));
console.log(JSON.stringify({ tag: TAG, dash, sales, inv, errors: errs.slice(0,3) }, null, 1));
await b.close();
