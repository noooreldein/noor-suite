import puppeteer from 'puppeteer-core';
const PORT = process.argv[2], TAG = process.argv[3];
const ROUTES = ['dashboard','pos','sales','etax','workshop','crm','partners','inventory','purchaseOrders','purchases','hr','projects','pipeline','services','quotations','analysis','reminders','accounting','reports','bi','calendar','settings','team'];
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
const out = { tag: TAG, routes: {} };
for (const r of ROUTES) {
  const c = await b.newPage();
  const errs = [];
  c.on('pageerror', e => errs.push(String(e.message).slice(0,90)));
  await c.setViewport({ width: 1440, height: 1000 });
  await c.goto(`http://127.0.0.1:${PORT}/#/${r}`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await new Promise(res => setTimeout(res, 3500));
  out.routes[r] = await c.evaluate(() => {
    const t = document.body.innerText.replace(/\s+/g,' ').trim();
    return { h1: (document.querySelector('h1')?.textContent||'').trim().slice(0,45), len: t.length, text: t.slice(0, 320) };
  });
  out.routes[r].errors = errs.slice(0,2);
  await c.close();
}
await b.close();
console.log(JSON.stringify(out, null, 1));
