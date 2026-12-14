import puppeteer from 'puppeteer-core';
const TAG = process.argv[2], PROF = process.argv[3];
const b = await puppeteer.launch({ executablePath: '/usr/bin/google-chrome', headless: 'new', userDataDir: PROF, args: ['--no-sandbox','--disable-gpu','--lang=ar'] });
const c = await b.newPage();
const errs = []; c.on('pageerror', e => errs.push(String(e.message).slice(0,80)));
await c.setViewport({ width: 1440, height: 1200 });
await c.goto('http://127.0.0.1:8095/', { waitUntil: 'domcontentloaded', timeout: 30000 });
await new Promise(r => setTimeout(r, 4500));
const out = { tag: TAG };
out.selects = await c.evaluate(() => [...document.querySelectorAll('select')].map(s => ({ name: s.name || s.id || s.getAttribute('aria-label'), options: [...s.options].map(o => o.textContent.trim()) })));
out.branchButton = await c.evaluate(() => {
  const el = [...document.querySelectorAll('button,[role="button"]')].find(e => /الفرع/.test(e.textContent||''));
  return el ? el.textContent.replace(/\s+/g,' ').trim().slice(0,60) : null;
});
// open the branch control and list its options
out.menu = await c.evaluate(() => {
  const el = [...document.querySelectorAll('button,[role="button"]')].find(e => /الفرع/.test(e.textContent||''));
  if (el) el.click();
  return null;
});
await new Promise(r => setTimeout(r, 900));
out.options = await c.evaluate(() => [...document.querySelectorAll('[role="menuitem"],[role="option"],li,button')].map(e => (e.textContent||'').replace(/\s+/g,' ').trim()).filter(t => t && t.length < 40 && /فرع|رئيسي/.test(t)).slice(0, 8));
const before = await c.evaluate(() => [...document.body.innerText.matchAll(/([\u0600-\u06FF][^0-9]{3,30}?)\s*([\d,]+\.\d\d)/g)].map(m => `${m[1].trim()}=${m[2]}`).slice(0, 6));
out.before = [...new Set(before)];
// pick the non-primary branch if one is listed
const picked = await c.evaluate(() => {
  const el = [...document.querySelectorAll('[role="menuitem"],[role="option"],li,button')].find(e => /طلخا/.test(e.textContent||''));
  if (el) { el.click(); return (el.textContent||'').replace(/\s+/g,' ').trim().slice(0,40); } return null;
});
out.picked = picked;
await new Promise(r => setTimeout(r, 2500));
out.afterSwitch = await c.evaluate(() => ({
  branchLabel: ([...document.querySelectorAll('button,[role="button"]')].find(e => /الفرع/.test(e.textContent||''))?.textContent || '').replace(/\s+/g,' ').trim().slice(0,50),
  nums: [...new Set([...document.body.innerText.matchAll(/([\u0600-\u06FF][^0-9]{3,30}?)\s*([\d,]+\.\d\d)/g)].map(m => `${m[1].trim()}=${m[2]}`))].slice(0, 6),
  h1: (document.querySelector('h1')?.textContent||'').trim(),
}));
await c.goto('http://127.0.0.1:8095/#/sales', { waitUntil: 'domcontentloaded' });
await new Promise(r => setTimeout(r, 2500));
out.salesAfter = await c.evaluate(() => ({ rows: document.querySelectorAll('tbody tr').length, first: (document.querySelector('tbody tr')?.innerText||'').replace(/\s+/g,' ').slice(0,70) }));
out.errors = errs.slice(0, 3);
console.log(JSON.stringify(out, null, 1));
await b.close();
