// Keep the snapshot and the opaque visitor handles in this document only.
const number = new Intl.NumberFormat('zh-CN');
const count = n => number.format(n);
const dates = new Intl.DateTimeFormat('sv-SE', {
  timeZone:'Asia/Shanghai', year:'numeric', month:'2-digit', day:'2-digit',
  hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23'
});
export const shanghai = time => dates.format(new Date(time)).replaceAll('-', '/');
const kinds = { all:'全部', guest:'游客', user:'登录用户' };
const periods = { 1:'今日', 7:'近7日', 30:'近30日' };
const metrics = [
  ['visitors','访问人数','all'], ['guests','游客','guest'], ['users','登录用户','user'], ['views','浏览次数','all']
];

export function buckets(summary) {
  const hourly = summary.days === 1;
  const interval = (hourly ? 1 : 24) * 3600000;
  const end = Date.parse(summary.end);
  const since = Date.parse(summary.collection.start);
  return summary.trend.map(({time,views}) => {
    const stamp = Date.parse(time), next = stamp + interval;
    const date = shanghai(time);
    const range = hourly ? date.slice(0,16)+'–'+(date.slice(11,13)==='23'?'24:00':shanghai(next).slice(11,16)) : date.slice(0,10);
    const missing = stamp >= end ? '尚未开始' : !views && (!Number.isFinite(since) || next <= since) ? '未覆盖' : '';
    const current = !missing && next > end;
    const value = missing || count(views)+' 次'+(current ? ' · 未结束' : '');
    return { tick:hourly ? date.slice(11,13) : date.slice(5,10), range, views, current, missing, value };
  });
}
export function axisStep(max) {
  const base = Math.pow(10, Math.floor(Math.log10(Math.max(1,max/4))));
  return [1,2,2.5,5,10].map(n=>n*base).find(n=>Number.isInteger(n) && n*4>=max);
}
export function pageBounds({offset,limit,total,items}) {
  return { start:items.length ? offset+1 : 0, end:offset+items.length, previous:Math.max(0,offset-limit),
    next:offset+limit, remaining:Math.max(0,total-offset-items.length) };
}
// Error pages, old server versions and interrupted checks cannot attest a role.
export function accessResult(status,payload) {
  if(payload?.ok!==false)return 'unknown';
  if(status===401 && payload.code==='SESSION')return 'session';
  if(status===403 && payload.code==='DENIED')return 'denied';
  if(status===403 && ['ORIGIN','CSRF'].includes(payload.code))return 'verification';
  return 'unknown';
}

// Keep one record per Shanghai date. Missing coverage must never become a zero
// and an aggregate must never acquire a visitor key or a detail snapshot.
const coverage={complete:'完整',partial:'部分',missing:'缺失'};
export function dailyPage({items,next}) {
  const validCount=n=>Number.isSafeInteger(n) && n>=0;
  const invalid=()=>{throw Error('Invalid day summary');};
  if(!Array.isArray(items)||!items.length||items.length>30||
     !(next===null||typeof next==='string'&&next))invalid();
  let last;
  const days=items.map(({date,status,visitors,guests,users,views,pages})=>{
    const stamp=Date.parse(date+'T00:00:00Z');
    if(!Number.isFinite(stamp)||new Date(stamp).toISOString().slice(0,10)!==date||
       last!==undefined && last-stamp!==86400000||!Object.hasOwn(coverage,status)||!Array.isArray(pages))invalid();
    last=stamp;
    const values=[visitors,guests,users,views];
    if(status==='missing'){
      if(pages.length||values.some(n=>n!==null))invalid();
    }else if(!values.every(validCount)||visitors!==guests+users||visitors>views)invalid();
    return {date,status,visitors,guests,users,views,pages:pages.map(({page,label,views,visitors})=>{
      if(typeof page!=='string'||typeof label!=='string'||!validCount(views)||!validCount(visitors))invalid();
      return {page,label,views,visitors};
    })};
  });
  return {items:days,next};
}

