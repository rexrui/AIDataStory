// Run after build with the same isolated Chrome prerequisites as guest-login-check.mjs.
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
import assert from 'node:assert/strict';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {choose} from '../dist/assets/chat-consent.js';

const db=await openDb({dataDir:'memory://'}),port=49882,origin='http://127.0.0.1:'+port,app=createApp(db,{origin});
const store=identityStore(db),token=await store.register('studio@example.test','studio','fixture','studio');
const {id}=await store.actor(token);
await choose(db,id,false);
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
for(const title of ['营销复盘','营销计划','营销清单','营销周报','制作PPT提纲','PPT 幻灯片排版','PPT 路演演示文稿','PPT PowerPoint 讲义','制作PPT团队协作超长标题充分展示每个名称和应用用途']){
 await assetStore(db).create(id,'skill',contentFrom('skill',{title,summary:'核对受众和材料。按内容逐页安排。',body:'先核对'+title+'输入，再逐项处理。',topic:'office'}),'draft',true);
}
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 await app.listen({host:'127.0.0.1',port});
 for(const member of [false,true])for(const width of [1415,1920,390,320]){
  const mobile=width<500;
  const p=await browser.newPage({viewport:{width,height:mobile?760:830},isMobile:mobile,hasTouch:mobile,reducedMotion:'reduce'});
  p.setDefaultTimeout(8000);
  const early=width===1415||width===390,fallback=width===390;
  if(fallback)await p.addInitScript(()=>Object.defineProperty(window,'navigation',{value:undefined}));
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  if(member)await p.context().addCookies([{url:origin,name:'ads_session',value:token}]);
  await p.addInitScript(dark=>localStorage.setItem('aidatastory.manualTheme.v1',dark?'dark':'light'),width===390);
  await p.goto(origin+'/discover?view=list');
  await p.locator('[data-assistant-toggle]').click();
  const panel=p.locator('#capture-chat'),entry=panel.locator('.chat-compose textarea');
  const click=locator=>mobile?locator.tap():locator.click();
  if(!mobile){await click(panel.locator('.chat-more'));await click(panel.locator('.chat-zoom'));}
  if(member){
   const plus=panel.locator('.material-attach'),picker=panel.locator('.studio-picker');
   await entry.fill('保留未发送文字');
   const large=await panel.evaluate(el=>el.classList.contains('large'));
   await click(plus);await picker.waitFor();
   await plus.dispatchEvent('keydown',{key:'Escape',isComposing:true});
   assert.ok(await picker.isVisible());
   await p.keyboard.press('Escape');
   assert.ok(await panel.isVisible()&&!await picker.isVisible());
   assert.ok(await plus.evaluate(el=>document.activeElement===el));
   assert.equal(await panel.evaluate(el=>el.classList.contains('large')),large);
   assert.equal(await entry.inputValue(),'保留未发送文字');
   if(!mobile){
    await p.keyboard.press('Escape');
    assert.ok(await panel.isVisible()&&!await panel.evaluate(el=>el.classList.contains('large')));
    assert.equal(await entry.inputValue(),'保留未发送文字');
   }
   await p.keyboard.press('Escape');
   assert.ok(!await panel.isVisible());
   await click(p.locator('[data-assistant-toggle]'));
   assert.equal(await entry.inputValue(),'保留未发送文字');
   if(!mobile){
    if(!await panel.locator('.chat-zoom').isVisible())await click(panel.locator('.chat-more'));
    await click(panel.locator('.chat-zoom'));
   }
  }
  const groups=panel.locator(member?'.studio-results':'.chat-results');
  for(const text of ['你好','帮我查询PPT资产','帮我查询营销相关资产','你好']){
   await entry.fill(text);await click(panel.locator('.chat-compose [type=submit]'));
   await entry.evaluate(el=>new Promise((ok,fail)=>{let n=0;const poll=()=>!el.value?ok():n++>150?fail(Error('input remained')):setTimeout(poll,50);poll();}));
  }
  assert.equal(await groups.count(),2);
  const first=groups.first(),links=first.locator('a');
  assert.equal(await links.count(),5);assert.equal(await groups.last().locator('a').count(),4);
  const link=links.nth(1),title=await link.textContent(),href=await link.getAttribute('href');
  const other=await groups.last().locator('a').nth(1).textContent();
  assert.notEqual(other,title);
  if(!mobile)for(const group of [first,groups.last()]){
   const visible=group.locator('.chat-result:visible');
   const track=await panel.locator('.chat-compose').boundingBox();
   assert.equal(await visible.count(),Math.min(await group.locator('a').count(),Math.floor((track.width+12)/332),5));
   const last=await visible.last().boundingBox();
   console.log({track,last,visible:await visible.count()});
   assert.ok(Math.abs(last.x+last.width-track.x-track.width)<1);
  }
  const follow=first.locator('.result-follow').nth(1);
  await follow.scrollIntoViewIfNeeded();
  const metrics=await follow.evaluate(el=>{
   const {left,right,top,width,height}=el.getBoundingClientRect();
   return [left>=0,right<=visualViewport.width,width>=44,height>=44,
    el.contains(document.elementFromPoint(left+width/2,top+height/2)),getComputedStyle(el).position];
  });
  console.log({member,width,metrics});
  assert.deepEqual(metrics,[true,true,true,true,true,'static']);
  await click(follow);
  assert.match(await entry.inputValue(),/第[2二]/);
  await entry.fill('第二个怎么用？');
  // The detail document can be left before its deferred launcher starts.
  let blocked=0;
  if(early)await p.route('**/shell-theme.js?*',route=>{blocked++;return route.abort();},{times:1});
  await click(link);await p.waitForURL(origin+href);
  if(early){
   assert.equal(blocked,1);
   assert.equal(await p.evaluate(()=>JSON.parse(sessionStorage.getItem('assistant:tab')).assetKey),null);
  }
  assert.equal(await panel.isVisible(),false);
  await p.goBack();await links.nth(1).waitFor();
  assert.equal(await groups.count(),2);
  if(early){
   assert.equal(await entry.inputValue(),'第二个怎么用？');
   assert.equal(await links.nth(1).textContent(),title);
   await p.goForward();await p.waitForURL(origin+href);
   assert.equal(await panel.isVisible(),false);
   assert.equal(await p.evaluate(()=>JSON.parse(sessionStorage.getItem('assistant:tab')).open),false);
   await p.goBack();await links.nth(1).waitFor();
   assert.equal(await groups.count(),2);
   console.log('early back, forward, back',{member,fallback});
  }
  assert.equal(await groups.nth(1).locator('a').nth(1).textContent(),other);
  assert.equal(await links.nth(1).textContent(),title);
  assert.equal(await entry.inputValue(),'第二个怎么用？');
  await click(panel.locator('.chat-compose [type=submit]'));
  await entry.evaluate(el=>new Promise((ok,fail)=>{let n=0;const poll=()=>!el.value?ok():n++>150?fail(Error('input remained')):setTimeout(poll,50);poll();}));
  const reply=await panel.locator(member?'.studio-excerpts':'.chat-reply').last().innerText();
  assert.ok(reply.includes('先核对'+title+'输入'),reply);
  assert.ok(!reply.includes('先核对'+other+'输入'));
  await p.context().close();
 }
}finally{await browser.close();await app.close();await db.close();}
