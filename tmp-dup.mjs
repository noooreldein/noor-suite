import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--lang=ar-EG']});
const page=await browser.newPage(); page.on('pageerror',()=>{});
await page.setViewport({width:1440,height:900});
await page.goto('http://localhost:5199/',{waitUntil:'networkidle2',timeout:60000});
try{await page.waitForSelector('.onb-guest',{timeout:15000});await page.click('.onb-guest');await sleep(900);await page.click('.onb-seed');}catch{}
for(let i=0;i<30;i++){await sleep(400);if(await page.evaluate(()=>!!document.querySelector('.dash')))break;}
await page.evaluate(()=>{location.hash='/accounting';}); await sleep(1200);
const res = await page.evaluate(()=>{
  const rows=[...document.querySelectorAll('.tbl-scroll table tbody tr')];
  const num=(s)=>(s.match(/\d[\d,]*(?:\.\d+)?/g)||[]).map(x=>Number(x.replace(/,/g,''))).filter(n=>!Number.isNaN(n));
  const out={rows:0, compared:0, differ:[], unbalanced:[], missing:0};
  for(const tr of rows){
    const td=[...tr.children];
    if(td.length<6) { out.missing++; continue; }
    out.rows++;
    const debitCell=td[3].innerText, creditCell=td[4].innerText, valueCell=td[5].innerText;
    const d=num(debitCell), c=num(creditCell), v=num(valueCell);
    if(!v.length){ out.missing++; continue; }
    const debitTotal=Math.round(d.reduce((a,b)=>a+b,0)*100)/100;
    const creditTotal=Math.round(c.reduce((a,b)=>a+b,0)*100)/100;
    const value=v[v.length-1];
    out.compared++;
    if(Math.abs(value-debitTotal)>0.005) out.differ.push({date:td[0].innerText.trim(), value, debitTotal, creditTotal, debitCell:debitCell.slice(0,80), valueCell});
    if(Math.abs(debitTotal-creditTotal)>0.005) out.unbalanced.push({date:td[0].innerText.trim(), debitTotal, creditTotal});
  }
  return out;
});
console.log(JSON.stringify({rows:res.rows, compared:res.compared, missing:res.missing, differCount:res.differ.length, unbalancedCount:res.unbalanced.length, sampleDiffer:res.differ.slice(0,3), sampleUnbalanced:res.unbalanced.slice(0,3)},null,1));
await browser.close();