function el(tag,cls,...children) {
  const node=document.createElement(tag);
  if(cls)node.className=cls;
  node.append(...children);
  return node;
}
function button(cls,action,...children) {
  const b=el('button',cls,...children);
  b.type='button';
  b.addEventListener('click',action);
  return b;
}
function icon(name) {
  const paths={
    refresh:'M20 11a8 8 0 1 0-2 6 M20 4v7h-7',
    display:'M3 4h18v13H3z M12 17v4 M8 21h8',
    close:'M6 6l12 12 M18 6 6 18', right:'M9 5l7 7-7 7', left:'M15 5l-7 7 7 7',
    table:'M3 4h18v16H3z M3 10h18 M3 15h18 M12 4v16',
    bars:'M4 20V10 M12 20V4 M20 20v-7'
  };
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  const path=document.createElementNS(svg.namespaceURI,'path');
  svg.setAttribute('viewBox','0 0 24 24');
  svg.setAttribute('aria-hidden','true');
  path.setAttribute('d',paths[name]);
  svg.append(path);
  return svg;
}
const note = text => el('p','an-note',text);
function status(text,action,label='重试') {
  const s=el('div','an-status',text);
  s.setAttribute('role','status');
  if(action)s.append(button('an-button',action,label));
  return s;
}
function switcher(choices,selected,action,name) {
  const box=el('div','an-switch');
  box.setAttribute('role','group');
  box.setAttribute('aria-label',name);
  for(const [value,label] of Object.entries(choices)) {
    const b=button('',()=>action(value),label);
    b.setAttribute('aria-pressed',String(value===String(selected)));
    box.append(b);
  }
  return box;
}
function table(labels,caption) {
  const t=el('table','',el('caption','sr-only',caption));
  const row=t.createTHead().insertRow();
  for(const name of labels) {
    const th=el('th','',name);
    th.scope='col';
    row.append(th);
  }
  t.createTBody();
  return t;
}
function trendPanel(data) {
  const values=buckets(data);
  const step=axisStep(Math.max(...values.map(v=>v.views)));
  const readout=el('output','an-readout');
  const panel=el('section','an-panel an-trend',
    el('div','an-heading',el('h2','','浏览趋势'),el('span','an-note',data.days===1?'次 / 小时':'次 / 日'),readout));
  const chart=el('div','an-chart');
  for(let i=0;i<=4;i++) {
    const line=el('div','an-line',el('span','',count(step*i)));
    line.style.bottom=i*25+'%';
    chart.append(line);
  }
  const bars=el('div','an-bars');
  const alternative=table(['上海时间','浏览次数'],'浏览趋势数据');
  const scroll=el('div','an-data',alternative);
  scroll.hidden=true;
  const controls=[];
  let pinned=null;
  function show(bucket) {
    readout.textContent=bucket ? bucket.range+' · '+bucket.value : '';
  }
  function pin(value) {
    pinned=pinned===value ? null : value;
    controls.forEach((b,i)=>b.setAttribute('aria-pressed',String(values[i]===pinned)));
    show(pinned);
  }
  values.forEach((v,i)=>{
    const bar=el('span','an-bar');
    bar.style.height=(v.missing ? 0 : 25*v.views/step)+'%';
    const b=button('an-bucket',()=>pin(v),bar);
    b.classList.toggle('is-current',v.current);
    b.setAttribute('aria-label',v.range+'，'+v.value);
    b.setAttribute('aria-pressed','false');
    b.tabIndex=i===0 ? 0 : -1;
    b.onfocus=b.onmouseenter=()=>show(v);
    b.onblur=b.onmouseleave=()=>show(pinned);
    b.onkeydown=e=>{
      if(e.key==='Escape'){pin(null);return;}
      const next={ArrowLeft:i-1,ArrowRight:i+1,Home:0,End:values.length-1}[e.key];
      if(next===undefined)return;
      e.preventDefault();
      b.tabIndex=-1;
      const target=controls[Math.max(0,Math.min(values.length-1,next))];
      target.tabIndex=0;
      target.focus();
    };
    if(i%(data.days===1?4:data.days===7?1:5)===0 || i===values.length-1){
      const tick=el('span','an-tick',v.tick);
      if(i%2 && i!==values.length-1 || data.days===1 && i%8 && i!==23)tick.classList.add('an-extra');
      b.append(tick);
    }
    controls.push(b);
    bars.append(b);
    const row=alternative.tBodies[0].insertRow();
    row.insertCell().textContent=v.range;
    row.insertCell().textContent=v.value;
  });
  chart.append(bars);
  const toggle=button('an-link',()=>{
    chart.hidden=!chart.hidden;
    scroll.hidden=!chart.hidden;
    toggle.replaceChildren(icon(chart.hidden?'bars':'table'),chart.hidden?'查看柱状图':'查看数据表');
    toggle.setAttribute('aria-expanded',String(chart.hidden));
  },icon('table'),'查看数据表');
  toggle.setAttribute('aria-expanded','false');
  const foot=el('div','an-panel-foot',toggle);
  if(values.some(v=>v.current))foot.append(el('span','an-stripe','当前时段未结束'));
  panel.append(chart,scroll,foot);
  return panel;
}
function rankings(pages,project,open) {
  const panel=el('section','an-panel an-rank',el('h2','','热门页面'));
  const list=el('div','an-page-rows',el('div','an-rank-row an-muted',''));
  list.firstChild.append(el('span','','页面类别'),el('span','','浏览次数'),el('span','','访问人数'));
  const max=Math.max(...pages.map(p=>p.views),1);
  const rows=pages.map((p,index)=>{
    const track=el('span','an-track');
    track.style.width=(100*p.views/max)+'%';
    const row=project ? el('div') : button('',()=>open('all',p,row));
    row.className='an-rank-row';
    row.append(el('span','an-page-name',p.label,track),el('span','',count(p.views)),el('strong','',count(p.visitors)));
    if(!project){
      row.setAttribute('aria-label',p.label+'，'+count(p.views)+' 次浏览，查看 '+count(p.visitors)+' 位访客');
      row.lastChild.append(icon('right'));
    }
    row.hidden=index>=5;
    return row;
  });
  list.append(...rows);
  panel.append(list);
  if(pages.length>5) {
    const toggle=button('an-link',()=>{
      const expand=rows[5].hidden;
      for(const r of rows.slice(5))r.hidden=!expand;
      toggle.textContent=expand ? '收起页面' : '查看全部页面';
      toggle.setAttribute('aria-expanded',String(expand));
    },'查看全部页面');
    toggle.setAttribute('aria-expanded','false');
    panel.append(el('div','an-panel-foot',toggle));
  }
  return panel;
}
function metricStrip(data,project,open) {
  const strip=el('div','an-metrics');
  for(const [field,label,kind] of metrics) {
    const row=project?el('div'):button('',()=>open(kind,null,row,field==='views'));
    row.className='an-metric';
    const value=count(data[field]),unit=field==='views'?'次':'人';
    const title=el('span','an-label',label);
    if(!project) {
      const action=field==='views'?'查看每人浏览次数':'查看访客';
      row.setAttribute('aria-label',label+' '+value+' '+unit+'，'+action);
      row.title=action;
      title.append(icon('right'));
    }
    const numeric=data[field]===null ? el('span','an-number','—') : el('span','an-number',value,el('small','',unit));
    row.append(title,numeric);
    strip.append(row);
  }
  return strip;
}
function overview(data,project,open) {
  const view=el('div','an-overview');
  const {active,start,reason}=data.collection;
  const since=start?'自 '+shanghai(start).slice(0,16)+' 起统计':'尚无已覆盖的历史时段';
  const reasonText={expired:'采集期限已到',retention:'留存条件未满足',limit:'已达到采集上限',off:'未开启采集'};
  const banner=el('div',active?'an-coverage':'an-coverage an-paused',
    el('strong','',active?'正在统计':reasonText[reason]||'已暂停采集'),since);
  if(!active)banner.append(el('span','','暂停期间的访问不会计入'));
  const strip=metricStrip(data,project,open);
  view.append(strip,note('明细仅保留 30 天。游客按浏览器、登录用户按账号分别去重，同一人可能计入两类。'));
  if(!data.views)view.append(status(start?'所选时段没有访问记录。':'尚未开始统计，暂无访问记录'));
  else view.append(el('div','an-panels',trendPanel(data),rankings(data.pages,project,open)));
  if(active)view.append(banner);else view.prepend(banner);
  return view;
}

