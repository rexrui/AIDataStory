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
const tags=field('tags'),row=el('div'),chips=el('div'),query=el('input'),options=el('datalist'),status=el('small');let catalog=[],ready=false;
query.placeholder='搜索或输入标签';query.setAttribute('aria-label','搜索或输入标签');query.maxLength=40;options.id='tag-options';query.setAttribute('list',options.id);status.setAttribute('role','status');
function paint(changed=false){if(changed)tags.dispatchEvent(new Event('input',{bubbles:true}));chips.replaceChildren(...split(tags.value).map((n,i)=>button(n+' ×',()=>{tags.value=split(tags.value).filter((_,j)=>j!==i).join(', ');paint(true);})));options.replaceChildren(...catalog.map(n=>Object.assign(el('option'),{value:n})));sync();}
function sync(){const n=query.value.trim();add.textContent=catalog.some(x=>x.toLowerCase()===n.toLowerCase())?'添加标签':n?'创建并添加「'+n+'」':'添加标签';}
const add=button('添加标签',async()=>{if(!ready)return;const n=query.value.trim();if(!n)return;try{let name=catalog.find(x=>x.toLowerCase()===n.toLowerCase());if(!name){name=(await post('/studio/tags',{name:n})).name;catalog.push(name);}const vals=split(tags.value);if(!vals.some(x=>x.toLowerCase()===name.toLowerCase()))vals.push(name);if(vals.join(', ').length>240)throw Error();tags.value=vals.join(', ');query.value='';status.textContent='';paint(true);}catch{status.textContent='无法添加，请检查标签长度或是否已停用。';}});
query.oninput=sync;query.onkeydown=e=>{if(e.key==='Enter'){e.preventDefault();add.click();}};row.className='tag-picker';chips.className='tag-chips';row.append(chips,query,options,add,status);
fetch('/studio/tags').then(r=>{if(!r.ok)throw Error();return r.json();}).then(data=>{catalog=data;ready=true;tags.type='hidden';tags.parentElement.after(row);paint();}).catch(()=>{});
const run=document.querySelector('#quick-run'),result=document.querySelector('#quick-result'),text=document.querySelector('#quick-text');
run.onclick=async()=>{if(!text.value.trim()){text.focus();return;}run.disabled=true;result.textContent='正在整理…';try{const {suggestions}=await post('/studio/suggest',{type:field('type').value,text:text.value});showSuggestions(suggestions);}catch{result.textContent='暂时无法整理，请稍后重试，也可以继续手动填写。';}finally{run.disabled=false;}};
function showSuggestions(suggestions){
 result.replaceChildren();const picks=[];
 for(const [k,v] of Object.entries(suggestions)){const node=field(k);if(!node||typeof v!=='string'||node.value===v)continue;if(k==='tags'){for(const name of split(v)){if(split(tags.value).some(s=>s.toLowerCase()===name.toLowerCase()))continue;result.append(button('建议标签：'+name,()=>{if(!ready){status.textContent='标签列表未加载';return;}query.value=name;sync();query.focus();}));}continue;}
 const label=el('label'),check=el('input');check.type='checkbox';check.checked=!node.value;const display=x=>node.tagName==='SELECT'?(Array.from(node.options).find(o=>o.value===x)?.text||x):x;label.append(check,document.createTextNode((node.dataset.fieldLabel||node.labels?.[0]?.textContent?.trim().split('\n')[0]?.slice(0,16)||k)+(node.value?'：'+display(node.value)+' → ':'：')+display(v)));result.append(label);picks.push([check,node,v]);}
 if(picks.length)result.append(button('填入勾选字段',()=>{for(const [check,node,v] of picks)if(check.checked){node.value=v;node.dispatchEvent(new Event('input',{bubbles:true}));}result.replaceChildren(el('p','已填入表单，尚未保存。'));}));if(!result.childElementCount)result.textContent='没有可补充的字段。';
}
// Transfer only a deliberate form POST; never place the user's note in a URL or local storage.
text.addEventListener('keydown',event=>{if((event.metaKey||event.ctrlKey)&&event.key==='Enter'&&!event.isComposing){event.preventDefault();if(!run.disabled)run.click();}});
run.title='整理为字段（⌘ / Ctrl + Enter）';
const transfer=document.querySelector('#atlas-transfer');
if(transfer){
 const data=transfer.content.textContent;
 transfer.remove();
 text.closest('details').open=true;
 if(data)showSuggestions(JSON.parse(data));
 else run.click(); // Older workspace pages submit an explicit type without suggestions.
}
