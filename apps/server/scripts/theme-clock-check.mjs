import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
const {chromium}=await import(pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href);
const base=process.env.ADS_UI_URL||'http://localhost:60937';
assert.ok(['http://localhost:60937','https://iceblueai.com','https://www.iceblueai.com'].includes(base));
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 for(const width of [1440,390,320]){
  // Deliberately use a non-Beijing browser zone.
  const p=await browser.newPage({viewport:{width,height:900},timezoneId:'America/Los_Angeles'});
  await p.clock.install({time:new Date('2026-12-05T22:59:50Z')});
  await p.goto(base+'/login');
  assert.equal(await p.locator('html').getAttribute('data-theme'),'dark');
  assert.equal(await p.locator('html').getAttribute('data-theme-mode'),'auto');
  await p.clock.fastForward(20000);
  assert.equal(await p.locator('html').getAttribute('data-theme'),'light');
  await p.getByRole('group',{name:'外观主题'}).getByRole('button',{name:'暗色',exact:true}).click();
  assert.equal(await p.getByRole('group',{name:'外观主题'}).getByRole('button').count(),2);
  await p.reload();assert.equal(await p.locator('html').getAttribute('data-theme-mode'),'auto');
  assert.equal(await p.locator('html').getAttribute('data-theme'),'light');
  await p.clock.fastForward(12*3600000);
  assert.equal(await p.locator('html').getAttribute('data-theme'),'dark');
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await p.close();console.log('Beijing theme schedule passed: '+base+' '+width+'px, non-Beijing browser timezone');
 }
}finally{await browser.close();}