// 'before' is the server's cursor. Only the cursor path and a date are kept
// when switching modes; the screen never uses a client clock to infer yesterday.
function dailyOverview({items,next},position,controls,load){
  const {cursors}=position;
  const first=cursors.length===1;
  const last=items.length-1;
  const view=el('div','an-overview an-daily');
  const strip=el('div');
  const selected=el('span','an-day-fact');
  selected.setAttribute('role','status');
  const date=el('time','an-date');
  const tableBox=el('section','an-panel an-days');
  const panel=el('div','an-pages');
  const list=table(['日期','覆盖状态','访问人数','浏览次数'],'上海自然日汇总，选择日期查看热门页面');
  const scroll=el('div','an-day-scroll',list);
  const rows=[];
  let index;
  function select(i){
    const day=items[i];
    index=i;
    position.date=day.date;
    rows.forEach(({row,choose},n)=>{
      row.classList.toggle('is-current',n===i);
      choose.setAttribute('aria-pressed',String(n===i));
    });
    date.dateTime=day.date;
    date.textContent=day.date;
    older.disabled=i===last && !next;
    newer.disabled=first && i===0;
    yesterday.disabled=first && i===0;
    strip.replaceChildren(metricStrip(day,true));
    selected.className='an-day-fact an-'+day.status;
    selected.textContent=day.date+' · '+({complete:'完整记录',partial:'仅有部分记录',missing:'缺失'})[day.status];
    const rank=rankings(day.pages,true);
    rank.querySelector('h2').append(el('span','an-muted',day.date));
    if(!day.pages.length){
      const empty=day.status==='missing'?'这一天未覆盖访问统计。':
        day.status==='partial'?'已覆盖时段没有访问记录。':'这一天没有访问记录。';
      rank.querySelector('.an-page-rows').replaceWith(status(empty));
    }
    panel.replaceChildren(rank);
    const row=rows[i].row;
    const bounds=scroll.getBoundingClientRect(),rect=row.getBoundingClientRect();
    const top=bounds.top+list.tHead.offsetHeight+4;
    if(rect.top<top)scroll.scrollTop+=rect.top-top;
    else if(rect.bottom>bounds.bottom-4)scroll.scrollTop+=rect.bottom-bounds.bottom+4;
  }
  const earlier=focus=>load([...cursors,next],false,focus);
  const later=(tail,focus)=>load(cursors.slice(0,-1),tail,focus);
  const older=button('an-button an-older',()=>{
    if(index===last)earlier('.an-older');
    else select(index+1);
  },icon('left'),'前一天');
  const newer=button('an-button an-newer',()=>{
    if(!index)later(true,'.an-newer');
    else select(index-1);
  },'后一天',icon('right'));
  const yesterday=button('an-button an-yesterday',()=>load([null],false,'.an-yesterday'),'回到昨日');
  controls.replaceChildren(older,date,newer,yesterday);
  for(const [i,day] of items.entries()){
    const row=list.tBodies[0].insertRow();
    const choose=button('an-link an-choose',()=>select(i),day.date);
    choose.setAttribute('aria-label','查看 '+day.date+' 的汇总');
    choose.onkeydown=e=>{
      const target={ArrowUp:i-1,ArrowDown:i+1,Home:0,End:last}[e.key];
      if(target===undefined)return;
      e.preventDefault();
      rows[Math.max(0,Math.min(target,last))].choose.focus();
    };
    row.insertCell().append(choose);
    row.insertCell().append(el('span','an-kind an-'+day.status,coverage[day.status]));
    row.insertCell().textContent=day.visitors===null?'—':count(day.visitors);
    row.insertCell().textContent=day.views===null?'—':count(day.views);
    row.onclick=e=>{
      if(!choose.contains(e.target)&&window.getSelection()?.isCollapsed)choose.click();
    };
    rows.push({row,choose});
  }
  const back=button('an-button an-later',()=>later(false,'.an-later'),'更新日期');
  const forward=button('an-button an-earlier',()=>earlier('.an-earlier'),'更早日期');
  back.disabled=first;
  forward.disabled=!next;
  const heading=el('div','an-heading',el('h2','','每日访问'),selected);
  const footer=el('div','an-panel-foot',note('上海时间 · 每日单独去重'),back,forward);
  tableBox.append(heading,scroll,footer);
  const tip=items.every(item=>item.status==='missing')?'所列日期均未覆盖访问统计。':'';
  view.append(strip,note(tip+'各日人数不能相加作为多日访客数。长期仅保留每日匿名汇总，无法查看个人轨迹。'),
    el('div','an-panels',tableBox,panel));
  return {view,ready:()=>{
    const match=items.findIndex(day=>day.date===position.date);
    select(position.tail ? last : Math.max(0,match));
    position.tail=false;
  }};
}

