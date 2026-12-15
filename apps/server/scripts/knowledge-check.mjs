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
 const page=await browser.newPage({viewport:{width:1440,height:930},reducedMotion:'reduce'});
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
 await page.goto(origin+'/knowledge');
 await field('知识库名称').fill('产品研究室');
 await btn('创建').click();
 await page.locator('summary',{hasText:'新建目录'}).click();
 await field('目录名称').fill('调研与访谈');
 await page.locator('.kb-actions button',{hasText:'创建'}).click();
 const folder=page.url();
 await page.locator('summary',{hasText:'引用资产'}).click();
 await btn('选择资产').click();
 await page.locator('[data-options] button').first().click();
 await btn('加入目录').click();
 await page.locator('.kb-row',{hasText:'竞品分析工作流'}).waitFor();
 await page.getByText('＋ 写文档').click();
 const editor=page.locator('.tiptap');
 await editor.waitFor();
 await field('文档标题').fill('第一轮访谈记录');
 await editor.fill('调研结论应有原始证据。参考：');
 await editor.press('End');
 await editor.pressSequentially('[[');
 await page.locator('[data-options] button').first().click();
 await editor.locator('a').waitFor();
 await check('writing');
 await btn('保存文档').click();
 await page.locator('.kb-prose a').waitFor();
 const note=page.url();
 assert.ok(await page.locator('.kb-related').count());
 await check('reader');
 await page.goto(origin+'/knowledge/asset/'+id);
 await page.locator('.kb-related a',{hasText:'第一轮访谈记录'}).waitFor();
 await page.goto(folder);
 await check('folder');
 await field('知识库全文搜索').fill('原始证据');
 await field('知识库全文搜索').press('Enter');
 await page.locator('.kb-row',{hasText:'第一轮访谈记录'}).waitFor();
 await page.goto(origin+'/knowledge/graph?mine=1');
 await page.locator('svg[data-network] g').last().click();
 await check('network');
 await page.goto(note+'?edit=1');
 await editor.locator('a').waitFor();
 // Schedule another author's tab between our successful POST and its GET.
 await page.route(origin+'/knowledge',async route=>{
  const response=await route.fetch({maxRedirects:0});
  assert.equal(response.status(),303);
  await db.query("UPDATE knowledge_nodes SET version=version+1 WHERE kind='note'");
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
 console.log('knowledge: create, pin, rich reference, backlink, search, graph, stale save and 24 layout/contrast checks passed');
}finally{
 await browser?.close();await app.close();await db.close();
}
