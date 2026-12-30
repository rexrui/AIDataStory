// Browser checks for the UI contract only. Serve synthetic responses in memory.
// Run with ADS_CHROME and ADS_PLAYWRIGHT_MODULE as in light-workspace-check.mjs.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {pathToFileURL} from 'node:url';

export function fixture() {
  const pages=Object.entries({
    home:'宣传首页',discover:'发现',asset:'资产详情',author:'作者主页',workspace:'我的资产',
    document:'阅读子文档',favorites:'收藏',create:'新建资产',edit:'编辑资产',import:'导入资料'
  });
  const day=86400000, hour=3600000, today=Date.parse('2026-05-24T00:00:00+08:00');
  const iso=n=>new Date(n).toISOString();
  const end=today+18*hour+43*60000;
  // The guest and user keys are unrelated, even for matching display names.
  const profiles=Array.from({length:84},(_,i)=>{
    const guest=i%3!==0;
    return {key:'sample-'+i,kind:guest?'guest':'user',name:guest?'游客 G'+(1001+i):'示例用户 '+(1+i%7),code:guest?null:'example_'+(101+i)};
  });
  const events=[];
  for(let d=0;d<30;d++){
    const n=35+(d*17)%48;
    for(let i=0;i<n;i++){
      const person=profiles[i];
      const views=i===0?26:1+(i*11+d*7)%8;
      for(let j=0;j<views;j++){
        const seed=i*73+d*199+j*31;
        const [page,label]=pages[(seed%7===0?seed%10:seed%3)];
        const stamp=today-d*day+((seed*79+97*i)%(d?1350:1090))*60000;
        events.push({stamp,page,label,person});
      }
    }
  }
  events.sort((a,b)=>a.stamp-b.stamp);
  const identity=e=>e.person.key;
  const visitors=events=>new Set(events.map(identity)).size;
  function daily(before){
    const date=age=>iso(today-age*day+8*hour).slice(0,10);
    const from=before===null?1:31;
    assert(before===null||before===date(30));
    const items=Array.from({length:30},(_,i)=>{
      const age=from+i;
      const base={date:date(age)};
      if(age===3)return {...base,status:'missing',visitors:null,guests:null,users:null,views:null,pages:[]};
      if(age===4)return {...base,status:'complete',visitors:0,guests:0,users:0,views:0,pages:[]};
      const users=4+age, guests=23, total=guests+users;
      const pagesForDate=pages.slice(0,6).map(([page,label],n)=>({
        page,label,views:(7-n)*total,visitors:total-n
      }));
      return {...base,status:age===2?'partial':'complete',visitors:total,guests,users,
        views:pagesForDate.reduce((sum,p)=>sum+p.views,0),pages:pagesForDate};
    });
    return {items,next:before===null?date(30):null};
  }
  return (action,body)=>{
    if(action==='check')return {ok:true};
    if(action==='daily')return daily(body.before);
    const days=body.days??Number(body.snapshot.split('-')[1]);
    const start=today-(days-1)*day;
    const items=events.filter(e=>e.stamp>=start&&e.stamp<end);
    if(action==='summary'){
      const unit=days===1?hour:day;
      const trend=Array.from({length:days===1?24:days},(_,i)=>({
        time:iso(start+i*unit),views:items.filter(e=>Math.floor((e.stamp-start)/unit)===i).length
      }));
      const ranking=pages.map(([page,label])=>{
        const rows=items.filter(e=>e.page===page);
        return {page,label,views:rows.length,visitors:visitors(rows)};
      }).filter(r=>r.views).sort((a,b)=>b.views-a.views);
      return {
        days,start:iso(start),end:iso(end),snapshot:'range-'+days,trend,pages:ranking,views:items.length,
        visitors:visitors(items),guests:visitors(items.filter(e=>e.person.kind==='guest')),
        users:visitors(items.filter(e=>e.person.kind==='user')),
        collection:{active:true,start:iso(today-29*day),reason:null}
      };
    }
    const {offset}=body;
    const page=rows=>({total:rows.length,offset,limit:20,items:rows.slice(offset,offset+20)});
    if(action==='visitors'){
      const byPerson=new Map();
      for(const e of items) {
        if(body.page&&e.page!==body.page || body.kind!=='all'&&body.kind!==e.person.kind)continue;
        const row=byPerson.get(identity(e))??{...e.person,views:0,first:iso(e.stamp)};
        row.views++;
        row.last=iso(e.stamp);
        byPerson.set(identity(e),row);
      }
      return page([...byPerson.values()].sort((a,b)=>b.last.localeCompare(a.last)));
    }
    if(action==='trail')return page(items.filter(e=>identity(e)===body.key).map(e=>({
      page:e.page,label:e.label,time:iso(e.stamp)
    })));
    throw Error('Unexpected analytics request');
  };
}

