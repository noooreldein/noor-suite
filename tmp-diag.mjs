import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--lang=ar-EG']});
const page=await browser.newPage();
page.on('pageerror',()=>{});
await page.setViewport({width:1440,height:900});
await page.goto('http://localhost:5199/',{waitUntil:'networkidle2',timeout:60000});
try{await page.waitForSelector('.onb-guest',{timeout:15000});await page.click('.onb-guest');await sleep(900);await page.click('.onb-seed');}catch{}
for(let i=0;i<30;i++){await sleep(400);if(await page.evaluate(()=>!!document.querySelector('.dash')))break;}
for (const route of ['bi','reports']) {
  await page.evaluate(r=>{location.hash='/'+r;},route); await sleep(700);
  const out = await page.evaluate(()=>{
    const px=v=>Math.round(v); const res=[];
    for (const box of document.querySelectorAll('main *')) {
      if(!box.children.length) continue;
      const cs=getComputedStyle(box);
      if(cs.display==='none'||cs.visibility==='hidden') continue;
      if(cs.position==='absolute'||cs.position==='fixed') continue;
      const r=box.getBoundingClientRect(); if(!r.width||!r.height) continue;
      const padL=parseFloat(cs.paddingLeft)||0,padR=parseFloat(cs.paddingRight)||0;
      const left=r.left+padL+(parseFloat(cs.borderLeftWidth)||0), right=r.right-padR-(parseFloat(cs.borderRightWidth)||0);
      let minL=Infinity,maxR=-Infinity;
      const kids=[];
      for(const c of box.children){
        const p=getComputedStyle(c).position; if(p==='absolute'||p==='fixed') continue;
        const cr=c.getBoundingClientRect(); if(!cr.width&&!cr.height) continue;
        minL=Math.min(minL,cr.left); maxR=Math.max(maxR,cr.right);
        kids.push(c.tagName+'['+px(cr.left)+','+px(cr.right)+']');
      }
      if(!Number.isFinite(minL)) continue;
      const s=px(left-minL), e=px(maxR-right);
      if(Math.max(s,e)>2) res.push({tag:box.tagName,cls:String(box.className),insideSvg:!!box.closest('svg'),box:[px(left),px(right)],s,e,kids:kids.slice(0,6),n:box.children.length});
    }
    return res;
  });
  console.log('=== '+route+' 1440 ===');
  for(const o of out) console.log(JSON.stringify(o));
}
await page.evaluate(()=>{location.hash='/quotations';}); await sleep(700);
const q = await page.evaluate(()=>{
  const out=[];
  for(const el of document.querySelectorAll('button, a')){
    if(!el.closest('tr, li, .row')) continue;
    if(!el.getClientRects().length) continue;
    const txt=(el.innerText||'').trim();
    if(!(/btn-danger\b/.test(el.className)||/^(حذف|إزالة|مسح)$/.test(txt))) continue;
    const cs=getComputedStyle(el); const row=el.closest('tr, li, .row');
    out.push({txt:txt.slice(0,14),cls:String(el.className),bg:cs.backgroundColor,rowBg:getComputedStyle(row).backgroundColor,rowTag:row.tagName+'.'+String(row.className).slice(0,18)});
  }
  return out.slice(0,4);
});
console.log('=== quotations destructive in rows ===');
for(const o of q) console.log(JSON.stringify(o));
await browser.close();
