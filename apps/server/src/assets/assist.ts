import type {FastifyInstance,FastifyRequest} from 'fastify';
import {captureChat} from './capture-chat.js';
import type {Db} from '../db.js';
import type {Profile} from '../identity/store.js';
import {esc,page} from '../identity/views.js';
import {equalHex} from '../identity/security.js';
import {fields,contentFrom,contentKeys,subtypes,uuid as uuidPattern,type AssetType,type Content} from './model.js';
import {listCandidates,listAdminRows,adminSetStatus,renameTag,createSharedWord,TagPolicyError,type AdminTagRow} from '../tags/store.js';
export const arkEndpoint='https://ark.cn-beijing.volces.com/api/v3/responses';
export const arkModel='doubao-seed-2-1-lite-260915';
export const tagName=(v:string)=>v.trim().replace(/\s+/gu,' ');
export const splitTags=(v:string)=>[...new Map(v.split(/[,，、]/).map(tagName).filter(Boolean).map(s=>[s.toLowerCase(),s])).values()];
// Apply the same publication guard to browser and machine writes. Tag identity,
// disable state and name resolution live in src/tags/store.ts and run in the
// write transaction; this guard never rewrites the author's original tag text.
export async function checkSubmission(_db:Db,content:Content,publish:boolean,_previous?:Content){
 const materials=content.materials??[];
 if(publish&&[...Object.values(content),JSON.stringify(materials.filter(m=>m.access==='follow'))].some(v=>typeof v==='string'&&/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bads_[a-fA-F0-9]{64}|\b(?:gh[pousr]_|github_pat_|sk-[A-Za-z0-9]{8})[A-Za-z0-9_-]{16,}|\bAKIA[A-Z0-9]{16}\b)/.test(v)))return '检测到疑似私钥或访问凭证，请移除敏感内容后再公开。';
 if(content.tags){const names=splitTags(content.tags);
   if(names.some(x=>x.length>40))return '每个标签最多 40 个字符。';
 }
 return '';
}
const valid=(s:string)=>!!s&&s.length<=40&&!/[,，、\p{Cc}]/u.test(s);
// Both model output and the subsequent form transfer are untrusted.
export function filterSuggestions(type:AssetType,input:unknown,note:string,topics:{id:string}[]){
 if(!input||typeof input!=='object'||Array.isArray(input))throw Error();
 const allowed=contentKeys(type).filter(k=>k!=='license'&&k!=='releaseNote');
 const clean=contentFrom(type,Object.fromEntries(allowed.map(k=>[k,(input as Record<string,unknown>)[k]])));
 return Object.fromEntries(allowed.filter(k=>{
   const v=clean[k];
   if(!v||v.length>fields[k])return false;
   if(k==='topic')return topics.some(t=>t.id===v);
   if(k==='subtype')return Object.hasOwn(subtypes,v);
   if(k==='source'||k==='url')return /^https?:\/\//i.test(v)&&note.includes(v);
   return true;
 }).map(k=>[k,clean[k]]));
}
export function assist(app:FastifyInstance,db:Db,ctx:(r:FastifyRequest)=>Promise<{actor?:Profile|null,csrf:string}>){

 // IB-21: the candidate library is platform-wide and shared by every account.
 app.get('/studio/tags',async(r,p)=>{const {actor}=await ctx(r);if(!actor)return p.code(403).send();return {items:await listCandidates(db,actor.id)};});
 // Explicit creation of an unbound platform word: it stays in the shared library
 // even if the edit is cancelled and no asset references it yet.
 app.post('/studio/tags',async(r,p)=>{
   const {actor,csrf}=await ctx(r),b=r.body as Record<string,unknown>;
   if(!actor||!equalHex(String(b?.csrf??''),csrf))return p.code(403).send();
   try{
     const result=await createSharedWord(db,String(b?.name??''));
     if('disabled' in result)return p.code(409).send({error:{code:'TAG_DISABLED',message:'该平台标签已停用，不能新增。'}});
     return {id:result.id,name:result.name,scope:'public'};
   }catch(e){
     if(e instanceof TagPolicyError)return p.code(400).send({error:{code:e.code,message:e.message}});
     throw e;
   }
 });
 app.get('/admin/tags',async(r,p)=>{
   const {actor,csrf}=await ctx(r);if(actor?.role!=='admin')return p.code(403).send();
   const rows=await listAdminRows(db);
   const token='<input type="hidden" name="csrf" value="'+esc(csrf)+'">';
   const q=r.query as {saved?:string;error?:string};
   const notice=q.saved==='rename'?'已更新平台展示名与规范名，资产原文和历史修订不变。'
     :q.saved==='on'?'平台标签已启用。'
     :q.saved==='off'?'平台标签已停用：旧关联保留，新增关联会被拒绝。'
     :q.error==='duplicate'?'改名失败：已存在相同规范名的平台标签（HTTP 409），请换一个名称。'
     :q.error==='1'?'操作无效：标签不存在或已隔离待核。':'';
   const governable=rows.filter(t=>t.governable);
   const isolated=rows.filter(t=>!t.governable);
   const renderRow=(t:AdminTagRow)=>`<details data-search="${esc((t.display_name+' '+t.canonical).toLowerCase())}"><summary><strong>#　${esc(t.display_name)}</strong><span>${t.public_refs} 条当前公开引用 · ${t.status==='active'?'启用':t.status==='disabled'?'已停用':'已隔离'}</span></summary>
 ${t.governable?`<form method="post">${token}<input type="hidden" name="id" value="${t.id}"><input name="name" maxlength="40" aria-label="新的平台展示名" placeholder="新的平台展示名" value="${esc(t.display_name)}"><button name="op" value="rename">改名</button><button name="op" value="${t.status==='active'?'off':'on'}">${t.status==='active'?'停用':'启用'}</button></form>
 <small>词库全平台共用，不显示创建者与私有引用；改名同步规范名，只影响公共展示与候选，资产保存原文、私稿和历史修订不变。停用后已有引用保留，新增关联被拒。</small>`
 :'<small>隔离历史词保持隔离，不进入候选与唯一规范名，待人工核对。</small>'}</details>`;
   return p.type('text/html').send(page('标签管理',`<section class="tag-library"><header><div><strong>平台标签治理</strong><p>${governable.length} 个启用/停用词 · ${isolated.length} 个隔离待核 · 词库全平台共享（含未绑定、草稿和私有稿用词），管理员只治理名称与启停；页面仅显示当前公开引用计数，不暴露资产或作者身份。</p></div>
 <input type="search" aria-label="搜索标签" placeholder="搜索标签" hidden></header>
 <p role="status" hidden>未找到标签</p>
 ${notice?`<p class="tag-admin-notice" role="status">${esc(notice)}</p>`:''}
 ${governable.map(renderRow).join('')||'<p>尚无平台标签。</p>'}
 ${isolated.length?`<h2>隔离待核（${isolated.length}）</h2>${isolated.map(renderRow).join('')}`:''}
 </section>`,actor,csrf,'<script type="module" src="/tag-library.mjs"></script>'));
 });
 app.post('/admin/tags',async(r,p)=>{
   const {actor,csrf}=await ctx(r),b=r.body as Record<string,string>;
   if(actor?.role!=='admin'||!equalHex(b?.csrf??'',csrf))return p.code(403).send();
   const id=String(b.id??'');
   if(!uuidPattern.test(id))return p.redirect('/admin/tags?error=1',303);
   if(b.op==='on'||b.op==='off'){
     const ok=await adminSetStatus(db,id,b.op==='on'?'active':'disabled');
     return p.redirect('/admin/tags?'+(ok?'saved='+b.op:'error=1'),303);
   }
   if(b.op==='rename'){
     const result=await renameTag(db,id,String(b.name??''));
     if(result.ok)return p.redirect('/admin/tags?saved=rename',303);
     if(result.reason==='duplicate')return p.code(409).type('text/html').send(page('标签名称冲突','<section class="tag-library"><p class="tag-admin-notice" role="alert">已存在相同规范名的平台标签，本次改名未生效（HTTP 409）。</p><p><a class="secondary" href="/admin/tags">返回标签管理</a></p></section>',actor,csrf,'<script type="module" src="/tag-library.mjs"></script>'));
     return p.redirect('/admin/tags?error=1',303);
   }
   return p.redirect('/admin/tags?error=1',303);
 });
 app.post('/studio/suggest',{bodyLimit:24576},async(r,p)=>{
   const {actor,csrf}=await ctx(r),b=r.body as Record<string,string>;
   if(!actor||typeof b?.csrf!=='string'||!equalHex(b.csrf,csrf))return p.code(403).send();
   return p.code(403).send({error:{code:'ASSIST_UNAVAILABLE'}});
 });
 captureChat(app,db,ctx);
}
