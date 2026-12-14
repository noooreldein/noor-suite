import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--lang=ar-EG']});
const page=await browser.newPage(); page.on('pageerror',()=>{});
await page.setViewport({width:1280,height:900});
await page.goto('http://localhost:5199/',{waitUntil:'networkidle2',timeout:60000});
try{await page.waitForSelector('.onb-guest',{timeout:15000});await page.click('.onb-guest');await sleep(900);await page.click('.onb-seed');}catch{}
for(let i=0;i<30;i++){await sleep(400);if(await page.evaluate(()=>!!document.querySelector('.dash')))break;}
for (const w of [1440,1366,1280]) {
  await page.setViewport({width:w,height:900});
  await page.evaluate(()=>{location.hash='/accounting';}); await sleep(900);
  const st=await page.evaluate(()=>{
    const t=document.querySelector('.tbl-scroll table'); const wrap=document.querySelector('.tbl-scroll');
    const hint=document.querySelector('.tbl-hint');
    return {table:[t.scrollWidth,t.clientWidth], wrap:[wrap.scrollWidth,wrap.clientWidth], scrollable:wrap.classList.contains('is-scrollable'), hint:hint?hint.textContent.slice(0,12):null, cols:document.querySelectorAll('.tbl-scroll thead th').length};
  });
  console.log(w, JSON.stringify(st));
}
await page.setViewport({width:1280,height:900});
await page.screenshot({path:'/downloads/accounting-1280-no-value-col.png'});
await browser.close();
