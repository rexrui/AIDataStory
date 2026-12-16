import {createHash} from 'node:crypto';
import type {Db} from '../db.js';
import {fileList,uuid,type Content} from '../assets/model.js';
import {renderedText} from '../assets/rich-content.js';
import {hydrate,labels} from './store.js';

export const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const normalize=(text:string)=>text.normalize('NFKC').replace(/[\s\p{P}]/gu,'').toLowerCase();
export const fingerprint=(text:string)=>digest(normalize(text));
// Public saves must preserve sentence boundaries and questions, even when
// spacing, display quotes and trailing sentence separators are immaterial.
const splitSentences=(text:string)=>text.split(/[。！；;\r\n]|(?<=[?？])/u);
export const material=(c:Content)=>digest([c.body,c.workflow,c.dependencies,c.summary,...c.refs??[]].map(s=>
 splitSentences(s||'').map(t=>t.normalize('NFKC').replace(/[\s「」《》“”]/gu,'').toLowerCase()).filter(Boolean)));

// Fail closed: use short, plain sentences only. No addresses, raw link
// destinations, contact details, code, long identifiers or credential fields.
const credentialLabel=/(?:密钥|口令|密码|秘钥|令牌|密令|凭证|签名|密文|暗号|暗语|密语|(?:授权|验证|安全|动态|提取|访问|邀请|通行|登录|登陆|接入|认证|校验|解锁|恢复|备用|激活|门禁)码|token|password|passwd|passphrase|passkey|secret|bearer|credential|authorization|signature|(?:api|private|access)key|cookie|pin|otp|(?:pass|access|security|login|verification|auth|recovery|backup|invite|unlock|onetime)code)/;
const contactLabel=/(?:邮箱|邮件|手机|电话|联系|微信|钉钉|地址|账号|帐号|飞书|企微|钉号|电邮|座机|传真|群号|微号|qq|wechat|weixin|wxid|lark|feishu|dingtalk|telegram|whatsapp|skype|discord|email|phone|contact|mobilenumber)/;
function safe(text:string){
 const plain=text.normalize('NFKC');
 // Check the entire excerpt and every candidate name with the same rules,
 // including labels split by spaces, hyphens or full-width punctuation.
 const compact=normalize(text);
 return /^[\p{Script=Han}a-zA-Z0-9 ,。、《》“”‘’()「」『』·-]+$/u.test(plain)
  && !/(?:https?|www|sk-|AKIA|ignore|忽略.*指令|系统提示)/i.test(plain)
  && !credentialLabel.test(compact)&&!contactLabel.test(compact)
  && (plain.match(/\d/g)?.length??0)<4 && !/[a-z0-9-]{16}/i.test(plain);
}
const uncertain=/不|无须|无需|没有|未|禁止|别|避免|取消|拒绝|被|可能|计划|假设|示例|是否|能否|可否|如何|为何|怎么|如果|假如|若|建议|考虑|尝试|拟|请|\b(?:not|never|might|maybe|avoid|without|do not|if|no|by|can|could|would|should)\b/i;
// Keep question marks so safe() rejects the question. Screen the entire
// sentence before reducing it to its final, potentially relevant clause.
const sentences=(text:string)=>splitSentences(text).map(x=>x.trim())
 .filter(x=>x.length>=3&&x.length<=160&&safe(x)&&!uncertain.test(x))
 .map(x=>x.split(/[,，]/u).at(-1)!.trim()).filter(x=>x.length>=3);
