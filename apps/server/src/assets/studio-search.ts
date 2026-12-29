import {randomUUID} from 'node:crypto';
import {digest} from '../identity/security.js';
import type {Db} from '../db.js';
import {concepts} from '../discovery/concepts.js';
import {types,type AssetType} from './model.js';
import {teamGrant,teamRevision} from './team-access.js';
import {visibleAssets,stamp} from './studio-sources.js';
import {requestedType} from './studio-intent.js';
import {StudioError} from './studio-protocol.js';

type Scope='我的'|'公开'|'团队'|'全部';
type Ref={id:string;revision:string;grant:string|null;version:number|null;names?:string[];reason?:string};
type Row=Ref&{type:AssetType;title:string;summary:string;body:string;mine:boolean};
type Query={q:string;scope:Scope;type?:AssetType};
export type Results=Query&{groupId?:string;order?:number;items:Ref[];shown:number;focus?:number;failed?:boolean};
// Title fingerprints are only routing hints. They never authorize a read,
// appear in a response or become model history. Keep the latest list for
// explicit names after an interlude, never revive older result positions.
const normalized=(text:string)=>text.normalize('NFKC').toLowerCase().replace(/[\s\p{Cf}]/gu,'');
export class DisplayedTitles{
 last?:Results;
 private lengths=new Map<string,Set<number>>();
 private seen=new Set<string>();
 remember(list:Results){
  this.last=list;
  for(const row of list.items.slice(0,list.shown))for(const name of row.names??[]){
   const [prefix,length]=name.split(':');
   const sizes=this.lengths.get(prefix)??new Set<number>();
   sizes.add(Number(length));
   this.lengths.set(prefix,sizes);
   this.seen.add(name);
  }
 }
 match(text:string){
  const value=normalized(text),hits=new Set<string>();
  // Index by prefix so long material is not rescanned for each title.
  const prefixes=new Map<string,string>();
  for(let i=0;i<value.length;i++){
   const first=value[i];
   const prefix=prefixes.get(first)??digest(first);
   prefixes.set(first,prefix);
   for(const n of this.lengths.get(prefix)??[]){
    if(i+n>value.length)continue;
    const key=prefix+':'+n+':'+digest(value.slice(i,i+n));
    if(this.seen.has(key))hits.add(key);
   }
  }
  return hits;
 }
}
function titleKeys(title:string){
 const full=normalized(title);
 return [...new Set([full,...full.split('|')])].filter(Boolean).map(v=>digest(v[0])+':'+v.length+':'+digest(v));
}
function ordinal(token:string){
 if(/^\d+$/.test(token))return Number(token);
 const digit=(c:string)=>c.length===1?'一二三四五六七八九'.indexOf(c.replace('两','二'))+1:0;
 const parts=token.split('十');
 if(parts.length===1)return digit(token);
 if(!/^[一二三四五六七八九]?十[一二三四五六七八九]?$/.test(token))return 0;
 return (digit(parts[0])||1)*10+digit(parts[1]);
}
const size=5;
const aliases=(q:string)=>concepts(q.replace(/\bpowerpoint\b/ig,'ppt')).map(group=>group.includes('ppt')?[...group,'powerpoint']:group);
function parse(text:string,prior?:Results):Query{
 const s=text.normalize('NFKC').trim();
 if(s.length>500)throw new StudioError(400,'请缩短查询条件。');
 const scope:Scope=/^show my\b|我的|本人|个人|我自己/.test(s)?'我的':/团队/.test(s)?'团队':/公开|公共/.test(s)?'公开':/全部|所有范围|清除筛选|取消筛选/.test(s)?'全部':prior?.scope??'全部';
 const type=requestedType(s)??(/所有类型|清除筛选|取消筛选|看全部/.test(s)?undefined:prior?.type);
 if(prior)return {scope,type,q:prior.q};
 const q=s.match(/[《“「"]([^》”」"]+)[》”」"]/)?.[1]??s
  .replace(/^(?:find|search|list|look up|show my)\s+/i,'')
  .replace(/^.*?(?:查找|查询|查查|检索|搜索|列出|找一找|找找|找|搜搜|搜|查一下|有没有|有哪些|推荐)/,'')
  .replace(/(?:AI[ _-]?App|AI应用|提示词|技能|智能体|工具|skills?|prompts?|agents?|tools?)/ig,' ')
  .replace(/^(?:一[下些个]|个|改|出|几个|几条|所有|全部|我自己|我的|团队|公开库?|个人|本人|关于|有关|适合|能|可以|用来|用于|帮我|制作|生成|做|的|相关|资产库|资产|[:\s])+/,'')
  .replace(/(?:相关|有关|方面|的|资产|记录|有哪些|有没有|吗|呢|吧|[。!?,\s])+$/,'').trim();
 if(q.length>100||concepts(q).length>12)throw new StudioError(400,'请用不超过 100 字的关键词查找。');
 return {scope,type,q};
}

// Apply visibility before matching, ranking and limiting. Follow-ups fetch
// only the original IDs and compare both revision and membership generation.
async function rows(db:Db,owner:string,query:Query,refs?:Ref[]){
 const {scope,q,type}=query;
 const rev=scope==='公开'?'a.published_revision_id':scope==='团队'?teamRevision:
  'CASE WHEN a.owner_id=$1 THEN a.working_revision_id ELSE coalesce(a.published_revision_id,'+teamRevision+') END';
 const args:unknown[]=[owner,type??null,refs?.map(r=>r.id)??null];
 const groups=aliases(q);
 const terms=groups.map(group=>{args.push(group);return '$'+args.length+'::text[]';});
 const hit=(column:string,g:string)=>'EXISTS (SELECT FROM unnest('+g+') word WHERE strpos(lower('+column+'),word)>0)';
 args.push(q.toLowerCase());
 const exact='$'+args.length;
 const score=terms.map(g=>'CASE WHEN '+hit('title',g)+' THEN 4 WHEN '+hit('summary',g)+' THEN 2 ELSE 1 END').join('+')||'0::int';
 const sql="WITH candidates AS (SELECT a.id,a.type,r.id AS revision,a.owner_id=$1 AS mine,"+
  "CASE WHEN a.owner_id=$1 THEN a.version END AS version,"+
  "CASE WHEN a.published_revision_id IS NULL AND (a.owner_id<>$1 OR "+(scope==='团队')+") THEN "+teamGrant+' END AS "grant",'+
  "r.content->>'title' AS title,coalesce(r.content->>'summary','') AS summary,coalesce(r.content->>'body','') AS body "+
  visibleAssets(rev)+(scope==='我的'?' AND a.owner_id=$1':'')+
  " AND ($2::text IS NULL OR a.type=$2) AND ($3::uuid[] IS NULL OR a.id=ANY($3))) SELECT * FROM candidates "+
  (terms.length?"WHERE "+terms.map(g=>hit("title||' '||summary||' '||body",g)).join(' AND '):'')+
  ' ORDER BY lower(title)='+exact+' DESC,('+score+') DESC,mine DESC,lower(title),id LIMIT 30';
 return (await db.query<Row>(sql,args)).rows;
}
function card(row:Row,n:number,query:Query,detail:boolean){
 const {title,summary,body,type,id,mine}=row;
 const scope=query.scope==='全部'?mine?'我的':row.grant?'团队':'公开':query.scope;
 const words=aliases(query.q).flat();
 const fields=[['标题',title],['摘要',summary],['正文',body]];
 const [label,value]=fields.find(([,v])=>words.some(w=>v.toLowerCase().includes(w)))??[];
 const term=words.find(w=>value?.toLowerCase().includes(w));
 const reason=term?label+'含「'+term+'」':types[type]+' · '+scope;
 return {n,title,summary,type,label:types[type],scope,reason,editable:mine,
  href:(scope==='我的'?'/workspace/':'/assets/')+id,
  excerpt:detail?body.slice(0,420):undefined};
}
export async function lookupStudio(db:Db,owner:string,text:string,mode:string,prior?:Results,hits=new Set<string>()){
 const fresh=mode==='search'||mode==='filter';
 const q=fresh?parse(text,mode==='filter'?prior:undefined):prior;
 if(!q||!fresh&&prior?.failed)return {message:'请先查找资产，再按当前列表的编号选择。'};
 let found:Row[];
 try{found=await rows(db,owner,q,fresh?undefined:prior?.items);}
 catch{
  const search:Results={q:q.q,scope:q.scope,type:q.type,items:[],shown:0,failed:true};
  return {search,message:'这次没能完成查询，条件已保留。请重试。',failed:true};
 }
 const items:Ref[]=fresh?found.map(({id,revision,grant,version})=>({id,revision,grant,version})):prior!.items.map(ref=>({...ref}));
 const shown=Math.min(items.length,fresh?size:prior!.shown+(mode==='more'?size:0));
 const search:Results={q:q.q,type:q.type,scope:q.scope,items,shown,groupId:fresh?(shown?randomUUID():undefined):prior?.groupId};
 const compare=/比较|对比|区别|差异|差在哪/.test(text);
 const numbers=[...text.normalize('NFKC').matchAll(/(?<![\d一二两三四五六七八九十])第?\s*(\d+|[一二两三四五六七八九十]{1,3})(?=\s*(?:个|条|项|份|款|和|与|、|$))/g)].map(m=>ordinal(m[1]));
 const current=items.slice(0,shown).map(ref=>found.find(r=>r.id===ref.id&&r.revision===ref.revision&&r.grant===ref.grant&&r.version===ref.version));
 // Bind names to the original positions, including unavailable slots.
 // A revoked namesake must not silently redirect to a remaining result.
 for(const [i,row] of current.entries())if(row)items[i].names=titleKeys(row.title);
 const named=items.slice(0,shown).flatMap((ref,i)=>ref.names?.some(key=>hits.has(key))?[i+1]:[]);
 if(mode==='follow'&&hits.size&&!named.length)return {search,message:'该来源不在当前列表或已不可用，请重新查找。'};
 const ambiguous=mode==='follow'&&!compare&&named.length>1;
 if(compare&&!numbers.length&&named.length===2)numbers.push(...named);
 if(mode==='follow'&&named.length===1&&!compare)numbers.splice(0,numbers.length,named[0]);
 if(compare&&numbers.length===1&&prior?.focus)numbers.unshift(prior.focus);
 const focus=mode!=='follow'||ambiguous||/取消选择|取消来源/.test(text)?[]:compare&&/前[二两2]/.test(text)?[1,2]:
  numbers.length?numbers:prior?.focus?[prior.focus]:shown===1?[1]:[];
 const valid=focus.length===(compare?2:1)&&new Set(focus).size===focus.length&&focus.every(n=>n>=1&&n<=shown);
 const available=valid&&focus.every(n=>current[n-1]);
 const matches=current.map((row,i)=>{
  if(!row)return {n:i+1,unavailable:true};
  const match=card(row,i+1,q,available&&focus.includes(i+1));
  items[i].reason=match.reason;
  return match;
 });
 const label=[q.scope,q.type&&types[q.type],q.q&&current.every(Boolean)&&'「'+q.q+'」'].filter(Boolean).join(' · ');
 let message=label+(shown?'，已显示 '+shown+' 项。':'，没有找到匹配资产。可以换个关键词或放宽筛选。');
 if(shown===30)message+='最多展示 30 项，请缩小范围查找更多。';
 let edit:Ref|undefined,copy:{id:string;version:number;type:AssetType}|undefined;
 if(mode==='follow'){
  if(ambiguous)message='标题匹配多项，请按当前列表的编号选择一项。';
  else if(!valid)message='请按当前列表的编号选择'+(compare?'两个不同的结果。':'一项。');
  else if(!available){search.focus=compare?undefined:focus[0];message='所选来源已变更或不可用，请重新查找。';}
  else if(compare){
   message='对比第 '+focus.join(' 和第 ')+' 项，以下分别列出用途与正文节选。';
   const need=text.match(/(?:只有|手上有|手头有|适合有)([^，。？?的]{2,20})/)?.[1];
   const supported=need&&focus.filter(n=>[current[n-1]!.summary,current[n-1]!.body].some(v=>v.includes(need)));
   if(supported&&supported.length===1)message+='第 '+supported[0]+' 项明确提到了「'+need+'」，更符合这个条件。';
  }
  else{
   const n=focus[0],row=current[n-1]!;
   search.focus=n;
   message='已选第 '+n+' 项。'+(row.body?'以下为可见版本的正文节选。':'原文未说明具体用法。');
   if(/^另存我的草稿[。！! ]*$/.test(text)&&!row.mine)copy={id:row.id,type:row.type,version:stamp({working:null,revision:row.revision,grant_id:row.grant})};
   const ask=text.match(/(?:能否|能|支持|可以)([^吗？?。]{1,16})[吗？?。]*$/)?.[1];
   if(ask&&![row.summary,row.body].some(v=>v.includes(ask)))message+='原文未说明是否支持「'+ask+'」。';
   if(/修改|编辑|更新|改短|缩短|精简|改为|改成|改名/.test(text)&&!/(?:怎么|如何|能否|不要|禁止|别改|不改)/.test(text)){
    if(row.mine)edit=items[n-1];
    else message='这项资产只读，不能更新他人的工作版。可以通过 @ 引用后另建自己的私稿。';
   }
  }
 }
 const suggestions=mode==='follow'||!current[0]?[]:current[1]?['比较前两个','第二个怎么用']:['第一个怎么用'];
 return {search,matches:valid?focus.map(n=>matches[n-1]):matches,message,edit,copy,suggestions,more:shown<items.length};
}

// Only references and routing hints survive a turn. Resolve every displayed
// slot in one statement so independent groups share a visibility snapshot.
// Never fetch bodies for history. A new grant, revision or owner version
// leaves a hole at the original position even if a namesake is still visible.
export async function groupViews(db:Db,owner:string,groups:Results[]=[]){
 const slots=groups.flatMap(group=>group.items.slice(0,group.shown).map(ref=>({
  id:ref.id,revision:ref.revision,grant_id:ref.grant,version:ref.version,
  working:ref.version!==null&&group.scope!=='公开'&&group.scope!=='团队'
 })));
 if(!slots.length)return [];
 const selection='JOIN jsonb_to_recordset($2::jsonb) slot(pos int,id uuid,revision uuid,grant_id text,version int,working boolean) ON slot.id=a.id';
 const revision='CASE WHEN slot.grant_id IS NOT NULL THEN '+teamRevision+
  ' WHEN slot.working THEN a.working_revision_id ELSE a.published_revision_id END';
 const visible=await db.query<{pos:number;title:string;summary:string;type:AssetType}>(
  "SELECT slot.pos,a.type,r.content->>'title' AS title,coalesce(r.content->>'summary','') AS summary "+
  visibleAssets(revision,selection)+
  ' AND r.id=slot.revision AND (CASE WHEN a.owner_id=$1 THEN a.version END) IS NOT DISTINCT FROM slot.version'+
  ' AND (slot.grant_id IS NULL OR slot.grant_id='+teamGrant+')',
  [owner,JSON.stringify(slots.map((slot,pos)=>({...slot,pos})))]);
 const byPosition=new Map(visible.rows.map(row=>[row.pos,row]));
 let pos=0;
 return groups.map(group=>({groupId:group.groupId!,matches:group.items.slice(0,group.shown).map((ref,i)=>{
  const row=byPosition.get(pos++);
  if(!row)return {n:i+1,unavailable:true as const};
  const mine=ref.version!==null;
  const scope=group.scope==='全部'?mine?'我的':ref.grant?'团队':'公开':group.scope;
  return {n:i+1,title:row.title,summary:row.summary,type:row.type,label:types[row.type],scope,
   reason:ref.reason,editable:mine,href:(scope==='我的'?'/workspace/':'/assets/')+ref.id};
 })}));
}

// A topic in a follow-up is a constraint, not a new search. Do not silently
// substitute the current list if a past topic is ambiguous or has expired.
export function mentionedGroup(groups:Results[],text:string,hits:Set<string>){
 const question=normalized(text);
 const topic=groups.filter(g=>{
  if(!g.q)return false;
  const words=aliases(g.q);
  return question.includes(normalized(g.q))||words.length&&words.every(set=>set.some(w=>w.length>=2&&question.includes(normalized(w))));
 });
 // A displayed group keeps its original number even when older groups expire.
 const numbers=[...question.matchAll(/(?:第([一二两三四五六七八九十]+|\d+)|(?:最早|最初|开头)的?那?一?)(?:组|批)/g)];
 if(numbers.length){
  if(numbers.length!==1)return null;
  const order=numbers[0][1]?ordinal(numbers[0][1]):1;
  const group=groups.find(g=>g.order===order);
  return group&&(!topic.length||topic.includes(group))?group:null;
 }
 if(topic.length)return topic.length===1?topic[0]:null;
 if(/(?:上一?|前一?|之前|上次|刚才)的?那?一?(?:组|批)|(?:上次|之前|先前|刚才).{1,30}第|里(?:面)?的?第/.test(question))return null;
 if(hits.size){
  const namesakes=new Set(groups.flatMap(g=>g.items.slice(0,g.shown)
   .filter(r=>r.names?.some(n=>hits.has(n))).map(r=>[r.id,r.revision,r.grant,r.version].join(':'))));
  if(namesakes.size>1&&!/比较|对比|区别|差异/.test(text))return null;
 }
}
