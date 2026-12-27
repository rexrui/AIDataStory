import {digest} from '../identity/security.js';
import {contentFrom,validate,type Form} from './model.js';

export class SourceError extends Error {
 constructor(readonly status:number,message:string){super(message);}
}
export function invalid(message='请检查来源类型、许可和输入字段。'):never{
 throw new SourceError(400,message);
}
export function only(value:unknown,keys:string[]):asserts value is Form{
 if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!keys.includes(key)))invalid();
}
function string(value:unknown,max:number,optional=false){
 if(optional&&value===undefined)return '';
 if(typeof value!=='string'||value.length>max||/[\0\p{Cs}]/u.test(value))invalid();
 return value.trim();
}
const sha=/^[a-f0-9]{40}$/;
const allowed=['MIT','Apache-2.0','BSD-2-Clause','BSD-3-Clause','CC0-1.0'];
const segment=/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,99}$/u;
const unavailable=():never=>{throw new SourceError(422,'无法读取该公开提交中的 Markdown 文件，请核对目录、文件和访问权限。');};
const fileLimit=160*1024;
let pendingReads=0;

async function readObject(repo:string,type:'commits'|'trees'|'blobs',id:unknown,signal:AbortSignal){
 if(typeof id!=='string'||!sha.test(id))return unavailable();
 const response=await fetch('https://api.github.com/repos/'+repo+'/git/'+type+'/'+id,{
  method:'GET',headers:{accept:'application/vnd.github+json','user-agent':'AIDataStory-source-reader'},
  credentials:'omit',redirect:'error',signal
 });
 if(!response.ok||!response.body){
  await response.body?.cancel();
  if(response.status===403||response.status===429)throw new SourceError(503,'GitHub 暂时无法提供该文件，请稍后重试。');
  return unavailable();
 }
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];
 let size=0;
 try{
  for(;;){
   const next=await reader.read();
   if(next.done)break;
   size+=next.value.length;
   if(size>1024*1024)return unavailable();
   chunks.push(next.value);
  }
 }finally{await reader.cancel().catch(()=>{});}
 const data=JSON.parse(Buffer.concat(chunks).toString('utf8'));
 if(data?.sha!==id)return unavailable();
 return data;
}

// Walk just the named directory via immutable Git objects. Never follow a
// symlink, submodule, redirect or a download URL returned by a repository.
async function github(repo:string,commit:string,dirs:string[],filename:string){
 if(pendingReads>=4)throw new SourceError(503,'来源读取繁忙，请稍后重试。');
 const signal=AbortSignal.timeout(12000);
 pendingReads++;
 try{
  const root=await readObject(repo,'commits',commit,signal);
  let id=root.tree?.sha;
  for(const [index,name] of [...dirs,filename].entries()){
   const tree=await readObject(repo,'trees',id,signal);
   if(tree.truncated!==false||!Array.isArray(tree.tree))return unavailable();
   const item=tree.tree.find((v:Form)=>v.path===name);
   if(!item||item.type!=='tree'&&item.type!=='blob')return unavailable();
   if(index<dirs.length){
    if(item.type!=='tree'||item.mode!=='040000')return unavailable();
   }else if(item.type!=='blob'||item.mode!=='100644'||item.size>fileLimit)return unavailable();
   id=item.sha;
  }
  const blob=await readObject(repo,'blobs',id,signal);
  if(blob.encoding!=='base64'||typeof blob.content!=='string'||blob.size>fileLimit)return unavailable();
  const bytes=Buffer.from(blob.content,'base64');
  if(bytes.length!==blob.size||bytes.toString('base64')!==blob.content.replace(/\s/g,''))return unavailable();
  return new TextDecoder('utf-8',{fatal:true}).decode(bytes);
 }catch(error){
  if(error instanceof SourceError)throw error;
  throw new SourceError(503,'GitHub 文件读取失败，请稍后再试。');
 }finally{pendingReads--;}
}

// Only explicit, unambiguous metadata at the top of this file is supported.
// Prose, code examples and caller-provided repository licenses are not proof.
function declaration(text:string){
 const header=/^---\r?\n([\s\S]{1,4096}?)\r?\n---(?:\r?\n|$)/.exec(text)?.[1];
 const fields=header?.split(/\r?\n/).filter(s=>/^license\s*:/i.test(s));
 if(!fields?.length&&!/^SPDX-License-Identifier:/i.test(text))return;
 const value=header?(fields?.length===1?fields[0].split(':').slice(1).join(':').trim():'')
  :/^SPDX-License-Identifier:[ \t]*([A-Za-z0-9.-]+)[ \t]*(?:\r?\n|$)/.exec(text)?.[1];
 return value&&allowed.includes(value)?value:'unknown';
}

