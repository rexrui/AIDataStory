const typeLabels={prompt:'Prompt',skill:'Skill',agent:'Agent',tool:'Tool',ai_app:'AI App'};
const names={编辑:'M4 20l4-1L20 7l-3-3L5 16zM14 7l3 3',移除:'M6 6l12 12M6 18L18 6'};
export function iconButton(button,action,name,fn){
 const b=button(action+' '+name,'',fn);
 const ns='http://www.w3.org/2000/svg';
 const svg=document.createElementNS(ns,'svg'),path=document.createElementNS(ns,'path');
 svg.setAttribute('aria-hidden','true');svg.setAttribute('viewBox','0 0 24 24');
 path.setAttribute('d',names[action]);svg.append(path);b.append(svg);
 return b;
}
export function updateCount(){
 const pane=document.getElementById('document-attachment');
 const count=document.querySelector('[data-count="materials"]');
 if(count)count.textContent=pane.querySelectorAll('[data-doc-row],[data-link-row],.doc-file-row').length;
}
export function mountMaterials(form,button){
 const pane=document.getElementById('document-attachment'),links=pane.querySelector('[data-links]');
 const refs=form.elements.materials,items=JSON.parse(links.dataset.links);
 const menu=pane.querySelector('#kb-menu');
 const status=document.createElement('small');status.setAttribute('role','status');
 links.before(status);
 const close=()=>{if(!menu.hidden)pane.querySelector('[data-menu]').click();};
 const changed=()=>{
  refs.value=JSON.stringify(items.map(({title,href,type,...m})=>m));
  refs.dispatchEvent(new Event('input',{bubbles:true}));
  draw();
 };
 function draw(){
  status.textContent='';
  links.replaceChildren();
  for(const [i,m] of items.entries()){
   const row=document.createElement('div');row.className='kb-item';row.dataset.linkRow='';
   const kind=document.createElement('small');kind.textContent=m.type;
   const info=document.createElement('div'),a=document.createElement('a');
   a.href=m.href;a.target='_blank';a.rel='noopener noreferrer';a.textContent=m.title;
   info.append(a);
   if(m.kind==='url'){
    const host=document.createElement('small');host.textContent=new URL(m.url).hostname;
    info.append(host);
   }
   const access=document.createElement('select');access.setAttribute('aria-label',m.title+' 可见性');
   access.append(new Option('仅自己','private'),new Option('跟随资产','follow'));
   access.value=m.access;access.onchange=()=>{m.access=access.value;changed();links.children[i].querySelector('select').focus();};
   row.append(kind,info,access);
   if(m.kind==='url')row.append(iconButton(button,'编辑',m.title,()=>edit(m)));
   row.append(iconButton(button,'移除',m.title,()=>{items.splice(i,1);changed();}));
   links.append(row);
  }
  updateCount();
 }
 const dialog=document.createElement('dialog');
 dialog.className='kb-picker kb-external';dialog.setAttribute('aria-label','外部链接');
 dialog.innerHTML='<form><header><strong>外部链接</strong><button type="button" aria-label="关闭链接">×</button></header>'+
  '<label>链接名称<input required maxlength="120" name="label" autofocus></label>'+
  '<label>外部链接地址<input type="url" required maxlength="2048" placeholder="https://" name="url"></label>'+
  '<small role="alert"></small><button type="submit">确认链接</button></form>';
 document.body.append(dialog);
 const inputs=dialog.querySelector('form'),warning=dialog.querySelector('small');
 dialog.querySelector('button').onclick=()=>dialog.close();
 function edit(item){
  warning.textContent='';
  inputs.elements.label.value=item?.name||'';
  inputs.elements.url.value=item?.url||'';
  inputs.onsubmit=e=>{
   e.preventDefault();
   const name=inputs.elements.label.value.trim(),url=inputs.elements.url.value.trim();
   const u=URL.canParse(url)&&new URL(url);
   if(!name||!u||!/^https?:\/\//i.test(url)||u.username||u.password||/[\s\\]/.test(url)){
    warning.textContent='请输入名称和有效的 HTTP(S) 地址。';return;
   }
   if(u.origin===location.origin&&/^\/(assets|workspace)\//i.test(u.pathname)){
    warning.textContent='本站资产请用「引用已有资产」。';return;
   }
   if(items.some(m=>m!==item&&m.url===u.href)){warning.textContent='已添加此地址。';return;}
   const value={kind:'url',type:'外部链接',name,title:name,url:u.href,href:u.href};
   if(item)Object.assign(item,value);else items.push({...value,access:'private'});
   dialog.close();changed();
  };
  dialog.showModal();
 }
 function add(kind){
  if(kind==='file'){form.elements.attachment?.click();return;}
  close();
  if(items.length>=50){status.textContent='最多 50 条链接和资产引用。';return;}
  if(kind==='url')return edit();
  if(kind==='asset')document.dispatchEvent(new CustomEvent('material-pick',{detail:hit=>{
   if(items.some(m=>m.id===hit.asset)){status.textContent='已引用此资产。';return;}
   items.push({kind:'asset',id:hit.asset,type:typeLabels[hit.kind],title:hit.title,
    href:hit.mine?'/workspace/'+hit.asset+'?read=1':hit.href,access:'private'});
   changed();
  }}));
 }
 for(const b of menu.querySelectorAll('[data-add]'))b.onclick=()=>add(b.dataset.add);
 draw();
 const initial=new URLSearchParams(location.search).get('add');
 if(initial==='file')pane.querySelector('[data-menu]').click();
 else if(initial)add(initial);
}
