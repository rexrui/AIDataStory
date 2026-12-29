// Run after build with the same isolated Chrome prerequisites as guest-login-check.mjs.
import {pathToFileURL} from 'node:url';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
import assert from 'node:assert/strict';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {identityStore} from '../dist/identity/store.js';
import {choose} from '../dist/assets/chat-consent.js';

async function compactHeaders(page,guest){
 for(const width of [320,360,375,390,414,420]){
  await page.setViewportSize({width:width===420?1200:width,height:830});
  const panel=page.locator('#capture-chat.compact'+(width===420?'.floating':':not(.floating)'));
  await panel.waitFor();
  const detail=await panel.locator('.chat-top').evaluate(async top=>{
   await new Promise(ok=>requestAnimationFrame(()=>requestAnimationFrame(ok)));
   const name=top.querySelector('strong'),caption=top.querySelector('.turn-caption');
   return {width:top.offsetWidth,overflow:top.scrollWidth-top.clientWidth,
    logo:name.querySelector('i').offsetWidth,name:name.textContent,
    visible:name.querySelector('span').offsetWidth,clipped:name.scrollWidth>name.clientWidth,
    title:caption.clientWidth,interactive:caption.tabIndex>=0,
    buttons:[...top.querySelectorAll('button')].filter(b=>b.offsetWidth).map(b=>b.offsetWidth)};
  });
  console.log({viewport:width,guest,...detail});
  assert.ok(Math.abs(detail.width-width)<=2);
  assert.equal(detail.name,'AIDataStory');
  assert.ok(!detail.overflow&&!detail.clipped&&!detail.interactive&&detail.title>0);
  assert.ok(detail.buttons.every(w=>w>=44));
  if(guest)assert.ok(detail.visible>40);
  else assert.ok(detail.logo===24&&detail.visible===1);
 }
}

