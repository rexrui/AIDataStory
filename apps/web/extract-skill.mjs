const root=document.querySelector('#extract');
const {seed,recent}=JSON.parse(document.querySelector('#extract-data').value);
const csrf=root.dataset.csrf,base='/workspace/extract';
const el=(tag,text='',cls='')=>{
 const node=document.createElement(tag);
 node.className=cls;node.textContent=text;
 return node;
};
const box=(cls,...nodes)=>{
 const node=el('div','',cls);node.append(...nodes);return node;
};
const link=(name,url)=>{
 const a=el('a',name);a.href=url;return a;
};
const label=(name,value='',rows=0)=>{
 const field=el(rows?'textarea':'input');
 if(rows)field.rows=rows;
 field.value=value;
 const wrap=el('label',name);wrap.append(field);
 return {wrap,field,get value(){return field.value.trim();}};
};
const check=(name,selected=false)=>{
 const wrap=el('label','','tick'),input=el('input');
 input.type='checkbox';input.checked=selected;wrap.append(input,name);
 return {wrap,input};
};
const note=el('p','','notice');note.setAttribute('role','status');note.tabIndex=-1;
const main=el('div','','flow'),aside=el('aside','','flow');
root.replaceChildren(note,box('columns',main,aside));
let busy=false;
function message(text,error=false){
 note.setAttribute('role',error?'alert':'status');note.textContent=text;
 if(text)note.focus();
}
function button(name,action,style='secondary',verb='处理中…'){
 const b=el('button',name,style);b.type='button';
 b.onclick=async()=>{
  if(busy)return;
  busy=true;message('');
  const old=b.textContent;
  b.textContent=verb;
  root.setAttribute('aria-busy','true');
  const controls=[...root.querySelectorAll('button,input,textarea,select')].filter(c=>!c.disabled);
  controls.forEach(c=>c.disabled=true);
  try{await action();}
  catch(e){message(e.message||'操作未完成，请重试。',true);}
  finally{
   busy=false;b.textContent=old;controls.forEach(c=>c.disabled=false);root.removeAttribute('aria-busy');
  }
 };
 return b;
}
async function api(path,data){
 let r;
 try{r=await fetch(base+path,{method:data?'POST':'GET',cache:'no-store',headers:{'content-type':'application/json'},body:data?JSON.stringify({csrf,...data}):undefined});}
 catch{throw Error('网络中断。保存结果可在校对稿中核实，重新提炼需再次同意。');}
 const json=await r.json().catch(()=>({}));
 if(r.status===403){root.replaceChildren(link('重新登录后继续','/login'));throw Error();}
 if(!r.ok)throw Error(typeof json.error==='string'?json.error:'操作未完成，请重新核对。');
 return json;
}
const flow=crypto.randomUUID();
let preview;
async function cancelPreview(){
 if(!preview)return;
 try{await api('/cancel',{ticket:preview});}
 catch{throw Error('未能确认旧预览失效，请联网重试。已发出的请求无法撤回。');}
 preview=undefined;
}
const manual=()=>button('不发送，改用手工模板',async()=>{
 await cancelPreview();location.assign('/workspace/materials');
});
function list(){
 aside.replaceChildren(box('panel',el('h2','仅自己可见'),el('p','选段、原页证据和复核记录不会随 Skill 发布。只有通过复核的内容才会进入我的资产。转到手工模板需要重新选择材料页。'),manual()));
 const drafts=box('panel flow',el('h2','最近校对稿'));
 for(const item of recent)drafts.append(button(item.title||'待补充名称',async()=>{await cancelPreview();show(await api('/draft/'+item.id),true);},'text-button','读取中…'));
 if(!recent.length)drafts.append(el('p','还没有校对稿。'));
 aside.append(drafts);
}
function sourceEditor(){
 list();
 const source=label('材料代号',seed.source||''),version=label('材料版本',seed.version||'1');
 const checked=check('已逐页校对，确认只使用以下选段');
 const fields=box('flow');
 const rows=[];
 function add(item={}){
  const page=label('原页号',item.page||''),text=label('选段文字',item.text||'',5);
  page.field.type='number';page.field.min='1';page.field.max='1000000';
  const row=box('panel flow',box('page-head',page.wrap,button('移除本页',()=>{row.remove();checked.input.checked=false;},'text-button')),text.wrap);
  fields.append(row);rows.push({row,page,text});checked.input.checked=false;
 }
 (seed.pages||[{}]).forEach(add);
 const start=box('flow',el('h2','1　核对文字'),el('p','保留原页号。每批最多 60 页、6 万字。多次处理同一份材料时沿用代号，内容变化后更新版本。'),
  box('pair',source.wrap,version.wrap),fields,button('添加选段',()=>add()),checked.wrap);
 start.oninput=e=>{if(e.target!==checked.input)checked.input.checked=false;};
 start.append(button('预览脱敏后的选段',async()=>{
  const pages=rows.filter(x=>x.row.isConnected).map(x=>({page:Number(x.page.value),text:x.text.value}));
  const p=await api('/preview',{flow,source:source.value,version:version.value,pages,checked:checked.input.checked});
  preview=p.ticket;
  const consent=check('我已确认分享权和脱敏结果，仅同意本次发送以上文字与页号');
  const review=box('flow',el('h2','2　核对本次外发'),el('p',p.recipient+' · '+p.model+'。可能产生模型费用。自动遮蔽可能遗漏，请逐段确认。','callout'));
  for(const item of p.pages)review.append(box('panel',el('h3','第 '+item.page+' 页'),el('pre',item.text)));
  const back=button('返回修改',async()=>{await cancelPreview();checked.input.checked=false;main.replaceChildren(start);message('旧预览已失效。已发出的请求无法撤回，修改后请重新核对。');});
  const send=button('同意并提炼一次',async()=>{
   if(!consent.input.checked)throw Error('请先勾选本次同意。');
   consent.input.checked=false;
   const response=await api('/generate',{ticket:p.ticket,consent:true});
   if(preview!==p.ticket||!review.isConnected)return;
   preview=undefined;
   show(response,false,version.value);
  },'primary','正在提炼…');
  review.append(consent.wrap,box('actions',back,send));
  main.replaceChildren(review);message('检查全部待发选段，五分钟内有效。');
 },'primary','正在脱敏…'));
 main.replaceChildren(start);
}
function show(result,reopen=false,version=result.version){
 list();
 if(result.assetId){
  main.replaceChildren(box('panel flow',el('h2','已保存为私稿'),link('打开现有 Skill','/workspace/'+result.assetId),link('重新提炼',base)));
  return;
 }
 const pages=result.pages;
 const evidence=box('panel flow',el('h2','核实选段'),el('p',version&&!/^[a-f0-9-]{32,}$/i.test(version)?'材料版本 '+version:'本次校对版本'));
 for(const item of pages){
  const d=el('details');d.append(el('summary','第 '+item.page+' 页'),el('pre',item.text));evidence.append(d);
 }
 aside.prepend(evidence);
 main.replaceChildren(el('h2','3　选择方法并复核'),el('p','每种方法单独保存。未选中的候选不会建稿。'),link('取消并返回提炼首页',base));
 result.methods.forEach((m,index)=>{
  const card=box('panel flow');
  const selected=check('选择方法 '+(index+1)+'　'+(m.title||'待补充名称'),reopen);
  card.append(selected.wrap,el('p',m.purpose||'请补充用途'),el('p','输入　'+(m.input||'待补充')+'\n产出　'+(m.output||'待补充')),
   el('p','依据　'+([...new Set(m.steps.map(s=>s.page).filter(Boolean))].map(n=>'第 '+n+' 页').join('、')||'待核实')));
  if(m.missing.length)card.append(el('p',m.missing.join('。'),'callout'));
  for(const a of m.similar){
   const l=link(a.reason+' · 对照「'+a.title+'」',a.href);l.target='_blank';l.rel='noopener';card.append(l);
  }
  if(m.previous?.same&&!reopen){
   selected.input.disabled=true;
   card.append(button('同版已有此方法，打开现有稿',async()=>show(await api('/draft/'+m.previous.id),true)));
   main.append(card);return;
  }
  const editor=box('flow');editor.hidden=!reopen;
  selected.input.onchange=()=>{editor.hidden=!selected.input.checked;};
  const changes=check('已比较版本，另存新版并保留旧稿');
  if(m.previous&&!m.previous.same){
   const current=[m.title,m.purpose,m.input,...m.steps.map(s=>s.action),m.output,m.limits,m.checks].join('\n');
   editor.append(box('pair',box('comparison',el('h3','现有稿 · '+m.previous.title),el('pre',m.previous.body)),box('comparison',el('h3','新版候选'),el('pre',current))),changes.wrap);
  }
  const fields={};
  for(const [key,name] of Object.entries({title:'名称',purpose:'用途',input:'输入',output:'约定产出',limits:'限制',checks:'检查项'})){
   fields[key]=label(name,m[key],key==='title'?0:2);editor.append(fields[key].wrap);
  }
  const trial=result.trial||{},industry=label('另一行业',trial.industry),input=label('脱敏样例输入',trial.input,2),output=label('实际产出',trial.output,2);
  editor.append(el('h3','用另一行业试填'),el('p','逐步核对证据，并记录新案例的中间结果。请勿粘贴真实客户数据。'),industry.wrap,input.wrap);
  const steps=box('flow'),rows=[];
  function addStep(s={},value=''){
   const action=label('操作',s.action,2),quote=label('选段原句',s.quote,2),attempt=label('该步试填结果',value,2);
   const selector=el('select'),caption=el('label','证据所在页');caption.append(selector);
   selector.add(new Option('请选择原页','0'));
   for(const p of pages)selector.add(new Option('第 '+p.page+' 页',String(p.page)));
   selector.value=String(s.page||0);
   const excerpt=el('pre');
   const update=()=>{excerpt.textContent=pages.find(p=>p.page===Number(selector.value))?.text||'请选择证据页';};
   selector.onchange=update;update();
   const detail=el('details');detail.append(el('summary','查看选段原文'),excerpt);
   const row=box('comparison flow',action.wrap,caption,detail,quote.wrap,attempt.wrap,button('移除此步',()=>{row.remove();confirm.input.checked=false;},'text-button'));
   steps.append(row);rows.push({row,action,selector,quote,attempt});
  }
  const confirm=check('已按步骤复核，能独立得到约定产出，不依赖原客户或专属数据');
  (m.steps.length?m.steps:[{}]).forEach((s,i)=>addStep(s,trial.steps?.[i]));
  editor.oninput=e=>{if(e.target!==confirm.input)confirm.input.checked=false;};
  editor.append(steps,button('添加一步',()=>{addStep();confirm.input.checked=false;}),output.wrap,confirm.wrap,
   el('p','不完整时仅存校对稿。通过后另存 Skill 私稿，仍需单独确认发布。'));
  editor.append(button('确认保存所选方法',async()=>{
   if(!selected.input.checked)throw Error('请先选择方法。');
   const live=rows.filter(s=>s.row.isConnected);
   const method=Object.fromEntries(Object.entries(fields).map(([k,v])=>[k,v.value]));
   method.steps=live.map(s=>({action:s.action.value,page:Number(s.selector.value),quote:s.quote.value}));
   const payload={batch:result.batch,index,method,trial:{industry:industry.value,input:input.value,steps:live.map(s=>s.attempt.value),output:output.value,confirmed:confirm.input.checked},confirmed:true,acceptVersion:changes.input.checked};
   const r=await api('/save',payload);
   if(!recent.some(item=>item.id===r.id))recent.unshift({id:r.id,title:method.title});
   card.replaceChildren(el('h3',r.reused?'已找到同版校对记录':r.assetId?'已存为 Skill 私稿':'已暂存校对稿'));
   if(r.assetId)card.append(link('打开 Skill 工作稿','/workspace/'+r.assetId));
   else card.append(el('p',r.missing.join('。')),button('继续补齐此稿',async()=>show(await api('/draft/'+r.id),true)));
   message('仅保存当前方法，未发布。');
  },'primary','正在核对并保存…'));
  card.append(editor);main.append(card);
 });
 message(reopen?'已打开校对稿，请重新复核。':'已返回 '+result.methods.length+' 种方法，尚未保存。');
}
sourceEditor();
window.addEventListener('pagehide',()=>{root.hidden=true;});
window.addEventListener('pageshow',e=>{if(e.persisted)location.replace(base);});

// Keep a suspended tab opaque until the same live session is verified.
let generation=0;
const shield=el('p','正在核实当前账号…');
shield.setAttribute('role','status');shield.hidden=true;root.before(shield);
function suspend(){
 generation++;
 root.hidden=true;shield.hidden=false;
}
async function resume(){
 if(document.hidden||!root.hidden)return;
 const current=++generation;
 try{
  const response=await fetch('/assistant/bootstrap',{cache:'no-store'});
  const profile=await response.json();
  if(current!==generation)return;
  if(!response.ok||profile.csrf!==csrf){location.replace(base);return;}
  root.hidden=false;shield.hidden=true;
 }catch{
  if(current===generation)shield.replaceChildren(el('span','暂时无法核实账号，内容已隐藏。'),button('重新核实',resume));
 }
}
document.addEventListener('visibilitychange',()=>document.hidden?suspend():resume());
window.addEventListener('offline',suspend);
window.addEventListener('online',resume);
