/** Presses every control on every screen and reports the ones that do nothing.
 *
 *  Run against a served build (see docs/audit/dead-ends.md):
 *    VITE_PUBLIC_DEMO=1 npx vite build && python3 -m http.server 8088 --directory dist &
 *    node scripts/audit-dead-ends.mjs            # all routes
 *    node scripts/audit-dead-ends.mjs 0 8        # a slice of the route list
 *
 *  Results are appended to /tmp/audit2.jsonl, one JSON object per control. */
import puppeteer from 'puppeteer-core';
import fs from 'fs';
const ROUTES = ['dashboard','pos','sales','etax','purchaseOrders','purchases','inventory','partners','crm','hr','workshop','projects','quotations','analysis','services','pipeline','reminders','accounting','reports','bi','calendar','settings','team'];
const from = Number(process.argv[2] ?? 0), to = Number(process.argv[3] ?? ROUTES.length);
const b = await puppeteer.launch({executablePath: process.env.CHROME ?? '/usr/bin/google-chrome', args:['--no-sandbox','--disable-dev-shm-usage']});
const p = await b.newPage(); await p.setViewport({width:1440,height:900});
let sawDialog = false;
p.on('dialog', async d => { sawDialog = true; try { await d.dismiss(); } catch {} });
// printing opens a new window instead of changing this page: without watching for that, every
// print button in the app audits as dead
await p.evaluateOnNewDocument(() => { window.__opened = 0; window.__printed = 0; window.__downloaded = 0;
  const o = window.open; window.open = function(...a){ window.__opened++; try { return o.apply(window, a); } catch { return null; } };
  window.__downloaded = 0;
  const ac = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function(...a){ if (this.hasAttribute('download')) window.__downloaded++; return ac.apply(this, a); };
  const cou = URL.createObjectURL; URL.createObjectURL = function(...a){ window.__downloaded++; return cou.apply(URL, a); };
  const pr = window.print; window.print = function(...a){ window.__printed++; try { return pr.apply(window, a); } catch {} }; });
const out = [];
const list = () => {
  const main = document.querySelector('main.main-area');
  const ctrls = [...main.querySelectorAll('button, [role=button], a')].filter(e => !e.closest('.topbar') && e.getBoundingClientRect().width > 0);
  const seen = new Set(); const res = [];
  for (const e of ctrls) {
    const label = (e.innerText || e.getAttribute('aria-label') || e.getAttribute('title') || '').trim().replace(/\s+/g,' ').slice(0,44);
    const key = label + '|' + (e.disabled ? 'd' : '');
    if (seen.has(key)) continue; seen.add(key);
    res.push({label, disabled: e.disabled === true, title: (e.getAttribute('title')||'').slice(0,60)});
  }
  return {ctrls: res, empty: main.innerText.trim().length};
};
for (const r of ROUTES.slice(from, to)) {
  const t0 = Date.now();
  await p.goto(`${process.env.BASE ?? 'http://localhost:8088'}/#/${r}`, {waitUntil:'networkidle0'});
  await new Promise(s=>setTimeout(s,1000));
  const {ctrls, empty} = await p.evaluate(list);
  for (const c of ctrls) {
    sawDialog = false;
    const clicked = await p.evaluate((label) => {
      const main = document.querySelector('main.main-area');
      const all = [...main.querySelectorAll('button, [role=button], a')].filter(e => !e.closest('.topbar') && e.getBoundingClientRect().width > 0);
      const el = all.find(e => ((e.innerText || e.getAttribute('aria-label') || e.getAttribute('title') || '').trim().replace(/\s+/g,' ').slice(0,44)) === label);
      if (!el) return false;
      window.__mut = 0; window.__opened = 0; window.__printed = 0; window.__downloaded = 0;
      window.__obs = new MutationObserver(m => { window.__mut += m.length; });
      window.__obs.observe(document.body, {childList:true, subtree:true, attributes:true, characterData:true});
      el.scrollIntoView({block:'center'});
      el.click();
      return true;
    }, c.label).catch(()=>false);
    if (!clicked) { out.push({route:r, label:c.label, verdict:'gone', title:c.title, empty}); continue; }
    await new Promise(s=>setTimeout(s,400));
    const after = await p.evaluate(() => {
      const mut = window.__mut; window.__obs && window.__obs.disconnect();
      const ov = !!document.querySelector('.overlay, .modal, [role=dialog]');
      const toast = !!document.querySelector('.toasts *');
      const active = (() => { const a = document.querySelector('main .chip.on, main .active, main [aria-selected="true"]'); return !!a; })();
      return {mut, ov, toast, opened: window.__opened, printed: window.__printed, downloaded: window.__downloaded, active};
    });
    let verdict;
    const isActive = await p.evaluate((label) => { const a=[...document.querySelectorAll('main .chip.on, main .active')].find(e=>((e.innerText||'').trim().replace(/\s+/g,' ').slice(0,44))===label); return !!a; }, c.label);
    if (c.disabled) verdict = c.title ? 'disabled-with-reason' : 'disabled-no-reason';
    else if (sawDialog) verdict = 'confirm';
    else if (after.opened > 0 || after.printed > 0) verdict = 'acts-print';
    else if (after.downloaded > 0) verdict = 'acts-download';
    else if (isActive) verdict = 'already-active';
    else if (after.mut > 0 || after.ov || after.toast) verdict = 'acts';
    else verdict = 'DEAD';
    out.push({route:r, label:c.label, verdict, title:c.title, empty});
    await p.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})); });
    await new Promise(s=>setTimeout(s,150));
    const closed = await p.evaluate(() => { const ov=document.querySelector('.overlay'); if(ov){ const x=[...ov.querySelectorAll('button')].find(b=>/إغلاق|×|✕|إلغاء/.test(b.innerText||'')); if(x){x.click(); return true;} } return false; });
    if (closed) await new Promise(s=>setTimeout(s,250));
    if (await p.evaluate((r)=>location.hash !== '#/'+r, r)) { await p.goto(`${process.env.BASE ?? 'http://localhost:8088'}/#/${r}`,{waitUntil:'networkidle0'}); await new Promise(s=>setTimeout(s,600)); }
  }
  out.push({route:r, label:'— end —', verdict:'marker', title:'', empty});
  process.stderr.write(`${r}: ${ctrls.length} distinct, ${Math.round((Date.now()-t0)/1000)}s\n`);
}
fs.appendFileSync('/tmp/audit2.jsonl', out.map(o=>JSON.stringify(o)).join('\n')+'\n');
await b.close();
console.log(JSON.stringify({routes:ROUTES.slice(from,to), distinct: out.filter(o=>o.verdict!=='marker').length, dead: out.filter(o=>o.verdict==='DEAD').length}));