export async function readSource(input:Form,web=false){
 const {kind}=input;
 const common=['kind','filename','note','title'];
 const name=string(input.filename,100);
 if(!segment.test(name)||!name.toLowerCase().endsWith('.md'))invalid('请选择一个 Markdown 文件，不要提交本机路径。');
 const note=string(input.note,800,true);
 const method=string(input.title,120,true);
 if(/[\p{Cc}]/u.test(method))invalid();
 let text='',license='',source='',origin='',version='';
 if(kind==='github'){
  only(input,[...common,'repo','directory','commit']);
  const repo=string(input.repo,140),commit=string(input.commit,40),dir=string(input.directory,120);
  const dirs=web&&!dir?[]:dir.split('/');
  if(!/^[a-z\d][a-z\d-]{0,38}\/[a-z\d_-][a-z\d._-]{0,99}$/i.test(repo)||!sha.test(commit)
   ||dirs.length>6||dirs.some(s=>!segment.test(s)||s!==s.trim()))invalid('请指定 GitHub 仓库、40 位提交 SHA 和一个子目录。');
  const path=[...dirs,name].map(encodeURIComponent).join('/');
  source='https://github.com/'+repo+'/blob/'+commit+'/'+path;
  if(source.length>240)invalid('来源链接过长，请缩短路径。');
  origin='github:'+repo.toLowerCase()+'/'+path;
  text=await github(repo,commit,dirs,name);
  license=declaration(text)??'unknown';
  version=commit;
 }else if(kind==='local'){
  only(input,[...common,'license','text']);
  const declared=string(input.license,120,true);
  license=declared==='own'||allowed.includes(declared)?declared:'unknown';
  if(license!=='unknown'){
   text=string(input.text,40000);
   const fileLicense=declaration(text);
   if(fileLicense&&fileLicense!==license)invalid('所选许可与文件声明不一致，请核实后重试。');
  }
  origin='local:'+name;
  source=license==='unknown'?'本机 Markdown':'本机 · '+name;
  version=digest(text||note);
 }else return invalid();
 if(/[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f]/u.test(text)||/^\s*(?:%PDF-|GIF8[79]a|%![Pp][Ss]-Adobe-)/.test(text))
  invalid('仅可导入 UTF-8 Markdown 文本。');
 const mode=license==='unknown'?'note':'text';
 if(mode==='note'&&text&&text.trim()===note)invalid('许可不明时请使用自写笔记。');
 if(mode==='note'&&kind==='local'&&!note)invalid('许可不明的本机文件仅可保存自写笔记，请先填写。');
 const body=mode==='text'?text.trim():note;
 if(mode==='text'&&!body)invalid('文件正文为空。');
 const title=method||(mode==='note'?'来源笔记':name.replace(/\.md$/i,''));
 const content=contentFrom('skill',{source,license,title,body,summary:mode==='text'?note:''});
 const error=validate('skill',content,false);
 if(error)invalid(error);
 return {mode,content,origin:digest(JSON.stringify([origin,method,mode])),version:digest(version)};
}

// Resolve human-facing URLs once. Preview and save still re-read the pinned tree.
export async function resolveLink(link:unknown){
 const url=string(link,500);
 const match=/^https:\/\/github\.com\/([a-z\d][a-z\d-]{0,38}\/[a-z\d_-][a-z\d._-]{0,99})(?:\/(blob|tree)\/([a-z\d_.-]{1,100})(?:\/([^?#]*))?)?\/?(?:[?#].*)?$/i.exec(url);
 if(!match)invalid('请粘贴公开 GitHub 仓库、目录或 Markdown 文件链接。');
 const [,repo,kind,ref='HEAD',path='']=match;
 const parts=path.replace(/\/$/,'').split('/').filter(Boolean);
 try{for(const [i,part] of parts.entries())parts[i]=decodeURIComponent(part);}
 catch{invalid();}
 if(!segment.test(ref)||parts.some(part=>!segment.test(part)))invalid();
 const filename=kind==='blob'?parts.pop():'SKILL.md';
 if(!filename||!filename.toLowerCase().endsWith('.md')||parts.length>6)invalid('请指定 Markdown 文件或包含 SKILL.md 的目录。');
 let commit=ref;
 if(!sha.test(ref)){
  if(pendingReads>=4)throw new SourceError(503,'来源读取繁忙，请稍后重试。');
  pendingReads++;
  try{
   const result=await fetch('https://api.github.com/repos/'+repo+'/commits/'+ref,{
    credentials:'omit',redirect:'error',signal:AbortSignal.timeout(8000),
    headers:{accept:'application/vnd.github.sha','user-agent':'AIDataStory-source-reader'}});
   if(!result.ok||!result.body)return unavailable();
   const reader=result.body.getReader();
   try{
    commit='';
    while(commit.length<=42){
     const next=await reader.read();
     if(next.done)break;
     commit+=Buffer.from(next.value).toString('ascii');
    }
    commit=commit.trim();
    if(!sha.test(commit))return unavailable();
   }finally{await reader.cancel().catch(()=>{});}
  }catch{throw new SourceError(422,'找不到公开版本，请检查链接或使用固定提交的文件链接。');}
  finally{pendingReads--;}
 }
 return {kind:'github',repo,commit,directory:parts.join('/'),filename};
}
