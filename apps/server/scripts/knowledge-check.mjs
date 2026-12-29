import {checkLight} from './fixed-light.mjs';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {createServer} from 'node:net';
import {auditContrast} from './contrast-audit.mjs';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdir, mkdtemp} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const evidence=process.env.ADS_DOCUMENT_EVIDENCE;
if(evidence)await mkdir(evidence,{recursive:true});
const db=await openDb({dataDir:'memory://'});
const probe=createServer();
await new Promise((resolve,reject)=>probe.once('error',reject).listen(0,'127.0.0.1',resolve));
const {port}=probe.address();
await new Promise(resolve=>probe.close(resolve));
const origin='http://127.0.0.1:'+port;
const app=createApp(db,{origin,attachmentDir:await mkdtemp(join(tmpdir(),'ads-doc-'))});
let browser;
try{
 await app.listen({host:'127.0.0.1',port});
 browser=await chromium.launch(process.env.ADS_CHROME?{executablePath:process.env.ADS_CHROME}:{});
 const page=await browser.newPage({viewport:{width:1440,height:930},reducedMotion:'reduce',hasTouch:true});
 const errors=[];
 page.setDefaultTimeout(5000);
 page.on('pageerror',e=>errors.push(e.message));
 const field=name=>page.getByLabel(name,{exact:true});
 const btn=name=>page.getByRole('button',{name,exact:true});
 const check=async name=>{
  for(const width of [1440,390,320]){
   await page.setViewportSize({width,height:width===1440?930:840});
   for(const theme of ['dark','light']){
    await checkLight(page,theme);
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.waitForTimeout(100);
    await auditContrast(page);
    if(name==='focus'){
     const panel=await page.locator('#inspector').boundingBox(),sky=await page.locator('#universe').boundingBox();
     assert.ok(width===1440?panel.x>=sky.x+sky.width-1:panel.y>=sky.y+sky.height-1,'keep stars clear of the panel');
     if(width<768)assert.ok(sky.y<=325,'leave room for the focused sky and its connections');
     assert.ok(panel.y+panel.height<=await page.evaluate(()=>innerHeight+1));
    }
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.ok(overflow<=1,[name,width,theme,'overflow',overflow].join(' '));
    if(evidence)await page.screenshot({path:join(evidence,name+'-'+width+'-'+theme+'.png')});
   }
  }
  await page.setViewportSize({width:1440,height:930});
 };
 await page.goto(origin+'/register');
  await page.locator('[name=user_code]').fill('Test_'+Date.now());
 await field('昵称').fill('示例作者');
 await field('邮箱').fill(randomUUID()+'@example.test');
 await field('密码').fill(randomUUID());
 await btn('创建账号').click();
 await page.waitForURL(/\/settings$/);

 const owner=(await db.query('SELECT id FROM users LIMIT 1')).rows[0].id;
 const id=randomUUID();
 await assetStore(db).create(owner,'skill',contentFrom('skill',{title:'竞品分析工作流',topic:'office',body:'附件测试',summary:'示例用途'}),'private',true,id);
 const target=randomUUID();
 await assetStore(db).create(owner,'tool',contentFrom('tool',{title:'竞品采集助手',topic:'office',body:'说明',summary:'采集示例',subtype:'api',url:'https://example.test',permissions:'无',dependencies:'无',risks:'无'}),'private',true,target);
 await page.goto(origin+'/workspace/'+id+'?read=1');
 const tab=name=>page.getByRole('tab',{name:new RegExp('^'+name)});
 await tab('资料').tap();
 await btn('添加资料').click();
 await page.getByRole('link',{name:'新建在线文档'}).click();
 const editor=page.locator('.tiptap');
 await editor.waitFor();
 await field('文档标题').fill('第一轮访谈记录');
 await editor.fill('调研结论应有原始证据。参考：');
 await editor.press('End');
 await editor.pressSequentially('[[');
 await page.locator('[data-options] button',{hasText:'竞品采集助手'}).click();
 await editor.locator('a').waitFor();
 await btn('Markdown').click();
 const md=field('Markdown 源文');
 assert.ok((await md.inputValue()).includes('/assets/'+target));
 const originalMD=await md.inputValue();
 for(const prefix of ['!','`','```\n','    ']){
  await md.fill(prefix);
  await md.pressSequentially('[[');
  assert.ok(!await page.locator('.kb-picker').isVisible(),'do not open picker for '+JSON.stringify(prefix));
 }
 await md.fill(originalMD+'\n\n补充说明');
 await md.press('End');
 await md.pressSequentially('[[');
 await page.locator('[data-options] button',{hasText:'竞品采集助手'}).click();
 assert.equal((await md.inputValue()).split('/assets/'+target).length,3,'Markdown uses canonical links too');
 await btn('应用到正文').click();
 await editor.locator('a').nth(1).waitFor();
 await check('writing');
 await btn('保存文档').click();
 await page.locator('.kb-prose a').nth(1).waitFor();
 const note=page.url();
 assert.ok(await page.locator('.kb-related').count());
 await check('reader');
 const help=page.locator('[aria-controls="relation-guide"]'),guide=page.locator('#relation-guide');
 await page.setViewportSize({width:390,height:840});
 await help.evaluate(n=>n.scrollIntoView({block:'end'}));
 await help.tap();
 await guide.waitFor();
 assert.ok(await guide.evaluate(n=>{const r=n.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;}),'guide fits mobile screen');
 await page.keyboard.press('Escape');
 await guide.waitFor({state:'hidden'});
 await page.setViewportSize({width:1440,height:930});
 await page.goto(origin+'/workspace/'+target);
 await tab('关联').click();
 await page.locator('.kb-related a',{hasText:'第一轮访谈记录'}).waitFor();
 await tab('正文').click();
 await editor.fill('未保存的工作内容');
 await tab('正文').press('ArrowRight');
 assert.equal(await tab('资料').getAttribute('aria-selected'),'true');
 await btn('添加资料').click();
 await btn('引用已有资产').click();
 await page.locator('[data-options] button',{hasText:'竞品分析工作流'}).click();
 const material=field('竞品分析工作流 可见性');
 assert.equal(await material.inputValue(),'private');
 await btn('添加资料').click();
 await btn('添加外部链接').click();
 await field('链接名称').fill('访谈资料');
 await field('外部链接地址').fill('https://notes.example.test/start');
 await btn('确认链接').click();
 await btn('编辑 访谈资料').click();
 await field('外部链接地址').fill('https://notes.example.test/final');
 await btn('确认链接').click();
 assert.equal(await page.getByRole('link',{name:'访谈资料'}).getAttribute('href'),'https://notes.example.test/final');
 const warning=page.waitForEvent('dialog');
 const leaving=page.getByRole('link',{name:'历史版本'}).click();
 const prompt=await warning;
 assert.equal(prompt.type(),'beforeunload');
 await prompt.dismiss();
 await leaving;
 assert.equal(await material.inputValue(),'private','staying on the page keeps unsaved materials');
 await check('materials');
 await tab('关联').click();
 await page.locator('[data-choose]').click();
 const picker=page.getByRole('dialog',{name:'选择引用'});
 const pickerHelp=picker.getByRole('button',{name:'查看关系含义与方向'});
 const pickerGuide=picker.locator('[role=tooltip]');
 assert.equal(await pickerHelp.count(),1,'the modal must have its own accessible relationship guide');
 assert.equal(await pickerHelp.getAttribute('aria-controls'),await pickerGuide.getAttribute('id'));
 assert.notEqual(await pickerGuide.getAttribute('id'),await guide.getAttribute('id'));
 assert.equal(await pickerHelp.getAttribute('aria-expanded'),'false');
 await btn('关闭选择').press('Shift+Tab');
 await pickerGuide.waitFor();
 assert.ok(await pickerHelp.evaluate(n=>n===document.activeElement));
 assert.equal(await pickerHelp.getAttribute('aria-expanded'),'true');
 assert.match(await pickerGuide.innerText(),/当前内容 A → 目标 B/);
 assert.deepEqual(await pickerGuide.locator('b').allTextContents(),['引用','依赖','调用','包含','衍生','替代','协作']);
 await page.keyboard.press('Escape');
 await pickerGuide.waitFor({state:'hidden'});
 assert.ok(await picker.isVisible(),'Escape dismisses help before the modal');
 await field('查找引用').focus();
 await pickerHelp.hover();
 await pickerGuide.hover();
 await page.keyboard.press('Escape');
 await page.setViewportSize({width:320,height:840});
 await pickerHelp.tap();
 await pickerGuide.waitFor();
 assert.ok(await pickerGuide.evaluate(n=>{
  const {left,right,top,bottom}=n.getBoundingClientRect();
  return left>=0&&right<=innerWidth&&top>=0&&bottom<=innerHeight&&n.contains(document.elementFromPoint((left+right)/2,bottom-8));
 }),'guide is not clipped by the mobile dialog');
 await picker.locator('header>strong').tap();
 await pickerGuide.waitFor({state:'hidden'});
 await page.setViewportSize({width:1440,height:930});
 await page.locator('[data-options] button',{hasText:'竞品分析工作流'}).click();
 await help.hover();
 await guide.waitFor();
 assert.match(await guide.innerText(),/A 运行时执行 B/);
 await guide.hover();
 assert.ok(await guide.isVisible(),'can move the pointer from the question mark into the guide');
 await page.keyboard.press('Escape');
 await guide.waitFor({state:'hidden'});
 await page.getByLabel('关系类型').selectOption('calls');
 await btn('添加关系').click();
 await page.locator('.kb-related',{hasText:'调用'}).waitFor();
 await check('relations');
 await tab('资料').click();
 await material.waitFor();
 await field('访谈资料 可见性').waitFor();
 await tab('正文').click();
 assert.match(await editor.innerText(),/未保存的工作内容/);
 await editor.press('End');
 await editor.pressSequentially('[[');
 await page.locator('[data-options] button',{hasText:'第一轮访谈记录'}).click();
 await editor.locator('a').waitFor();
 // Converting the whole paragraph to code or clearing a mark must not turn
 // an authorized label into unprotected prose, even from a keyboard shortcut.
 const draftHTML=await editor.innerHTML();
 const mod=await page.evaluate(()=>navigator.platform.includes('Mac')?'Meta':'Control');
 const protectedDraft=async action=>{
  await action();
  assert.equal(await editor.innerHTML(),draftHTML,'preserve draft and private link');
  assert.match(await page.locator('.document-save-state').innerText(),/引用/);
 };
 await protectedDraft(()=>btn('代码块').click());
 await protectedDraft(()=>editor.press(mod+'+Alt+c'));
 await editor.press(mod+'+a');
 await protectedDraft(()=>editor.press(mod+'+e'));
 await btn('设置链接').click();
 await field('链接地址').fill('');
 await protectedDraft(()=>btn('插入链接').click());
 await editor.press('ArrowRight');
 await editor.press('End');
 await editor.press('Enter');
 await editor.pressSequentially('example');
 await btn('代码块').click();
 assert.equal(await editor.locator('pre').innerText(),'example');
 await btn('代码块').click();
 assert.equal(await editor.locator('a').count(),1);
 await btn('切换纯文本编辑').click();
 const plain=page.locator('[data-rich-source]');
 assert.doesNotMatch(await plain.inputValue(),/第一轮访谈记录|\/assets\//);
 await plain.fill((await plain.inputValue())+'调整段落');
 await btn('切换富文本编辑').click();
 await editor.locator('a').waitFor();
 assert.match(await editor.innerText(),/调整段落/);
 await btn('Markdown').click();
 const valid=await md.inputValue();
 await md.fill(valid+'\n\n'+('[引用](/assets/'+id+') ').repeat(50));
 await btn('应用到正文').click();
 await btn('预览').click();
 await page.locator('.document-save-state',{hasText:'50'}).waitFor();
 assert.equal(await editor.locator('a').count(),51);
 await btn('Markdown').click();
 await md.fill(valid);
 await btn('应用到正文').click();
 await btn('切换纯文本编辑').click();
 await plain.fill((await plain.inputValue())+'直接保存');
 await btn('保存修改').click();
 await page.waitForURL(/saved=/);
 await editor.locator('a').waitFor();
 assert.match(await editor.innerText(),/直接保存/);
 const visitor=await browser.newPage();
 const privateId=note.split('/').pop();
 for(const path of ['/assets/'+target,'/api/v1/assets/'+target,'/discover?view=relations','/discovery-data?view=relations']){
  const response=await visitor.request.get(origin+path);
  assert.equal(response.status(),200);
  const markup=await response.text();
  assert.ok(!markup.includes(privateId));
  assert.doesNotMatch(markup,/第一轮访谈记录|原始证据/);
 }
 assert.equal((await visitor.request.get(note)).status(),404);
 await visitor.close();
 const lone=randomUUID();
 await assetStore(db).create(owner,'skill',contentFrom('skill',{title:'相似工作流',topic:'office',body:'无引用',summary:'示例'}),'private',true,lone);
 await page.goto(origin+'/discover?view=relations&scope=mine');
 await page.locator('#discovery[data-ready=true]').waitFor();
 assert.equal(await page.locator('#relations-view').count(),0);
 assert.equal(new URL(page.url()).searchParams.get('view'),'graph');
 const inspector=page.locator('#inspector'),sky=page.locator('#universe');
 const star=key=>page.locator('[data-star="'+key+'"]');
 const neighbor=key=>inspector.locator('[data-neighbor="'+key+'"]');
 await btn('放大星图').click();
 await page.waitForFunction(()=>document.querySelector('#zoom-value').value==='125%');
 await star(id).press('Enter');
 await neighbor(target).waitFor();
 assert.equal(await sky.getAttribute('data-rotating'),'false');
 // Every line must touch the selected asset. Both directions collapse into one
 // star; a similar asset is a recommendation only, never another connection.
 assert.equal(await sky.getAttribute('data-neighbors'),'1');
 assert.equal(await neighbor(target).count(),1);
 assert.match(await inspector.innerText(),/调用/);
 assert.match(await inspector.innerText(),/资料引用/);
 assert.match(await inspector.innerText(),/相似工作流/);
 assert.ok((await inspector.getByRole('link',{name:'第一轮访谈记录'}).first().getAttribute('href')).includes(privateId));
 await help.focus();
 await page.locator('[role=tooltip]',{hasText:'A 运行时执行 B'}).waitFor();
 await page.keyboard.press('Escape');
 await guide.waitFor({state:'hidden'});assert.ok(await inspector.isVisible());
 await check('focus');
 await page.setViewportSize({width:390,height:840});
 await help.tap();
 await guide.waitFor();
 assert.ok(await guide.evaluate(el=>{
  const {left,top,width}=el.getBoundingClientRect();
  return el.contains(document.elementFromPoint(left+width/2,top+10));
 }),'guide must not be clipped by the bottom sheet');
 await page.keyboard.press('Escape');
 await page.locator('.focus-stars button').tap();
 await neighbor(id).waitFor();
 await btn('上一步').tap();
 await neighbor(target).waitFor();
 await btn('全景').tap();
 await inspector.waitFor({state:'hidden'});
 assert.equal(await sky.getAttribute('data-rotating'),'false');
 assert.equal(await page.locator('#zoom-value').evaluate(el=>el.value),'125%');
 await page.setViewportSize({width:1440,height:930});
 await btn('继续旋转').click();
 await page.route('**/discovery-focus/**',route=>route.fulfill({status:503}),{times:1});
 await star(lone).press('Enter');
 await btn('重试').click();
 await inspector.getByText('暂无可见关联').waitFor();
 await page.keyboard.press('Escape');
 assert.equal(await sky.getAttribute('data-rotating'),'true');
 let release,started;
 const block=new Promise(resolve=>{release=resolve;}),pending=new Promise(resolve=>{started=resolve;});
 await page.route('**/discovery-focus/**',async route=>{
  const response=await route.fetch();started();await block;await route.fulfill({response});
 },{times:1});
 await star(id).press('Enter');
 await pending;
 await page.locator('#search-input').fill('原始证据');
 await page.locator('#search-input').press('Enter');
 await page.locator('#status',{hasText:'1 条'}).waitFor();
 release();
 await inspector.waitFor({state:'hidden'});
 await page.locator('#list-view').click();
 await page.locator('#asset-list',{hasText:'竞品分析工作流'}).waitFor();
 await btn('在星图定位').click();
 await inspector.getByText('暂无可见关联').waitFor();
 assert.equal(new URL(page.url()).searchParams.get('q'),'原始证据');
 await page.keyboard.press('Escape');
 // One more page of real neighbors, including a cycle back through a
 // document. No unrelated recommendation may count towards the page.
 for(let i=0;i<12;i++){
  const key=randomUUID();
  await assetStore(db).create(owner,'skill',contentFrom('skill',{title:'关联示例 '+i,topic:'office',body:'说明',summary:'示例'}),'private',true,key);
  await db.query("INSERT INTO asset_links(owner_id,src,dst,kind) VALUES($1,$2,$3,'ref')",[owner,'a:'+id,'a:'+key]);
 }
 await page.goto(origin+'/knowledge/graph?mine=1');
 await star(id).press('Enter');
 await btn('加载更多').click();
 await page.waitForFunction(()=>document.querySelector('#universe').dataset.neighbors==='13');
 assert.equal(await inspector.locator('[data-neighbor]').count(),13);
 assert.equal(await btn('加载更多').count(),0);
 await neighbor(target).click();
 await neighbor(id).click();
 await btn('加载更多').waitFor();
 assert.equal(await inspector.getAttribute('data-asset'),id);
 await db.query(`WITH docs AS (
  INSERT INTO asset_documents(id,asset_id,title)
  SELECT gen_random_uuid(),$1,'分页目标'||i FROM generate_series(1,301) i RETURNING id
 ) INSERT INTO asset_links(owner_id,src,dst,kind) SELECT $2,$3,'d:'||id,'depends' FROM docs`,[id,owner,'d:'+privateId]);
 await page.goto(note+'?edit=1');
 await editor.locator('a').nth(1).waitFor();
 await field('文档标题').fill('翻页时保留草稿');
 await page.locator('[data-relation-page]',{hasText:'下一页'}).click();
 await page.locator('[data-relation-page]',{hasText:'上一页'}).waitFor();
 assert.equal(await btn('解除').count(),1);
 await btn('解除').click();
 await page.locator('[data-knowledge-state]',{hasText:'已更新'}).waitFor();
 assert.equal(await btn('解除').count(),300);
 assert.equal(await field('文档标题').inputValue(),'翻页时保留草稿');
 assert.equal(await editor.locator('a').count(),2);
 // Schedule another author's tab between our successful POST and its GET.
 await page.route(origin+'/workspace/'+id+'/knowledge',async route=>{
  const response=await route.fetch({maxRedirects:0});
  assert.equal(response.status(),303);
  await db.query("UPDATE asset_documents SET version=version+1");
  await editor.press('End');
  await editor.pressSequentially('draft');
  await route.fulfill({response});
 },{times:1});
 await btn('保存文档').click();
 await page.locator('[data-note-state]',{hasText:'有新修改'}).waitFor();
 assert.equal(await page.locator('input[name=version]').inputValue(),'2');
 await btn('保存文档').click();
 await page.locator('[data-note-state]',{hasText:'已变化'}).waitFor();
 assert.match(await editor.innerText(),/draft/);
 const reader=await browser.newPage({reducedMotion:'reduce'});
 reader.setDefaultTimeout(5000);
 reader.on('pageerror',e=>errors.push(e.message));
 await checkFocusRefresh(reader,owner);
 assert.deepEqual(errors,[]);
 console.log('knowledge: asset, materials, subdocument, rich reference, backlink, relation, search, graph, stale save and 30 layout/contrast checks passed');
}finally{
 await browser?.close();await app.close();await db.close();
}

async function checkFocusRefresh(page,owner){
 // Sorting by title puts every Z neighbor beyond the 300 loaded stars.
 // Focus pages instead sort by UUID, so both revocations hit page one.
 const store=assetStore(db);
 const publish=(title,id)=>store.create(owner,'skill',contentFrom('skill',{title,topic:'office',body:'说明',summary:'示例'}),'private',true,id);
 const center=await publish('A 公开中心');
 await db.query(`WITH fill AS (
  INSERT INTO assets(id,owner_id,type,working_revision_id,published_revision_id,working_status)
  SELECT gen_random_uuid(),$1,'skill',rev,rev,'private' FROM (SELECT gen_random_uuid() rev FROM generate_series(1,300)) f
  RETURNING id,working_revision_id
 ) INSERT INTO asset_revisions(id,asset_id,content)
 SELECT working_revision_id,id,'{"title":"M 填充","topic":"office","tags":""}'::jsonb FROM fill`,[owner]);
 const ids=Array.from({length:54},()=>randomUUID()).sort(),[revoked,far]=ids,doc=randomUUID();
 for(const [i,key] of ids.entries()){
  await publish(key===revoked?'Z 撤回目标':key===far?'Z 跨页目标':'Z 其他目标 '+i,key);
  await db.query("INSERT INTO asset_links(owner_id,src,dst,kind,shared) VALUES($1,$2,$3,'calls',true)",[owner,'a:'+center,'a:'+key]);
 }
 await db.query("INSERT INTO asset_documents(id,asset_id,title,shared,refs) VALUES($1,$2,'撤回的出处',true,ARRAY[$3])",[doc,center,'a:'+far]);
 const panel=page.locator('#inspector'),sky=page.locator('#universe');
 const neighbor=id=>panel.locator('[data-neighbor="'+id+'"]');
 const button=name=>panel.getByRole('button',{name,exact:true});
 const count=async n=>{
  await page.locator('#universe[data-neighbors="'+n+'"]').waitFor();
  assert.equal(await panel.locator('[data-neighbor]').count(),n);
 };
 await page.goto(origin+'/discover?sort=title&view=graph');
 await page.locator('[data-star="'+center+'"]').press('Enter');
 await count(12);
 assert.equal(await page.locator('[data-star="'+far+'"]').count(),0);
 await neighbor(far).click();
 await neighbor(center).click();
 await button('上一步').click();
 await neighbor(center).waitFor();
 assert.equal(await panel.locator('h2').innerText(),'Z 跨页目标');
 assert.equal(await panel.locator('[data-show-list]').isVisible(),false);
 const href=await panel.getByRole('link',{name:'撤回的出处'}).getAttribute('href');
 assert.equal(href,'/assets/'+center+'/docs/'+doc);
 assert.equal((await page.request.get(origin+href)).status(),200);
 await button('上一步').click();
 await count(12);
 assert.equal(await panel.getAttribute('data-asset'),center);
 await neighbor(revoked).waitFor();
 await panel.getByRole('link',{name:'撤回的出处'}).waitFor();
 assert.ok(await store.removePublic(owner,revoked,1,'withdraw','private'));
 await db.query('UPDATE asset_documents SET shared=false WHERE id=$1',[doc]);
 await button('加载更多').press('Enter');
 await count(24);
 const markup=await panel.innerHTML()+await page.locator('.focus-stars').innerHTML();
 for(const text of [revoked,'Z 撤回目标',doc,'撤回的出处'])assert.ok(!markup.includes(text),'remove revoked focus data: '+text);
 assert.equal(await neighbor(far).count(),1,'keep the independent shared edge');
 assert.equal(await page.evaluate(()=>document.activeElement.dataset.neighbor),ids[12],'focus the first new neighbor despite the removed row');
 for(const n of [36,48]){
  await button('加载更多').click();
  await count(n);
 }
 // The refreshed window exceeds one API response. A later page failure
 // must not leave old groups on either surface, even while retrying.
 await page.route(/\/discovery-focus\/[^?]+\?.*cursor=/,route=>route.fulfill({status:503}),{times:1});
 await button('加载更多').click();
 await button('重试').waitFor();
 assert.equal(await sky.getAttribute('data-neighbors'),'0');
 assert.equal(await panel.locator('[data-neighbor]').count(),0);
 await button('重试').click();
 await count(53);
 await neighbor(far).click();
 await neighbor(center).waitFor();
 await button('查看资产').click();
 await page.waitForURL(url=>url.pathname==='/assets/'+far);
 assert.match(await page.locator('h1').innerText(),/Z 跨页目标/);
}
