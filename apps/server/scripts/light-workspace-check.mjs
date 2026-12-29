import {checkLight} from './fixed-light.mjs';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {auditContrast} from './contrast-audit.mjs';
import {fileURLToPath} from 'node:url';
import assert from 'node:assert/strict';
import {pathToFileURL} from 'node:url';
import {openDb} from '../dist/db.js';
import {createApp} from '../dist/app.js';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1';
const app=createApp(db,{origin,marketingDir:fileURLToPath(new URL('../../marketing/dist/',import.meta.url))});
const host=await app.listen({host:'127.0.0.1',port:0});
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 const context=await browser.newContext({colorScheme:'dark',reducedMotion:'reduce'});
 // Observe the actual document while its blocking script is held back.
 const cold=await context.newPage();
 await cold.addInitScript(()=>{
  Object.defineProperty(window,'localStorage',{get(){throw new DOMException('Blocked','SecurityError');}});
  window.paints=[];
  function sample(){
   const root=document.documentElement;
   if(root)window.paints.push([root.dataset.theme,getComputedStyle(root).backgroundColor]);
   if(window.paints.length<120)requestAnimationFrame(sample);
  }
  requestAnimationFrame(sample);
 });
 await cold.route('**/shell-theme.js?*',async route=>{
  await new Promise(resolve=>setTimeout(resolve,300));
  await route.continue();
 });
 for(const path of ['/login','/discover?view=graph']){
  await cold.goto(host+path);
  await checkLight(cold,'dark');
  await cold.waitForFunction(()=>window.paints.length>=2);
  const frames=await cold.evaluate(()=>window.paints);
  for(const [theme,bg] of frames){
   assert.equal(theme,'light');
   assert.ok(['rgba(0, 0, 0, 0)','rgb(245, 248, 250)'].includes(bg),bg);
  }
 }
 await cold.close();
 const page=await context.newPage();
 page.setDefaultTimeout(7000);
 await page.addInitScript(()=>{Date.now=()=>Date.parse('2026-12-06T12:00:00Z');});
 const reg=await page.request.post(host+'/register',{headers:{origin},form:{user_code:'Test_light-workspace',nickname:'示例作者',email:'day@example.test',password:'test'},maxRedirects:0});
 assert.equal(reg.status(),303);
 const owner=(await db.query("SELECT id FROM users WHERE email='day@example.test'")).rows[0].id;
 await db.query("UPDATE users SET role='admin' WHERE id=$1",[owner]);
 const topics=(await db.query('SELECT id FROM topics ORDER BY slot')).rows;
 const names=['访谈纪要提炼','竞品分析工作流','团队日历连接器','品牌助手','数据看板'];
 for(const [i,type] of ['prompt','skill','tool','agent','ai_app'].entries())
  await assetStore(db).create(owner,type,contentFrom(type,{title:names[i],summary:'从团队的日常记录中整理关键线索、待办事项和可复用的经验。',topic:topics[i].id,body:'工作说明\n确认目标和范围，记录待办事项。',tags:'协作, 团队'}),'draft',true);
 const asset=(await db.query('SELECT id FROM assets LIMIT 1')).rows[0].id;
 const theme=()=>page.locator('html').getAttribute('data-theme');
 const set=mode=>checkLight(page,mode);
 for(const width of [1920,1440,1024,390,320]){
  await page.setViewportSize({width,height:900});
  const preference=()=>page.evaluate(()=>localStorage.getItem('aidatastory.manualTheme.v1'));
  const home=async()=>{
   const saved=await preference();
   await page.goto(host+'/');
   assert.equal(await theme(),'dark');
   assert.equal(await page.evaluate(()=>getComputedStyle(document.documentElement).backgroundColor),'rgb(5, 10, 14)');
   await page.locator('#stars[data-painted]').waitFor();
   assert.equal(await page.locator('[data-theme-choice],.theme-switch').count(),0);
   assert.equal(await preference(),saved);
   assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1));
   if(process.env.ADS_DOCUMENT_EVIDENCE)await page.screenshot({path:process.env.ADS_DOCUMENT_EVIDENCE+'/home-'+width+'-dark.png'});
   await page.locator('.hero-actions .button-primary').click();
   await page.locator('#discovery[data-ready=true]').waitFor();
   assert.equal(await theme(),'light');
  };
  await page.goto(host+'/login');
  await page.evaluate(()=>localStorage.removeItem('aidatastory.manualTheme.v1'));
  await home();
  await page.evaluate(()=>localStorage.setItem('aidatastory.manualTheme.v1','dark'));
  await set('dark');
  await home();
  await page.goBack();
  assert.equal(await theme(),'dark');
  await page.goForward();
  await page.locator('#discovery[data-ready=true]').waitFor();
  await set('dark');
  await set('light');
  await home();
  for(const [name,path]of Object.entries({graph:'/discover?view=graph',list:'/discover?view=list',mine:'/workspace',editor:'/workspace/new?type=skill',edit:'/workspace/'+asset,settings:'/settings',topics:'/admin/topics',tags:'/admin/tags',reports:'/admin/reports'})){
   await page.goto(host+path);
   if(path.startsWith('/discover'))await page.locator('#discovery[data-ready=true]').waitFor();
   if(name==='editor'||name==='edit')await page.locator('#document-editor').waitFor();
   assert.ok(page.url().startsWith(host+path),name+' must not redirect');
   assert.equal(await theme(),'light',name+' must be light at night');
   for(const mode of ['light','dark']){
    await set(mode);await page.waitForTimeout(180);
    assert.equal(await theme(),'light');
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),true,name+' overflow '+width);
    if(process.env.ADS_DOCUMENT_EVIDENCE)await page.screenshot({path:process.env.ADS_DOCUMENT_EVIDENCE+'/'+name+'-'+width+'-'+mode+'.png'});
    if(name==='edit'||name==='editor'){
     assert.equal(await page.locator('#asset-body').evaluate(el=>getComputedStyle(el).backgroundColor),'rgb(255, 255, 255)');
     if(width>=900)assert.ok(await page.locator('.rich-toolbar').first().evaluate(el=>el.scrollWidth<=el.clientWidth+1));
    }
    await auditContrast(page);
   }
   await page.reload();assert.equal(await theme(),'light');await set('light');
  }
 }
 await set('dark');await page.goto(host+'/workspace/new?type=agent');assert.equal(await theme(),'light');
 const other=await page.context().newPage();await other.goto(host+'/workspace');
 await page.evaluate(()=>localStorage.removeItem('aidatastory.manualTheme.v1'));
 await page.evaluate(()=>window.addEventListener('storage',()=>{window.storageSeen=true;},{once:true}));
 await other.evaluate(()=>localStorage.setItem('aidatastory.manualTheme.v1','dark'));
 await page.waitForFunction(()=>window.storageSeen);
 await page.bringToFront();
 await checkLight(page,'dark');
 await page.locator('html[data-theme=light]').waitFor({state:'attached'});
 console.log('Fixed light, legacy preference ignored, cross-tab, contrast and layouts passed');
}finally{await browser.close();await app.close();await db.close();}