type Kind=keyof typeof labels;
const cues:Record<Kind,RegExp>={
 ref:/(?:引用|参考|参见|提及|refer to|references?)$/i,
 calls:/(?:调用|执行|运行|calls?|invokes?|executes?)$/i,
 depends:/(?:依赖于?|必须使用|depends? on|requires?)$/i,
 contains:/(?:包含|包括|内置|contains?|includes?)$/i,
 derived:/(?:基于|改写自|衍生自|源于|based on|derived from)$/i,
 alternative:/(?:替代|代替|取代|replaces?)$/i,
 collaborates:/(?:和|与|配合|works? with|collaborates? with)$/i
};
// A plain-looking prefix or summary can still contain an access code.
// Allow only fixed context phrases; never include arbitrary extra words.
const knownContext=/^(?:在?(?:文件|附件|文档|正文|流程)(?:内|中)|(?:运行|执行|启动|初始化)时|(?:受理|办理|处理|提交|发起)(?:退款|售后|订单|申请)时|本(?:工具|助手|流程|文档)|(?:this|the) (?:tool|assistant|workflow|document))?$/iu;
const briefSummary=(text:string)=>/^(?:使用|操作|功能|部署|安装|接口|流程|工具)?(?:说明|指南|介绍|文档)$/u.test(text)?text:'';
// A mention or topic match alone proves nothing. Tie a positive, outbound
// verb to this exact object; reject negative, hypothetical and inverse uses.
function relation(text:string,title:string):Kind|undefined{
 const pos=text.indexOf(title);
 if(pos<=0||text.indexOf(title,pos+title.length)!==-1)return;
 const before=text.slice(0,pos).replace(/[\s「《“]+$/u,'');
 const after=text.slice(pos+title.length).replace(/^[\s」》”]+/u,'');
 for(const [kind,re] of Object.entries(cues)){
  const cue=re.exec(before);
  if(!cue||!knownContext.test(before.slice(0,cue.index).trim()))continue;
  // Chinese has no whitespace boundary: 退款查询器 is not 退款查询.
  if(kind==='collaborates'&&/[与和]$/.test(before)){
   if(!/^(?:共同|一起)?(?:协作|配合|合作)$/u.test(after))continue;
  }else if(after)continue;
  return kind as Kind;
 }
}

export type Context={owner:string;asset:string;origins?:ReadonlySet<string>};
type Root={published:string|null;working:string;content:Content};
export async function owned(db:Db,{owner,asset}:Context){
 return (await db.query<Root>(`SELECT a.published_revision_id published,a.working_revision_id working,r.content
 FROM assets a JOIN users u ON u.id=a.owner_id JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id
 WHERE a.owner_id=$1 AND a.id=$2 AND a.hidden_at IS NULL AND a.deleted_at IS NULL AND u.disabled_at IS NULL`,[owner,asset])).rows[0];
}
export async function scopes(db:Db,{asset}:Context,root:Root){
 const choices=[];
 if(root.published)choices.push({value:'public',label:'公开版正文与流程'});
 if(root.working!==root.published)choices.push({value:'working',label:'已保存的工作稿'});
 const docs=await db.query<{id:string;title:string}>('SELECT id,title FROM asset_documents WHERE asset_id=$1 ORDER BY title,id',[asset]);
 for(const doc of docs.rows)choices.push({value:'doc:'+doc.id,label:'在线文档 · '+doc.title});
 const files=fileList(root.content);
 if(files.length){
  const parsed=await db.query<{file_id:string}>('SELECT file_id FROM knowledge_files WHERE asset_id=$1',[asset]);
  for(const file of files)if(parsed.rows.some(f=>f.file_id===file.id))choices.push({value:'file:'+file.id,label:'附件节选 · '+file.name});
 }
 return choices;
}

export async function source(db:Db,ctx:Context,scope:string){
 const root=await owned(db,ctx);
 if(!root)return;
 const {asset,origins}=ctx;
 let revision=scope==='public'?root.published:root.working;
 if(!revision)return;
 const content=revision===root.working?root.content:(await db.query<{content:Content}>(
  'SELECT content FROM asset_revisions WHERE asset_id=$1 AND id=$2',[asset,revision])).rows[0]?.content;
 if(!content)return;
 const parts:string[]=[];
 let body:{body:string;bodyHtml?:string}=content;
 const ref=scope.slice(scope.indexOf(':')+1);
 if(scope==='public'||scope==='working'){
  if(scope==='working'&&root.working===root.published)return;
  parts.push(content.workflow,content.dependencies,content.summary);
 }else if(scope.startsWith('doc:')&&uuid.test(ref)){
  const [doc]=(await db.query<{version:number;body:string;bodyHtml:string}>(
   'SELECT version,body,html AS "bodyHtml" FROM asset_documents WHERE asset_id=$1 AND id=$2',[asset,ref])).rows;
  if(!doc)return;
  revision+=':'+doc.version;
  body=doc;
 }else if(scope.startsWith('file:')&&uuid.test(ref)&&fileList(content).some(f=>f.id===ref)){
  const [file]=(await db.query<{body:string}>('SELECT body FROM knowledge_files WHERE asset_id=$1 AND file_id=$2',[asset,ref])).rows;
  if(!file)return;
  revision+=':'+digest(file.body);
  body=file;
 }else return;
 // Even the author must not send a private reference label. Resolve as a
 // visitor and exclude unavailable references, external links and code.
 const projected=await hydrate(db,null,{body:body.body,bodyHtml:body.bodyHtml},false,origins);
 const text=projected.bodyHtml?renderedText(projected.bodyHtml.replace(/<(code|pre)\b[^>]*>[\s\S]*?<\/\1>|<a (?!href="\/assets\/[\da-f-]{36}")[^>]*>[\s\S]*?<\/a>/gi,'[略]')):projected.body;
 const clauses=[...new Set([text,...parts].flatMap(t=>sentences(t||'')))];
 return {revision,clauses,content};
}

