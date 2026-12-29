// Same local browser prerequisites as guest-login-check.mjs.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {createApp} from '../dist/app.js';
import {openDb} from '../dist/db.js';
import {assetStore} from '../dist/assets/store.js';
import {contentFrom} from '../dist/assets/model.js';
const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
const origin='http://127.0.0.1:49417',base='/discover?view=list&q=PPT&type=Skill';
const db=await openDb({dataDir:'memory://'}),app=createApp(db,{origin});
const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
try{
 const owner=randomUUID(),store=assetStore(db);
 await db.query("INSERT INTO users(id,email,password_hash,nickname) VALUES($1,$2,'fixture','合成作者')",[owner,owner+'@example.test']);
 for(let i=1;i<=32;i++)await store.create(owner,'skill',contentFrom('skill',{title:'PPT 文稿 '+i,summary:'合成摘要',body:'先分组再导出 '+i,topic:'office'}),'draft',true);
 await app.listen({host:'127.0.0.1',port:49417});
 for(const assistant of [false,true])for(const back of [false,true]){
  const p=await browser.newPage({viewport:{width:1360,height:850}});
  p.setDefaultTimeout(7000);
  await p.route('**/*',r=>r.request().url().startsWith(origin+'/')?r.continue():r.abort());
  const list=p.locator('#asset-list a[href^="/assets/"]'),links=p.locator('.chat-log .chat-result a');
  const rows=()=>links.evaluateAll(as=>as.map(a=>[a.textContent,a.pathname,a.closest('section').querySelector('.result-meta span').textContent]));
  const ask=async text=>{
   const count=await p.locator('.chat-reply').count();
   await p.locator('.chat-compose textarea').fill(text);
   await p.locator('.chat-compose [type=submit]').click();
   await p.locator('.chat-reply').nth(count).waitFor();
  };
  await p.goto(origin+base);
  await list.nth(23).waitFor();
  assert.equal(await list.count(),24);
  await list.nth(23).scrollIntoViewIfNeeded();
  await p.waitForTimeout(500);
  if(await list.count()===24)await p.getByText('加载更多',{exact:true}).first().click();
  await list.nth(29).scrollIntoViewIfNeeded();
  const titles=await list.allTextContents();
  assert.equal(titles.length,32);
  let shown;
  if(assistant){
   await p.locator('[data-assistant-toggle]').click();
   await ask('帮我找一下制作PPT的资产');
   shown=await rows();assert.equal(shown.length,5);
   await ask('我的资产');
   await links.nth(1).click();
  }else await list.nth(29).click();
  const ret=p.locator('.detail-back');
  assert.equal(await ret.getAttribute('href'),base);
  if(back)await p.goBack();else await ret.click();
  await list.nth(31).waitFor();
  assert.equal(p.url(),origin+base);
  assert.deepEqual(await list.allTextContents(),titles);
  assert.equal(await p.inputValue('#search-input'),'PPT');
  assert.equal(await p.inputValue('#asset-type'),'Skill');
  console.log({assistant,back,count:await list.count(),url:p.url()});
  if(assistant){
   if(!back)await p.locator('[data-assistant-toggle]').click();
   async function expand(){
    await links.nth(1).waitFor();
    if(!await links.nth(4).isVisible())await p.locator('.chat-results+.group-fold').click();
    await links.nth(4).waitFor();
   }
   await expand();
   assert.deepEqual(await rows(),shown);
   await p.reload();await expand();
   assert.deepEqual(await rows(),shown);
   await ask('第二个怎么用');
   assert.deepEqual((await rows()).at(-1),shown[1]);
   assert.equal(await p.locator('.chat-reply').last().innerText(),'第2条的公开说明节选：\n先分组再导出 '+shown[1][0].split(' ').pop());
   if(back){
    await db.query('UPDATE assets SET hidden_at=now() WHERE id=$1',[shown[1][1].split('/').pop()]);
    await p.reload();await p.locator('.chat-reply').last().waitFor();
    assert.deepEqual(await rows(),shown.filter((_,i)=>i!==1));
    const log=p.locator('.chat-log');
    assert.match(await log.locator('.chat-result').nth(1).textContent(),/^2 · 来源已变更或不可用/);
    assert.ok(!(await log.textContent()).includes(shown[1][0]));
    assert.ok(!(await log.textContent()).includes('先分组再导出'));
    assert.equal(await log.locator('.chat-result').nth(1).locator('a,button').count(),0);
    await ask('第二个怎么用');
    assert.match(await log.locator('.chat-reply').last().innerText(),/重新查询|不可用/);
    assert.deepEqual(await rows(),shown.filter((_,i)=>i!==1));
    assert.ok(!(await log.textContent()).includes('先分组再导出'));
   }
   await p.locator('.chat-new').click();
   await ask('第二个怎么用');
   assert.match(await p.locator('.chat-reply').last().innerText(),/重新查询/);
   assert.equal(await links.count(),0);
   console.log('Verified original order, reload, usage and reset');
  }
  await p.close();
 }
}finally{await browser.close();await app.close();await db.close();}
