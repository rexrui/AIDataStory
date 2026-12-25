const node=(tag,text,cls)=>{
 const el=document.createElement(tag);
 if(text)el.textContent=text;
 if(cls)el.className=cls;
 return el;
};
const row=()=>node('div','','kb-line');
const states={queued:'等待分析',running:'分析中…',failed:'分析失败，已停止发送。',cancelled:'分析已取消。',
 skipped:'没有可核实的新线索，未发送。',done:'分析完成。'};

export function suggestions(panel,guide,refresh){
 const root=panel?.querySelector('[data-pending-relations]');
 if(!root)return;
 root.stop?.();
 const {id,token:csrf}=root.dataset,url='/workspace/'+id+'/relationship-ai';
 const status=node('small','正在读取…');
 status.setAttribute('role','status');
 status.tabIndex=-1;
 const body=node('div');
 root.replaceChildren(status,body);
 let timer,closed=false,choice='';
 root.stop=()=>{closed=true;clearTimeout(timer);};
 function button(label,run,primary=false){
  const b=node('button',label,primary?'kb-primary':'');
  b.type='button';b.onclick=run;
  return b;
 }
 const post=(action,data={})=>fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({csrf,action,...data})});
 function message(text){
  status.textContent=text;
  status.focus({preventScroll:true});
 }
 async function run(action,data={}){
  clearTimeout(timer);
  body.inert=true;
  status.textContent='正在处理…';
  try{
   const response=await post(action,data);
   const value=await response.json();
   if(closed)return;
   if(!response.ok)return load(value.error||'未能完成，请刷新后重试。');
   if(action==='confirm')return refresh(panel,'/workspace/'+id+'?read=1');
   if(action==='preview'){
    if(!value.token)return load('没有可核实的新线索，未发送。');
    const {scope}=data;
    const preview=node('div','','ai-preview');
    preview.append(node('strong','将发送至火山方舟 · 本次节选'));
    for(const text of value.input.excerpts)preview.append(node('blockquote',text));
    preview.append(node('strong','公开候选'));
    for(const c of value.input.candidates){
     preview.append(node('div',c.candidate+'　'+c.title+' · '+c.type+(c.summary?' · '+c.summary:'')));
    }
    preview.append(node('small','请确认你有权发送以上文字。仅授权本次分析，不发送文件原件，也不会共享依据。'));
    const buttons=row();
    buttons.append(button('取消预览',()=>load('本次未发送。')),button('授权本次发送',()=>run('analyze',{scope,token:value.token,authorize:'1'}),true));
    preview.append(buttons);
    body.replaceChildren(preview);
    message('发送预览 · 尚未发送');
    return;
   }
   return load();
  }catch{
   message('未能确认操作，请刷新状态。');
   body.replaceChildren(button('刷新状态',()=>load()));
  }finally{body.inert=false;}
 }
 function render(state){
  const {enabled,configured,scopes,pending,review,confirmed}=state;
  body.replaceChildren();
  const heading=row();
  heading.append(node('h2','待确认 '+pending.length));
  heading.append(node('small','仅自己可见 · 不计入关联'));
  body.append(heading);
  const source=item=>scopes.find(s=>s.value===item.scope)?.label||'原资料已变化';
  for(const item of [...pending,...review,...confirmed]){
   const {id,kind,title,evidence,target}=item;
   const block=node('div','','ai-evidence');
   const link=node('a',title);
   link.href='/assets/'+target;link.target='_blank';link.rel='noopener';
   const prefix=pending.includes(item)?'建议':review.includes(item)?'待复核 · ':'已确认 · ';
   block.append(node('strong',prefix+guide[kind][0]+' → '),link,node('small',source(item)));
   if(evidence)block.append(node('blockquote',evidence));
   if(pending.includes(item)){
    const select=node('select');
    select.setAttribute('aria-label','建议类型');
    for(const [key,[name]] of Object.entries(guide))select.add(new Option(name,key));
    select.value=kind;
    const actions=row();
    actions.append(select,button('确认关系',()=>run('confirm',{id,kind:select.value}),true),button('忽略',()=>run('ignore',{id})));
    block.append(actions);
   }else if(review.includes(item)){
    block.append(node('small','原依据已变更。可保留关系，或在下方「我关联的」中解除。'),button('复核并保留',()=>run('review',{id})));
   }
   body.append(block);
  }
  const settings=node('div','','ai-settings');
  settings.append(node('strong','AI 关系建议'));
  settings.append(node('small','开启后，你今后公开保存且内容变化的资产，会自动向火山方舟发送必要的公开文字和候选摘要。关闭将取消所有分析并清除待确认建议。'));
  if(enabled||configured)settings.append(button(enabled?'关闭自动分析':'开启自动分析',()=>run(enabled?'disable':'enable')));
  body.append(settings);
  if(!configured){body.append(node('small','未配置外部分析。仍可手动添加关系。'));return;}
  if(['queued','running'].includes(state.status)){
   settings.append(button('取消分析',()=>run('cancel')));
   timer=setTimeout(()=>load(),1200);
   return;
  }
  const controls=row(),select=node('select');
  select.setAttribute('aria-label','本次分析范围');
  for(const option of scopes)select.add(new Option(option.label,option.value));
  if(scopes.some(s=>s.value===choice))select.value=choice;
  else if(state.scope)select.value=state.scope;
  const preview=()=>{choice=select.value;return run('preview',{scope:choice});};
  controls.append(select,button(state.status==='failed'?'重试分析':'分析这项资产',preview));
  body.append(controls,node('small','仅分析已保存的内容。先预览，确认后发送一次。'));
 }
 async function load(note=''){
  if(closed||!root.isConnected||panel.hidden)return;
  try{
   const response=await fetch(url);
   if(!response.ok)throw Error();
   const state=await response.json();
   if(closed)return;
   render(state);
   status.textContent=note||states[state.status]||'';
   if(note)message(note);
  }catch{
   status.textContent='无法读取建议。请检查登录状态或稍后重试。';
   body.replaceChildren(button('刷新状态',()=>load()));
  }
 }
 load();
}
