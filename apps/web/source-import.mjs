const root=document.querySelector('[data-import]');
const get=attr=>root.querySelector('[data-'+attr+']');
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const link=(href,text)=>Object.assign(node('a',text),{href});
const form=get('source'),load=get('load'),save=get('save'),rights=get('rights');
const preview=form.querySelector('button'),lookup=load.querySelector('button');
const asset=load.elements.asset,recent=load.elements.recent;
const fields={source:'来源',license:'许可',title:'名称',body:'正文',summary:'笔记'};
const kinds={depends:'依赖',calls:'调用',alternative:'替代'};
let current,loading=false,reviewing=false,epoch=0;

function reset(){
 current=undefined;
 rights.checked=false;
 save.disabled=true;
 get('empty').hidden=false;
 get('review').hidden=get('compare').hidden=true;
 for(const name of ['result','summary','compare','error','status'])get(name).replaceChildren();
}
function configure(){
 const local=form.elements.kind.value==='local';
 get('github').hidden=get('github').disabled=local;
 get('local').hidden=get('local').disabled=!local;
 const notes=form.elements.license.value==='unknown';
 form.elements.note.required=local&&notes;
 get('local-hint').textContent=notes?'许可不明时正文留在本机，只向本站提交文件名和自写笔记。':
  '点击预览会把所选文件的纯文本交给本站查重。请先去除凭据和个人信息。';
}
async function post(path,body){
 const writing=path==='save'||path==='confirm';
 let response;
 try{
  response=await fetch('/workspace/import/'+path,{
   method:'POST',headers:{'Content-Type':'application/json'},cache:'no-store',redirect:'error',
   body:JSON.stringify({...body,csrf:root.dataset.csrf}),signal:AbortSignal.timeout(20000)
  });
 }catch{
  throw Error(writing?'暂时无法确认结果。请先核对我的资产或关系，再重试同一次操作。':'暂时无法读取，请检查连接后重试。');
 }
 if(response.status===403){
  clearSensitive();
  throw Error('登录状态已变化，请刷新页面。');
 }
 const data=await response.json().catch(()=>null);
 if(!response.ok||!data){
  if(response.status===409)reset();
  throw Error(data?.error?.message||'暂时无法读取，请重新核对。');
 }
 return data;
}
function errorAt(el,error){
 el.textContent=error.message;
 el.focus();
}
async function source(){
 const {markdown,...values}=Object.fromEntries(new FormData(form));
 if(values.kind==='local'){
  values.filename=markdown.name;
  if(!/\.md$/i.test(markdown.name)||!markdown.size||markdown.size>160*1024)
   throw Error('请选择非空、最多 160 KiB 的 .md 文件。');
  if(values.license!=='unknown'){
   try{values.text=new TextDecoder('utf-8',{fatal:true}).decode(await markdown.arrayBuffer());}
   catch{throw Error('无法读取文件，请选择 UTF-8 编码的 Markdown。');}
   if(!values.text.trim()||values.text.length>40000||/[\x00-\x08\x0b\x0e-\x1f]/.test(values.text)||/^\s*%PDF-/.test(values.text))
    throw Error('请使用 1–40000 字的 Markdown 正文，演示文稿和 PDF 请从材料入口处理。');
  }
 }
 return values;
}
function showReview(input,data){
 const summary=get('summary'),compare=get('compare');
 current={...input,review:data.review};
 get('empty').hidden=true;
 get('review').hidden=compare.hidden=false;
 const existing=data.change==='existing';
 const status=existing?'同一版本已导入，本次打开已有稿。':data.previous?'另存新版，保留当前工作稿。':'新建个人草稿。';
 const license=data.license==='own'?'本人原创':data.license==='unknown'?'许可不明，仅存来源和自写笔记':data.license;
 summary.append(node('strong',status),node('p','许可 · '+license),node('p','来源 · '+data.source));
 if(data.previous){
  const changes=data.changed.map(key=>fields[key]).join('、');
  summary.append(node('p',changes?'差异字段 · '+changes:'内容一致'));
 }
 if(data.similar.length){
  summary.append(node('h3','相似内容，仅供比对'));
  for(const item of data.similar){
   const a=link(item.href,item.title+' · '+item.reason);
   a.target='_blank';a.rel='noopener noreferrer';summary.append(a);
  }
 }
 const render=(heading,item)=>{
  const panel=node('section','');
  panel.append(node('h3',heading+' · '+item.title),node('p',item.source+' · '+(item.license==='own'?'本人原创':item.license==='unknown'?'许可不明':item.license)));
  if(item.summary)panel.append(node('p',item.summary));
  const text=node('pre',item.body||'无正文');
  text.tabIndex=0;
  panel.append(text);
  return panel;
 };
 if(data.previous)compare.append(render('已有稿',data.previous));
 compare.append(render(data.mode==='note'?'仅存笔记':'待导入',data));
 rights.parentElement.hidden=existing;
 save.disabled=!existing;
 save.textContent=existing?'打开已有稿':data.previous?'确认另存私稿':'确认保存私稿';
 compare.tabIndex=-1;
 compare.focus();
}
function busy(value){
 reviewing=value;
 form.inert=value;
 rights.disabled=get('cancel').disabled=value;
 save.disabled=value||!current||(!rights.checked&&!rights.parentElement.hidden);
}
form.addEventListener('input',()=>{reset();configure();});
form.addEventListener('change',()=>{reset();configure();});
get('cancel').onclick=()=>{reset();preview.focus();};
rights.onchange=()=>{save.disabled=!rights.checked;};
form.onsubmit=async event=>{
 event.preventDefault();
 if(reviewing)return;
 reset();busy(true);
 const start=epoch;
 preview.textContent='正在比较…';
 try{
  const input=await source();
  if(start!==epoch)return;
  const data=await post('preview',input);
  if(start===epoch)showReview(input,data);
 }catch(error){errorAt(get('error'),error);}
 finally{busy(false);preview.textContent='预览并比较';}
};
save.onclick=async()=>{
 if(reviewing||!current||save.disabled)return;
 const start=epoch,caption=save.textContent;
 busy(true);save.textContent='正在核对…';
 get('error').replaceChildren();
 try{
  const data=await post('save',{...current,confirm:true,rights:true});
  if(start!==epoch)return;
  reset();
  const id=data.asset_id;
  get('empty').hidden=true;
  if(!Array.from(recent.options).some(option=>option.value===id)){
   recent.add(new Option(data.reused?'已有工作稿':'刚保存的私稿',id),1);
  }
  const next=link('/workspace/'+id,data.reused?'查看已有稿':'继续编辑私稿');
  get('result').append(node('h3',data.reused?'已找到同版工作稿':'已保存，仅自己可见'),next);
  next.focus();
  choose(id);
  await showLinks();
 }catch(error){errorAt(get('error'),error);}
 finally{busy(false);save.textContent=caption;}
};
function choose(id){
 recent.value=id;
 if(!recent.value)recent.selectedIndex=0;
 get('by-id').hidden=!!recent.value;
 asset.value=id;
 get('links').replaceChildren();
 get('link-status').replaceChildren();
 get('link-error').replaceChildren();
}
recent.onchange=()=>choose(recent.value);
asset.oninput=()=>get('links').replaceChildren();
load.onsubmit=event=>{event.preventDefault();void showLinks();};
async function showLinks(selected){
 if(loading||!asset.value)return;
 const start=epoch,id=asset.value.trim();
 const list=get('links'),status=get('link-status');
 loading=load.inert=true;
 lookup.disabled=true;
 status.textContent=selected?'正在确认…':'正在核对关系…';
 list.replaceChildren();get('link-error').replaceChildren();
 try{
  let data;
  if(selected){
   const {target,kind,revision,targetRevision}=selected;
   data=await post('confirm',{asset:id,target,kind,revision,targetRevision,confirm:true});
  }else data=await post('relations',{asset:id});
  if(start!==epoch||asset.value.trim()!==id)return;
  const all=[...data.suggested,...data.confirmed];
  status.textContent=all.length?(selected?'确认成功。':'')+'仅显示两端仍可访问的关系。':'没有明确依据或已确认的关系。';
  for(const item of all){
   const row=node('article',''),pending=item.status==='suggested';
   row.append(node('strong',pending?'待确认建议':item.shared?'已确认 · 已共享':'已确认 · 仅自己'));
   const direction=node('p',data.title+' → '+kinds[item.kind]+' → ');
   direction.append(link(item.href,item.title));
   row.append(direction,node('p','依据 · '+item.evidence));
   if(pending){
    const button=node('button','确认私人关系');
    button.className='secondary';button.onclick=()=>showLinks(item);
    row.append(button);
   }
   list.append(row);
  }
 }catch(error){status.textContent='';errorAt(get('link-error'),error);}
 finally{loading=load.inert=false;lookup.disabled=false;}
}
function clearSensitive(){
 epoch++;
 form.reset();load.reset();reset();configure();choose('');
 recent.replaceChildren();
}
configure();
const requested=new URLSearchParams(location.search).get('asset');
if(requested){choose(requested);void showLinks();}
// The account guard in the shell revalidates the session. Drop all stale
// comparisons and relationship labels when the user returns to this page.
function invalidate(){
 epoch++;
 reset();
 get('links').replaceChildren();get('link-status').replaceChildren();
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)invalidate();});
window.addEventListener('pagehide',clearSensitive);
