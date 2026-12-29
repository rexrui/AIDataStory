// Run after build with the same isolated Chrome prerequisites as guest-login-check.mjs.
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
import assert from 'node:assert/strict';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {choose} from '../dist/assets/chat-consent.js';

const db=await openDb({dataDir:'memory://'}),port=49885,origin='http://127.0.0.1:'+port,app=createApp(db,{origin});
const store=identityStore(db),token=await store.register('studio@example.test','studio','fixture','studio');
const {id}=await store.actor(token);
await choose(db,id,false);
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 await app.listen({host:'127.0.0.1',port});
 const sample={title:'门店日常巡检',summary:'根据门店检查表核对事项',body:Array.from({length:120},(_,i)=>'第'+i+'项 逐项核对，保留空格  和换行。').join('\n\n'),audience:'店长'};
 const assets=assetStore(db);
 for(const [width,mode] of [[1415,'editing'],[390,'pending'],[1415,'save'],[390,'save']]){
  const asset=mode==='save'?null:await assets.create(id,'ai_app',contentFrom('ai_app',{...sample,topic:'office',title:'原稿'+mode}),'draft',false);
  // Reuse the same body to exercise the explicit duplicate warning.
  const p=await browser.newPage({viewport:{width,height:830},isMobile:width<500,hasTouch:width<500,reducedMotion:'reduce'});
  p.setDefaultTimeout(8000);
  await p.context().addCookies([{url:origin,name:'ads_session',value:token}]);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  await p.addInitScript(theme=>localStorage.setItem('aidatastory.manualTheme.v1',theme),width>500?'light':'dark');
  const calls=[],saves=[];
  p.on('response',r=>{if(r.url().endsWith('/studio/save'))saves.push([r.status(),!!r.request().postDataJSON().acceptDuplicate]);});
  p.on('request',r=>{if(r.method()==='POST')calls.push(new URL(r.url()).pathname.split('/').pop())});
  p.on('dialog',d=>d.accept());
  p.on('pageerror',e=>console.log(e.message));
  await p.goto(origin+'/discover?view=list');
  // Seed an unsaved, versioned proposal through the same local session API.
  await p.evaluate(async ({sample,asset})=>{
    const {csrf,account}=await (await fetch('/assistant/bootstrap')).json();
    const post=async (op,data={})=>{
     const resp=await fetch('/workspace/assistant/studio/'+op,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({csrf,account,protocol:3,...data})});
     const r=JSON.parse((await resp.text()).trim().split('\n').at(-1));
     if(!resp.ok)throw Error(r.error);return r;
    };
    const {chatId,seq}=await post('open');
    let state=await post('turn',{chatId,seq,text:asset?'标题改成合成目标':'整理成 AI App',...(asset?{target:{id:asset,version:1}}:{type:'ai_app'}),requestId:crypto.randomUUID(),remote:false,inputs:asset?[]:[{text:'巡检流程，每日登记。'}]});
    const edit=values=>post('edit',{chatId,seq:state.seq,proposalId:state.proposalId,values});
    state=await edit(sample);
    const saved=JSON.parse(sessionStorage.getItem('assistant:tab'));
    sessionStorage.setItem('assistant:tab',JSON.stringify({...saved,studioId:chatId,open:true}));
  },{asset,sample:{...sample,title:sample.title+width}});
  await p.reload();
  const panel=p.locator('#capture-chat'),entry=panel.locator('.chat-compose textarea');
  const card=panel.locator('.studio-compact');
  await card.getByRole('button',{name:'返回',exact:true}).click();
  const open=card.locator('.studio-open'),dialog=p.getByRole('dialog',{name:'编辑资产'});
  await open.click();await dialog.locator('.ProseMirror').waitFor();
  assert.equal(await dialog.locator('[name=body]').inputValue(),sample.body);
  assert.equal(await dialog.evaluate(e=>e.clientWidth),width);
  assert.ok(await dialog.locator('.rich-toolbar [title]').count()>=13);
  if(process.env.ADS_CHECK_OUTPUT)await p.screenshot({path:process.env.ADS_CHECK_OUTPUT+'/editor-'+width+'.png'});
  await dialog.locator('.ProseMirror').press('ControlOrMeta+End');
  await p.keyboard.insertText('手动校对');
  if(asset){
   if(mode==='pending'){
    await p.evaluate(()=>history.back());await p.getByText('暂存并返回').click();
    await card.locator('.pending-edit').waitFor();
   }
   const visible=show=>p.evaluate(show=>{
    Object.defineProperty(document,'hidden',{configurable:true,value:!show});
    document.dispatchEvent(new Event('visibilitychange'));
   },show);
   await visible(false);
   await assets.update(id,asset,1,contentFrom('ai_app',{...sample,topic:'office',title:'另一页新版',body:'另页正文B999'}),'draft',false);
   await visible(true);
   const conflict=panel.locator('.studio-conflict');
   await conflict.waitFor();
   const values=await conflict.locator('textarea[readonly]').evaluateAll(nodes=>nodes.map(e=>e.value));
   assert.ok(values.some(v=>v.includes('手动校对'))&&values.includes('另页正文B999'));
   assert.equal(await card.count(),0);assert.ok(!calls.includes('save'));
   if(process.env.ADS_CHECK_OUTPUT)await p.screenshot({path:process.env.ADS_CHECK_OUTPUT+'/conflict-'+width+'.png'});
   const [latest]=await Promise.all([p.context().waitForEvent('page'),conflict.locator('a.studio-working').click()]);
   await latest.waitForURL(origin+'/workspace/'+asset);
   assert.equal(await latest.locator('[name=body]').inputValue(),'另页正文B999');
   await latest.close();
   await conflict.waitFor();
   await p.route('**/studio/state',r=>r.fulfill({status:409,json:{}}));
   await visible(false);await visible(true);await conflict.waitFor({state:'detached'});
   await panel.locator('.chat-status').getByText(/权限或版本/).waitFor();
   console.log(mode,calls);await p.context().close();continue;
  }
  await p.evaluate(()=>history.back());
  await p.getByText('暂存并返回').click();
  await card.locator('.pending-edit').waitFor();
  for(const text of ['保存吧','你好']){
   await entry.fill(text);await entry.press('Enter');
   await panel.locator('.chat-status').getByText(/未应用/).waitFor();
   assert.equal(await entry.inputValue(),text);
   assert.equal(calls.filter(c=>c==='turn').length,1);
   assert.ok(!calls.includes('save'));
  }
  await entry.fill('');
  await open.click();await dialog.locator('.ProseMirror').waitFor();
  assert.ok((await dialog.locator('.ProseMirror').textContent()).includes('手动校对'));
  await dialog.locator('[data-apply]').click();await dialog.waitFor({state:'detached'});
  await entry.fill('保存吧');await entry.press('Enter');
  const confirm=card.getByRole('button',{name:'确认保存'});
  await confirm.waitFor();
  assert.ok((await card.locator('.studio-compare').textContent()).includes('手动校对'));
  assert.ok(!calls.includes('save'));
  await confirm.evaluate(b=>{b.click();b.click();});
  const link=panel.locator('a.studio-working').first();await link.waitFor();
  assert.deepEqual(saves,width===1415?[[200,false]]:[[409,false],[200,true]]);
  await entry.fill('未发送内容');
  const href=await link.getAttribute('href');
  await link.click();await p.waitForURL(origin+href);
  assert.ok((await p.locator('[name=body]').inputValue()).includes('手动校对'));
  await p.locator('.studio-return').click();await card.waitFor();
  assert.equal(await entry.inputValue(),'未发送内容');
  assert.match(await panel.innerText(),/工作版已保存/);
  assert.deepEqual(saves,width===1415?[[200,false]]:[[409,false],[200,true]]);
  console.log(width,calls);
  await p.context().close();
 }
}finally{await browser.close();await app.close();await db.close();}
