import puppeteer from 'puppeteer-core';
const PORT = process.argv[2], TAG = process.argv[3];
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
const c = await b.newPage();
const errs = [];
c.on('pageerror', e => errs.push(String(e.message).slice(0,120)));
await c.setViewport({ width: 1440, height: 1000 });
await c.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await new Promise(r => setTimeout(r, 3500));
const out = { tag: TAG };
out.landedOn = await c.evaluate(() => (document.querySelector('h1,h2')?.textContent||'').trim().slice(0,60));
// seed the demo if the old build asks
const seeded = await c.evaluate(() => {
  const btn = [...document.querySelectorAll('button,a')].find(e => /استكشاف|سريع|تجريب/.test(e.textContent||'') && !/Ctrl/.test(e.textContent||''));
  if (btn) { btn.click(); return (btn.textContent||'').trim(); } return null;
});
out.seededBy = seeded;
if (seeded) await new Promise(r => setTimeout(r, 9000));
// sidebar / nav links
out.navLinks = await c.evaluate(() => {
  const scope = document.querySelector('aside, nav') || document.body;
  return [...scope.querySelectorAll('a')].map(a => ({ text: (a.textContent||'').trim().slice(0,40), href: a.getAttribute('href') })).filter(x => x.href);
});
// every link anywhere on the dashboard
out.allLinks = await c.evaluate(() => [...document.querySelectorAll('a')].map(a => ({ text: (a.textContent||'').trim().slice(0,40), href: a.getAttribute('href') })).filter(x => x.href && x.href !== '#'));
// dashboard quick actions / cards
out.dashHeadings = await c.evaluate(() => [...document.querySelectorAll('h1,h2,h3')].map(e => (e.textContent||'').trim().slice(0,50)).slice(0, 20));
// click through every distinct sidebar href
const hrefs = [...new Set(out.navLinks.map(l => l.href))];
out.routes = [];
for (const h of hrefs) {
  const ok = await c.evaluate((h) => {
    const a = [...document.querySelectorAll('a')].find(x => x.getAttribute('href') === h);
    if (!a) return false; a.click(); return true;
  }, h);
  if (!ok) { out.routes.push({ href: h, error: 'link missing' }); continue; }
  await new Promise(r => setTimeout(r, 900));
  out.routes.push(await c.evaluate((h) => ({
    href: h, path: location.pathname,
    h1: (document.querySelector('h1')?.textContent||'').trim().slice(0,60),
    broken: /حدث خطأ|Something went wrong|لا توجد/.test(document.body.innerText.slice(0,4000)),
  }), h));
}
out.errors = errs.slice(0, 6);
await b.close();
console.log(JSON.stringify(out));
