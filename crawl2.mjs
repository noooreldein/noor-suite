import puppeteer from 'puppeteer-core';
const PORT = process.argv[2], TAG = process.argv[3];
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
const c = await b.newPage();
await c.setViewport({ width: 1440, height: 1000 });
await c.goto(`http://127.0.0.1:${PORT}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
await new Promise(r => setTimeout(r, 4000));
const out = { tag: TAG };
out.sidebarText = await c.evaluate(() => {
  const s = document.querySelector('aside, nav');
  return s ? s.innerText.split('\n').map(t => t.trim()).filter(Boolean) : [];
});
out.sidebarClickables = await c.evaluate(() => {
  const s = document.querySelector('aside, nav') || document.body;
  return [...s.querySelectorAll('a,button,[role="button"]')].map(e => (e.textContent||'').trim().slice(0,45)).filter(Boolean);
});
out.dashText = await c.evaluate(() => document.body.innerText.replace(/\s+/g,' ').slice(0, 3000));
// click every sidebar clickable by text, record the resulting heading
out.clicks = [];
for (const label of out.sidebarClickables) {
  const done = await c.evaluate((label) => {
    const s = document.querySelector('aside, nav') || document.body;
    const el = [...s.querySelectorAll('a,button,[role="button"]')].find(e => (e.textContent||'').trim().slice(0,45) === label);
    if (!el) return false;
    el.click(); return true;
  }, label);
  if (!done) { out.clicks.push({ label, ok: false }); continue; }
  await new Promise(r => setTimeout(r, 800));
  out.clicks.push(await c.evaluate((label) => ({ label, h1: (document.querySelector('h1')?.textContent||'').trim().slice(0,50), hash: location.hash }), label));
}
await b.close();
console.log(JSON.stringify(out, null, 1));