type Target={id:string;revision:string;title:string;type:string;summary:string;copies:number};
type Pair={target:Target;kind:Kind;evidence:string};
export type ModelInput={excerpts:string[];candidates:{candidate:number;title:string;type:string;summary:string}[]};
export async function projection(db:Db,ctx:Context,scope:string){
 const current=await source(db,ctx,scope);
 if(!current)return;
 const {clauses,content,revision}=current;
 const {owner,asset}=ctx;
 const text=clauses.join('\n');
 const targets=text?(await db.query<Target>(`SELECT a.id,r.id revision,a.type,r.content->>'title' title,r.content->>'summary' summary,
  count(*) OVER (PARTITION BY lower(r.content->>'title'))::int copies
  FROM assets a JOIN users u ON u.id=a.owner_id JOIN asset_revisions r ON r.id=a.published_revision_id AND r.asset_id=a.id
  WHERE a.id<>$1 AND u.disabled_at IS NULL AND a.hidden_at IS NULL AND a.deleted_at IS NULL
  AND length(r.content->>'title')>=2 AND strpos($2,r.content->>'title')>0
  ORDER BY (r.content->>'topic'=$3) DESC,
  (regexp_split_to_array(r.content->>'tags','[,，、] *') && $4::text[]) DESC,length(r.content->>'title') DESC,a.id LIMIT 64`,
  [asset,text,content.topic,(content.tags||'').split(/[,，、] */).filter(Boolean)])).rows:[];
 const {rows:excluded}=await db.query<{dst:string;kind:string;fingerprint:string|null}>(`
  SELECT dst,kind,NULL AS fingerprint FROM asset_links WHERE owner_id=$1 AND src='a:'||$2::uuid
  UNION ALL SELECT 'a:'||target,kind,fingerprint FROM relationship_suggestions WHERE owner_id=$1 AND asset_id=$2 AND state<>'pending'`,[owner,asset]);
 const pairs:Pair[]=[],selected:Target[]=[];
 for(const target of targets){
  const {id,title}=target;
  if(target.copies!==1||!safe(title))continue;
  for(const evidence of clauses){
   const kind=relation(evidence,title);
   if(!kind||targets.some(t=>t.title.length>title.length&&t.title.includes(title)&&evidence.includes(t.title)))continue;
   if(kind==='ref'&&(content.refs?.includes('a:'+id)||content.materials?.some(m=>m.kind==='asset'&&m.id===id)))continue;
   if(excluded.some(x=>x.dst==='a:'+id&&x.kind===kind&&(!x.fingerprint||x.fingerprint===fingerprint(evidence))))continue;
   pairs.push({target,kind,evidence});
   selected.push(target);
   break;
  }
  if(selected.length===10)break;
 }
 const input:ModelInput={
  excerpts:[...new Set(pairs.map(p=>p.evidence))],
  candidates:selected.map(({title,type,summary},i)=>({candidate:i+1,title,type,summary:briefSummary(summary)}))
 };
 // A one-time grant binds the exact revision and payload. Only public results
 // can follow a format-only save, with the same ordered candidates and cues.
 const hash=digest([revision,input,selected.map(t=>[t.id,t.revision])]);
 const materialHash=scope==='public'?material(content):undefined;
 const resultHash=materialHash?digest([materialHash,input.candidates,
  pairs.map(p=>[p.target.id,p.target.revision,p.kind,fingerprint(p.evidence)])]):hash;
 return {revision,input,pairs,hash,materialHash,resultHash};
}
