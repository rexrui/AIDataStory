import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';

const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1';
const app=createApp(db,{origin});
const host=await app.listen({host:'127.0.0.1',port:0});
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 const context=await browser.newContext();
 const response=await context.request.post(host+'/register',{headers:{origin},form:{user_code:'Test_reader-paint',nickname:'文档测试',email:'paint@example.test',password:'test'},maxRedirects:0});
 assert.equal(response.status(),303);
 const owner=(await db.query("SELECT id FROM users WHERE email='paint@example.test'")).rows[0].id;
 const body='## 操作步骤\n\n- **检查输入**\n- 输出结果\n\n|项目|状态|\n|---|---|\n|示例|通过|';
 await assetStore(db).create(owner,'skill',contentFrom('skill',{title:'会议记录',summary:'对照会议记录提取结论与后续行动，确认负责人和时间。',topic:'office',body}),'draft',true);
 const url=host+'/workspace/'+(await db.query('SELECT id FROM assets LIMIT 1')).rows[0].id;
 for(const width of [1440,1024,390]){
  for(const theme of ['light','dark']){
   const page=await context.newPage();
   await page.emulateMedia({colorScheme:theme});
  page.setDefaultTimeout(6000);
   await page.setViewportSize({width,height:940});
   await page.addInitScript(mode=>{
    localStorage.setItem('aidatastory.manualTheme.v1',mode);
    Object.defineProperty(navigator,'clipboard',{value:{writeText:async text=>window.copied=text}});
   },theme);
   const errors=[],requests=[];
   page.on('request',r=>requests.push(new URL(r.url()).pathname));
   page.on('pageerror',e=>errors.push(e.message));
   await page.goto(url+'?read=1&from=%2Fdiscover%3Fview%3Dlist');
   assert.equal(await page.locator('[data-document-body] h2').innerText(),'操作步骤');
   assert.equal(await page.locator('.document-outline-child').count(),1);
   await page.locator('[data-document-copy]').click();
   assert.equal(await page.evaluate(()=>window.copied),body);
   const gate=Promise.withResolvers();
   await page.route('**/document-editor.mjs*',async route=>{await gate.promise;await route.continue();});
   await page.getByRole('link',{name:'编辑资产',exact:true}).click({noWaitAfter:true});
   const preview=page.locator('[data-editor-preview] h2');
   await preview.waitFor();
   assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
   assert.equal(await page.locator('[data-rich-source]').isVisible(),false);
   assert.equal(await page.locator('#document-editor').count(),0);
   const before=await preview.boundingBox();
   const script=await page.locator('link[rel=modulepreload]').getAttribute('href');
   assert.match((await page.request.get(host+script)).headers()['cache-control'],/immutable/);
   assert.equal((await page.request.get(url)).headers()['cache-control'],'no-store');
   gate.resolve();
   const heading=page.locator('#document-editor h2');
   await heading.waitFor();
   const after=await heading.boundingBox();
   console.log({width,theme,shift:after.y-before.y});
   assert.ok(Math.abs(after.y-before.y)<=5);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   const form=await page.locator('#studio-edit').evaluate(el=>Object.fromEntries(new FormData(el)));
   assert.equal(form.body,body);
   assert.equal(form.bodyHtml,'');
   assert.equal(requests.includes('/markdown-desk.mjs'),false);
   await page.getByRole('button',{name:'Markdown',exact:true}).click();
   await page.getByLabel('Markdown 源文',{exact:true}).waitFor();
   assert.ok(requests.includes('/markdown-desk.mjs'));
   assert.equal(await page.getByLabel('Markdown 源文',{exact:true}).inputValue(),body);
   assert.deepEqual(errors,[]);
   await page.close();
  }
 }
 const repeat=await context.newPage();
 await repeat.goto(url);
 await repeat.locator('#document-editor').waitFor();
 await repeat.reload();
 await repeat.locator('#document-editor').waitFor();
 const transfer=await repeat.evaluate(()=>performance.getEntriesByType('resource').find(r=>r.name.includes('/document-editor.mjs'))?.transferSize);
 assert.equal(transfer,0,'a second edit should reuse the same cached static module');
 await repeat.close();
 const page=await context.newPage();
 await page.route('**/document-editor.mjs*',route=>route.abort());
 await page.goto(url);
 assert.match(await page.locator('[data-editor-preview] [role=status]').innerText(),/加载失败/);
 assert.equal(await page.locator('#studio-edit').evaluate(form=>form.dispatchEvent(new Event('submit',{bubbles:true,cancelable:true}))),false);
 console.log('Slow load, source preservation and failed module checks passed');
}finally{
 await browser.close();await app.close();await db.close();
}
