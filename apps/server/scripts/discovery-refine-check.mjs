import {checkLight} from './fixed-light.mjs';
import {waitForDom} from './wait-for-dom.mjs';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
const {chromium}=await import(pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href);
const dir=await mkdtemp(join(tmpdir(),'ads-discovery-refine-')),db=await openDb({dataDir:join(dir,'db')});
const owner='0bcb9e6d-ffb5-41da-b24a-7f01c9d7d732';
await db.query("INSERT INTO users(id,email,password_hash,nickname) VALUES($1,'test@example.test','unused','资产作者')",[owner]);
const actual=(await db.query('SELECT id FROM topics ORDER BY slot')).rows.map(t=>t.id);
for(let i=0;i<36;i++){const type=i%2?'skill':'prompt';await assetStore(db).create(owner,type,contentFrom(type,{title:'场景资产 '+String(i+1).padStart(2,'0'),summary:'将业务中的输入、方法与边界沉淀为可复用的资产。',body:'可复用的正文',topic:actual[i%actual.length],source:'原创',license:'CC0',tags:'业务实践, 可复用'}),'draft',true);}
const app=createApp(db,{origin:'http://127.0.0.1'});await app.listen({host:'127.0.0.1',port:0});
const base='http://127.0.0.1:'+app.server.address().port;
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{for(const width of [1920,1440,1024,760,390,320]){
 const p=await browser.newPage({viewport:{width,height:900},reducedMotion:'reduce'}),errors=[];
 p.setDefaultTimeout(6000);
 await p.addInitScript(()=>{localStorage.setItem('aidatastory.manualTheme.v1','dark');Date.now=()=>Date.parse('2026-12-06T12:00:00Z');});
 p.on('pageerror',e=>errors.push(e.message));
 await p.goto(base+'/discover?view=list');await p.locator('#discovery[data-ready=true]').waitFor();
 await p.locator('#list-summary').getByText('36 条资产',{exact:false}).waitFor();
 assert.equal(await p.locator('.asset-row').count(),24);
 const ball=p.getByRole('button',{name:'打开 AI 资产助手',exact:true});
 const clearDock=async stage=>{
  await p.waitForTimeout(220);
  const blocked=await ball.evaluate(el=>{
   const hint=el.querySelector('span');
   const boxes=[el,hint].filter(n=>getComputedStyle(n).visibility==='visible'&&+getComputedStyle(n).opacity>0).map(n=>n.getBoundingClientRect());
   return [...document.querySelectorAll('#status,#reset-query,.list-heading h1,#list-summary,#list-panel :is(.asset-symbol,.catalog-heading,button,summary,a)')].filter(n=>{
    const r=n.getBoundingClientRect();
    return r.width&&r.height&&boxes.some(b=>b.left<r.right&&b.right>r.left&&b.top<r.bottom&&b.bottom>r.top);
   }).map(n=>n.className);
  });
  assert.deepEqual(blocked,[],stage+' '+width);
 };
 await clearDock('intro');
 if(width>=1024){
  if(width===1440)await p.locator('[data-assistant-toggle]:not(.intro)').waitFor();
  await clearDock('rest');
  const position=await ball.boundingBox();
  await ball.hover();await clearDock('hover');
  assert.deepEqual(await ball.boundingBox(),position);
  await p.mouse.move(0,0);
  await ball.focus();await p.keyboard.press('Tab');await p.keyboard.press('Shift+Tab');
  assert.ok(await ball.evaluate(el=>el===document.activeElement));
  await clearDock('keyboard');
  assert.deepEqual(position,{x:width-72,y:824,width:52,height:52});
  const row=p.locator('.asset-row').first(),before=await row.boundingBox();
  assert.ok(before.x+before.width<=width-88);
  await p.mouse.move(position.x+26,850);await p.mouse.down();
  await p.mouse.move(45,700,{steps:6});await p.mouse.up();
  await clearDock('drag left');
  const after=await row.boundingBox();
  assert.equal((await ball.boundingBox()).x,20);
  assert.ok(after.x>=88&&after.width===before.width);
  await p.evaluate(()=>scrollTo(0,500));await clearDock('scroll left');
  assert.equal((await ball.boundingBox()).x,20);
  await ball.press('Home');await p.evaluate(()=>scrollTo(0,0));
  assert.deepEqual(await ball.boundingBox(),position);
 }
 await checkLight(p,'light');
 assert.equal(await p.locator('html').getAttribute('data-theme'),'light');
 assert.equal(await p.locator('#main').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(245, 248, 250)');
 if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/light-list-'+width+'.png'});
 await p.reload();await p.locator('#discovery[data-ready=true]').waitFor();
 assert.equal(await p.locator('html').getAttribute('data-theme'),'light','refresh keeps the fixed light palette');
 await checkLight(p,'dark');
 assert.equal(await p.locator('#main').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(245, 248, 250)','list backdrop uses the shared light palette');
 assert.equal(await p.locator('.asset-row h2').first().evaluate(el=>getComputedStyle(el).color),'rgb(22, 47, 62)');
 assert.ok((await p.locator('.asset-row-content').first().boundingBox()).width>=180,'text column must remain readable on mobile');
 assert.equal(await p.locator('.asset-row').first().getByText('业务实践',{exact:true}).count(),1);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 const tail=p.locator('#more-results > button');
 assert.deepEqual(await p.locator('#more-results').evaluate(el=>{
  const s=getComputedStyle(el);
  return [s.display,s.justifyContent,s.columnGap];
 }),['flex','center','12px']);
 const style=()=>tail.evaluate(el=>{
  const s=getComputedStyle(el);
  return [s.backgroundColor,s.color,s.borderRadius,el.offsetHeight];
 });
 assert.equal(await tail.innerText(),'加载更多');
 assert.deepEqual(await style(),['rgb(255, 255, 255)','rgb(18, 105, 89)','12px',44]);
 await p.locator('.list-skip').first().focus();
 await p.keyboard.press('Enter');
 await p.keyboard.press('Enter');
 await p.getByRole('button',{name:'返回顶部',exact:true}).waitFor();
 assert.equal(await p.locator('.asset-row').count(),36);
 if(width===1024){
  let cards=false;
  for(const w of [1024,1023,920,914,913,912,911,910,899,800,799,760]){
   await p.setViewportSize({width:w,height:720});
   if(w===1024){
    await p.evaluate(()=>scrollTo(0,document.documentElement.scrollHeight));
    await p.mouse.move(978,670);await p.mouse.down();await p.mouse.move(46,670,{steps:5});await p.mouse.up();
    assert.equal((await ball.boundingBox()).x,20);
    await ball.press('Home');
   }
   if(w!==1024)await p.evaluate(()=>scrollTo(0,0));
   await clearDock('resize '+w);
   if(w>=800){
    await ball.hover();await clearDock('resize hover '+w);
    assert.deepEqual(await ball.boundingBox(),{x:w-72,y:644,width:52,height:52});
   }
   const heading=await p.locator('.catalog-heading').isVisible();
   const available=await p.locator('#asset-list').evaluate(el=>el.clientWidth);
   console.log('List transition',w,available,heading?'table':'cards');
   assert.equal(heading,available>=800);
   assert.ok(!cards||!heading,'narrowing must not switch back to a table');
   cards=!heading;
   assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'overflow '+w);
   if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/resize-'+w+'.png'});
  }
  assert.ok(cards);
  await p.setViewportSize({width,height:900});
 }
 await p.evaluate(()=>window.scrollTo(0,document.documentElement.scrollHeight));
 await p.waitForTimeout(200);
 if(width<800)assert.ok(await p.evaluate(()=>{
  const a=document.querySelector('[data-assistant-toggle]').getBoundingClientRect();
  return [...document.querySelectorAll('#asset-list .catalog-type,#asset-list .catalog-state')].every(el=>{
   const b=el.getBoundingClientRect();
   return a.left>=b.right||a.right<=b.left||a.top>=b.bottom||a.bottom<=b.top;
  });
 }));
 await tail.hover();
 assert.equal((await style())[0],'rgb(230, 242, 240)');
 const gap=await tail.evaluate(el=>{
  const a=el.getBoundingClientRect(),b=document.querySelector('[data-assistant-toggle]').getBoundingClientRect();
  return Math.max(b.left-a.right,a.left-b.right,b.top-a.bottom,a.top-b.bottom);
 });
 console.log('Tail clearance',width,gap);
 assert.ok(gap>=12);
 await p.mouse.down();
 assert.equal((await style())[0],'rgb(214, 234, 229)');
 await p.mouse.up();
 await tail.focus();
 await p.keyboard.press('Enter');
 assert.equal(await p.evaluate(()=>document.activeElement.id),'asset-list');
 const first=p.locator('#asset-list .catalog-name a').first();
 assert.ok(await first.evaluate(el=>{
  const r=el.getBoundingClientRect();
  return r.top>=0&&el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
 }));
 await clearDock('return');
 const dock=await ball.boundingBox();
 await ball.hover();await clearDock('return hover');
 assert.deepEqual(await ball.boundingBox(),dock);
 const locate=p.locator('.catalog-actions [data-locate]').nth(5);
 if(width>=1024){
  assert.deepEqual(dock,{x:width-72,y:824,width:52,height:52});
  await locate.scrollIntoViewIfNeeded();
  assert.ok(await locate.evaluate(el=>{
   const r=el.getBoundingClientRect();
   return el.contains(document.elementFromPoint(r.left+r.width/2,r.top+r.height/2));
  }));
  await locate.click();
  await p.locator('#inspector:not([hidden])').waitFor();
  await p.keyboard.press('Escape');
  await p.getByRole('button',{name:'列表',exact:true}).click();
 }
 const recheck=p.waitForResponse(r=>r.url().includes('/discovery-data?'));
 await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
 await recheck;
 await p.locator('#results[aria-busy="false"]').waitFor();
 assert.equal(await p.locator('.asset-row').count(),36);
 await p.locator('.asset-row').nth(20).getByRole('button',{name:'在星图定位'}).click();
 if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/debug-'+width+'.png'});
 await p.locator('#inspector').getByRole('button',{name:'查看资产',exact:true}).waitFor();
 await p.keyboard.press('Escape');await waitForDom(p,()=>document.querySelector('#inspector').hidden);
 await p.getByRole('button',{name:'列表',exact:true}).click();assert.equal(await p.locator('.asset-row').count(),36);
 await p.getByRole('textbox',{name:'搜索资产'}).fill('场景资产 01');
 await p.getByRole('search').getByRole('button',{name:'搜索'}).click();
 await p.locator('#list-summary').getByText('1 条资产',{exact:false}).waitFor();
 if(width>=1024){
  await ball.press('ArrowLeft');await clearDock('filtered left');await ball.press('Home');
  assert.equal(await p.getByRole('textbox',{name:'搜索资产'}).inputValue(),'场景资产 01');
  assert.equal(await p.locator('.asset-row').count(),1);
 }
 await p.getByRole('button',{name:'重置筛选',exact:true}).click();
 await p.locator('#list-summary').getByText('36 条资产',{exact:false}).waitFor();
 if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/discovery-list-'+width+'.png'});
 await p.getByRole('button',{name:'星图',exact:true}).click();
 await p.locator('.topic-label').first().waitFor();
 await checkLight(p,'light');
 await p.waitForTimeout(100);
 if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/light-graph-'+width+'.png'});
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await checkLight(p,'dark');
 assert.equal(await p.locator('.topology-board').count(),0);
 const typeLegend=p.getByRole('group',{name:'按资产类型筛选'});
 assert.equal(await typeLegend.getByRole('button').count(),6);
 await typeLegend.getByRole('button',{name:'筛选 Skill',exact:true}).click();
 await waitForDom(p,()=>document.querySelector('.topology-hud')?.textContent.includes('18 条资产'));
 assert.match(p.url(),/type=Skill/);
 await typeLegend.getByRole('button',{name:'显示全部资产类型'}).click();
 await waitForDom(p,()=>document.querySelector('.topology-hud')?.textContent.includes('36 条资产'));
 await p.emulateMedia({reducedMotion:'no-preference'});
 await waitForDom(p,()=>document.querySelector('#universe').dataset.rotating==='true');
 const motionBefore=await p.locator('.topic-label').first().evaluate(el=>el.style.transform);
 await waitForDom(p,before=>document.querySelector('.topic-label').style.transform!==before,motionBefore);
 await p.getByRole('button',{name:'暂停旋转',exact:true}).click();
 const still=await p.locator('.topic-label').first().evaluate(el=>el.style.transform);
 await p.waitForTimeout(200);
 assert.equal(await p.locator('.topic-label').first().evaluate(el=>el.style.transform),still,'paused graph must stop');
 assert.equal(await p.evaluate(()=>document.documentElement.scrollHeight<=innerHeight+1),true,'graph must fit one screen');
 await p.getByRole('button',{name:'放大星图',exact:true}).click();
 await waitForDom(p,()=>parseInt(document.querySelector('#zoom-value').value)>100);
 await p.getByRole('button',{name:'全景',exact:true}).click();
 await waitForDom(p,()=>document.querySelector('#zoom-value').value==='100%');
 if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/discovery-graph-'+width+'.png'});
 await p.getByRole('button',{name:'列表',exact:true}).click();
 await p.locator('.asset-row h2 a').first().click();
 await p.locator('[data-document-body]').getByText('可复用的正文').waitFor();
 await p.getByRole('button',{name:'复制正文',exact:true}).first().waitFor();
 assert.match(await p.locator('.document-byline a').first().getAttribute('href'),/^\/authors\/[a-f0-9-]{36}$/);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'detail must fit viewport');
 await p.goto(base+'/discover?view=list&mode=fulltext&q=场景资产&limit=20');
 await p.locator('#discovery[data-ready=true]').waitFor();
 assert.equal(await tail.innerText(),'加载更多');
 const gate=Promise.withResolvers();
 let attempts=0;
 await p.route('**/discovery-data?*',async route=>{
  if(!new URL(route.request().url()).searchParams.has('cursor'))return route.continue();
  if(++attempts>1)return route.continue();
  await gate.promise;
  await route.fulfill({status:503,body:''});
 });
 await p.locator('.list-skip').first().focus();
 await p.keyboard.press('Enter');
 await p.keyboard.press('Enter');
 await p.locator('#more-results[aria-busy=true] [role=status]').filter({hasText:'正在加载更多…'}).waitFor();
 await p.keyboard.press('Enter');
 gate.resolve();
 await tail.filter({hasText:'重试'}).waitFor();
 assert.equal(attempts,1);
 assert.equal(await p.locator('.asset-row').count(),20);
 await tail.click();
 await p.getByRole('button',{name:'返回顶部',exact:true}).waitFor();
 assert.equal(attempts,2);
 assert.equal(await p.locator('.asset-row').count(),36);
 assert.deepEqual(errors,[]);await p.close();console.log('Discovery and public reading layout passed: '+width+'px');
}}finally{await browser.close();await app.close();await db.close();await rm(dir,{recursive:true,force:true});}
