import {conversationalRequest,siteMaterial,localIntent,generalAdvice,privateRequest,cleanRequest,uncertain} from './chat-local.js';
import type {Db} from '../db.js';
import type {Asset} from './store.js';
import {lookup,isSearch,type Search,type Trail} from './chat-search.js';
import {bilingualTitle,type AssetType} from './model.js';

export type Target={id:string;revision:string;version:number};
export type Preview={type:AssetType;fields:Record<string,string>;target?:Target};
type Prior=Trail&{dialogueText?:boolean;reply?:string;askType?:boolean;card?:Preview;cancelled?:boolean;saved?:string};
export type Decision=Trail&{blocked?:boolean;compose?:AssetType;askType?:boolean;reply:string;preview?:Preview};
const clarify={reply:'请说明要处理的内容或指定目标和具体操作。'};
const unavailable={reply:'没有找到可修改的本人工作版，请重新查找并核对目标。'};
const keys={标题:'title',名称:'title',摘要:'summary',用途:'summary',正文:'body'} as const;
const kinds:Record<string,AssetType>={技能:'skill',skill:'skill',prompt:'prompt',提示词:'prompt',工具:'tool',tool:'tool',智能体:'agent',agent:'agent',ai_app:'ai_app',ai应用:'ai_app'};
const typePattern=/技能|skill|prompt|提示词|智能体|agent|工具|tool|ai[ _]?app|ai应用/i;

// Reclassifying new requests must never widen replay eligibility for older turns.
export const routingVersion=5;

export function allowDialogueReply(reply:string){
 return !!reply.trim()&&!siteMaterial(reply)&&!privateRequest(reply);
}

