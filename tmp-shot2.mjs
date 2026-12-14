import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--lang=ar-EG']});
const page=await browser.newPage(); page.on('pageerror',()=>{});
await page.setViewport({width:1280,height:900});
await page.goto('http://localhost:5199/',{waitUntil:'networkidle2',timeout:60000});
try{await page.waitForSelector('.onb-guest',{timeout:15000});await page.click('.onb-guest');await sleep(900);await page.click('.onb-seed');}catch{}
for(let i=0;i<30;i++){await sleep(400);if(await page.evaluate(()=>!!document.querySelector('.dash')))break;}
await page.evaluate(()=>{location.hash='/accounting';}); await sleep(1000);
const st = await page.evaluate(()=>{
  const w=document.querySelector('.tbl-scroll'); const t=document.querySelector('.tbl-scroll table');
  const hint=document.querySelector('.tbl-hint');
  return {wrapScroll:[w.scrollWidth,w.clientWidth], tableScroll:[t.scrollWidth,t.clientWidth], isScrollable:w.classList.contains('is-scrollable'), hint:hint?getComputedStyle(hint).display:'none', hintText:hint?hint.textContent:null};
});
console.log(JSON.stringify(st));
await page.screenshot({path:'/downloads/audit-accounting-1280b.png'});
await browser.close();