function pager(result,load,unit) {
  const {start,end,next,previous,remaining}=pageBounds(result);
  const prev=button('an-button',()=>load(previous),'上一页');
  const more=button('an-button',()=>load(next),'下一页');
  prev.disabled=!result.offset;
  more.disabled=!remaining;
  const message=start+'–'+end+' / 共 '+count(result.total)+unit+(unit===' 条'&&remaining?'，还有 '+remaining+' 条':'');
  return el('div','an-pager',note(message),prev,more);
}
function identity(person) {
  const name=el('span','an-person',el('strong','',person.name));
  if(person.code)name.append(el('span','an-muted','@'+person.code));
  return name;
}
function peopleTable(items,open) {
  const t=table(['访客','身份','浏览次数','首次访问','最近访问','轨迹'],'按最近访问时间倒序排列的访客');
  t.className='an-people';
  for(const item of items) {
    const row=t.tBodies[0].insertRow();
    const show=button('an-link',()=>open(item,show),'查看轨迹',icon('right'));
    show.setAttribute('aria-label','查看轨迹，'+item.name+(item.code?'，@'+item.code:''));
    const values=[identity(item),el('span','an-kind an-'+item.kind,kinds[item.kind]),count(item.views),
      shanghai(item.first).slice(5),shanghai(item.last).slice(5),show];
    values.forEach((v,i)=>{
      const cell=row.insertCell();
      cell.dataset.label=t.tHead.rows[0].cells[i].textContent;
      cell.append(v);
    });
    row.onclick=e=>{
      if(!show.contains(e.target) && window.getSelection()?.isCollapsed)show.click();
    };
  }
  return t;
}
function timeline(items,source) {
  const log=el('div','an-timeline');
  let day='',group;
  for(const event of items){
    const date=shanghai(event.time);
    if(day!==date.slice(0,10)){
      day=date.slice(0,10);
      group=el('ol');
      log.append(el('h3','',day),group);
    }
    const item=el('li','',el('time','',date.slice(11)),el('span','',event.label));
    if(event.page===source?.page) {
      item.className='is-match';
      item.append(el('strong','','命中'));
    }
    group.append(item);
  }
  return log;
}

