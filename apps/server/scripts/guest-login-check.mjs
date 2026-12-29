// Run after the server build with ADS_PLAYWRIGHT_MODULE and ADS_CHROME.
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const origin='http://127.0.0.1:49416';
const db=await openDb({dataDir:'memory://'}),app=createApp(db,{origin});
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 await app.listen({host:'127.0.0.1',port:49416});
 for(const width of [1440,390])for(const theme of ['light','dark']){
  const page=await browser.newPage({viewport:{width,height:850},hasTouch:width===390,isMobile:width===390});
  await page.emulateMedia({colorScheme:theme});
  page.setDefaultTimeout(6000);
  await page.addInitScript(t=>localStorage.setItem('aidatastory.manualTheme.v1',t),theme);
  const posts=[];
  page.on('request',r=>{if(r.method()==='POST')posts.push(new URL(r.url()).pathname);});
  const inspect=()=>page.evaluate(()=>({
   path:location.pathname,focus:document.activeElement.tagName,dialog:!!document.querySelector('#capture-chat[open]'),
   open:JSON.parse(sessionStorage.getItem('assistant:tab'))?.open,theme:document.documentElement.dataset.theme
  }));
  const click=locator=>width===390?locator.tap():locator.click();
  await page.goto(origin+'/discover?view=list');
  await click(page.locator('[data-assistant-toggle]'));
  const input=page.locator('.chat-compose textarea');
  await input.fill('找我的视频复刻');
  await click(page.locator('.chat-compose [type=submit]'));
  await input.fill('尚未提交的合成标记');
  await click(page.locator('#capture-chat a[href="/login"]'));
  await page.waitForURL(origin+'/login');
  await page.waitForTimeout(450);
  const login=await inspect();
  console.log(width,login,posts);
  if(process.env.ADS_EVIDENCE)await page.screenshot({path:process.env.ADS_EVIDENCE+'/'+width+'-'+theme+'.png'});
  assert.equal(login.dialog,false);
  assert.equal(login.theme,'light');
  const launcher=page.locator('[data-assistant-toggle]');
  async function check(path){
   await page.waitForURL(url=>url.pathname===path);
   await page.waitForLoadState('load');
   await page.waitForTimeout(200);
   const v=await inspect();
   assert.equal(v.open,false);assert.equal(v.dialog,false);assert.notEqual(v.focus,'TEXTAREA');
   const email=page.locator('main input[name=email]');
   await click(email);
   assert.ok(await email.evaluate(e=>e===document.activeElement));
   await page.keyboard.press('Tab');
   assert.ok(await page.evaluate(()=>!!document.activeElement.closest('main form')));
   assert.ok(!await page.evaluate(()=>JSON.stringify(sessionStorage).includes('合成标记')));
  }
  await check('/login');
  await click(launcher);
  assert.equal(await input.inputValue(),'');
  await click(page.locator('.chat-close'));
  await page.reload();await check('/login');
  await page.goBack();
  await input.waitFor();
  assert.equal(await input.inputValue(),'尚未提交的合成标记');
  console.log('back',await inspect(),(await input.inputValue()).length);
  assert.deepEqual(posts,['/workspace/chats/guest']);
  await page.goForward();await check('/login');
  await click(page.locator('.auth-links a[href="/register"]'));await check('/register');
  await click(page.locator('.auth-links a[href="/login"]'));await check('/login');
  await click(page.locator('.auth-links a[href="/recover"]'));await check('/recover');
  for(const path of ['/login','/register','/recover']){
   await page.evaluate(()=>{const s=JSON.parse(sessionStorage.getItem('assistant:tab'));s.open=true;sessionStorage.setItem('assistant:tab',JSON.stringify(s));});
   await page.goto(origin+path+'?assistant=1#assistant');await check(path);
   await page.reload();await check(path);
   const [response]=await Promise.all([page.waitForResponse(r=>r.request().method()==='POST'),
    page.locator('main form').evaluate(f=>{f.noValidate=true;f.requestSubmit();})]);
   assert.ok(response.status()>=400&&response.status()<500);
   await check(path);
  }
  await page.goto(origin+'/discover');
  await click(page.locator('.account-entry'));await check('/login');
  await page.goto(origin+'/discover?assistant=1');await input.waitFor();
  await page.reload();await input.waitFor();
  assert.deepEqual(posts,['/workspace/chats/guest','/login','/register','/recover']);
  console.log('PASS',width,theme,posts);
  await page.close();
 }
}finally{await browser.close();await app.close();await db.close();}