const db=await openDb({dataDir:'memory://'}),port=49981,origin='http://127.0.0.1:'+port,app=createApp(db,{origin});
// The local stub isolates layout and focus from server rate limits.
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 await app.listen({host:'127.0.0.1',port});
 for(const width of [1415,390,320]){
  const touch=width<600;
  const p=await browser.newPage({viewport:{width,height:830},hasTouch:touch,isMobile:touch});
  const errors=[];
  p.on('pageerror',error=>{errors.push(error.message);console.error(error.message);});
  p.setDefaultTimeout(4000);
  await p.route('**/*',r=>!r.request().url().startsWith(origin+'/')?r.abort():
   new URL(r.request().url()).pathname==='/workspace/chats/guest'?r.fulfill({json:{reply:'可继续提问。'}}):r.continue());
  if(width===390)await p.addInitScript(()=>localStorage.setItem('aidatastory.manualTheme.v1','dark'));
  await p.goto(origin+'/discover');
  await p.locator('[data-assistant-toggle]').click();
  const panel=p.locator('#capture-chat'),input=panel.locator('.chat-compose textarea');
  if(!touch){await panel.locator('.chat-more').click();await panel.locator('.chat-zoom').click();}
  const total=touch?12:80;
  for(let i=0;i<total;i++){
   await input.fill(i===2?Array.from({length:20},(_,j)=>'段落 '+(j+1)).join('\n'):'你好');
   await input.press('Enter');
   await input.evaluate(el=>new Promise((ok,fail)=>{let n=0;const poll=()=>!el.value?ok():n++>200?fail(Error('input remained')):setTimeout(poll,15);poll();}));
  }
  const ticks=panel.locator('.turn-tick'),log=panel.locator('.chat-log');
  assert.equal(await panel.locator('.turn-trigger,.turn-sheet,button.turn-caption').count(),0);
  assert.equal(await panel.locator('.turn-rail').isVisible(),!touch);
  assert.equal(await ticks.count(),total);
  const top=panel.locator('.chat-top');
  assert.ok(await top.evaluate(e=>e.scrollWidth<=e.clientWidth));
  assert.ok(await top.locator('strong').evaluate(e=>e.scrollWidth<=e.clientWidth));
  await input.fill('保留输入');
  const compose=await panel.locator('.chat-compose').boundingBox();
  const user=await log.locator('.chat-user').last().boundingBox();
  const reply=await log.locator('.chat-reply').last().boundingBox();
  assert.ok(Math.abs(compose.x+compose.width-user.x-user.width)<=2);
  assert.ok(Math.abs(compose.x-reply.x)<=2&&Math.abs(compose.width-reply.width)<=2);
  if(!touch){
   const first=ticks.first();
   const y=await log.evaluate(el=>el.scrollTop);
   await first.hover();
   await panel.locator('.turn-preview').waitFor();
   await panel.locator('.turn-preview .turn-mark').click();
   await first.focus();
   await p.mouse.move(width-10,410);
   await p.waitForTimeout(200);
   assert.ok(await panel.locator('.turn-preview').isVisible());
   await first.press('Space');
   assert.equal(await panel.locator('.turn-preview .turn-mark').getAttribute('aria-pressed'),'false');
   await first.press('End');await p.keyboard.press('ArrowUp');
   await p.waitForTimeout(250);
   assert.ok(await ticks.nth(total-2).evaluate(el=>el===document.activeElement));
   assert.equal(await log.evaluate(el=>el.scrollTop),y);
   const focused=el=>el===el.getRootNode().activeElement;
   const chosen=ticks.nth(total-2),mark=panel.locator('.turn-preview .turn-mark');
   await p.keyboard.press('Tab');assert.ok(await panel.locator('.turn-preview .turn-target').evaluate(focused));
   await p.keyboard.press('Tab');assert.ok(await mark.evaluate(focused));
   await p.keyboard.press('Space');assert.ok(await chosen.evaluate(el=>el.classList.contains('marked')));
   assert.equal(await ticks.last().getAttribute('aria-current'),'true');
   await p.keyboard.press('Tab');assert.ok(await log.evaluate(focused));
   await p.keyboard.press('Shift+Tab');assert.ok(await chosen.evaluate(focused));
   await p.keyboard.press('Escape');
   assert.ok(await panel.isVisible()&&!await panel.locator('.turn-preview').isVisible());
  }
  for(const i of [0,Math.floor(total/2),total-1,2]){
   const item=log.locator('.chat-user').nth(i);
   if(touch)await item.scrollIntoViewIfNeeded();
   else{
    await ticks.nth(i).click();
    assert.ok(await item.evaluate(el=>el===document.activeElement&&el.classList.contains('turn-current')));
   }
   const box=await item.boundingBox(),frame=await log.boundingBox();
   assert.ok(box.y>=frame.y-1&&box.y<frame.y+frame.height);
  }
  const fold=log.locator('.turn-fold:visible');
  await fold.click();assert.equal(await fold.getAttribute('aria-expanded'),'true');
  await fold.click();assert.equal(await fold.getAttribute('aria-expanded'),'false');
  const latest=panel.locator('.chat-latest'),frame=await log.boundingBox();
  assert.ok((await latest.boundingBox()).y>=frame.y+frame.height-1);
  await latest.click();
  assert.equal(await input.inputValue(),'保留输入');
  assert.ok(await log.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight-el.scrollTop-el.clientHeight<2));
  assert.deepEqual(errors,[]);
  console.log({width,total});
  if(process.env.ADS_SHOTS)await p.screenshot({path:process.env.ADS_SHOTS+'/timeline-'+width+'.png'});
  if(width===320)await compactHeaders(p,true);
  await p.context().close();
 }
 // A real, locally completed turn with only the last response frame cut.
 const store=identityStore(db),token=await store.register('turn@example.test','turn','fixture','turn');
 await choose(db,(await store.actor(token)).id,true);
 const page=await browser.newPage({viewport:{width:1415,height:830}});
 page.setDefaultTimeout(6000);
 await page.context().addCookies([{url:origin,name:'ads_session',value:token}]);
 await page.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
 await page.goto(origin+'/discover');
 await page.locator('[data-assistant-toggle]').click();
 const input=page.locator('.chat-compose textarea');
 let turns=0,checks=0;
 page.on('request',r=>{
  if(r.url().endsWith('/studio/turn'))turns++;
  if(r.url().endsWith('/studio/state')&&r.postDataJSON().requestId)checks++;
 });
 await page.route(origin+'/workspace/assistant/studio/turn',async route=>{
  const response=await route.fetch(),body=(await response.text()).trimEnd();
  assert.equal(JSON.parse(body.split('\n').at(-1)).event,'done');
  await route.fulfill({response,body:body.slice(0,body.lastIndexOf('\n')+25)});
 },{times:1});
 await input.fill('你好');await input.press('Enter');
 const recover=page.locator('.studio-recover');await recover.waitFor();
 assert.equal(await input.inputValue(),'你好');assert.equal(checks,0);
 await recover.click();
 await page.locator('.studio-answer').waitFor();
 assert.equal(turns,1);assert.equal(checks,1);
 assert.equal(await page.locator('.turn-tick').count(),1);
 assert.equal(await input.inputValue(),'');
 console.log('recovered one completed request without replay');
 // Drop the next request before delivery, with a real prior turn.
 const ids=[];
 await page.route(origin+'/workspace/assistant/studio/turn',route=>{
  ids.push(route.request().postDataJSON().requestId);
  return ids.length===1?route.abort():route.continue();
 });
 await input.fill('你是谁');await input.press('Enter');await recover.click();
 const retry=page.locator('.studio-failure button');await retry.waitFor();
 assert.equal(turns,2);assert.equal(checks,2);assert.equal(await input.inputValue(),'你是谁');
 assert.equal(await page.locator('.studio-answer').count(),1);
 await retry.click();
 await page.locator('.studio-answer').nth(1).waitFor();
 await input.evaluate(e=>new Promise((ok,fail)=>{let n=0;const poll=()=>!e.value?ok():n++>200?fail(Error('input remained')):setTimeout(poll,15);poll();}));
 assert.equal(turns,3);assert.equal(ids[0],ids[1]);assert.equal(ids.length,2);
 assert.equal(await page.locator('.turn-tick').count(),2);
 console.log('undelivered request retried explicitly once with the same id');
 const picker=page.locator('.material-picker'),chips=page.locator('.studio-chip');
 const valid={name:'guide.txt',mimeType:'text/plain',buffer:Buffer.from('AI App | 清点面板\n清点库存，登记批次和使用情况。')};
 const command='帮我快速维护这个AI APP资产';
 await input.fill(command);
 for(const ext of ['png','pdf']){
  await picker.setInputFiles([valid,{name:'invalid.'+ext,mimeType:ext==='png'?'image/png':'application/pdf',buffer:Buffer.from('invalid')}]);
  if(ext==='pdf')await input.press('Enter');
  await page.locator(ext==='png'?'.chat-status':'.studio-failure').filter({hasText:'第 2 份材料无法读取'}).waitFor();
  assert.equal(await chips.count(),2);assert.equal(await input.inputValue(),command);
  assert.equal(turns,ext==='png'?3:4);assert.equal(await page.locator('.studio-card').count(),0);
  await chips.last().getByRole('button',{name:/移除/}).click();
  if(ext==='png')await chips.first().getByRole('button',{name:/移除/}).click();
 }
 assert.equal(turns,4);assert.equal(await chips.count(),1);
 await input.fill('仅在站内处理，不要外发，'+command);await input.press('Enter');
 await page.getByRole('button',{name:'仅在站内继续'}).click();await page.locator('.studio-card').waitFor();
 assert.equal(turns,5);
 console.log('invalid materials retained until manual removal and explicit resubmission');
 // A new attachment must not be silently merged into the previous draft.
 const other={...valid,name:'other.txt',buffer:Buffer.from('AI App | 调度面板\n分配人员，核对班次。'.padEnd(155000))};
 await picker.setInputFiles([other,...Array.from({length:4},(_,i)=>({...valid,name:i+'.txt'}))]);
 assert.equal(await chips.count(),5);
 for(let i=0;i<4;i++)await chips.last().getByRole('button',{name:/移除/}).click();
 await input.fill('帮我维护这个资产');await input.press('Enter');
 await page.locator('.chat-append').waitFor();
 assert.equal(turns,5);assert.equal(await chips.count(),1);
 await page.locator('.chat-separate').click();
 assert.equal(await input.inputValue(),'帮我维护这个资产');
 assert.equal(await chips.count(),1);assert.equal(await page.locator('.studio-card').count(),0);
 const parts=[];let complete=0;
 await page.route('**/studio/part',async route=>{
  const request=route.request();
  const data=request.postDataJSON();
  assert.ok(request.postDataBuffer().length<256*1024);
  assert.equal(data.seq,0);assert.equal(data.remote,false);
  parts.push(data.index);
  if(parts.length===1){
   const ack=await route.fetch();
   assert.equal(ack.status(),200);
   return route.abort();
  }
  return route.continue();
 });
 page.on('request',r=>{if(r.url().endsWith('/studio/complete'))complete++;});
 await page.route('**/studio/part',route=>route.fulfill({status:413,contentType:'text/html',body:'<p>Too large</p>'}),{times:1});
 await input.fill(command);await input.press('Enter');
 const upload=page.getByRole('button',{name:'重试上传'});
 await upload.waitFor();
 assert.equal(await recover.count(),0);assert.equal(await chips.count(),1);
 assert.equal(await input.inputValue(),command);
 assert.doesNotMatch(await page.locator('.studio-progress').last().innerText(),/0 秒/);
 await upload.click();
 await recover.click();
 const resume=page.getByRole('button',{name:'继续上传'});
 await resume.waitFor();assert.deepEqual(parts,[0]);assert.equal(complete,0);
 await resume.click();
 await page.locator('.studio-card').waitFor();
 assert.equal(await page.locator('.studio-progress').count(),1);
 assert.deepEqual(parts,[0,1]);assert.equal(complete,1);assert.equal(turns,5);
 assert.equal(await chips.count(),0);
 assert.doesNotMatch(await page.locator('.studio-card').innerText(),/清点库存/);
 console.log('separate conversation retained only the new file, resumed after lost ACK and completed once');
 await compactHeaders(page,false);
 const topic='帮我创建一个关于轮班提醒的资产';
 const separate=page.locator('.chat-separate');
 await input.fill(topic);await input.press('Enter');await separate.waitFor();
 await page.locator('.chat-status').getByRole('button',{name:'取消'}).click();
 assert.equal(await input.inputValue(),topic);
 assert.equal(await page.locator('.studio-card').count(),1);
 await input.press('Enter');await separate.click();
 assert.equal(await page.locator('.studio-card').count(),0);
 assert.equal(await input.inputValue(),topic);
 assert.equal(turns,5);assert.equal(complete,1);
 const standalone=[];
 page.on('request',r=>{if(r.url().endsWith('/studio/turn'))standalone.push(r.postDataJSON());});
 await input.press('Enter');
 await page.locator('.studio-answer').filter({hasText:'轮班提醒'}).waitFor();
 await input.fill('AI App');await input.press('Enter');
 await page.locator('.studio-card').filter({hasText:'轮班提醒'}).waitFor();
 assert.deepEqual(standalone.map(t=>[t.seq,t.text,t.remote,t.inputs.length]),[[0,topic,false,0],[1,'AI App',false,0]]);
 assert.equal(standalone[0].chatId,standalone[1].chatId);
 assert.equal(complete,1);
 console.log('topic creation canceled then continued in a new chat with no inherited upload');
 // The same account has one upload reservation. Leaving a failed upload
 // must release that exact reservation, even without a prior receipt check.
 await page.unroute('**/studio/part');
 const create=page.locator('.chat-top .chat-new');
 let proceed=true;
 page.on('dialog',d=>proceed?d.accept():d.dismiss());
 const events=[];
 page.on('request',r=>{
  if(/\/studio\/(abandon|stop|close)$/.test(r.url())){
   const {chatId,requestId}=r.postDataJSON();
   events.push({op:r.url().split('/').pop(),chatId,requestId});
  }
 });
 for(const mode of ['prior','firstAck','history','completeLost','completeNeverSent','priorDone']){
  await create.click();await page.locator('.studio-card').waitFor({state:'detached'});
  if(['prior','history','priorDone'].includes(mode)){
   await input.fill('你好');await input.press('Enter');
   await page.locator('.studio-answer').waitFor();
  }
  const final=['completeLost','completeNeverSent','priorDone'].includes(mode);
  const delivered=mode==='completeLost'||mode==='priorDone';
  const path=final?'**/studio/complete':'**/studio/part';
  let original;
  const interrupt=async route=>{
   const body=route.request().postDataJSON();
   if(!final&&mode!=='firstAck'&&body.index===0)return route.continue();
   const {protocol,account,csrf,chatId,requestId,seq,remote,revision}=body;
   original={protocol,account,csrf,chatId,requestId,seq,remote,revision,transfer:1};
   if(delivered||mode==='firstAck'){
    const response=await route.fetch();
    assert.equal(response.status(),200);
    if(delivered)assert.equal(JSON.parse((await response.text()).trim().split('\n').at(-1)).event,'done');
   }
   await route.abort();
  };
  await page.route(path,interrupt);
  await picker.setInputFiles(other);await input.fill(command);await input.press('Enter');
  await recover.waitFor();await page.unroute(path,interrupt);
  events.length=0;
  if(mode==='prior'){
   proceed=false;await create.click();proceed=true;
   assert.equal(await chips.count(),1);assert.equal(events.length,0);
   await page.route('**/studio/abandon',r=>r.fulfill({status:404,body:'unsupported'}),{times:1});
   await create.click();await page.locator('.chat-status').filter({hasText:'未确认'}).waitFor();
   assert.equal(await chips.count(),1);assert.ok(await recover.isVisible());
   assert.deepEqual(events.map(e=>e.op),['abandon']);events.length=0;
  }
  const released=page.waitForResponse(r=>r.url().endsWith('/studio/abandon'));
  if(mode==='history'){
   await page.locator('.chat-history').click();
   await page.locator('.chat-list .chat-pick').first().click();
  }else await create.click();
  assert.equal((await (await released).json()).released,true);
  await recover.waitFor({state:'detached'});
  assert.deepEqual(events,[{op:'abandon',chatId:original.chatId,requestId:original.requestId}]);
  if(mode==='history'){
   await page.locator('.studio-card').waitFor();
   if(await page.locator('#chat-side').isVisible())await page.locator('.chat-history').click();
   await create.click();
  }
  await picker.setInputFiles({...other,name:'replacement.txt'});
  await input.fill(command);await input.press('Enter');await page.locator('.studio-card').waitFor();
  const check=await page.request.post(origin+'/workspace/assistant/studio/state',{headers:{origin},data:original});
  if(delivered){
   assert.equal(check.status(),200);
   const receipt=await check.json();
   assert.equal(receipt.completed,true);assert.equal(receipt.result.requestId,original.requestId);
   const count=complete;
   await page.locator('.chat-history').click();
   await page.locator('.chat-list .chat-pick').filter({hasText:'待核对'}).first().click();
   await page.locator('.chat-user[data-turn-id="'+receipt.result.turnId+'"]').waitFor();
   await page.locator('.studio-card').waitFor();
   assert.equal(await input.inputValue(),'');assert.equal(complete,count);
  }else assert.equal(check.status(),409);
  console.log('isolated upload release',mode);
 }
 await page.context().close();
}finally{await browser.close();await app.close();await db.close();}