const web=name=>readFile(new URL('../../web/'+name,import.meta.url),'utf8');
export async function styles(){
  const names=['product-tokens','product-app','product-workbench','product-account','product-controls',
    'product-shell','duplicate-review','atlas','app-theme','assistant-entry','admin-analytics'];
  return (await Promise.all(names.map(name=>web(name+'.css')))).join('\n');
}

export function shell(){
  const links=['主题管理','标签管理','举报审核','用户管理','访问监控','团队与成员']
    .map(label=>'<a '+(label==='访问监控'?'aria-current="page"':'')+'>'+label+'</a>').join('');
  return '<header class="header"><a class="brand"><i class="glass-mark"></i>AIDataStory</a>'+
    '<nav aria-label="产品导航"><a>发现</a><a>我的资产</a><a>＋ 创建</a><span class="admin-wide">'+links+'</span>'+
    '<button class="admin-compact" popovertarget="admin-links">管理 ▾</button><div id="admin-links" popover>'+links+'</div></nav>'+
    '<div class="identity real-identity"><a>个人设置</a><form action="/logout"><button>退出</button></form></div></header>'+
    '<main id="main" tabindex="-1"><div id="admin-analytics" data-csrf="sample">正在加载访问统计…</div></main>';
}

async function check(){
  const {chromium}=await import(process.env.ADS_PLAYWRIGHT_MODULE?pathToFileURL(process.env.ADS_PLAYWRIGHT_MODULE).href:'playwright');
  const css=await styles(),app=await web('admin-analytics.mjs'),data=fixture();
  const browser=await chromium.launch({executablePath:process.env.ADS_CHROME});
  const requests=[],errors=[];
  const root='http://127.0.0.1/admin/analytics';
  try {
    const context=await browser.newContext({viewport:{width:1448,height:826},colorScheme:'dark',reducedMotion:'reduce',serviceWorkers:'block'});
    const page=await context.newPage();
    page.setDefaultTimeout(4500);
    page.on('pageerror',error=>errors.push(error.message));
    let fail,delay,empty=false,missing=false;
    await context.route('**/*',async route=>{
      const r=route.request();
      if(!r.url().startsWith(root)){errors.push('Unexpected request');await route.abort();return;}
      if(r.url()===root)return route.fulfill({contentType:'text/html; charset=utf-8',
        body:'<!doctype html><html data-theme="light" lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">'+
          '<link rel="stylesheet" href="/admin/analytics/admin-analytics.css"><script type="module" src="/admin/analytics/admin-analytics.mjs"></script><body>'+shell(),
        headers:{'content-security-policy':"default-src 'none'; script-src 'self'; style-src 'self'; img-src data:; connect-src 'self'"}});
      const action=r.url().slice(root.length+1);
      if(action==='admin-analytics.css')return route.fulfill({contentType:'text/css',body:css});
      if(action==='admin-analytics.mjs')return route.fulfill({contentType:'text/javascript',body:app});
      assert.equal(r.method(),'POST');
      assert(!r.url().includes('?'));
      const params=r.postDataJSON();
      assert.equal(params.csrf,'sample');
      requests.push(action);
      if(action==='daily')assert.deepEqual(Object.keys(params).sort(),['before','csrf']);
      if(fail?.action===action){
        const {status,code}=fail;
        fail=null;
        if(code)return route.fulfill({status,json:{ok:false,code}});
        return route.fulfill({status,contentType:'text/html',body:'not for display'});
      }
      if(delay?.action===action){
        const gate=delay;
        delay=null;
        gate.started.resolve();
        await gate.resume.promise;
      }
      const result=data(action,params);
      if(missing&&action==='daily'){
        result.items=result.items.map(({date})=>({date,status:'missing',visitors:null,users:null,guests:null,views:null,pages:[]}));
        result.next=null;
      }
      if(empty&&action==='summary')Object.assign(result,{views:0,users:0,guests:0,visitors:0,pages:[],trend:[]});
      await route.fulfill({json:result});
    });
    const at=selector=>page.locator(selector);
    const clicks=async selector=>at(selector).first().click();
    const visible=selector=>at(selector).first().waitFor({state:'visible'});
    const focus=selector=>at(selector).evaluate(el=>document.activeElement===el);
    const shot=async tag=>{
      if(!process.env.ADS_DOCUMENT_EVIDENCE)return;
      await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
      await page.screenshot({path:process.env.ADS_DOCUMENT_EVIDENCE+'/analytics-'+tag+'.png'});
    };
    await page.goto(root);
    await visible('.an-metric');
    assert.equal(await at('.an-metric').count(),4);
    assert.equal(await at('.an-bucket').count(),24);
    await shot('1448');
    await page.emulateMedia({colorScheme:'light'});
    assert.equal(await page.locator('html').getAttribute('data-theme'),'light');
    const values=await at('.an-number').allTextContents();
    const summary=data('summary',{days:1});
    assert.deepEqual(values.map(parseFloat),[summary.visitors,summary.guests,summary.users,summary.views]);
    await at('.an-bucket').first().focus();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('Enter');
    assert.equal(await at('.an-bucket[aria-pressed=true]').count(),1);
    await page.keyboard.press('Escape');
    assert.equal(await at('.an-bucket[aria-pressed=true]').count(),0);
    await clicks('.an-trend .an-link');
    assert.equal(await at('.an-data tbody tr').count(),24);
    await clicks('.an-trend .an-link');
    for(const [index,kind] of ['全部','游客','登录用户','全部'].entries()){
      const card=at('.an-metric').nth(index);
      await card.focus();
      await page.keyboard.press('Enter');
      await visible('.an-people');
      assert.equal(await at('.an-filters [aria-pressed=true]').textContent(),kind);
      assert(await focus('.an-list h2'));
      await clicks('.an-list .an-heading button');
      assert(await card.evaluate(el=>el===document.activeElement));
    }
    await clicks('.an-metric');
    await clicks('.an-pager button:last-child');
    await visible('.an-people');
    assert.equal(await at('.an-people tbody tr').count(),summary.visitors-20);
    await page.keyboard.press('Escape');
    await clicks('.an-rank .an-link');
    assert(await at('button.an-rank-row:visible').count()>5);
    await clicks('button.an-rank-row');
    await visible('.an-people');
    await at('.an-filters .an-switch button').last().click();
    await visible('.an-people');
    await shot('list');
    const person=at('.an-people tbody tr').filter({hasText:'@example_101'}).locator('button');
    await person.click();
    await visible('.an-timeline');
    assert(await focus('.an-drawer-head button'));
    assert(await at('.an-timeline .is-match').count()>0);
    await shot('trail');
    await clicks('.an-drawer .an-pager button:last-child');
    await visible('.an-timeline');
    assert.equal(await at('.an-timeline li').count(),6);
    await page.keyboard.press('Escape');
    await at('.an-drawer').waitFor({state:'detached'});
    assert(await person.evaluate(el=>el===document.activeElement));
    await clicks('.an-list .an-heading button');
    assert(await at('button.an-rank-row').first().evaluate(el=>el===document.activeElement));
    assert(await at('button.an-rank-row:visible').count()>5);
    const gate=delay={action:'summary',started:Promise.withResolvers(),resume:Promise.withResolvers()};
    await at('.an-toolbar .an-switch button').nth(1).click();
    await gate.started.promise;
    await at('.an-toolbar .an-switch button').last().click();
    await visible('.an-metric');
    gate.resume.resolve();
    await visible('.an-bucket:nth-child(30)');
    const before=requests.length;
    await clicks('.an-cast');
    await visible('.an-metric');
    assert(!await at('.header').isVisible());
    assert.equal(await at('button.an-metric,button.an-rank-row,.an-list,.an-drawer').count(),0);
    await at('.an-metric').first().click();
    await clicks('.an-refresh');
    await visible('.an-metric');
    assert(requests.slice(before).every(x=>x==='check'||x==='summary'));
    await shot('project');
    await clicks('.an-cast');
    await visible('button.an-metric');
    const history='.an-modes button:last-child',recent='.an-modes button:first-child';
    const currentDay=()=>at('.an-date').innerText();
    const numbers=()=>at('.an-number').allTextContents();
    const readOnly=async()=>{
      assert.equal(await at('button.an-metric,button.an-rank-row,.an-people,.an-drawer').count(),0);
    };
    const pending=delay={action:'visitors',started:Promise.withResolvers(),resume:Promise.withResolvers()};
    await clicks('.an-metric');
    await pending.started.promise;
    const firstDaily=requests.length;
    await clicks(history);
    await visible('.an-days');
    pending.resume.resolve();
    assert(await focus(history));
    await readOnly();
    assert.equal(await currentDay(),'2026-05-23');
    assert.equal(await at('.an-choose').count(),30);
    assert.deepEqual((await numbers()).map(parseFloat),[28,23,5,756]);
    assert(await at('.an-newer').isDisabled());
    await shot('daily');
    await clicks('.an-older');
    assert.equal(await currentDay(),'2026-05-22');
    assert.match(await at('.an-day-fact').innerText(),/部分/);
    assert.deepEqual((await numbers()).map(parseFloat),[29,23,6,783]);
    await at('.an-choose').nth(2).focus();
    await page.keyboard.press('Enter');
    assert.deepEqual(await numbers(),['—','—','—','—']);
    assert.equal(await at('.an-track').count(),0);
    await shot('missing');
    await clicks('.an-older');
    assert.deepEqual((await numbers()).map(parseFloat),[0,0,0,0]);
    assert.match(await at('.an-rank').innerText(),/没有访问记录/);
    await shot('zero');
    await at('.an-choose').last().click();
    assert.equal(await currentDay(),'2026-04-24');
    await clicks('.an-older');
    await visible('.an-days');
    assert.equal(await currentDay(),'2026-04-23');
    await readOnly();
    assert(await at('.an-earlier').isDisabled());
    await clicks('.an-newer');
    await visible('.an-days');
    assert.equal(await currentDay(),'2026-04-24');
    await clicks('.an-earlier');
    await visible('.an-days');
    await at('.an-choose').last().click();
    assert(await at('.an-older').isDisabled());
    await clicks('.an-later');
    await visible('.an-days');
    assert.equal(await currentDay(),'2026-05-23');
    assert(requests.slice(firstDaily).every(x=>x==='check'||x==='daily'));
    const late=delay={action:'daily',started:Promise.withResolvers(),resume:Promise.withResolvers()};
    await clicks('.an-refresh');
    await late.started.promise;
    await clicks(recent);
    await visible('button.an-metric');
    late.resume.resolve();
    assert.equal(await at('.an-bucket').count(),30);
    fail={action:'daily',status:503};
    await clicks(history);
    await visible('.an-status button');
    assert.equal(await at('.an-metric,.an-days').count(),0);
    await clicks('.an-status button');
    await visible('.an-days');
    await clicks('.an-older');
    // A foreground check failing after load also has to clear anonymous totals.
    fail={action:'check',status:503};
    await page.evaluate(()=>dispatchEvent(new FocusEvent('focus')));
    await visible('.an-status button');
    assert.equal(await at('.an-days,.an-metric').count(),0);
    const resumeStart=requests.length;
    await clicks('.an-status button');
    await visible('.an-days');
    assert.deepEqual(requests.slice(resumeStart),['check','daily']);
    assert.equal(await currentDay(),'2026-05-22');
    const casting=requests.length;
    await clicks('.an-cast');
    await visible('.an-days');
    assert.equal(await currentDay(),'2026-05-22');
    await clicks('.an-older');
    await clicks('.an-yesterday');
    await visible('.an-days');
    await readOnly();
    await shot('history-project');
    assert(requests.slice(casting).every(x=>x==='check'||x==='daily'));
    await clicks('.an-cast');
    await visible('.an-days');
    assert(requests.slice(casting).includes('check'));
    missing=true;
    await clicks('.an-refresh');
    await visible('.an-days');
    assert.equal(await at('.an-kind.an-missing').count(),30);
    assert.match(await at('.an-overview>.an-note').innerText(),/均未覆盖/);
    assert(await at('.an-earlier').isDisabled());
    await shot('all-missing');
    missing=false;
    await clicks('.an-refresh');
    await visible('.an-days');
    for(const width of [1280,1024,390,320]){
      await page.setViewportSize({width,height:width<400?780:826});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'daily overflow '+width);
      const overflow=await at('.an-toolbar button,.an-date,.an-day-scroll').evaluateAll(nodes=>
        nodes.filter(node=>node.scrollWidth>node.clientWidth+1).map(node=>node.className));
      assert.deepEqual(overflow,[],'daily control clipped at '+width+': '+overflow.join(', '));
      await shot('daily-'+width);
    }
    await clicks('.an-older');
    await clicks(recent);
    await visible('.an-bucket');
    await clicks(history);
    await visible('.an-days');
    assert.equal(await currentDay(),'2026-05-22');
    await clicks(recent);
    await visible('.an-bucket');
    await page.setViewportSize({width:1448,height:826});
    fail={action:'visitors',status:503};
    await clicks('.an-metric');
    await clicks('.an-status button');
    await visible('.an-people');
    fail={action:'trail',status:409};
    await clicks('.an-people button');
    await visible('.an-status button');
    assert.equal(await at('.an-people,.an-drawer').count(),0);
    await clicks('.an-status button');
    await visible('.an-metric');
    empty=true;
    await clicks('.an-refresh');
    await visible('.an-overview .an-status');
    assert.equal(await at('.an-bucket').count(),0);
    empty=false;
    await at('.an-toolbar .an-switch button').first().click();
    await visible('.an-bucket');
    for(const width of [1920,1281,1280,1024,390,320]){
      await page.setViewportSize({width,height:width<400?780:900});
      assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),'overflow at '+width);
      await shot(width);
    }
    await clicks('.an-metric');
    await clicks('.an-people button');
    await visible('.an-timeline');
    assert(await at('dialog').evaluate(d=>d.scrollWidth<=innerWidth+1));
    // A sibling session change must discard identities before revalidation.
    const session=delay={action:'check',started:Promise.withResolvers(),resume:Promise.withResolvers()};
    await page.evaluate(()=>{
      const sibling=new BroadcastChannel('assistant:session');
      sibling.postMessage(null);
      sibling.close();
    });
    await session.started.promise;
    assert.equal(await at('.an-metric,.an-drawer,.an-people').count(),0);
    session.resume.resolve();
    await visible('.an-metric');
    await clicks('.an-metric');
    await visible('.an-people');
    // Simulate the native navigation locally. There is no real logout endpoint.
    const signal=await page.evaluate(()=>new Promise(resolve=>{
      const sibling=new BroadcastChannel('assistant:session');
      sibling.onmessage=e=>{sibling.close();resolve(e.data);};
      const form=document.querySelector('form[action="/logout"]');
      form.dispatchEvent(new Event('submit',{bubbles:true}));
      if(document.querySelector('.an-people'))throw Error('logout left identities visible');
      dispatchEvent(new PageTransitionEvent('pagehide',{persisted:true}));
      setTimeout(()=>resolve('missing'),1500);
    }));
    assert.equal(signal,null);
    assert.equal(await at('.an-metric,.an-drawer,.an-people').count(),0);
    fail={action:'check',status:403,code:'DENIED'};
    await page.evaluate(()=>dispatchEvent(new PageTransitionEvent('pageshow',{persisted:true})));
    await visible('.an-denied');
    assert.equal(await at('.header,.an-drawer,.an-people,#admin-analytics').count(),0);
    // A proxy response or an interrupted check is not evidence of a role change.
    for(const status of [503,403,200]){
      fail={action:'check',status};
      const atStart=requests.length;
      await page.goto(root);
      await visible('#admin-analytics .an-status button');
      assert.match(await at('.an-status').innerText(),/重新核验/);
      assert.deepEqual(requests.slice(atStart),['check']);
      if(status===403)await shot('unverified');
      await clicks('.an-status button');
      await visible('.an-metric');
    }
    for(const [action,status,code,message,href] of [
      ['check',401,'SESSION','登录已过期','/login'],
      ['check',403,'ORIGIN','页面校验失败','/admin/analytics'],
      ['summary',403,'CSRF','页面校验失败','/admin/analytics'],
      ['summary',403,'DENIED','当前账号无权','/discover']
    ]){
      fail={action,status,code};
      await page.goto(root);
      await visible('.an-denied');
      assert((await at('.an-denied').innerText()).includes(message));
      assert.equal(await at('.an-denied a').getAttribute('href'),href);
      await shot('error-'+code);
      assert.equal(await at('.header,#admin-analytics,.an-metric,.an-people').count(),0);
    }
    await page.goto(root);
    await visible('.an-metric');
    await clicks(history);
    await visible('.an-days');
    fail={action:'daily',status:403,code:'DENIED'};
    await clicks('.an-refresh');
    await visible('.an-denied');
    assert.equal(await at('.an-days,.an-metric').count(),0);
    assert(!await at('body').innerText().then(t=>t.includes('not for display')));
    assert.deepEqual(errors,[]);
    console.log('Analytics UI passed: synthetic same-origin requests, dates, daily coverage, filters, focus, snapshot, projection, access recovery, lifecycle and widths');
  }finally{await browser.close();}
}
if(process.argv[1] && import.meta.url===pathToFileURL(process.argv[1]).href)await check();
