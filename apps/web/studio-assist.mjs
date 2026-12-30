const form=document.querySelector('#studio-edit'),field=k=>form.elements.namedItem(k),el=(name,text)=>Object.assign(document.createElement(name),{textContent:text||''}),button=(text,fn)=>{const b=el('button',text);b.type='button';b.className='secondary';b.onclick=fn;return b;};
const post=async(path,data)=>{const r=await fetch(path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,csrf:field('csrf').value})});if(!r.ok)throw Error(String(r.status));return r.json();};
const split=s=>s.split(/[,，、]/).map(n=>n.trim().replace(/\s+/g,' ')).filter(Boolean);
const titleInput=field('title');
titleInput.addEventListener('blur',()=>{
 const parts=titleInput.value.split(/[|｜]/).map(s=>s.trim());
 if(parts.length!==2)return;
 if(/\p{Script=Han}/u.test(parts[1]))parts.reverse();
 const [zh,en]=parts,canonical=zh+' | '+en;
 if(!/\p{Script=Han}/u.test(zh)||/\p{Script=Han}/u.test(en)||!/[a-z]/i.test(en)||
    canonical.length>titleInput.maxLength||titleInput.value===canonical)return;
 titleInput.value=canonical;
 titleInput.dispatchEvent(new Event('input',{bubbles:true}));
});
const tags=field('tags'),row=el('div'),chips=el('div'),query=el('input'),options=el('datalist'),status=el('small');
const idInput=document.createElement('input');idInput.type='hidden';idInput.name='tag_ids';form.append(idInput);
let catalog=[],ready=false;
// Parallel to the comma-separated names in tags.value; empty slot means "resolve by name/server carry".
let ids=[];
query.placeholder='搜索或输入标签';query.setAttribute('aria-label','搜索或输入标签');query.maxLength=40;options.id='tag-options';query.setAttribute('list',options.id);status.setAttribute('role','status');
const cleanName=value=>value.trim().replace(/\s+/g,' ');
const normalize=value=>cleanName(value).toLowerCase();
const lookup=value=>catalog.find(item=>normalize(item.name)===normalize(value));
function syncIds(){const names=split(tags.value);if(ids.length!==names.length)ids=names.map((n,i)=>ids[i]??'');idInput.value=ids.join(',');}
function paint(changed=false){
 syncIds();
 if(changed)tags.dispatchEvent(new Event('input',{bubbles:true}));
 chips.replaceChildren(...split(tags.value).map((n,i)=>{
  return button(n+' ×',()=>{
   const names=split(tags.value);names.splice(i,1);ids.splice(i,1);tags.value=names.join(', ');paint(true);
  });
 }));
 options.replaceChildren(...catalog.map(x=>Object.assign(el('option'),{value:x.name})));
 const n=cleanName(query.value),known=lookup(n);
 add.disabled=!n;
 add.textContent=!n?'添加标签':known?'添加「'+known.name+'」':'创建并添加「'+n+'」';
 status.textContent='';
}
function appendChoice(name,id){
 const vals=split(tags.value);
 if(vals.some((v,i)=>(id&&ids[i]===id)||normalize(v)===normalize(name)))return;
 vals.push(name);ids.push(id??'');
 if(vals.join(', ').length>240)throw Error();
 tags.value=vals.join(', ');paint(true);
}
async function choose(x){appendChoice(x.name,x.id);query.value='';paint(true);}
const add=button('添加标签',async()=>{
 if(!ready)return;const n=cleanName(query.value);if(!n)return;
 try{
  const same=lookup(n);
  if(same){await choose(same);return;}
  const created=await post('/studio/tags',{name:n});
  const item=lookup(created.name)??{id:created.id,name:created.name};
  if(!catalog.includes(item))catalog.push(item);
  await choose(item);
 }catch(e){status.textContent=e?.message||'无法添加，请检查标签长度、是否已停用或刷新候选后重试。';}
});
query.oninput=()=>paint();query.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing&&e.keyCode!==229){e.preventDefault();add.click();}};
row.className='tag-picker';chips.className='tag-chips';row.append(chips,query,options,add,el('small','标签名称全平台共用。添加新标签后，其他用户也能选用，资产权限不变。'),status);
fetch('/studio/tags').then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{
 catalog=Array.isArray(data?.items)?data.items:[];ready=true;
 // Preserve prior bindings unless the user explicitly picks a different label.
 ids=split(tags.value).map(()=>'');
 tags.type='hidden';tags.parentElement.after(row);paint();
}).catch(()=>{});
const manual=document.querySelector('#quick-result');
document.addEventListener('assistant-preview',event=>{
 if(manual){
  manual.closest('details').open=true;
  showSuggestions(manual,event.detail);
  manual.scrollIntoView({block:'center'});
  return;
 }
 const desk=form.closest('.studio-editor');
 desk.querySelector('.assistant-fields')?.remove();
 const panel=el('section'),result=el('div');
 panel.className='studio-section assistant-fields';
 panel.setAttribute('aria-label','AI 助手字段建议');
 panel.append(el('strong','AI 助手字段建议'),result,button('关闭建议',()=>panel.remove()));
 showSuggestions(result,event.detail);
 desk.querySelector('.doc-options').after(panel);
 panel.scrollIntoView({block:'center'});
});
function showSuggestions(result,suggestions){
 result.replaceChildren();const picks=[];
 for(const [k,v] of Object.entries(suggestions)){const node=field(k);if(!node||typeof v!=='string'||node.value===v)continue;if(k==='tags'){for(const name of split(v)){if(split(tags.value).some(s=>s.toLowerCase()===name.toLowerCase()))continue;result.append(button('建议标签：'+name,()=>{if(!ready){status.textContent='标签列表未加载';return;}query.value=name;const same=lookup(name);if(same)choose(same);else {paint();query.focus();}}));}continue;}
 const label=el('label'),check=el('input');check.type='checkbox';check.checked=!node.value;const display=x=>node.tagName==='SELECT'?(Array.from(node.options).find(o=>o.value===x)?.text||x):x;label.append(check,document.createTextNode((node.dataset.fieldLabel||node.labels?.[0]?.textContent?.trim().split('\n')[0]?.slice(0,16)||k)+(node.value?'：'+display(node.value)+' → ':'：')+display(v)));result.append(label);picks.push([check,node,v]);}
 if(picks.length)result.append(button('填入勾选字段',()=>{for(const [check,node,v] of picks)if(check.checked){node.value=v;node.dispatchEvent(new Event('input',{bubbles:true}));}result.replaceChildren(el('p','已填入表单，尚未保存。'));}));if(!result.childElementCount)result.textContent='没有可补充的字段。';
}
if(manual){
 const run=document.querySelector('#quick-run'),text=document.querySelector('#quick-text');
 run.onclick=()=>{
  if(!text.value.trim()){text.focus();return;}
  const note=text.value;
  showSuggestions(manual,/^https?:\/\/[^\s]+$/i.test(note.trim())?{source:note.trim()}:{body:note});
 };
// Transfer only a deliberate form POST; never place the user's note in a URL or local storage.
text.addEventListener('keydown',event=>{if((event.metaKey||event.ctrlKey)&&event.key==='Enter'&&!event.isComposing){event.preventDefault();if(!run.disabled)run.click();}});
run.title='预览填入（⌘ / Ctrl + Enter）';
const transfer=document.querySelector('#atlas-transfer');
if(transfer){
 const data=transfer.content.textContent;
 transfer.remove();
 text.closest('details').open=true;
 if(data)showSuggestions(manual,JSON.parse(data));
 else manual.textContent='请确认原文后选择整理。';
}
}
