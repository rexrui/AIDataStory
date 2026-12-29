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
  // Both viewport runs begin with the same long source.
  const p=await browser.newPage({viewport:{width,height:830},isMobile:width<500,hasTouch:width<500,reducedMotion:'reduce'});
  p.setDefaultTimeout(8000);
  await p.context().addCookies([{url:origin,name:'ads_session',value:token}]);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  await p.addInitScript(theme=>localStorage.setItem('aidatastory.manualTheme.v1',theme),width>500?'light':'dark');
  // Exercise the browser fallback without Navigation API as well as traverseTo.
  if(width===390)await p.addInitScript(()=>Object.defineProperty(window,'navigation',{value:undefined}));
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
  const title=dialog.locator('[name=title]'),originalTitle=await title.inputValue();
  for(const count of [122,121,120]){
   await title.fill('校'.repeat(count));
   assert.equal((await title.inputValue()).length,count);
   assert.equal(await title.evaluate(e=>e.checkValidity()),count===120);
   if(count>120){
    assert.match(await dialog.locator('#title-guide').innerText(),/最多 120/);
    await dialog.locator('[data-apply]').click();
    assert.equal(calls.filter(c=>c==='edit').length,1);
   }
  }
  await title.fill(originalTitle);
  await dialog.locator('.ProseMirror').press('ControlOrMeta+End');
  await p.keyboard.insertText('手动校对'+width);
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
   assert.equal(await latest.locator('.studio-return').count(),0);
   await latest.close();
   await conflict.waitFor();
   await p.route('**/studio/state',r=>r.fulfill({status:409,json:{}}));
   await visible(false);await visible(true);await conflict.waitFor({state:'detached'});
   await panel.locator('.chat-status').getByText(/权限或版本/).waitFor();
   console.log(mode,calls);await p.context().close();continue;
  }
  const pending=p.getByRole('dialog',{name:'未应用修改'});
  await title.fill('校对中');
  await title.focus();assert.ok(await title.evaluate(el=>el.getRootNode().activeElement===el));
  await title.dispatchEvent('keydown',{key:'Escape',isComposing:true});
  assert.ok(!await pending.isVisible());
  await p.keyboard.down('Escape');await pending.waitFor();
  await p.keyboard.down('Escape');await p.keyboard.up('Escape');
  assert.ok(await pending.isVisible());
  await p.keyboard.press('Escape');await pending.waitFor({state:'hidden'});
  assert.equal(await title.inputValue(),'校对中');
  assert.ok(await title.evaluate(el=>el.getRootNode().activeElement===el));
  assert.ok((await dialog.locator('.ProseMirror').textContent()).includes('手动校对'));
  await title.fill(originalTitle);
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
  const applied=p.waitForResponse(r=>r.url().endsWith('/studio/edit'));
  await dialog.locator('[data-apply]').click();await dialog.waitFor({state:'detached'});
  const preview=(await (await applied).json()).draft.values;
  await entry.fill('保存吧');await entry.press('Enter');
  const confirm=card.getByRole('button',{name:'确认保存'});
  await confirm.waitFor();
  assert.ok((await card.locator('.studio-compare').textContent()).includes('手动校对'));
  assert.ok(!calls.includes('save'));
  let duplicate;
  if(width===390){
   // Formal-page saves may normalize the previous body's Markdown.
   duplicate=await assets.create(id,'ai_app',contentFrom('ai_app',{...preview,topic:'office',title:'同文档测试'}),'draft',false);
  }
  await confirm.evaluate(b=>{b.click();b.click();});
  const link=panel.locator('a.studio-working').first();await link.waitFor();
  assert.deepEqual(saves,width===1415?[[200,false]]:[[409,false],[200,true]]);
  if(duplicate)await db.query('UPDATE assets SET deleted_at=now() WHERE id=$1',[duplicate]);
  await entry.fill('未发送内容');
  const href=await link.getAttribute('href');
  const working=async()=>(await assets.owned(id,href.split('/').pop()))[0].content.body;
  const original=await working();
  assert.equal(original,preview.body);
  await link.click();await p.waitForURL(origin+href);
  assert.ok((await p.locator('[name=body]').inputValue()).includes('手动校对'));
  await p.locator('.studio-return').click();await card.waitFor();
  assert.equal(await entry.inputValue(),'未发送内容');
  assert.match(await panel.innerText(),/工作版已保存/);
  assert.deepEqual(saves,width===1415?[[200,false]]:[[409,false],[200,true]]);
  await card.locator('a.studio-working').click();await p.waitForURL(origin+href);
  for(const size of width===390?[320,390]:[width]){
   await p.setViewportSize({width:size,height:830});
   await p.locator('.rich-toolbar button').first().waitFor();
   for(const offset of [0,600]){
    await p.evaluate(y=>window.scrollTo(0,y),offset);
    await p.waitForTimeout(180);
    const hit=await p.evaluate(()=>{
     const buttons=[...document.querySelectorAll('.rich-toolbar button,.rich-toolbar select,.doc-command button')];
     const covered=[],tested=[],initial=[];
     for(const button of buttons){
      const rect=button.getBoundingClientRect(),y=rect.top+rect.height/2;
      if(!rect.width||!rect.height||y<0||y>=innerHeight)continue;
      const bar=button.closest('.rich-toolbar'),start=bar?.scrollLeft;
      const clip=bar?.getBoundingClientRect();
      if(!clip||rect.left>=clip.left&&rect.right<=clip.right)initial.push(button.title||button.innerText);
      // Exercise the whole horizontal tool strip, including initially clipped controls.
      if(bar)bar.scrollLeft+=rect.left+rect.width/2-bar.getBoundingClientRect().left-bar.clientWidth/2;
      const b=button.getBoundingClientRect(),target=document.elementFromPoint(b.left+b.width/2,y);
      if(!button.contains(target))covered.push(button.title||button.innerText);
      if(bar)bar.scrollLeft=start;
      tested.push(button);
     }
     return {initial,covered,back:tested.includes(document.querySelector('.studio-return')),count:tested.length,scrollY};
    });
    console.log(size,offset,hit);
    assert.ok(hit.back&&hit.count>=16);assert.deepEqual(hit.covered,[]);
    if(offset)assert.ok(hit.scrollY>0);
    const strike=p.locator('.rich-toolbar').getByRole('button',{name:'删除线',exact:true});
    await strike.click();await strike.click();
    await p.evaluate(y=>window.scrollTo(0,y),offset);
    if(size<900){
     const ball=p.locator('.doc-command [data-assistant-toggle]');
     await ball.click();await entry.waitFor();
     assert.notEqual(await entry.inputValue(),'未发送内容');
     await entry.fill('独立对话');
     await panel.locator('.chat-close').click();
     assert.ok(await ball.evaluate(b=>document.activeElement===b));
     assert.ok(Math.abs(await p.evaluate(()=>scrollY)-offset)<3);
    }
    if(process.env.ADS_CHECK_OUTPUT)await p.screenshot({path:process.env.ADS_CHECK_OUTPUT+'/formal-'+size+'-'+offset+'.png'});
   }
   await p.evaluate(()=>window.scrollTo(0,0));
  }
  for(const version of [2,3]){
   const summary='正式页实际修改用途 '+width+' 版本 '+version;
   await p.locator('[name=summary]').first().fill(summary);
   await Promise.all([p.waitForEvent('framenavigated',f=>f===p.mainFrame()),p.locator('button[form=studio-edit][value=save]').click()]);
   await p.locator('.studio-return').waitFor();
   assert.equal(new URL(p.url()).searchParams.get('saved'),'draft');
   assert.equal(await p.locator('[name=summary]').first().inputValue(),summary);
   assert.equal(await working(),original);
  }
  await p.locator('.studio-return').click();await card.waitFor();
  assert.match(await card.innerText(),/工作版 v3/);
  assert.equal(await entry.inputValue(),'未发送内容');
  assert.equal(Number((await db.query('SELECT count(*) FROM asset_revisions WHERE asset_id=$1',[href.split('/').pop()])).rows[0].count),3);
  assert.deepEqual(saves,width===1415?[[200,false]]:[[409,false],[200,true]]);
  if(width===390){
   const assetId=href.split('/').pop();
   const current=async()=>(await db.query('SELECT assets.version,asset_revisions.content FROM assets JOIN asset_revisions ON working_revision_id=asset_revisions.id WHERE assets.id=$1',[assetId])).rows[0];
   await assets.create(id,'ai_app',{...(await current()).content,title:'相同的正式正文'},'draft',false);
   for(const accept of [false,true]){
    await card.locator('a.studio-working').click();await p.waitForURL(origin+href);
    await p.locator('[name=summary]').first().fill('正式编辑重复正文');
    await p.locator('button[form=studio-edit][value=save]').click();
    const proceed=p.locator('button[name=confirm_duplicate]');
    await proceed.waitFor();
    assert.equal((await current()).version,3);
    if(accept){
     await proceed.click();await p.waitForURL(origin+href+'?saved=draft');
    }
    await p.locator('.studio-return').click();await card.waitFor();
    assert.equal(await entry.inputValue(),'未发送内容');
    const version=accept?4:3;
    assert.match(await card.innerText(),new RegExp('工作版 v'+version));
    assert.equal((await current()).version,version);
    assert.equal(await working(),original);
    assert.equal(Number((await db.query('SELECT count(*) FROM asset_revisions WHERE asset_id=$1',[assetId])).rows[0].count),version);
    console.log('formal duplicate',accept,version);
   }
  }
  console.log(width,calls);
  await p.context().close();
 }
 // Questions about source material must not force a card or a model call.
 for(const verb of ['整理为','整理成']){
  const p=await browser.newPage({viewport:{width:390,height:844},isMobile:true,hasTouch:true});
  p.setDefaultTimeout(8000);
  await p.context().addCookies([{url:origin,name:'ads_session',value:token}]);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const calls=[];
  p.on('request',r=>{if(r.method()==='POST'&&r.url().includes('/assistant/studio/'))calls.push([r.url().split('/').pop(),r.postDataJSON().remote]);});
  await p.goto(origin+'/discover?view=list');
  await p.locator('[data-assistant-toggle]').tap();
  const entry=p.locator('.chat-compose textarea');
  await p.locator('.material-picker').setInputFiles([
   {name:'回访.md',mimeType:'text/markdown',buffer:Buffer.from('# 门店回访助手\n回店率为七天内回店人数除以实际送达人数。实际送达 1000 人，七天内回店 80 人，回店率 8%。')},
   {name:'补充.txt',mimeType:'text/plain',buffer:Buffer.from('分母为实际送达人数，不是候选人数。')}
  ]);
  const ask=async text=>{
   await entry.fill(text);
   const response=p.waitForResponse(r=>r.url().endsWith('/studio/turn'));
   await p.locator('.chat-compose [type=submit]').tap();
   const r=await response;
   assert.equal(r.status(),200);
   const data=JSON.parse((await r.text()).trim().split('\n').at(-1));
   await entry.evaluate(e=>new Promise((ok,fail)=>{let n=0;const poll=()=>!e.value?ok():n++>120?fail(Error('input remained')):setTimeout(poll,50);poll();}));
   return data;
  };
  const answer=await ask('先说说回店率怎么算，别保存。');
  assert.equal(answer.sources.length,2);assert.ok(!answer.proposalId);assert.match(answer.message,/实际送达/);
  const created=await ask(verb+' App，不能外发。');
  assert.equal((await p.locator('.chat-user').last().innerText()).trim(),verb+' App，不能外发。');
  assert.match(await p.locator('#capture-chat').innerText(),/这组材料将仅在站内处理/);
  assert.equal(created.draft.type,'ai_app');assert.ok(created.local&&created.proposalId);
  const renamed=await ask('只把名称换成春季回访台');
  assert.match(renamed.draft.values.title,/春季回访台/);
  assert.equal(renamed.draft.values.body,created.draft.values.body);
  assert.deepEqual(calls.map(([op])=>op),['open','turn','local','turn','turn']);
  assert.ok(calls.every(([,remote])=>!remote));
  console.log(verb,calls);
  await p.context().close();
 }
}finally{await browser.close();await app.close();await db.close();}
