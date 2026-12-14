import puppeteer from 'puppeteer-core';
const sleep=(ms)=>new Promise(r=>setTimeout(r,ms));
const browser=await puppeteer.launch({executablePath:'/usr/bin/google-chrome',headless:'new',args:['--no-sandbox','--disable-dev-shm-usage','--lang=ar-EG']});
const page=await browser.newPage();
page.on('pageerror',()=>{});
await page.setViewport({width:1440,height:900});
await page.goto('http://localhost:5199/',{waitUntil:'networkidle2',timeout:60000});
try{await page.waitForSelector('.onb-guest',{timeout:15000});await page.click('.onb-guest');await sleep(900);await page.click('.onb-seed');}catch{}
for(let i=0;i<30;i++){await sleep(400);if(await page.evaluate(()=>!!document.querySelector('.dash')))break;}
for (const route of ['bi','dashboard','accounting','reports']) {
  await page.setViewport({width:1280,height:900});
  await page.evaluate(r=>{location.hash='/'+r;},route); await sleep(800);
  await page.screenshot({path:`/downloads/audit-${route}-1280.png`});
}
await browser.close();
