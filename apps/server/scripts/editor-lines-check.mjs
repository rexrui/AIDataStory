import {checkLight} from './fixed-light.mjs';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1';
const app=createApp(db,{origin});
const host=await app.listen({host:'127.0.0.1',port:0});
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 const page=await browser.newPage();
 page.setDefaultTimeout(4500);
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 const reg=await page.request.post(host+'/register',{headers:{origin},form:{user_code:'Test_editor-lines',nickname:'TryEdit',email:'editor@example.test',password:'test'},maxRedirects:0});
 assert.equal(reg.status(),303);
 await page.goto(host+'/workspace/new?type=prompt');
 const body=page.locator('#document-editor'),style=page.getByLabel('段落样式',{exact:true});
 await body.waitFor();
 const select=async(start,end=start,n=1)=>{
  await body.evaluate((el,[start,end,n])=>{
   el.focus();
   const t=document.createTreeWalker(el,NodeFilter.SHOW_TEXT);
   let a,b;while(t.nextNode()){
    if(t.currentNode.data.includes(start))a=t.currentNode;
    if(t.currentNode.data.includes(end))b=t.currentNode;
   }
   window.getSelection().setBaseAndExtent(a,a.data.indexOf(start),b,b.data.indexOf(end)+n);
  },[start,end,n]);
  await page.waitForTimeout(120);
 };
 await page.evaluate(()=>{const source=document.querySelector('[data-rich-source]');
  source.value='第一段\n中间\n最后一段';source.dispatchEvent(new Event('input',{bubbles:true}));
 });
 await select('中间');await style.selectOption('2');
 assert.equal(await body.locator('h2').innerText(),'中间');
 await select('第一段','中间');await style.selectOption('1');
 assert.deepEqual(await body.locator('h1').allInnerTexts(),['第一段','中间']);
 await select('中间','中间',0);await style.selectOption('0');
 assert.deepEqual(await body.locator('h1').allInnerTexts(),['第一段']);
 await select('第一段','中间');
 assert.equal(await style.inputValue(),'mixed');
 await style.selectOption('0');
 assert.equal(await body.locator('h1').count(),0);
 await page.getByRole('button',{name:'Markdown',exact:true}).click();
 await page.locator('.md-desk textarea').fill('开始\n中间\n末尾');
 await page.getByRole('button',{name:'应用到正文'}).click();
 await select('中间');await style.selectOption('3');
 assert.equal(await body.locator('h3').innerText(),'中间');
 assert.match(await body.innerText(),/末尾/);
 await page.locator('.rich-toolbar [aria-label=撤销]').click();
 assert.equal(await body.locator('h3').count(),0);
 await body.fill('开头');await page.keyboard.press('End');
 for(const line of ['中间','结束']){await page.keyboard.press('Shift+Enter');await page.keyboard.insertText(line);}
 await select('中间');await style.selectOption('2');
 assert.equal(await body.locator('h2').innerText(),'中间');
 for(const width of [1440,390,320]){
  await page.setViewportSize({width,height:860});
  for(const theme of ['light','dark']){
   await checkLight(page,theme);
   await body.scrollIntoViewIfNeeded();await select('中间');
   const bubble=page.locator('.line-tools:visible');await bubble.waitFor();
   const box=await bubble.boundingBox();
   assert.ok(box.x>=0&&box.x+box.width<=width);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   if(process.env.ADS_DOCUMENT_EVIDENCE)await page.screenshot({path:process.env.ADS_DOCUMENT_EVIDENCE+'/lines-'+width+'-'+theme+'.png'});
  }
 }
 await page.locator('.line-tools button').first().click();
 assert.equal(await body.locator('h2 strong').innerText(),'中');
 assert.deepEqual(errors,[]);
 console.log('Selected lines, Markdown, hard breaks, undo, toolbar and layouts passed');
}finally{await browser.close();await app.close();await db.close();}
