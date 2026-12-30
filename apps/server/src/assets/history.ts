import {readFile} from 'node:fs/promises';
import type {FastifyInstance,FastifyRequest} from 'fastify';
import type {Db} from '../db.js';
import type {Profile} from '../identity/store.js';
import {equalHex} from '../identity/security.js';
import {page,esc} from '../identity/views.js';
import {readTopics} from '../discovery/store.js';
import {draftFor} from './documents.js';
import type {AttachmentStorage} from './files.js';
import {cleanRich} from './rich-content.js';
import {own,revision,revisions,restore,snapshots,privateCopy,differences,HistoryError,requireValid,type Snapshot} from './revisions.js';

const names:Record<string,string>={title:'名称',summary:'用途',body:'正文',topic:'主题',tags:'标签',source:'来源',license:'许可',subtype:'工具类型',url:'入口',
 permissions:'权限',dependencies:'依赖',risks:'风险',goal:'目标',bounds:'能力边界',audience:'适用人群',workflow:'流程',releaseNote:'版本说明',experience:'体验包',files:'附件',materials:'引用资料'};
const stamp=(s:Snapshot)=>new Date(s.created_at).toLocaleString('sv-SE',{timeZone:'Asia/Shanghai'});
const head='<link rel="stylesheet" href="/history.css"><script type="module" src="/history.mjs"></script>';
const hidden=(name:string,value:string)=>`<input type="hidden" name="${name}" value="${esc(value)}">`;
function value(s:Snapshot,key:string,topics:Map<string,string>){
 const scope=(v:string)=>v==='private'?'仅自己':'跟随资产';
 if(key==='experience')return s.experience?[s.experience.path,s.experience.data,s.experience.files+' 个文件',s.experience.sha256].join(' · '):'';
 if(key==='files')return s.files.map(f=>f.name+' · '+f.size+' B · '+scope(f.access)+' · '+f.id.slice(0,8)).join('\n');
 if(key==='materials')return s.materials.map(m=>m.title+' · '+m.href+' · '+scope(m.access)).join('\n');
 if(key==='topic')return topics.get(s.fields.topic)||s.fields.topic;
 return s.fields[key];
}
function pair(left:Snapshot,right:Snapshot,topics:Map<string,string>,historical:boolean){
 const changed=differences(left,right).map(d=>d.field);
 const show=(s:Snapshot,key:string)=>{
   const v=value(s,key,topics);
   const html=key==='body'&&s.html?'<div class="history-rich">'+cleanRich(s.html).replace(/<img[^>]*>/g,'[图片]')+'</div>':'<pre>'+esc(v||'（空）')+'</pre>';
   return v.length>420?'<details><summary>展开全文 · '+v.length+' 字</summary>'+html+'</details>':html;
 };
 function field(k:string){
   const action=!changed.includes(k)?'未变化':!value(right,k,topics)?'将移除':!value(left,k,topics)?'新增':k==='body'&&right.fields.body===left.fields.body?'格式变化':'修改';
   return `<div class="history-field"><strong>${names[k]}</strong> · ${action}<div class="revision-pair"><div><small>${historical?stamp(left):'当前工作版'}</small>${show(left,k)}</div><div><small>${historical?'':'恢复后 · '}${stamp(right)}</small>${show(right,k)}</div></div></div>`;
 }
 const same=[...Object.keys(right.fields),...(right.experience?['experience']:[]),'files','materials'].filter(k=>!changed.includes(k));
 return {label:changed.length?'变更：'+changed.map(k=>names[k]).join('、'):'内容相同',changed:!!changed.length,
   html:changed.map(field).join('')+'<details><summary>查看全部字段 · '+same.length+' 项未变化</summary>'+same.map(field).join('')+'</details>'};
}
export function historyRoutes(app:FastifyInstance,db:Db,context:(r:FastifyRequest)=>Promise<{actor?:Profile|null;csrf:string}>,origins:ReadonlySet<string>,files?:AttachmentStorage){
 for(const ext of ['css','mjs'])app.get('/history.'+ext,async(_,p)=>p.type(ext==='css'?'text/css':'text/javascript').send(await readFile(new URL('../../../web/history.'+ext,import.meta.url))));
 const path='/workspace/:id/history';
 for(const write of [false,true])app.route({method:write?'POST':'GET',url:path+(write?'/restore':''),bodyLimit:8192,handler:async(req,p)=>{
   const {actor,csrf}=await context(req);
   if(!actor)return p.code(404).send();
   const {id}=req.params as {id:string},url='/workspace/'+id;
   const body=req.body as Record<string,string>,q=req.query as Record<string,string>;
   const render=(html:string,status=200)=>p.code(status).type('text/html').send(page('历史版本','<section class="revision-list history" data-account="'+actor.id+'">'+html+'</section>',actor,csrf,head));
   try{
     if(write){
       if(typeof body?.csrf!=='string'||!equalHex(body.csrf,csrf))return p.code(403).send();
       requireValid(Object.keys(body).every(k=>['csrf','revision','version','confirm','confirm_duplicate'].includes(k))&&
         body.confirm==='1'&&typeof body.revision==='string'&&typeof body.version==='string'&&/^[1-9]\d*$/.test(body.version));
       await restore(db,actor.id,id,body.revision,Number(body.version),origins,files,body.confirm_duplicate);
       return p.redirect(url+'?restored=1',303);
     }
     const a=await own(db,actor.id,id);
     requireValid(Object.keys(q).every(k=>['offset','revision','against'].includes(k))&&Object.values(q).every(v=>typeof v==='string'));
     const offset=Number(q.offset??0);
     const {rows,next_cursor}=await revisions(db,id,10,offset);
     const selection=q.revision===undefined?rows:[await revision(db,id,q.revision)];
     const [left,...items]=await snapshots(db,actor.id,a,[await revision(db,id,q.against??a.working_revision_id),...selection],origins);
     const topics=new Map((await readTopics(db)).map(t=>[t.id,t.name]));
     const pending=await draftFor(db,actor.id,id);
     const compare=!left.working;
     const link=(n:number)=>'?offset='+n+(q.against?'&amp;against='+left.revision_id:'');
     const banner=pending?`<p role="alert">请先处理未保存的内容。<a href="${url}?resume=1">查看恢复稿</a></p>`:'';
     return render(`<a href="${url}">← 编辑资产</a><h1>历史版本 · ${esc(a.content.title||'未命名资产')}</h1>
       <p>${compare?'对照版本 · '+stamp(left)+' · '+esc(left.title):'选择一个历史版本，与当前已保存的工作版比较 · v'+a.version}　北京时间</p>
       ${banner}${compare||q.revision?'<a href="?offset='+offset+'">返回工作版对比</a>':''}
       ${items.map(s=>{
         const target=compare||s.working?s:privateCopy(s);
         const diff=pair(left,target,topics,compare);
         const title=esc(s.title||'未命名资产');
         const action=compare?`<a href="?revision=${s.revision_id}&amp;offset=${offset}">与工作版比较</a>`:
           s.unavailable?'<p>引用或资料已失效，无法完整恢复。</p>':pending||!diff.changed||s.working?'':`
           <button class="primary studio-button" data-open>恢复为新工作版</button>
           <dialog aria-labelledby="r${s.revision_id}"><h2 id="r${s.revision_id}">恢复为新工作版？</h2>
           <p>将用 ${stamp(s)} 的「${title}」创建新的工作版。历史记录${a.published_revision_id?'和当前公开版':''}保持不变。${s.files.length||s.materials.length?'附件和引用资料将设为仅自己。':''}</p>
           <form method="post" action="${url}/history/restore">${hidden('csrf',csrf)+hidden('version',String(a.version))+hidden('revision',s.revision_id)+hidden('confirm','1')}
           <button class="secondary studio-button" type="button" autofocus data-close>取消</button><button class="primary studio-button">确认恢复</button></form></dialog>`;
         return `<details class="history-row" data-asset="${s.revision_id}"${q.revision?' open':''}><summary><time>${stamp(s)}</time>　<strong>${title}</strong>　<small>${s.working?'当前工作版 ':''}${s.published?'公开版 ':''}${diff.label}</small></summary>
           <p>修订 ${s.revision_id}　<a href="?against=${s.revision_id}&amp;offset=${offset}">选作对照</a></p>${diff.html}<div class="history-actions">${action}</div></details>`;
       }).join('')}
       <nav data-pages data-version="${a.version}">${offset?'<a href="'+link(Math.max(0,offset-10))+'">上一页</a>':''} ${!q.revision&&next_cursor?'<a rel="next" href="'+link(offset+10)+'">下一页</a>':''}</nav>`);
   }catch(e){
     if(!(e instanceof HistoryError))throw e;
     if(e.status===404||e.status===400)return p.code(e.status).send();
     const duplicate=e.review?.confirmation?`<p>${e.review.matches.map(m=>esc(m.title)).join('、')}</p>
       <form method="post" action="${url}/history/restore">${hidden('csrf',csrf)+hidden('version',body.version)+hidden('revision',body.revision)+hidden('confirm','1')+hidden('confirm_duplicate',e.review.confirmation)}
       <button class="primary studio-button">仍然确认恢复</button></form>`:'';
     return render(`<h1>未恢复</h1><p role="alert">${esc(e.message)}</p><a href="${url}/history?revision=${body.revision}">重新比较</a><a href="${url}?resume=1">返回编辑</a>${duplicate}`,e.status);
   }
 }});
}