const continuation=/^(?:(?:把|将)?(?:上面|之前|刚才|刚刚|上|这|那)(?:那|这)?一?(?:句|段|版|个回答|个回复)(?:话|文字)?[, ]*)?(?:请|再|更|稍微|换个|换一种|改成|改为|写得|说得){0,3}(?:短|长|详细|精简|简洁|简短|具体|生动|正式|轻松|自然|口语化|幽默|通俗|直接|温柔|温暖|语气|说法|风格|扩写|缩写|续写|展开|举个例子|继续|接着说|接着写|来一个|来一版|说一遍)(?:一点点|一?点儿?|一些|些|一下|说说|下去|写|讲|说|版本|风格|语气)?[吧呢吗呀的地,.!?。 ]*$/;
const greeting=/^(?:你好|您好|嗨|哈喽|早安|晚安|早上好|谢谢|多谢|辛苦了|你是谁|你能做什么|在吗|问题|再问|继续聊|继续说|接着说|继续|再来一个|再说一遍|换个说法|再短一点|详细一点|展开说说)[呀啊吧呢!?.。 ]*$/;
const creative=/^(?:换个话题[,。 ]*)?(?:请你|请|再|给我|为我|你能|能不能)?(?:(?:陪我)?聊聊|讲一?个|讲一讲|想(?:一|几|个|两|三|点|些)|给出|你觉得|你认为|说说|谈谈|讲讲|解释|介绍|科普|举例|举个例子|分析一下|推荐|构思|设计|策划|规划|写|生成|创作|编一|翻译|润色|改写|修改这段|把(?:上|这)段(?:写|改|缩|扩)|(?:如果|假如|要是).{1,24}(?:会|怎样|如何)|(?:不要|不用|别)(?:创建|新建))/;
const request=/(?:给|为|用|以|围绕|关于|基于|针对|打算|想要|需要|想请|想让).{0,60}(?:写|想|设计|构思|起名|取名|编|生成|创作|建议|方案|灵感|思路|规划|文案|笑话|故事|例子)|(?:帮忙|帮我|请你|能不能|可否|可以|来|陪我|一起)(?:写|聊聊|分析|做个|想个|想想|讲|推荐|出个|说说|改写|润色|规划)|(?:写|讲|编|来|想|构思|拟)(?:一|两|三|几|个|段|首|篇|份|句|点|些)|^第[一二三四五六七八九十\d]+个改成/;
const consultation=/(?:为什么|怎么|如何|怎样|为何|有什么建议|有什么区别|有什么不同|有什么好处|有何区别|有啥区别|什么是|啥叫|什么意思|是什么|是否合适|能做些什么|有没有建议|值得吗|比较好|合适吗|可行吗|你觉得|你认为|怎么看待|说来听听|能否解释|好不好|有何看法|有何建议|有何不同|有什么办法|有哪些方法|能不能教我)/;
const englishDialogue=/^(?:hello|hi|thanks|thank you|let's talk|tell me|explain|what is|what are|why|how|write|generate|brainstorm|translate|describe|suggest|give me|summarize)\b/i;

// Parse output labels only after an explicit create command. Never discard a
// source qualifier in the supplied subject or instructions.
function compositionMaterial(s:string){
 return s.replace(/(?:收进|收到|存入|保存到)(?:我的)?资产库(?=[，,。！!\s]|$)/,'')
  .replace(/((?:存成|存为|保存为|保存成|创建|新建|新增|整理成|整理为|记为|记成)\s*(?:一?[个份条])?\s*)(?:我的)?(?:新)?(?:提示词|技能|智能体|工具|AI应用|prompt|skill|agent|tool|ai[ _]?app)?\s*(?:草稿|资产)(?=[，,。！!：:\s]|$)/i,'$1')
  .replace(/((?:提示词|技能|智能体|工具|AI应用|prompt|skill|agent|tool|ai[ _]?app)\s*)(?:草稿|资产)[。！! ]*$/i,'$1')
  .replace(/^(create|save|make a new)\s+(?:an? |new )?(?:prompt|skill|agent|tool|ai app)\s+(?:draft|asset)\s+(?=for |to |about |with |:)/i,'$1 ');
}

export function allowDialogue(input:string){
 return eligibleDialogue(input,true);
}

function eligibleDialogue(input:string,independent:boolean){
 const s=cleanRequest(input.normalize('NFKC'));
 if(!s||siteMaterial(input)||privateRequest(s)&&!generalAdvice(s))return false;
 return (independent&&conversationalRequest(input))||generalAdvice(s)||continuation.test(s)||greeting.test(s)||creative.test(s)||
  request.test(input)||consultation.test(s)||englishDialogue.test(s);
}

// A model response never enters the command parser. Only an affirmative user
// instruction can select a write path. Unrecognized requests remain local.
export async function decide(db:Db,owner:string,input:string,prior?:Prior,answer?:string):Promise<Decision|undefined>{
 const text=cleanRequest(input);
 if(!prior?.search&&!prior?.source&&!prior?.card&&allowDialogue(input)&&
    /有啥区别|有什么区别|有哪些方法|有没有建议/.test(text)&&!privateRequest(text)&&!typePattern.test(text)&&!/(?:建|存|改|写入|整理|收录|删除|发布)/.test(text))return;
 const chatCopy=/^(?:把|将)?(?:刚才|刚刚|上面|之前|上|这|那)(?:那|这)?一?(?:句|段|版|个回复|个回答)(?:话|文字|内容)?\s*(?:另存为|另存成|存成|存为|保存成|保存为|整理成|整理为)/.test(text);
 if(chatCopy){
   if(!answer||!prior?.dialogueText||prior.reply!==answer||prior.search||prior.source)
    return {search:prior?.search,reply:'请指定刚才的聊天内容，或直接输入要整理的文字。'};
 }
 const normalized=chatCopy?text.replace('另存','保存').replace(/^(?!把|将)/,'把'):input;
 const decision=await route(db,owner,normalized,prior,answer);
 if(decision&&!decision.compose)return decision;
 const s=cleanRequest(normalized);
 // A request to save the current chat can refer to the conversation, never
 // to other records. Only the independently approved history is available.
 const material=compositionMaterial(s);
 if(decision?.compose){
   if(!siteMaterial(material)&&!/(?:我|本人).{0,12}(?:笔记|清单|文稿|库中|库里)|\b(?:our|previous|earlier|existing|recent|stored|internal|workspace|collection|history|notes?)\b/i.test(material))return decision;
 }else if(eligibleDialogue(input,!prior?.search&&!prior?.source)&&(!(prior?.search||prior?.source)||
   !continuation.test(s.normalize('NFKC'))&&!/(?:上段|继续|接着|展开|再来|刚才|这个|那个|上面|前面|这些|那些|它|第[一二三四五六七八九十\d]|\b(?:it|them|these|those|above|previous)\b)/i.test(s)))return;
 return {blocked:true,search:prior?.search,reply:'想查找哪项资产，还是聊一个新话题？请补充关键词或具体问题。'};
}

async function route(db:Db,owner:string,input:string,prior?:Prior,answer?:string):Promise<Decision|undefined>{
 const text=cleanRequest(input);
 const active=prior&&!prior.cancelled&&!prior.saved?prior.card:undefined;
 // Notes are private even if they contain a question, quotation, negation
 // or conditional. A malformed or orphaned note also stays on site.
 if(/^(?:我的)?(?:摘记|笔记|备注)[是:：]/.test(text)){
   if(prior?.needsNote&&/^[^:：是]+[是:：]\s*[^\s。！!]/.test(text))
     return {source:prior.source,search:prior.search,reply:'请核对摘记。'};
   return {reply:'请先选择公开来源，再以「我的摘记：」开头补充内容。'};
 }
 const local=await localIntent(db,owner,input,prior?.search);
 if(local&&(!prior?.needsNote||isSearch(text)||local.search?.items!==prior.search?.items&&!local.source))return local;
 if(prior?.needsNote&&!/^(?:取消来源|取消选择|放弃来源|从我的)/.test(text))
   return {search:prior.search,reply:'未添加摘记。请重新选择来源，并以「我的摘记：」开头补充内容。'};
 if(/^(?:确认|保存|确定|提交|取消|发布|撤回|删除)[。！! ]*$/.test(text))
   return {reply:'文字不会写入资产。保存需要核对预览并点击确认按钮。'};
 if(/^(?:把这个处理一下|处理一下|改一下|修改一下|帮我改一下|改改|新建|创建|记一下)[。！! ]*$/.test(text))return clarify;
 if(/^(?:发布|公开(?!库|资产)|删除|撤回|下架)|(?:并|然后|再|并且|直接)(?:发布|公开|删除|撤回)/.test(text))
   return {reply:'助手仅能预览本人草稿或工作版的变更，不能发布、撤回或删除。'};
 const english=text.match(/^(?:change|update|set|replace)\s+(?:the )?(title|summary|body)\s+(?:of|for|on)\s+(?:my )?(.+?)\s+(?:to|with)\s+(.+)$/i);
 const label=english?.[1].toLowerCase();
 const normalized=english?'把'+english[2]+(label==='title'?'标题':label==='summary'?'摘要':'正文')+'改为'+english[3]:text;
 const command=normalized.replace(/^(?:更新|修改|编辑|调整)(?=.+(?:标题|名字|摘要|名称|正文|用途))/, '')
  .replace(/(?:改(?:个)?名|更名|重命名)(?:为|叫|成|叫做|到)/,'标题改为')
  .replace(/(?:名字|题目)(?=\s*(?:改|换|设|更新|调整))/,'标题').replace(/^(?:再|就|只|直接|麻烦|请)*(?:帮忙)?(?:把|将)?(?:这张卡片|这个预览|预览中|预览里)?的?(?=标题|摘要|正文|名称)/,'')
  .replace(/(?:改一下为|改一下成|改成了|改到|换为|调整成|修改成|更新成|设成|写成|变成|替换为|替换成)/,'改为')
  .replace(/[。！!]$/,'').replace(/((?:改成|改为|换成|调整为|修改为|更新为|设为)\s*)[“「"]([^“”「」"]+)[”」"]$/,'$1$2');
 const standalone=/^(?:另(?:外|起)|换个话题|不依赖|不参考|重新开始|独立|全新|新建|创建|create|new)/i.test(text);
 const refers=/(?:这|那|上面|刚才|之前|前面|第[一二三四五六七八九十\d]|它|结果|来源|原文|附件|摘记|资料|摘要|正文|标题|对比|比较|对应|基于|据此|照着|仿照|同样|同款|提取|总结一下|展开|再短|写短|改写|润色|\b(?:this|that|it|those|them|above|previous|first|second|result|summary|rewrite|summarize|compare)\b)/i.test(text);
 const site=prior?.source||prior?.search||active?.target;
 if(/^(?:publish|delete|withdraw|remove|unpublish)\b/i.test(text)||/(?:发布|下架|删除|撤回|设为公开|直接公开)/.test(text))return {reply:'助手只能保存草稿或工作版，不能发布、删除或撤回。'};
 const newDraft=/(?:新建|创建|新增|保存为|保存成|存为|存成|记为|记成|整理成|整理为|做成|收进|存入|存到|收录|\b(?:create|save|store|make a new)\b)/i.test(text);
 if(newDraft&&/^(?:另|换个话题|新建|创建|新增|保存|记为|记成|把|将|收录|独立|create|save)/i.test(text)&&!uncertain.test(input)&&!/[“「"](?:创建|新建|保存)/.test(text)&&(!site||standalone&&!/第[一二三四五六七八九十\d]|上面|刚才|结果|附件|原文/.test(text))){
   const kind=text.match(typePattern)?.[0].toLowerCase().replace(' ','_');
   const type=kind?kinds[kind]:undefined;
   const details=text.match(/(?:标题|名称|名字|题目|叫做|叫|名为|title)\s*(?:是|为|叫|[:：])?\s*(.+?)[，,；;。\n]\s*(?:(?:摘要|summary)\s*(?:是|为|[:：])?\s*(.+?)[，,；;。\n]\s*)?(?:正文|内容|body|content)\s*(?:是|为|写|[:：])?\s*(.+)$/is);
   if(type&&details){
    const strip=(v:string)=>v.trim().replace(/^[《“「"]|[》”」"]$/g,'');
    const fields={title:strip(details[1]),summary:strip(details[2]||''),body:strip(details[3])};
    if(fields.title&&fields.body)return {preview:{type,fields},reply:'请核对新建草稿的标题与正文。'};
   }
 }
 const indirect=uncertain.test(input)&&!/[“「"]/.test(input)||uncertain.test(command)||/[？?]|怎么|如何|是否|能否|可以吗|如果|假如|假设|比如|例如|示例|不要|不想|别再|别帮|不用|无需|不必|不需要|不能|不会|不改|请勿|取消|解释|举例|引用|[“”「」『』"`]|^(?:别|勿|不|假使)|[吗呢么]([。！!]?)$/.test(command);
 if(!site&&!active&&generalAdvice(text))return;
 if(indirect&&!/^取消(?:来源|选择|引用)$/.test(text)){
   if(site&&refers)return {search:prior?.search,reply:'请说明要查看的编号或具体改动，站内资料不会发给模型。'};
   if(prior?.search&&/^(?:它|这条|这个|那个|第|用第|比较|对比)/.test(text))return lookup(db,owner,'它',prior.search);
   if(privateRequest(text)||/另存|我的资产|《|附件|查询结果|^从我的|我的.+(?:改|保存)|\bmy (?:asset|document|draft)\b/i.test(text))return {reply:'站内资料不会自动发给模型。如需操作，请明确说明目标和变更。'};
   return;
 }
 const change=command.match(/^(?:把|将|修改)?(.*?)(?:的)?(标题|名称|摘要|用途|正文)\s*(?:改为|改成|换成|修改为|调整为|更新为|设为)\s*(.+)$/s);
 if(change){
   const [,raw,label,value]=change,key=keys[label as keyof typeof keys];
   const name=raw.trim().replace(/[，,、：: ]+$/,'').replace(/^(?:把|将|给|为)?(?:我(?:那|这)(?:个|条|份|篇)|我(?:之前|上次)(?:写|保存|建|存|做)(?:过)?的|我的资产|我名下的?|我自己的?|我的|本人(?:名下)?的?|资产|草稿|预览|当前选中)?/,'').replace(/^[《“「"](.+)[》”」"]$/,'$1').trim()
    .replace(/^(?:the )?(first|second|third)(?: one| item| result)?$/i,(_,v)=>'第'+(['first','second','third'].indexOf(v.toLowerCase())+1)+'条');
   const next=key==='title'?bilingualTitle(value)||value.trim():value.trim();
   if(!next||/^(?:什么|啥|合适|更合适|好一点|一些|待定|空|一下|.*(?:怎么样|好不好))$/.test(next)||/^(?:一下|更好|.+一点|[.。…]+)$/.test(next)||/(?:标题|名称|摘要|正文)(?:改为|改成)/.test(next))return clarify;
   if(!name&&active&&!active.target){
     if(active.fields[key]===next)return {reply:'预览没有变化。'};
     return {reply:'已调整新建草稿预览，请重新核对。',preview:{type:active.type,fields:{...active.fields,[key]:next}}};
   }
   let target:Target|undefined;
   let search:Search|undefined;
   if(!name&&active?.target)target=active.target;
   else if(!name||/^(?:它|这个|这条|这个资产|那条|这份|这项|刚才那条|选中的|第[一二三四五六七八九十\d]+[条个项份]?)$/.test(name)){
     const s=prior?.search;
     if(!s||s.public)return {reply:s?.public?'公开结果不能直接修改，请在我的资产中选择本人工作版。':clarify.reply};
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
 if(site&&refers&&!standalone)return {search:prior?.search,reply:'请指定资产编号和具体操作。站内内容不会发送给模型。'};
 if(/^(?:把|将)?.*(?:标题|摘要|正文)(?:改|换|调整|修改|更新)|^(?:改改|修改|更新|编辑)(?:它|一下|这条|这个|那个|资产)?$/.test(text))return clarify;
 const partial=text.match(/^(?:修改|改一下|更新|编辑)(?:我的)?(.+?)$/);
 if(partial&&!/^(?:上|这|刚才|那|前|第|一段|下文|下面)/.test(partial[1])){
   const search=await findMine(db,owner,partial[1].replace(/^《(.+)》$/,'$1'));
   return {search,reply:'请指定本人资产和具体改动，例如「把第一个摘要改为闭店前复核」。'};
 }
 // A type-only reply can complete an explicit request in this conversation.
 const continued=prior?.askType&&/^(?:用|作为|就用)?\s*(?:技能|skill|prompt|提示词|智能体|agent|工具|tool|ai[ _]?app|ai应用)\s*[吧。！!]?$/i.test(text);
 const create=newDraft&&/^(?:另|换个|独立|全新|重新|新增|新建|创建|保存|存为|存成|记为|记成|把|将|为我|给我|请将|收进|存入|收录|整理为|整理成|create|save|store|make a new)/i.test(text);
 const saveDiscussion=/^(?:(?:刚才|刚刚|咱们|上面|这|那|把|将).*)?(?:存下来|保存下来|存成草稿|收到资产库)/.test(text);
 if(continued||create||saveDiscussion){
   if(site&&(!standalone||/第[一二三四五六七八九十\d]|上面|刚才|结果|附件|原文/.test(text))||/《|我的资产中|附件|查询结果/.test(text))return clarify;
   const kind=text.match(typePattern)?.[0].toLowerCase().replace(' ','_');
   const compose=kind?kinds[kind]:undefined;
   // A generic create request has no content to transmit, even if an
   // unrelated answer happens to be present in the conversation.
   const subject=text.replace(typePattern,'').replace(/^(?:新建|新增|创建|保存|记为|记成|存为|存成|create\b|save\b|make\b)/i,'')
     .replace(/一?[个份条]|我的|本人|新的?|草稿|资产|记录|吧|呀|啊|一下|\b(?:an?|new|my|draft|asset|please)\b|[。！!，,\s]/gi,'');
   if(!continued&&!subject)return {reply:compose?'请说明草稿的主题或正文。':'请补充要创建的资产类型和内容。'};
   if(!compose){
     if(saveDiscussion||/草稿|资产|\b(?:asset|draft)\b/i.test(text))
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
 if(/(?:这|那)(?:条|两条|份|项)资产|第[一二三四五六七八九十\d]+(?:条|项|份)|公开库|草稿|资产库|站内|^compare (?:the )?(?:first|these)|^update my/i.test(text))return clarify;
 if(privateRequest(text)||/《|我的资产|查询结果|附件|另存|^从我的|^(?:打开第|用第|比较第|展开更多|取消来源)|^(?:创建|新建|保存为|记为)|(?:把|将).*(?:新建|保存为)|^(?:把|将)?我的.*改/.test(text)||prior?.source&&/^(它|这个|这条|该)/.test(text))return clarify;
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