// A read is invalid as soon as its screen, snapshot or permission changes.
// Cancellation also protects against late JSON decoding after the network resolves.
export function latestRead() {
  let current;
  function cancel(){current?.abort();current=null;}
  async function run(load,show,fail){
    cancel();
    const controller=current=new AbortController();
    try{
      const value=await load(controller.signal);
      if(current===controller)show(value);
    }catch(error){
      if(current===controller)fail(error);
    }finally{
      if(current===controller)current=null;
    }
  }
  return {run,cancel};
}

function mount(root){
  const csrf=root.dataset.csrf;
  const screen=latestRead(),guard=latestRead();
  const body=document.body;
  let days=1, project=false, closed=false, paused=false, checking=false;
  let overviewPane, snapshot, selection, drawer, restore, clock;
  let mode='recent', position={cursors:[null]};
  const modes=switcher({recent:'近期明细',daily:'每日汇总'},mode,value=>{
    if(mode===value || closed || paused)return;
    mode=value;
    for(const b of modes.children)b.setAttribute('aria-pressed',String(b===modes.children[mode==='daily'?1:0]));
    refresh();
  },'统计方式');
  modes.classList.add('an-modes');
  const title=el('h1','','访问监控');
  const cutoff=el('span','an-muted');
  const toolbar=el('div','an-toolbar');
  const content=el('div','an-content');
  const brand=el('span','an-brand',el('i','glass-mark'),'AIDataStory');
  const top=el('div','an-top',el('div','an-heading',brand,title,modes,cutoff),toolbar);
  const shell=el('div','an-dashboard',top,content);
  function clearDrawer(){
    const d=drawer;
    drawer=null;
    if(d){
      d.close();
      d.replaceChildren();
      d.remove();
    }
  }
  function clearData(read){
    if(read!==screen)screen.cancel();
    toolbar.replaceChildren();
    clearDrawer();
    restore=selection=overviewPane=snapshot=null;
    cutoff.textContent='';
    content.replaceChildren();
    content.removeAttribute('aria-busy');
    window.getSelection()?.removeAllRanges();
  }
  function shield(read){
    paused=true;
    body.classList.add('an-shield');
    clearInterval(clock);
    if(read!==guard)guard.cancel();
    checking=Boolean(read);
    clearData(read);
    root.replaceChildren();
    document.querySelector('#admin-links')?.hidePopover?.();
  }
  function unavailable(){
    if(closed)return;
    shield();
    root.replaceChildren(status('暂时无法核验管理权限，内容已隐藏。',resume,'重新核验'));
  }
  function refuse(reason){
    if(closed)return;
    if(reason==='unknown'){unavailable();return;}
    closed=true;
    shield();
    const [message,action,url]={
      session:['登录已过期，请重新登录。','重新登录','/login'],
      denied:['当前账号无权查看访问监控。','返回网站','/discover'],
      verification:['页面校验失败，请刷新后重试。','刷新页面','/admin/analytics']
    }[reason];
    const link=el('a','an-button',action);
    link.href=url;
    body.replaceChildren(el('main','an-denied an-'+reason,el('h1','',message),link));
    link.focus();
  }
  async function post(path,params,signal) {
    const response=await fetch('/admin/analytics/'+path,{
      method:'POST',mode:'same-origin',credentials:'same-origin',cache:'no-store',redirect:'manual',
      referrerPolicy:'origin',
      signal:AbortSignal.any([signal,AbortSignal.timeout(12000)]),
      headers:{'Content-Type':'application/json'},body:JSON.stringify({csrf,...params})
    });
    signal.throwIfAborted();
    const json=response.headers.get('content-type')?.includes('application/json');
    if(response.status===401 || response.status===403){
      // Hide and invalidate everything on receipt of the status. Keep only this
      // read alive to distinguish an explicit role refusal from a failed check.
      shield(path==='check'?guard:screen);
      const payload=json ? await response.json().catch(()=>null) : null;
      signal.throwIfAborted();
      refuse(accessResult(response.status,payload));
      throw Error('blocked');
    }
    if(response.type==='opaqueredirect'||response.ok&&!json){
      unavailable();
      throw Error('invalid response');
    }
    if(!response.ok)throw Error(String(response.status));
    return response.json();
  }
  function request(path,params,container,loading,render,retry){
    if(closed || paused || ((project || mode==='daily') && !['summary','daily'].includes(path)))return;
    container.setAttribute('aria-busy','true');
    container.replaceChildren(status(loading));
    screen.run(signal=>post(path,params,signal),data=>{
      container.removeAttribute('aria-busy');
      render(data);
    },err=>{
      container.removeAttribute('aria-busy');
      if(err.name==='TimeoutError' || err instanceof TypeError){unavailable();return;}
      if(err.message==='409' || err.message==='400'){
        clearData();
        tools();
        if(mode==='daily')position={cursors:[null]};
        const message=err.message==='409'?'数据已过期，请刷新概览':'请重新选择统计范围';
        content.append(status(message,refresh,'刷新概览'));
        content.querySelector('button').focus();
      }else{
        const failure=path==='daily'?'未能加载这一天的汇总。':'未能加载访问明细。';
        container.replaceChildren(status(failure,retry));
      }
    });
  }
  function tools() {
    const range=mode==='daily' ? el('div','an-day-nav') : switcher(periods,days,val=>{
      if(days!==Number(val)) {
        days=Number(val);
        refresh();
        toolbar.querySelector('[aria-pressed=true]').focus();
      }
    },'统计范围');
    const fresh=button('an-button',()=>{
      refresh();
      toolbar.querySelector('.an-refresh').focus();
    },icon('refresh'),'刷新');
    fresh.classList.add('an-refresh');
    toolbar.replaceChildren(range,fresh);
    if(!selection){
      const cast=button('an-button an-cast',()=>{
        project=!project;
        body.classList.toggle('an-project',project);
        if(project){
          document.querySelector('#admin-links')?.hidePopover?.();
          document.documentElement.requestFullscreen?.().catch(()=>{});
          refresh();
          toolbar.querySelector('.an-cast').focus();
        }else{
          if(document.fullscreenElement)document.exitFullscreen().catch(()=>{});
          shield();
          resume();
        }
      },icon('display'),project?'退出投屏':'投屏');
      toolbar.append(cast);
    }
    return range;
  }
  function move(cursors,tail,focus) {
    position={cursors,tail};
    refresh(focus);
  }
  function refresh(focus){
    if(closed || paused)return;
    clearData();
    const range=tools();
    if(mode==='daily'){
      cutoff.textContent='上海时间';
      request('daily',{before:position.cursors.at(-1)},content,'正在加载每日汇总…',response=>{
        const {view,ready}=dailyOverview(dailyPage(response),position,range,move);
        content.replaceChildren(view);
        ready();
        if(typeof focus==='string' && document.activeElement===body){
          (root.querySelector(focus+':enabled')||root.querySelector('.an-choose[aria-pressed=true]'))?.focus();
        }
      },()=>refresh(focus));
      return;
    }
    request('summary',{days},content,'正在加载访问统计…',data=>{
      if(data.days!==days || !data.snapshot || !data.collection)throw Error();
      const pane=overview(data,project,openList);
      snapshot=data;
      overviewPane=pane;
      cutoff.textContent='截至 '+shanghai(data.end).slice(5,16)+' · 上海时间';
      content.replaceChildren(pane);
    },refresh);
  }
  function back(){
    if(!selection || drawer)return;
    screen.cancel();
    selection=null;
    tools();
    overviewPane.hidden=false;
    content.replaceChildren(overviewPane);
    restore.button.focus({preventScroll:true});
    window.scrollTo(0,restore.scroll);
    restore=null;
  }
  function openList(kind,page,source,byViews=false){
    if(closed || paused || project || mode!=='recent' || !source.isConnected || selection)return;
    restore={button:source,scroll:window.scrollY};
    overviewPane.hidden=true;
    selection={kind,page,byViews};
    tools();
    showList(0);
  }
  function showList(offset) {
    if(!selection || project)return;
    const {kind,page,byViews}=selection;
    const name=el('h2','','访客名单');
    name.tabIndex=-1;
    const list=el('section','an-list an-panel');
    const filters=el('div','an-filters',switcher(kinds,kind,value=>{
      selection.kind=value;showList(0);
    },'身份筛选'));
    if(page) {
      const clear=button('an-button',()=>{selection.page=null;showList(0);},page.label,icon('close'));
      clear.setAttribute('aria-label','移除页面筛选，'+page.label);
      filters.append(clear,note('次数与访问时间仅限所选页面'));
    }else if(byViews)filters.append(note('按访客列出浏览次数'));
    const rows=el('div');
    list.append(el('div','an-heading',button('an-link',back,icon('left'),'返回概览'),name),filters,rows);
    content.replaceChildren(overviewPane,list);
    window.scrollTo(0,0);
    name.focus({preventScroll:true});
    const load=()=>request('visitors',{snapshot:snapshot.snapshot,kind,page:page?.page??null,offset},rows,'正在加载访客名单…',data=>{
      name.textContent='访客名单（'+count(data.total)+' 人）';
      if(!data.items.length){
        const reset=()=>{selection.kind='all';selection.page=null;showList(0);};
        rows.replaceChildren(page || kind!=='all'?status('没有符合筛选条件的访客',reset,'清除筛选'):status('所选时段没有访问记录。'));
        return;
      }
      rows.replaceChildren(peopleTable(data.items,showDrawer),pager(data,showList,' 人'));
    },load);
    load();
  }
  function showDrawer(person,source){
    if(!selection || drawer || project || !source.isConnected)return;
    const page=selection.page;
    const top=el('h2','','访问轨迹');
    top.id='an-title';
    const close=button('an-button',dismiss,icon('close'));
    close.setAttribute('aria-label','关闭访问轨迹');
    const totals=note('');
    const head=el('div','an-drawer-head',el('div','an-heading',top,close),
      el('div','an-heading',identity(person),el('span','an-kind an-'+person.kind,kinds[person.kind])),
      note(shanghai(snapshot.start).slice(0,10)+' 至 '+shanghai(snapshot.end).slice(0,10)+' · 上海时间'),totals);
    const rows=el('div','an-trail');
    const dialog=drawer=el('dialog','an-drawer',head,rows);
    dialog.setAttribute('aria-labelledby',top.id);
    function dismiss(){
      if(drawer!==dialog)return;
      screen.cancel();
      clearDrawer();
      source.focus({preventScroll:true});
    }
    dialog.oncancel=e=>{e.preventDefault();dismiss();};
    function load(offset) {
      request('trail',{snapshot:snapshot.snapshot,key:person.key,offset},rows,'正在加载访问轨迹…',data=>{
        totals.textContent=(page?page.label+'命中 '+count(person.views)+' 次，':'')+'期间共 '+count(data.total)+' 次';
        if(!data.items.length){rows.replaceChildren(status('暂无访问轨迹'));return;}
        const events=timeline(data.items,page);
        rows.replaceChildren(events,pager(data,next=>{load(next);moveFocus=true;},' 条'));
        if(moveFocus){
          const first=events.querySelector('li');
          first.tabIndex=-1;
          first.focus();
        }
      },()=>load(offset));
    }
    let moveFocus=false;
    root.append(dialog);
    dialog.showModal();
    close.focus();
    load(0);
  }
  function verify(resume=false) {
    if(closed || document.hidden || checking || (paused && !resume))return;
    checking=true;
    if(resume)root.replaceChildren(status('正在核验管理权限…'));
    guard.run(signal=>post('check',{},signal),data=>{
      checking=false;
      if(data?.ok!==true){unavailable();return;}
      if(!resume)return;
      paused=false;
      body.classList.remove('an-shield');
      root.replaceChildren(shell);
      refresh();
      clock=setInterval(()=>verify(),15000);
    },unavailable);
  }
  function resume(){
    if(!closed && !document.hidden && paused)verify(true);
  }
  function changed(){
    if(!closed){shield();resume();}
  }
  window.addEventListener('offline',unavailable);
  // The analytics shell deliberately has no assistant or account identifier.
  // Notify the site's session guards only after the logout navigation commits.
  let session, signingOut=false;
  try{
    session=new BroadcastChannel('assistant:session');
    session.onmessage=changed;
  }catch{ /* Storage events and the server guard remain available. */ }
  document.addEventListener('submit',e=>{
    if(e.target.matches('form[action="/logout"]')){signingOut=true;shield();}
  },true);
  window.addEventListener('pagehide',()=>{
    shield();
    if(signingOut)session?.postMessage(null);
    signingOut=false;
  });
  window.addEventListener('pageshow',event=>{if(event.persisted)resume();});
  document.addEventListener('visibilitychange',()=>document.hidden?shield():resume());
  window.addEventListener('storage',e=>{if(e.key==='assistant:session-change')changed();});
  window.addEventListener('focus',()=>verify());
  document.addEventListener('keydown',e=>{
    if(e.key==='Escape' && !e.repeat && !e.isComposing && !drawer && selection)back();
  });
  shield();
  resume();
}
if(typeof document!=='undefined'){
  const root=document.getElementById('admin-analytics');
  if(root)mount(root);
}
