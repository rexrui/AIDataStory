import type {Db} from '../db.js';
import type {Asset} from './store.js';
import {lookup,isSearch,type Search,type Trail} from './chat-search.js';
import {bilingualTitle,type AssetType} from './model.js';

export type Target={id:string;revision:string;version:number};
export type Preview={type:AssetType;fields:Record<string,string>;target?:Target};
type Prior=Trail&{askType?:boolean;card?:Preview;cancelled?:boolean;saved?:string};
export type Decision=Trail&{compose?:AssetType;askType?:boolean;reply:string;preview?:Preview};
const clarify={reply:'请说明要新建什么内容，或指定本人的资产、字段和修改后的值。'};
const unavailable={reply:'没有找到可修改的本人工作版，请重新查找并核对目标。'};
const keys={标题:'title',名称:'title',摘要:'summary',用途:'summary',正文:'body'} as const;
const kinds:Record<string,AssetType>={技能:'skill',skill:'skill',prompt:'prompt',提示词:'prompt',工具:'tool',tool:'tool',智能体:'agent',agent:'agent',ai_app:'ai_app',ai应用:'ai_app'};
const typePattern=/技能|skill|prompt|提示词|智能体|agent|工具|tool|ai[ _]?app|ai应用/i;

// A model response never enters the command parser. Only an affirmative user
// instruction can select a write path. Unmatched prose stays conversational.
export async function decide(db:Db,owner:string,input:string,prior?:Prior,answer?:string):Promise<Decision|undefined>{
 const text=input.trim().replace(/^(?:请帮我|麻烦帮我|请|帮我|麻烦)\s*/,'');
 // A local search can contain arbitrary quoted prose, commands or questions.
 // Never let its contents fall through to dialogue, even on a parser miss.
 if(isSearch(text)||/^(?:我的资产|公开库|在我的|在公开|站内查找|站内搜索)/.test(text)){
   const query=text.replace(/^站内(?:查找|搜索)/,'找');
   const result=await lookup(db,owner,query,prior?.search);
   if(result&&!result.source)return result;
   return {reply:'请用「找」加标题关键词在站内查询。'};
 }
 // Notes are private even if they contain a question, quotation, negation
 // or conditional. A malformed or orphaned note also stays on site.
 if(/^(?:我的)?(?:摘记|笔记|备注)[是:：]/.test(text)){
   if(prior?.needsNote&&/^[^:：是]+[是:：]\s*[^\s。！!]/.test(text))
     return {source:prior.source,search:prior.search,reply:'请核对摘记。'};
   return {reply:'请先选择公开来源，再以「我的摘记：」开头补充内容。'};
 }
 if(prior?.needsNote&&!/^(?:取消来源|取消选择|放弃来源|从我的)/.test(text))
   return {search:prior.search,reply:'未添加摘记。请重新选择来源，并以「我的摘记：」开头补充内容。'};
 const active=prior&&!prior.cancelled&&!prior.saved?prior.card:undefined;
 if(/^(?:确认|保存|确定|提交|取消|发布|撤回|删除)[。！! ]*$/.test(text))
   return {reply:'文字不会写入资产。保存需要核对预览并点击确认按钮。'};
 if(/^(?:把这个处理一下|处理一下|改一下|修改一下|帮我改一下|改改|新建|创建|记一下)[。！! ]*$/.test(text))return clarify;
 if(/^(?:发布|公开(?!库|资产)|删除|撤回|下架)|(?:并|然后|再|并且|直接)(?:发布|公开|删除|撤回)/.test(text))
   return {reply:'助手仅能预览本人草稿或工作版的变更，不能发布、撤回或删除。'};
 const command=text.replace(/((?:改成|改为|换成|调整为|修改为|更新为|设为)\s*)[“「"]([^“”「」"]+)[”」"]$/,'$1$2');
 const indirect=/[？?]|怎么|如何|是否|能否|可以吗|如果|假如|假设|比如|例如|示例|不要|不想|别再|别帮|不用|无需|不必|不需要|不能|不会|不改|请勿|取消|解释|举例|引用|[“”「」『』"`]|^(?:别|勿|不|假使)|[吗呢么]([。！!]?)$/.test(command);
 if(indirect&&!/^取消(?:来源|选择|引用)$/.test(text)){
   if(prior?.search&&/^(?:它|这条|这个|那个|第|用第|比较|对比)/.test(text))return lookup(db,owner,'它',prior.search);
   if(/另存|我的资产|《|附件|查询结果|^从我的/.test(text))return {reply:'站内资料不会自动发给模型。如需操作，请明确说明目标和变更。'};
   return;
 }
 const change=command.match(/^(?:把|将|修改)?(.*?)(?:的)?(标题|名称|摘要|用途|正文)\s*(?:改为|改成|换成|修改为|调整为|更新为|设为)\s*(.+)$/s);
 if(change){
   const [,raw,label,value]=change,key=keys[label as keyof typeof keys];
   const name=raw.replace(/^我的/,'').replace(/^《(.+)》$/,'$1').trim();
   const next=key==='title'?bilingualTitle(value)||value.trim():value.trim();
   if(!next||/^(?:一下|更好|.+一点|[.。…]+)$/.test(next)||/(?:标题|名称|摘要|正文)(?:改为|改成)/.test(next))return clarify;
   if(!name&&active&&!active.target){
     if(active.fields[key]===next)return {reply:'预览没有变化。'};
     return {reply:'已调整新建草稿预览，请重新核对。',preview:{type:active.type,fields:{...active.fields,[key]:next}}};
   }
   let target:Target|undefined;
   let search:Search|undefined;
   if(!name&&active?.target)target=active.target;
   else if(!name||/^(?:它|这个|这条|第[一二三四五六七八九十\d]+[条个项]?)$/.test(name)){
     const s=prior?.search;
     if(!s||s.public)return clarify;
     const selected=await lookup(db,owner,name.startsWith('第')?'打开'+name:'它',s);
     search=selected?.search;
     if(search===s||search?.focus?.length!==1)return {search:s,reply:'请指定已显示的本人资产编号。'};
   }else{
     search=await findMine(db,owner,name);
     if(!search.items.length)return unavailable;
     if(search.items.length!==1||!search.focus)return {search,reply:'请按编号核对目标，例如「把第一个摘要改为…」。'};
   }
   const ref=target??search!.items[search!.focus![0]-1];
   const a=await working(db,owner,ref.id);
   if(!a||a.working_revision_id!==ref.revision||target&&target.version!==a.version)return unavailable;
   if(key==='body'&&(a.content.bodyHtml||a.content.refs?.length||next.includes('[[')))return {reply:'正文涉及格式或引用，请在编辑器中修改。'};
   const fields:Record<string,string>={...(target?active?.fields:{}),[key]:next};
   for(const k of Object.values(keys))if(fields[k]===a.content[k])delete fields[k];
   if(!Object.keys(fields).length)return {reply:'与当前工作版一致，没有需要保存的变化。'};
   return {reply:'请核对工作版变更，公开版本保持不变。',preview:{type:a.type,fields,target:{id:a.id,version:a.version,revision:a.working_revision_id}}};
 }
 const partial=text.match(/^(?:修改|改一下|更新)(?:我的)?(.+?)$/);
 if(partial&&!/^(?:上|这|刚才|那|前|第|一段|下文|下面)/.test(partial[1])){
   const search=await findMine(db,owner,partial[1].replace(/^《(.+)》$/,'$1'));
   return {search,reply:'请指定本人资产和具体改动，例如「把第一个摘要改为闭店前复核」。'};
 }
 // A type-only reply can complete an explicit request in this conversation.
 const continued=prior?.askType&&/^(?:用|作为|就用)?\s*(?:技能|skill|prompt|提示词|智能体|agent|工具|tool|ai[ _]?app|ai应用)\s*[吧。！!]?$/i.test(text);
 const create=/^(?:新建|创建|保存为|存为|记为|记成|把|将|为我|给我|请将|收进|存入|收录|整理为|整理成)/.test(text)&&
   /新建|创建|保存为|记为|记成|整理为|整理成|存为|收进|收入|放进|存入|存到|保存到|收录/.test(text);
 const saveDiscussion=/^(?:(?:刚才|刚刚|咱们|上面|这|那|把|将).*)?(?:存下来|保存下来|存成草稿|收到资产库)/.test(text);
 if(continued||create||saveDiscussion){
   if(prior?.source||prior?.search||/《|我的资产中|附件|查询结果/.test(text))return clarify;
   const kind=text.match(typePattern)?.[0].toLowerCase().replace(' ','_');
   const compose=kind?kinds[kind]:undefined;
   if(!compose){
     if(saveDiscussion||/草稿|资产库|新建资产/.test(text))
       return {askType:true,reply:'想保存为什么类型？请选择 Prompt、Skill、Agent、Tool 或 AI App。'};
     return;
   }
   if(!answer&&(continued||/刚才|刚刚|上面|上段|前面|以上|咱们|这套|它/.test(text)||
      !text.replace(typePattern,'').replace(/新建|创建|一个|我的|草稿|资产|[。！!\s]/g,'')))return clarify;
   return {compose,reply:''};
 }
 if(/^从我的/.test(text)||
    prior?.search&&/^(?:展开|更多|下一页|再看|继续显示|加载更多|显示更多|继续看|比较|对比|用第|选第|第|打开|查看|看看|把第|[①-⑩]|另存|存为|摘记|取消|放弃|它|这个|那个|哪一个|哪条|这条)/.test(text)){
   const result=await lookup(db,owner,text,prior?.search);
   if(result?.source&&!/另存|存为|摘记/.test(text))return clarify;
   if(result)return result;
 }
 if(/《|我的资产|查询结果|附件|另存|^从我的|^(?:打开第|用第|比较第|展开更多|取消来源)|^(?:创建|新建|保存为|记为)|(?:把|将).*(?:新建|保存为)|^(?:把|将)?我的.*改/.test(text)||prior?.source&&/^(它|这个|这条|该)/.test(text))return clarify;
}

async function findMine(db:Db,owner:string,name:string):Promise<Search>{
 const {rows}=await db.query<{id:string;revision:string;exact:boolean}>(`SELECT a.id,r.id AS revision,
   split_part(r.content->>'title',' | ',1)=$2 OR r.content->>'title'=$2 AS exact
   FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id
   WHERE a.owner_id=$1 AND a.hidden_at IS NULL AND a.deleted_at IS NULL AND strpos(r.content->>'title',$2)>0
   ORDER BY exact DESC,r.created_at DESC,a.id LIMIT 10`,[owner,name]);
 const items=rows.map(({id,revision})=>({id,revision,public:false}));
 return {q:name,public:false,items,shown:Math.min(5,items.length),focus:rows.length===1&&rows[0].exact?[1]:undefined};
}
export async function working(db:Db,owner:string,id:string,lock=false){
 if(lock)await db.query('SELECT pg_advisory_xact_lock(hashtextextended($1,0))',[id]);
 return (await db.query<Asset>(`SELECT a.id,a.type,a.version,a.working_revision_id,a.working_status,r.content
   FROM assets a JOIN asset_revisions r ON r.id=a.working_revision_id AND r.asset_id=a.id
   JOIN users u ON u.id=a.owner_id WHERE a.owner_id=$1 AND a.id=$2 AND a.deleted_at IS NULL
   AND a.hidden_at IS NULL AND u.disabled_at IS NULL`+(lock?' FOR UPDATE OF a FOR SHARE OF u':''),[owner,id])).rows[0];
}
