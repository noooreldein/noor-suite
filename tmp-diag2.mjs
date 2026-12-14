import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--lang=ar-EG']});
const page=await browser.newPage(); page.on('pageerror',()=>{});
await page.setViewport({width:1280,height:900});
await page.goto('http://localhost:5199/',{waitUntil:'networkidle2',timeout:60000});
try{await page.waitForSelector('.onb-guest',{timeout:15000});await page.click('.onb-guest');await sleep(900);await page.click('.onb-seed');}catch{}
for(let i=0;i<30;i++){await sleep(400);if(await page.evaluate(()=>!!document.querySelector('.dash')))break;}
await page.evaluate(()=>{location.hash='/accounting';}); await sleep(900);
const out = await page.evaluate(()=>{
  const px=v=>Math.round(v);
  const rows=[];
  for (const box of document.querySelectorAll('main *')) {
    if(!box.children.length) continue;
    const cs=getComputedStyle(box);
    if(cs.display==='none'||cs.visibility==='hidden') continue;
    if(cs.position==='absolute'||cs.position==='fixed') continue;
    if(box.closest('svg')) continue;
    const r=box.getBoundingClientRect(); if(!r.width||!r.height) continue;
    const padL=parseFloat(cs.paddingLeft)||0,padR=parseFloat(cs.paddingRight)||0;
    const left=r.left+padL, right=r.right-padR;
    let minL=Infinity,maxR=-Infinity;
    for(const c of box.children){
      const p=getComputedStyle(c).position; if(p==='absolute'||p==='fixed') continue;
      const cr=c.getBoundingClientRect(); if(!cr.width&&!cr.height) continue;
      minL=Math.min(minL,cr.left); maxR=Math.max(maxR,cr.right);
    }
    if(!Number.isFinite(minL)) continue;
    const s=px(left-minL), e=px(maxR-right);
    if(Math.max(s,e)<=2) continue;
    rows.push({tag:box.tagName, cls:String(box.className).slice(0,30), s, e,
      overflowX:cs.overflowX, scrollW:box.scrollWidth, clientW:box.clientWidth,
      scrollable: box.scrollWidth > box.clientWidth + 1 && ['auto','scroll'].includes(cs.overflowX),
      parent: box.parentElement ? box.parentElement.tagName+'.'+String(box.parentElement.className).slice(0,24)+' ox='+getComputedStyle(box.parentElement).overflowX : null});
  }
  return rows;
});
for (const o of out) console.log(JSON.stringify(o));
await browser.close();
