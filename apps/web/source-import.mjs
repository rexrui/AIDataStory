const root=document.querySelector('[data-import]');
const get=attr=>root.querySelector('[data-'+attr+']');
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
const link=(href,text)=>Object.assign(node('a',text),{href});
const load=get('load'),lookup=load.querySelector('button');
const asset=load.elements.asset,recent=load.elements.recent;
let loading=false,epoch=0;
const kinds={depends:'依赖',calls:'调用',alternative:'替代'};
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

  throw Error(data?.error?.message||'暂时无法读取，请重新核对。');
 }
 return data;
}
function errorAt(el,error){
 el.textContent=error.message;
 el.focus();
}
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
   direction.append(link(item.href.replace(/^\/workspace\//,'/assets/'),item.title));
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
 load.reset();choose('');
 recent.replaceChildren();
}
const requested=new URLSearchParams(location.search).get('asset');
if(requested){choose(requested);void showLinks();}
// The account guard in the shell revalidates the session. Drop all stale
// comparisons and relationship labels when the user returns to this page.
function invalidate(){
 epoch++;

 get('links').replaceChildren();get('link-status').replaceChildren();
}
document.addEventListener('visibilitychange',()=>{if(document.hidden)invalidate();});
window.addEventListener('pagehide',clearSensitive);
