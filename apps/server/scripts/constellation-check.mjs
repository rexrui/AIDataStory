// Real rendering, permissions and gesture checks with a sparse, seven-topic sky.
import {randomUUID} from 'node:crypto';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {auditContrast} from './contrast-audit.mjs';

const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const db=await openDb({dataDir:'memory://'});
const app=createApp(db,{origin:'http://127.0.0.1'});
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
const owner=randomUUID(), names=['每周研究简报','会议纪要提炼','品牌语气分析','营销计划助手','财务周报','英文绘本工作流','用户访谈摘要'];
const ids=names.map(()=>randomUUID());
const settle=p=>p.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(()=>done(true)))));
const particles=p=>p.locator('#universe').evaluate(c=>{
 const rgba=c.getContext('2d').getImageData(0,0,c.width,c.height).data;
 let count=0;
 for(let i=3;i<rgba.length;i+=4)if(rgba[i]>90)count++;
 return count;
});
async function verify(p,expected){
 await settle(p);
 const {overlap,visible,overflow}=await p.evaluate(()=>{
  const panel=document.querySelector('#graph-panel').getBoundingClientRect();
  const rects=[...document.querySelectorAll('.topic-label,.sky-name,.map-tools,.map-intro,.topology-legend,.topology-hud>span,.topic-index-toggle')]
   .filter(el=>getComputedStyle(el).visibility!=='hidden').map(el=>el.getBoundingClientRect()).filter(r=>r.width&&r.height);
  return {visible:rects.length,overflow:document.documentElement.scrollWidth>innerWidth||
   document.documentElement.scrollHeight>innerHeight+1||rects.some(r=>r.x<0||r.right>innerWidth+1||r.y<panel.y-1||r.bottom>panel.bottom+1),
   overlap:rects.some((a,i)=>rects.slice(i+1).some(b=>a.left<b.right&&b.left<a.right&&a.top<b.bottom&&b.top<a.bottom))};
 });
 assert.ok(visible>=5);
 assert.ok(!overflow,'labels and controls must fit one screen');
 assert.ok(!overlap,'topic, asset and control labels cannot overlap');
 if(expected){
  const ids=await p.locator('.topic-label:visible').evaluateAll(els=>els.filter(el=>{
   const r=el.getBoundingClientRect();
   return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
  }).map(el=>el.dataset.topic));
  if(ids.length<expected&&await p.locator('.topic-index-toggle').isVisible()){
   await p.locator('.topic-index-toggle').click();
   const menu=p.locator('.topic-index:visible');
   await menu.waitFor();
   const menuBox=await menu.boundingBox(),tools=await p.locator('.map-tools').boundingBox();
   assert.ok(menuBox.y+menuBox.height<=tools.y,'topic index must clear the zoom controls');
   ids.push(...await menu.locator('button').evaluateAll(els=>els.map(el=>el.dataset.topic)));
   await p.keyboard.press('Escape');
  }
  assert.equal(new Set(ids).size,expected,'every topic must be visible or reachable from the index');
 }
}
try{
 await app.listen({host:'127.0.0.1',port:0});
 await db.query("INSERT INTO users(id,email,password_hash,nickname) VALUES($1,'sky@example.test','unused','星图作者')",[owner]);
 await db.query("INSERT INTO topics VALUES ('media','影像创作',5),('research','用户研究',6)");
 for(const [i,topic] of ['office','office','marketing','marketing','finance','content','research'].entries()){
  const type=i%2?'skill':'prompt';
  await assetStore(db).create(owner,type,contentFrom(type,{title:names[i],summary:'整理信息，保留关键事实。',topic,body:'示例正文',tags:'工作流'}),'draft',true,ids[i]);
 }
 for(const i of [1,2,3])await db.query("INSERT INTO asset_links VALUES($1,$2,$3,'ref',true)",[owner,'a:'+ids[0],'a:'+ids[i]]);
 for(const [width,height] of [[1440,900],[1024,768],[390,844],[320,700]]){
  const p=await browser.newPage({viewport:{width,height},reducedMotion:'reduce',hasTouch:true});
  p.setDefaultTimeout(4500);
  const errors=[];p.on('pageerror',e=>errors.push(e.message));
  await p.goto('http://127.0.0.1:'+app.server.address().port+'/discover?view=graph');
  await p.locator('.topic-label').first().waitFor();
  const snap=async key=>{if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/sky-'+width+'-'+key+'.png'});};
  for(const theme of ['亮色','暗色']){
   await p.getByRole('button',{name:theme,exact:true}).click();await settle(p);
   await snap(theme);await verify(p,7);await auditContrast(p);
  }
  assert.ok(await p.locator('.topology-legend').evaluate(el=>el.scrollWidth<=el.clientWidth+1),'all five type shortcuts must fit without scrolling');
  const before=await particles(p);
  const label=p.locator('.sky-name:visible').first();
  assert.ok(await label.count(),'asset names must be selectable, not painted over the canvas');
  await label.tap();await p.locator('#inspector').waitFor();await p.keyboard.press('Escape');
  await p.locator('[data-star="'+ids[6]+'"]').press('Enter');
  await p.getByText('暂无可见关联').waitFor();await settle(p);await snap('single');
  assert.doesNotMatch(await p.locator('.map-caption').innerText(),/箭头/,'no arrow legend without connections');
  assert.ok(await particles(p)>before*.18,'an isolated star should retain its surrounding sky');
  await p.keyboard.press('Escape');
  await p.locator('[data-star="'+ids[0]+'"]').press('Enter');
  await p.locator('#universe[data-neighbors="3"]').waitFor();await settle(p);await snap('linked');
  assert.equal(await p.locator('.focus-stars button').count(),3);
  await p.locator('.focus-stars button').first().tap();
  await p.getByRole('button',{name:'上一步'}).click();
  await p.locator('#universe[data-neighbors="3"]').waitFor();
  await p.keyboard.press('Escape');await verify(p);
  const box=await p.locator('#universe').boundingBox();
  await p.mouse.move(box.x+box.width*.45,box.y+box.height*.55);
  await p.mouse.down();
  for(const x of [.48,.62,.78,.81]){
   await p.mouse.move(box.x+box.width*x,box.y+box.height*.6,{steps:4});await verify(p);
  }
  await p.mouse.up();
  assert.ok(await p.locator('#inspector').isHidden());
  await p.locator('#fit-view').click();await verify(p,7);
  if(width===390){
   const cdp=await p.context().newCDPSession(p);
   const touch=(type,d)=>cdp.send('Input.dispatchTouchEvent',{type,touchPoints:d?[1,-1].map((sign,i)=>({x:195+sign*d,y:Math.round(box.y+box.height/2),id:i})):[]});
   await touch('touchStart',26);await touch('touchMove',46);await touch('touchEnd');
   await settle(p);assert.ok(parseInt(await p.locator('#zoom-value').innerText())>130,'pinch enlarges the sky');
   assert.ok(await p.locator('#inspector').isHidden());
   await p.locator('#fit-view').tap();await cdp.detach();
  }
  if(width===1440){
   await p.mouse.move(12,12);await p.getByRole('button',{name:'继续旋转'}).click();
   await p.locator('[data-star="'+ids[0]+'"]').press('Enter');
   await p.locator('#universe[data-neighbors="3"]').waitFor();
   await p.keyboard.press('Escape');await settle(p);
   const first=p.locator('.topic-label').first();
   const position=await first.evaluate(el=>el.style.transform);
   await first.evaluate((el,initial)=>new Promise((resolve,reject)=>{
    const until=performance.now()+4000;
    const poll=()=>el.style.transform!==initial?resolve():performance.now()>until?reject(Error('Sky did not rotate')):requestAnimationFrame(poll);
    poll();
   }),position);
  }
  assert.deepEqual(errors,[]);await p.close();console.log('Sky interaction passed: '+width);
 }
 // A full topic catalog and long asset names must not make the map
 // or its controls wider than the display. Zoom must reveal more names.
 const longName=slot=>'跨团队客户研究与市场趋势年度报告 '+slot;
 for(let slot=7;slot<20;slot++)await db.query('INSERT INTO topics VALUES($1,$2,$3)',['group'+slot,longName(slot),slot]);
 for(let i=0;i<45;i++){
  const topic=i<10?'office':'group'+(7+i%13);
  await assetStore(db).create(owner,'skill',contentFrom('skill',{topic,title:'调研方法与原始资料索引 · Research document '+i,summary:'案例',body:'工作笔记'}),'draft',true);
 }
 for(const width of [1440,390,320]){
  const p=await browser.newPage({viewport:{width,height:width===320?700:850},reducedMotion:'reduce'});
  p.setDefaultTimeout(4500);
  await p.goto('http://127.0.0.1:'+app.server.address().port+'/discover?view=graph');
  await p.locator('.topic-label:visible').first().waitFor();
  for(const theme of ['亮色','暗色']){
   await p.getByRole('button',{name:theme,exact:true}).click();
   await verify(p,20);await auditContrast(p);
   if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/dense-'+width+'-'+theme+'.png'});
  }
  await p.getByRole('button',{name:'聚合密集主题'}).click();
  await verify(p,20);
  assert.equal(await p.locator('.topic-label[data-topic="office"] small').textContent(),'12');
  await p.getByRole('button',{name:'展开星点'}).click();
  await p.locator('#zoom-out').click();await verify(p,20);
  await p.locator('#fit-view').click();
  await p.locator('#zoom-in').click();await verify(p);
  await p.locator('#zoom-in').click();await verify(p);
  await p.locator('#fit-view').click();await verify(p,20);
  if(width<500){
   await p.locator('.topic-index-toggle').click();
   if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/index-'+width+'.png'});
   await p.locator('.topic-index button').last().click();
   assert.equal(new URL(p.url()).searchParams.get('topic'),longName(19));
  }else await p.locator('.topic-label:visible').first().click();
  await p.locator('.topic-label').nth(1).waitFor({state:'detached'});
  await p.locator('.topic-label').first().waitFor();
  for(const theme of ['暗色','亮色']){
   await p.getByRole('button',{name:theme,exact:true}).click();
   await verify(p,1);
   if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/one-'+width+'-'+theme+'.png'});
  }
  await p.close();console.log('20 topics, zoom and filter passed: '+width);
 }
}finally{await browser.close();await app.close();await db.close();}
