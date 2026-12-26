const root=document.querySelector('#material-skill');
const el=id=>document.querySelector('#ms-'+id);
const file=el('file'),source=el('source'),form=el('template'),status=el('status'),report=el('review');
const rows=new Map();
let stamp,requestId=crypto.randomUUID(),epoch=0,busy=false;
const csrf=root.dataset.csrf;
const node=(tag,text)=>Object.assign(document.createElement(tag),{textContent:text});
function clear(){
 epoch++;rows.clear();stamp=null;proofs.replaceChildren();
 el('pages').replaceChildren();el('links').replaceChildren();
 report.textContent=status.textContent='';
}
function reset(){
 clear();file.value='';source.value='';form.reset();form.hidden=true;
 el('result').replaceChildren();el('upload').hidden=false;
}
function numbers(){
 const pages=new Set();
 for(const part of el('range').value.split(/[,，、]/)){
   const m=/^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
   if(!m)return [];
   const a=Number(m[1]),b=Number(m[2]||a);
   if(a<1||b>1000000||b<a||b-a>=60)return [];
   for(let i=a;i<=b;i++)pages.add(i);
   if(pages.size>60)return [];
 }
 return [...pages].sort((a,b)=>a-b);
}
async function post(path,data){
 const res=await fetch('/workspace/materials/'+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({...data,csrf}),cache:'no-store',redirect:'error'});
 if(res.status===403){reset();throw Error('登录已变化，请刷新页面。');}
 if(res.status===404){clear();throw Error('原件已删除或版本已变化，请重新选择。');}
 if(!res.ok)throw Error(res.status===429?'正在处理其他材料，请稍后重试。':'未能处理，请检查文件、页码或长度，或按页补录。');
 return res.json();
}
function add({page,text,warnings}){
 const prev=rows.get(page);
 if(prev?.dirty||prev?.check.checked)return;
 const box=node('article',''),label=node('label','原第 '+page+' 页');
 box.id='ms-page-'+page;
 const area=node('textarea',''),check=node('input',''),verify=node('label','已核实并选用');
 area.value=text;area.rows=4;area.maxLength=60000;
 check.type='checkbox';check.disabled=!text.trim();
 label.append(area);verify.prepend(check);
 const row={page,area,check,box,dirty:false};
 area.oninput=()=>{row.dirty=true;check.checked=false;check.disabled=!area.value.trim();};
 box.append(label,node('small',warnings.join(' ')),verify);
 rows.set(page,row);
}
function display(){
 const items=[...rows.values()].sort((a,b)=>a.page-b.page);
 el('pages').replaceChildren(...items.map(r=>r.box));
 el('links').replaceChildren(...items.map(r=>{
   const btn=node('button','第 '+r.page+' 页');
   btn.onclick=()=>r.area.focus();
   return btn;
 }));
 status.textContent='共 '+rows.size+' 页，已按原页号去重。';
}
function encode(f){
 return new Promise((resolve,reject)=>{
   const reader=new FileReader();
   reader.onload=()=>resolve(reader.result.split(',')[1]);
   reader.onerror=reject;
   reader.readAsDataURL(f);
 });
}
async function read(paste){
 if(busy)return;
 const pages=numbers(),first=el('first').valueAsNumber,f=file.files[0],version=epoch;
 if(!pages.length||!Number.isInteger(first)||first<1||pages[0]<first){status.textContent='请填写有效原页号，每次最多 60 页，不能小于起始页。';return;}
 if(new Set([...rows.keys(),...pages]).size>60){status.textContent='本批最多 60 页，请处理后移除本批材料再继续。';return;}
 busy=true;status.textContent='正在读取…';
 try{
   if(paste){
     stamp??={source:crypto.randomUUID(),version:crypto.randomUUID()};
     for(const page of pages)if(!rows.has(page))add({page,text:'',warnings:['请按原页粘贴文字并核实。']});
   }else{
     const [assetId,fileId,revision]=source.value.split(':');
     if(!assetId&&(!f||f.size>5*1024*1024))throw Error('请选择不超过 5 MiB 的文件，或改传节选、按页补录。');
     const input=assetId?{assetId,fileId,revision}:{filename:f.name,data:await encode(f)};
     if(epoch!==version)return;
     const result=await post('pages',{...input,pages,first});
     if(epoch!==version)return;
     stamp={source:result.source,version:result.version};
     result.pages.forEach(add);
   }
   display();
 }catch(e){status.textContent=e instanceof TypeError?'网络异常，请重试。':e.message;}
 finally{busy=false;}
}
el('read').onclick=()=>read(false);
el('paste').onclick=()=>read(true);
el('clear').onclick=()=>{clear();file.value='';source.value='';el('upload').hidden=false;status.textContent='已移除本页材料和选段，手填模板保留。';};
file.onchange=clear;
source.onchange=()=>{clear();file.value='';el('upload').hidden=!!source.value;};
el('first').onchange=clear;
// Page references are local review aids only. They are deliberately outside
// the draft payload and never become part of the shareable body.
const proofs=node('div','');
form.elements.steps.parentElement.after(proofs);
function stepEvidence(){
 const selected=[...rows.values()].filter(r=>r.check.checked);
 const prior=[...proofs.querySelectorAll('select')];
 proofs.replaceChildren();
 const steps=form.elements.steps.value.split('\n').filter(s=>s.trim());
 if(!steps.length)proofs.append(node('small','尚缺步骤。每行写一个动作，再对照已核实原页。'));
 steps.slice(0,60).forEach((text,i)=>{
   const label=node('label','步骤 '+(i+1)+' · 本次核对来源（不随稿保存）');
   const select=node('select','');
   select.append(new Option('请选择原页',''));
   for(const row of selected)select.append(new Option('第 '+row.page+' 页',String(row.page)));
   if(prior[i]?.dataset.step===text)select.value=prior[i].value;
   select.dataset.step=text;
   const jump=node('button','查看原页');
   jump.type='button';jump.onclick=()=>rows.get(Number(select.value))?.area.focus();
   label.append(select);proofs.append(label,jump);
 });
}
form.elements.steps.addEventListener('input',stepEvidence);
el('pages').addEventListener('input',()=>{report.textContent='';});
el('pages').addEventListener('change',()=>{if(!form.hidden)stepEvidence();});
function verified(){
 const items=[...rows.values()].sort((a,b)=>a.page-b.page);
 const pages=items.filter(r=>r.check.checked).map(r=>({page:r.page,text:r.area.value.trim()}));
 const missing=items.filter(r=>!r.check.checked).map(r=>r.page);
 report.textContent=missing.length?'未核实的第 '+missing.join('、')+' 页不会使用。':'';
 if(!pages.length){report.textContent+='请先核实至少一页。';return;}
 if(pages.reduce((sum,r)=>sum+r.text.length,0)>60000){report.textContent='已选内容超过 6 万字，请分批选择。';return;}
 return pages;
}
el('next').onclick=()=>{
 if(!verified())return;
 form.hidden=false;stepEvidence();form.elements.title.focus();
};
el('ai').onclick=()=>{
 const pages=verified();
 if(!pages||busy)return;
 const transfer=document.createElement('form');
 transfer.method='post';transfer.action='/workspace/extract';
 for(const [name,value] of Object.entries({csrf,...stamp,pages:JSON.stringify(pages)})){
   transfer.append(Object.assign(document.createElement('input'),{type:'hidden',name,value}));
 }
 document.body.append(transfer);transfer.submit();transfer.remove();
};
form.oninput=()=>{requestId=crypto.randomUUID();el('result').replaceChildren();};
form.onsubmit=async event=>{
 event.preventDefault();
 if(busy)return;
 if(!verified()){report.tabIndex=-1;report.focus();return;}
 const data=Object.fromEntries(new FormData(form)),result=el('result'),button=form.querySelector('button');
 const version=epoch,attempt=requestId;
 busy=button.disabled=true;
 result.textContent='正在保存…';
 try{
   const {id}=await post('draft',{...data,requestId:attempt});
   if(epoch!==version||attempt!==requestId)return;
   result.textContent=(data.steps.trim()?'':'缺少步骤，请继续补齐。')+'已保存私有草稿。';
   result.append(Object.assign(node('a','打开工作稿'),{href:'/workspace/'+id}));
 }catch(e){result.textContent=e instanceof TypeError?'网络异常，请重试保存。':e.message;}
 finally{busy=button.disabled=false;}
};
// Hide before BFCache capture. Never restore extracted content across a session change.
window.addEventListener('pagehide',()=>{reset();root.hidden=true;});
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload();});
document.addEventListener('visibilitychange',async()=>{
 root.hidden=true;
 if(document.hidden)return;
 try{
   const current=await fetch('/assistant/bootstrap',{cache:'no-store'}).then(r=>r.json());
   if(current.csrf!==csrf||source.value){reset();location.reload();return;}
   root.hidden=document.hidden;
 }catch{reset();location.reload();}
});
