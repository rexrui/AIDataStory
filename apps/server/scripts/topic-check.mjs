// Use the same local Chrome and evidence directory as constellation-check.mjs.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createApp} from '../dist/app.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
import {openDb} from '../dist/db.js';
import {auditContrast} from './contrast-audit.mjs';
import {waitForDom} from './wait-for-dom.mjs';

const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const db=await openDb({dataDir:'memory://'}),origin='http://127.0.0.1';
const app=createApp(db,{origin,marketingDir:new URL('../../../outputs/aidatastory-homepage/',import.meta.url).pathname}),browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 const url=await app.listen({host:'127.0.0.1',port:0});
 async function register(nickname,email){
  const reg=await app.inject({method:'POST',url:'/register',headers:{origin,'content-type':'application/x-www-form-urlencoded'},
   payload:new URLSearchParams({user_code:'Test_'+email.split('@')[0],nickname,email,password:randomUUID()}).toString()});
  assert.equal(reg.statusCode,303);
  return {name:reg.cookies[0].name,value:reg.cookies[0].value,url};
 }
 const author=await register('示例','topics@example.test'),reader=await register('读者','reader@example.test');
 const owner=(await db.query("SELECT id FROM users WHERE nickname='示例'")).rows[0].id;
 await db.query("INSERT INTO follows(user_id,author_id) SELECT id,$1 FROM users WHERE nickname='读者'",[owner]);
 const name='客户访谈与市场趋势的跨团队观察记录';
 await db.query("UPDATE topics SET name=$1 WHERE id='office'",[name]);
 const content=contentFrom('prompt',{title:'研究方法与原始资料索引 · '+'Research'.repeat(10),summary:'验证跨团队的访谈方法，归档反馈并注明样本局限。'.repeat(6)+'说明结尾',topic:'office',body:'案例',tags:'调研,访谈,用户研究,数据分析,资料归档,市场趋势,团队观察'});
 const id=await assetStore(db).create(owner,'prompt',content,'draft',true);
 await db.query('INSERT INTO favorites(user_id,asset_id) VALUES($1,$2)',[owner,id]);
 await assetStore(db).create(owner,'prompt',{...content,title:'下一次访谈',topic:''},'draft',false);
 for(const width of [1440,390,320]){
  const p=await browser.newPage({viewport:{width,height:width===320?700:850},reducedMotion:'reduce'});
  p.setDefaultTimeout(4000);
  const errors=[];p.on('pageerror',err=>errors.push(err.message));
  await p.goto(url+'/');
  assert.equal(await p.locator('.account-entry').getAttribute('href'),'/login');
  assert.equal(await p.locator('#preview-title a').getAttribute('href'),'/assets/'+id);
  assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  // Simulate a stale cached asset referencing a topic absent from the catalog.
  await p.route('**/discover?view=list',async route=>{
   const response=await route.fetch();
   await route.fulfill({response,body:(await response.text()).replace('"topic":"office"','"topic":"unknown"')});
  },{times:1});
  await p.goto(url+'/discover?view=list');
  await p.locator('.row-meta').waitFor();
  assert.match(await p.locator('.row-meta').innerText(),/未分类/);
  await p.goto(url+'/discover?view=graph');
  for(const theme of ['亮色','暗色']){
   await p.getByRole('button',{name:theme,exact:true}).click();
   await p.locator('.topic-label:visible').first().waitFor();
   assert.equal(await p.locator('.topic-label:visible').count(),5);
   await p.locator('#fit-view').click();
   await p.locator('[data-topic="office"].topic-label').click({trial:true});
   if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/five-'+width+'-'+theme+'.png'});
  }
  for(const theme of ['亮色','暗色']){
   const check=async key=>{
    if(['workspace','discovery','following'].includes(key)){
     const row=p.locator('.catalog-entry').first();
     assert.deepEqual(await p.locator('.catalog-heading>span').allTextContents(),
      ['资产名称','资产说明','主题类型','标签','资产类型','资产状态','更新时间','操作']);
     assert.equal(await row.locator('.catalog-state').count(),1);
     assert.match(await row.locator('time').textContent(),/\d{4}-\d\d-\d\d\s+\d\d:\d\d/);
     assert.ok(await row.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
     const grips=p.locator('.column-grip');
     if(key!=='workspace'){
      const filters=p.locator('select.catalog-filter');
      assert.equal(await filters.count(),2);
      assert.ok(await filters.evaluateAll(nodes=>nodes.every(el=>
       getComputedStyle(el).backgroundColor===getComputedStyle(document.querySelector('#asset-list .catalog-tools')).backgroundColor
      )),theme+' discovery filters match panel');
     }
     if(width<800){
      assert.equal(await grips.first().isVisible(),false);
      const preview=p.locator('.catalog-preview:visible');
      for(const field of ['.catalog-tags','.catalog-description']){
       const target=row.locator(field);
       // Let scrolling settle before opening a preview: scroll deliberately dismisses it.
       await target.evaluate(async el=>{
        el.scrollIntoView({block:'center',behavior:'instant'});
        await new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve)));
       });
       assert.ok(await target.evaluate(el=>{
        const r=el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
       }),key+' '+field+' must be reachable');
       await target.click();
       if(field==='.catalog-tags'&&!await target.locator('.tag-more').isVisible()){
        assert.equal(await target.locator('span:visible').count(),7);
        assert.equal(await preview.count(),0);
        continue;
       }
       await preview.waitFor();
       assert.match(await preview.innerText(),field==='.catalog-tags'?/团队观察/:/说明结尾/);
       const box=await preview.boundingBox();
       assert.ok(box.x>=0&&box.x+box.width<=width);
       await p.keyboard.press('Escape');
      }
     }
     else if(key!=='following'){
      assert.equal(await grips.count(),8);
      const sorts=p.locator('.catalog-heading .catalog-sort');
      assert.equal(await sorts.count(),5);
      assert.ok(await sorts.evaluateAll(nodes=>nodes.every(el=>
       getComputedStyle(el).backgroundColor==='rgba(0, 0, 0, 0)' &&
       getComputedStyle(el,'::after').content!=='none' && el.scrollWidth<=el.parentElement.clientWidth+1
      )),theme+' '+key+' sortable headings have clear backgrounds and indicators');
      const first=p.locator('.catalog-heading>span').first();
      const size=async()=>Math.round((await first.boundingBox()).width);
      const initial=await size();
      const drag=async (dx,index=0)=>{
       if(index)await grips.nth(index).evaluate(el=>el.scrollIntoView({block:'nearest',inline:'center'}));
       const {x,y,width,height}=await grips.nth(index).boundingBox();
       await p.mouse.move(x+width/2,y+height/2);
       await p.mouse.down();
       await p.mouse.move(x+width/2+dx,y+height/2,{steps:5});
       await p.mouse.up();
      };
      await drag(72);
      assert.ok(Math.abs(await size()-initial-72)<=1);
      assert.ok(Math.abs((await row.locator('.catalog-name').boundingBox()).width-await size())<2);
      await drag(-96);
      assert.ok(Math.abs(await size()-initial+24)<=1);
      const gap=await p.locator('.catalog-track').evaluate(track=>
       Math.max(...Array.from(track.children,el=>track.clientWidth-el.offsetWidth)));
      const tags=row.locator('.catalog-tags');
      await drag(320,3);
      const count=await tags.locator('span:visible').count();
      assert.deepEqual({gap,count},{gap:0,count:7},key+' fill and tag reflow');
      const more=tags.locator('.tag-more');
      assert.equal(await more.isVisible(),false);
      await drag(-450,3);
      await more.waitFor();
      assert.ok(await more.evaluate(el=>getComputedStyle(el).backgroundColor===
       getComputedStyle(el.closest('.catalog-tags').querySelector('span')).backgroundColor),key+' count badge matches tags');
      assert.equal(await more.textContent(),'+'+(7-await tags.locator('span:visible').count()));
      const height=(await row.boundingBox()).height;
      await more.hover();
      const tip=p.locator('.catalog-preview:visible');
      await tip.waitFor();
      assert.match(await tip.innerText(),/团队观察/);
      assert.equal((await row.boundingBox()).height,height);
      await p.keyboard.press('Escape');
      await tip.waitFor({state:'hidden'});
      await row.locator('.catalog-type').hover();
      await p.waitForTimeout(350);
      assert.equal(await tip.count(),0,'short fields have no tooltip');
      for(const field of ['.catalog-description','.catalog-name']){
       const cell=field==='.catalog-name'?p.locator('.catalog-name').filter({hasText:'Research'}).first():row.locator(field);
       await cell.hover();
       await tip.waitFor();
       if(field==='.catalog-description')assert.match(await tip.innerText(),/说明结尾/);
       assert.ok((await tip.innerText()).includes((await cell.innerText()).trim().split('\n')[0]),field);
       await p.keyboard.press('Escape');
      }
      await grips.nth(3).press('Home');
      await drag(-24);
      await grips.first().press('ArrowRight');
      assert.ok(Math.abs(await size()-initial+14)<=1);
      await grips.first().dblclick();
      assert.equal(await size(),initial);
      const layout=p.locator('.catalog-tools');
      await layout.locator('summary').click();
      await layout.getByLabel('主题类型').uncheck();
      assert.equal(await row.locator('.catalog-topic').isVisible(),false);
      await layout.getByLabel('行距').selectOption('compact');
      await layout.getByRole('button',{name:'恢复默认'}).click();
      assert.equal(await row.locator('.catalog-topic').isVisible(),true);
     }
     if(width>=1200)assert.ok(await row.evaluate(el=>{
      const headings=document.querySelectorAll('.catalog-heading>span');
      return [...el.children].every((cell,i)=>Math.abs(cell.getBoundingClientRect().left-headings[i].getBoundingClientRect().left)<2);
     }),key+' column alignment');
    }
    assert.equal(await p.locator('html').getAttribute('data-theme'),theme==='亮色'?'light':'dark');
    await auditContrast(p);
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),key+' overflows');
    if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/'+key+'-'+width+'-'+theme+'.png'});
   };
   await p.context().addCookies([reader]);
   await p.goto(url+'/discover?view=list&feed=following');
   await p.getByRole('button',{name:theme,exact:true}).click();
   assert.equal(await p.locator('.row-meta .asset-topic').innerText(),name);
   assert.match(await p.locator('.catalog-author').innerText(),/示例/,'a real author named 示例 is not a sample badge');
   await check('following');
   await p.context().addCookies([author]);
   await p.goto(url+'/discover?view=graph');
   await p.getByRole('button',{name:theme,exact:true}).click();
   await p.locator('.topic-label:visible').first().waitFor();
   assert.equal(await p.locator('.topic-label').count(),6); // Five configured topics and an uncategorized draft.
   await check('mixed');
   await p.locator('#list-view').click();
   assert.equal(await p.locator('#row-'+id+' .asset-topic').innerText(),name);
   assert.ok(await p.locator('.row-meta').filter({hasText:'未分类'}).count());
   await p.locator('#row-'+id).scrollIntoViewIfNeeded();
   await check('discovery');
   await p.locator('#row-'+id+' [data-locate]').click();
   await p.locator('#inspector').waitFor();
   await p.keyboard.press('Escape');
   for(const [key,path] of [['workspace','/workspace'],['favorites','/favorites'],['author','/authors/'+owner]]){
    await p.goto(url+path);
    await p.getByRole('button',{name:theme,exact:true}).click();
    await p.locator('.asset-topic').filter({hasText:name}).waitFor();
    if(key==='workspace'){
     const capture=p.locator('.atlas-capture'),note=p.locator('#atlas-note');
     const compact=await capture.boundingBox();
     assert.equal(await capture.locator('select').count(),0);
     const list=p.locator('.atlas-scroll');
     const before=await list.boundingBox(),scroll=await list.evaluate(el=>el.scrollTop);
     assert.ok(compact.height<=64,'compact capture');
     await note.fill('测试笔记\n'.repeat(10));
     assert.ok((await capture.boundingBox()).height>compact.height+40);
     assert.deepEqual(await list.boundingBox(),before);
     assert.equal(await list.evaluate(el=>el.scrollTop),scroll);
     if(process.env.ADS_STUDIO_EVIDENCE)await p.screenshot({path:process.env.ADS_STUDIO_EVIDENCE+'/capture-'+width+'-'+theme+'.png'});
     await note.blur();
     assert.equal((await capture.boundingBox()).height,compact.height);
     const preview=capture.locator('.capture-preview');
     assert.equal(await preview.isVisible(),true);
     assert.equal(await preview.textContent(),Array(10).fill('测试笔记').join(' '));
     assert.equal(await preview.evaluate(el=>getComputedStyle(el).whiteSpace),'nowrap');
     assert.equal(await note.inputValue(),'测试笔记\n'.repeat(10));
     await p.emulateMedia({reducedMotion:'no-preference'});
     const motion=await note.evaluate(async el=>{
       const measure=()=>el.getBoundingClientRect().height;
       const a=measure();
       el.focus();
       const transition=el.getAnimations().find(t=>t.transitionProperty==='height');
       if(!transition)return false;
       transition.pause();
       transition.currentTime=transition.effect.getTiming().duration/2;
       const mid=measure();
       transition.finish();
       return a<mid&&mid<measure();
     });
     assert.ok(motion,'should animate through intermediate heights');
     assert.equal(await preview.isVisible(),false);
     await p.mouse.move(2,2);
     assert.ok(await note.evaluate(el=>el.matches(':focus')));
     await note.press('Escape');
     await waitForDom(p,h=>document.querySelector('.atlas-capture').offsetHeight===h,Math.round(compact.height));
     await p.emulateMedia({reducedMotion:'reduce'});
     const edit=p.locator('.atlas-edit').last();
     await edit.evaluate(el=>el.scrollIntoView({block:'nearest'}));
     assert.ok(await edit.evaluate(el=>{
      const r=el.getBoundingClientRect();
      return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
     }),'quick capture must not cover a scrolled-to action');
    }
    await check(key);
   }
  }
  if(width===1440){
   const sizes=()=>p.locator('.catalog-heading>span').evaluateAll(cells=>cells.map(c=>c.offsetWidth));
   const saved=[];
   for(const path of ['/discover?view=list','/workspace']){
    await p.goto(url+path);
    const handles=p.locator('.column-grip');
    await handles.first().waitFor();
    assert.equal(await p.locator('.custom-columns').count(),0);
    for(let i=7;i>=0;i--){
     const grip=handles.nth(i);
     await grip.evaluate(el=>el.scrollIntoView({block:'nearest',inline:'center'}));
     const before=await sizes();
     const r=await grip.boundingBox(),x=r.x+r.width/2,y=r.y+r.height/2;
     await p.mouse.move(x,y);
     await p.mouse.down();
     await p.mouse.move(x+16,y,{steps:3});
     await p.mouse.up();
     before[i]+=16;
     assert.deepEqual(await sizes(),before,path+' column '+i);
    }
    saved.push(await sizes());
    await p.reload();
    await handles.first().waitFor();
    assert.deepEqual(await sizes(),saved.at(-1));
    assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
   }
   await p.goto(url+'/discover?view=list');
   await p.locator('.column-grip').first().waitFor();
   assert.deepEqual(await sizes(),saved[0]);
  }
  await p.goto(url+'/');
  await p.locator('.account-entry').click();
  await p.waitForURL(url+'/workspace');
  if(width===1440){
   await p.goto(url+'/workspace?tag=调研&days=30&status=public&page_size=50');
   await p.locator('.saved-filters button').click();
   await p.locator('.catalog-sort').first().click();
   await p.waitForURL(/sort=name/);
   await p.locator('.catalog-sort[data-order="asc"]').first().waitFor();
   const filtered=p.url();
   await p.locator('.atlas-edit').first().click();
   await p.locator('.editor-back').first().click();
   await p.waitForURL(filtered);
   await p.locator('.catalog-entry.returned').waitFor();
   await p.context().addCookies([reader]);
   await p.goto(url+'/workspace');
   assert.equal(await p.locator('.saved-filters select').isVisible(),false);
   await p.context().addCookies([author]);
   await p.reload();
   await p.locator('.saved-filters select').selectOption({index:1});
   await p.waitForURL(/days=30/);
   assert.equal(await p.locator('.catalog-entry').count(),1);
   await p.goto(url+'/discover?view=list');
   const input=p.locator('#search-input');
   await input.fill('a '.repeat(13));
   await input.press('Enter');
   assert.match(await input.evaluate(el=>el.validationMessage),/200.*12/);
   await input.fill('');
   await p.locator('select[aria-label="资产状态"]').selectOption('public');
   await p.locator('#results[aria-busy="false"]').waitFor();
   assert.equal(await p.locator('.catalog-entry').count(),1);
   await p.locator('.catalog-sort').first().click();
   await p.waitForURL(/sort=title/);
   await p.locator('#results[aria-busy="false"]').waitFor();
   await p.locator('.catalog-sort[data-order="asc"]').first().click();
   await p.waitForURL(/sort=title_desc/);
   await p.locator('.catalog-sort[data-order="desc"]').first().waitFor();
   await p.locator('[data-locate]').first().click();
   await p.locator('#inspector').waitFor();
   await p.getByRole('button',{name:'二度关联'}).click();
   await p.getByText('暂无可见二度关联').waitFor();
   await p.locator('#list-view').click();
   await p.locator('#row-'+id+'.selected').waitFor();
   await p.locator('#graph-view').click();
   await p.locator('#inspector[data-asset="'+id+'"]').waitFor();
   const refresh=p.waitForResponse(res=>res.url().includes('/discovery-data?'));
   await p.evaluate(()=>window.dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
   await refresh;
   await p.locator('#results[aria-busy="false"]').waitFor();
   await p.locator('#inspector[data-asset="'+id+'"]').waitFor();
  }
  assert.deepEqual(errors,[]);await p.close();
  console.log('Topic list checks passed: '+width);
 }
}finally{await browser.close();await app.close();await db.close();}
