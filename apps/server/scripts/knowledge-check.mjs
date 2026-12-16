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
   for(const theme of ['暗色','亮色']){
    await btn(theme).click();
    await page.evaluate(()=>window.scrollTo(0,0));
    await page.waitForTimeout(100);
    await auditContrast(page);
    if(name==='network'){
     const themed=await page.locator('.kb-map').evaluate(map=>getComputedStyle(map.querySelector('input')).backgroundColor===getComputedStyle(map).backgroundColor);
     assert.ok(themed,'node search uses the graph panel theme');
    }
    const overflow=await page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
    assert.ok(overflow<=1,[name,width,theme,'overflow',overflow].join(' '));
    if(evidence&&width!==320)await page.screenshot({path:join(evidence,name+'-'+width+'-'+(theme==='暗色'?'dark':'light')+'.png')});
   }
  }
  await page.setViewportSize({width:1440,height:930});
 };
 await page.goto(origin+'/register');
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
 await page.getByRole('link',{name:'新建子文档'}).click();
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
 const help=page.locator('[data-relation-help]'),guide=page.locator('#relation-guide');
 await page.setViewportSize({width:390,height:840});
 await help.evaluate(n=>n.scrollIntoView({block:'end'}));
 await help.tap();
 await guide.waitFor();
 assert.ok(await guide.evaluate(n=>{const r=n.getBoundingClientRect();return r.top>=0&&r.bottom<=innerHeight&&r.left>=0&&r.right<=innerWidth;}),'guide fits mobile screen');
 await page.keyboard.press('Escape');
 await guide.waitFor({state:'hidden'});
 await page.setViewportSize({width:1440,height:930});
 await page.goto(origin+'/workspace/'+target);
 await page.locator('.kb-related a',{hasText:'第一轮访谈记录'}).waitFor();
 await editor.fill('未保存的工作内容');
 await page.locator('[data-choose]').click();
 await page.locator('[data-options] button',{hasText:'竞品分析工作流'}).click();
 await help.hover();
 await page.locator('[role=tooltip]',{hasText:'A 运行时执行 B'}).waitFor();
 await guide.hover();
 assert.ok(await guide.isVisible(),'can move the pointer from the question mark into the guide');
 await page.keyboard.press('Escape');
 await page.locator('[role=tooltip]').waitFor({state:'hidden'});
 await page.getByLabel('关系类型').selectOption('calls');
 await btn('添加关系').click();
 await page.locator('.kb-related',{hasText:'调用'}).waitFor();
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
 await page.goto(origin+'/discover?view=relations&scope=mine');
 await page.locator('svg[data-network] g[aria-label="竞品分析工作流"]').click();
 const throughCenter=await page.locator('svg[data-network] line:not(.direct)').evaluateAll(lines=>lines.some(l=>{
  const {clientWidth:w,clientHeight:h}=l.ownerSVGElement;
  return Math.hypot(l.x1.baseVal.value+l.x2.baseVal.value-w,l.y1.baseVal.value+l.y2.baseVal.value-h)<24;
 }));
 assert.ok(!throughCenter,'a relationship between the two other nodes must not cross the selected node');
 await help.focus();
 await page.locator('[role=tooltip]',{hasText:'A 运行时执行 B'}).waitFor();
 await page.keyboard.press('Escape');
 await check('network');
 await page.locator('#search-input').fill('原始证据');
 await page.locator('#search-input').press('Enter');
 await page.locator('#status',{hasText:'1 条'}).waitFor();
 await page.locator('#list-view').click();
 await page.locator('#asset-list',{hasText:'竞品分析工作流'}).waitFor();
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
 assert.deepEqual(errors,[]);
 console.log('knowledge: asset, subdocument, rich reference, backlink, relation, search, graph, stale save and 18 layout/contrast checks passed');
}finally{
 await browser?.close();await app.close();await db.close();
}
