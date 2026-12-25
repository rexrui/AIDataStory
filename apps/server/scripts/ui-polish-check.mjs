import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';

const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const base=process.env.ADS_UI_URL??'http://127.0.0.1:60940';
const mode=process.argv[2]??'all';
const evidence=process.env.ADS_UI_SCREENSHOTS;
const browser=await chromium.launch(process.env.ADS_CHROME?{executablePath:process.env.ADS_CHROME}:{});
async function page(width,height){
 const p=await browser.newPage({viewport:{width,height},reducedMotion:'reduce'});
 p.setDefaultTimeout(5000);
 const errors=[];
 p.on('pageerror',error=>errors.push(error.message));
 return {p,done:async()=>{assert.deepEqual(errors,[]);await p.close();}};
}
async function inside(p,selector){
 const b=await p.locator(selector).boundingBox();
 assert.ok(b&&b.x>=0&&b.x+b.width<=p.viewportSize().width+1,selector+' must fit');
}
async function round1(){
 for(const [w,h] of [[1440,900],[390,844],[320,568]]){
  const {p,done}=await page(w,h);
  assert.equal((await p.goto(base+'/')).status(),200);
  await p.locator('#stars').waitFor();
  if(evidence&&w===390)await p.screenshot({path:evidence+'/homepage-mobile.png'});
  await inside(p,'.hero-actions');
  await p.getByRole('button',{name:/第二屏/}).click();
  await p.getByRole('button',{name:/第二屏/}).and(p.locator('[aria-current=step]')).waitFor();
  await p.getByRole('button',{name:/第一屏/}).click();
  await p.getByRole('link',{name:/进入资产宇宙/}).click();
  await p.waitForURL(/\/discover/);
  if(evidence&&w===1440){await p.locator('.topic-label').first().waitFor();await p.screenshot({path:evidence+'/discovery-desktop.png'});}
  await inside(p,'.header .brand');
  await inside(p,'.header .identity');
  const links=p.getByRole('navigation',{name:'产品导航'}).getByRole('link');
  assert.equal(await links.count(),3);
  for(const link of await links.all()){
   const b=await link.boundingBox(), nav=await p.locator('.header nav').boundingBox();
   assert.ok(b&&nav&&b.x>=nav.x-1&&b.x+b.width<=nav.x+nav.width+1,'primary navigation must be fully visible at '+w+'px');
   assert.ok(b.height>=40,'navigation target must be at least 40px tall');
  }
  assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await done();
 }
 console.log('Round 1: three-screen homepage and visible product navigation at 1440, 390, 320px.');
}
async function round2(){
 const {p,done}=await page(390,844);
 await p.goto(base+'/discover?view=list');
 const search=p.getByRole('textbox',{name:'搜索公开资产'}),form=p.getByRole('search');
 await search.fill('未提交的筛选');
 await p.getByRole('button',{name:'星图',exact:true}).click();
 assert.equal(await search.inputValue(),'未提交的筛选','view switch must preserve the pending search');
 let fail=true;
 await p.route('**/discovery-data?*',async route=>fail?route.fulfill({status:503,body:''}):route.continue());
 await form.getByRole('button',{name:'搜索'}).click();
 const retry=p.getByRole('button',{name:'重试加载'});
 await retry.waitFor();
 assert.equal(await p.locator('#results').getAttribute('aria-busy'),'false');
 fail=false;
 await retry.click();
 const chip=p.getByRole('button',{name:'移除关键词筛选：未提交的筛选'});
 await chip.waitFor();
 assert.equal(await retry.isVisible(),false);
 await chip.click();
 await p.waitForFunction(()=>!new URL(location.href).searchParams.has('q')&&document.querySelector('#results').getAttribute('aria-busy')==='false');
 assert.equal(await search.inputValue(),'');
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await done();
 console.log('Round 2: pending search, HTTP failure, retry and removable filters verified.');
}
async function round3(){
 const target=new URL(base);
 assert.ok(['localhost','127.0.0.1'].includes(target.hostname)&&target.port==='60940','Round 3 writes only to the disposable 60940 test service');
 const {p,done}=await page(320,568);
 await p.goto(base+'/register');
  await p.locator('[name=user_code]').fill('Test_'+Date.now());
 await p.getByLabel('昵称').fill('界面验收');
 await p.getByLabel('邮箱').fill('ui-polish-'+Date.now()+'@example.test');
 await p.getByLabel('密码',{exact:true}).fill('a');
 await p.getByRole('button',{name:'创建账号'}).click();
 await p.goto(base+'/workspace/new');
 await inside(p,'.wb-editor');
 assert.equal(await p.getByLabel('资产状态').inputValue(),'draft');
 await p.getByLabel('名称',{exact:true}).fill('界面回归 | UI Test '+Date.now());
 await p.getByLabel('用途说明').fill('验证移动端排版');
 await p.locator('select[name="topic"]').selectOption('knowledge');
 await p.getByLabel('Prompt 正文').fill('long-token-with-no-breaks-'.repeat(20));
 await p.getByRole('button',{name:'预览',exact:true}).click();
 await p.getByText('预览 · 未保存、未公开').waitFor();
 assert.equal(await p.locator('#main input:not([type=hidden]),#main textarea,#main select').count(),0);
 await p.getByRole('button',{name:/返回编辑/}).click();
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'private preview must wrap long unbroken text');
 await p.getByText('来源、许可与更新说明（公开前填写）',{exact:true}).click();
 await p.getByLabel('来源',{exact:true}).fill('测试');
 await p.getByLabel('许可（不确定可填「未声明许可」）').fill('未声明许可');
 await p.getByLabel('资产状态').selectOption('public');
 await p.getByRole('button',{name:/保存资产|保存修改/}).click();
 await p.waitForURL(/\/workspace\/[a-f0-9-]+(?:\?saved=published)?$/);
 const edit=p.url();
 try{
 await p.getByRole('link',{name:'查看当前公开版'}).click();
 await p.locator('.detail-content').waitFor();
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'public detail must wrap long unbroken text');
 assert.equal(await p.locator('.detail-view .asset-meta').evaluate(el=>getComputedStyle(el).flexWrap),'wrap','asset metadata may wrap to a new line');
 assert.ok(await p.locator('.detail-content').evaluate(el=>getComputedStyle(el).backgroundColor!=='rgba(0, 0, 0, 0)'),'正文要有独立可读的底色');
 await inside(p,'#community');
 if(evidence)await p.screenshot({path:evidence+'/detail-mobile.png',fullPage:true});
 }finally{
 await p.goto(edit);
 await p.getByLabel('资产状态').selectOption('draft');
 await p.getByRole('button',{name:'保存修改'}).click();
 await p.waitForLoadState('domcontentloaded');
 assert.equal(await p.getByRole('link',{name:'查看当前公开版'}).count(),0);
 }
 await done();
 console.log('Round 3: 320px editor, draft preview, long text, public detail and withdrawal verified.');
}
async function discoverShell(){
 for(const [w,h] of [[1440,900],[390,844]]){
  const {p,done}=await page(w,h);
  await p.goto(base+'/discover?view=graph');
  await p.locator('.topic-label').first().waitFor();
  const footer=p.locator('#discovery footer');
  const check=async()=>{const box=await footer.boundingBox();assert.ok(box&&Math.abs(box.y+box.height-h)<=2,'short results must put footer at viewport bottom');};
  await check();
  await p.getByRole('button',{name:'列表',exact:true}).click();
  await check();
  await p.getByRole('textbox',{name:'搜索公开资产'}).fill('没有匹配的测试关键词 98250');
  await p.getByRole('search').getByRole('button',{name:'搜索'}).click();
  await p.getByRole('status').filter({hasText:'0 条公开资产'}).waitFor();
  await check();
  const entry=p.locator('.header .real-identity').getByRole('link');
  assert.equal(await entry.count(),1);
  await entry.click();
  await p.getByRole('link',{name:'注册账号',exact:true}).click();
  await p.getByRole('link',{name:'返回登录',exact:true}).click();
  await p.getByRole('heading',{name:'登录',exact:true}).waitFor();
  await done();
 }
 console.log('Discover: footer remains at the bottom in graph/list/empty states, and the single account entry works at desktop and mobile widths.');
}

try{
 if(mode==='all'||mode==='1')await round1();
 if(mode==='all'||mode==='2')await round2();
 if(mode==='all'||mode==='3')await round3();
 if(mode==='all'||mode==='discover')await discoverShell();
}finally{await browser.close();}
