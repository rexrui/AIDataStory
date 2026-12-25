import type {Db} from '../db.js';
import {discover,filters} from '../discovery/store.js';
import {tooLong} from './catalog.js';
import {isSearch,lookup,type Search,type Trail} from './chat-search.js';
import {types,type AssetType} from './model.js';

const typeNames:Record<string,AssetType>={skill:'skill',技能:'skill',prompt:'prompt',提示词:'prompt',tool:'tool',工具:'tool',agent:'agent',智能体:'agent',aiapp:'ai_app',ai应用:'ai_app'};
const kind=/\b(?:skills?|prompts?|tools?|agents?|ai[ _]?apps?)\b|技能|提示词|工具|智能体|AI应用/i;
const own=/我的|我(?:自己)?(?:之前|以前|上次|最近|写|存|建|做|保存|收藏|有)|草稿|私有|本人|\b(?:my|mine|private|drafts?)\b/i;
const shared=/公开|公共|大家|别人|全站|\bpublic\b/i;
const noun=/资产|资料库|知识库|库里|站内|记录|草稿|公开库|\b(?:assets?|library|catalog|drafts?)\b/i;
const query=/^有(?:做|能|可以|用来|关|没有)|找|搜|检索|查一?下|查找|查询|翻出|调出|列出|列一下|筛选|有没有|有哪些|哪几|有没|看看|看下|看一看|想看|给我看|我存过|我写过|我做过|我之前|翻翻|调一下|能看到|在哪里|在哪儿|在哪|还有没有|有无|\b(?:find|search|show|list|look up|do (?:i|we) have|are there|any)\b/i;
const comparison=/对比|比较|比一比|比一下|区别|差异|不同|一样吗|哪个更|哪条更|\b(?:compare|difference|differ|versus|vs)\b/i;
const reference=/第[一二两三四五六七八九十\d]|[①-⑩]|前两|这两|两条|两份|这俩|它们?|那两|上述|上面|这些|那个|这个|这条|那条|刚才|刚刚|其中|上一个|后一条|前一条|结果|来源|原文|摘要|正文|附件|\b(?:those|these|them|it|first|second|third|last|results?|previous|above|the two)\b/i;
const saveCopy=/整理(?:为|成)(?:我的|本人)?(?:新)?草稿|复制到我的|保存到我的|另存|另建副本|存一份|存个副本|另存一份|做个副本|保存一份|复制一份|存(?:为|成)(?:我的)?(?:新)?草稿|\bsave (?:a copy|.+ as (?:a )?draft)\b/i;
const writing=/创建|新建|保存|写入|整理[成为]|存[成入为到]|记[为成]|收进|改[成为下]|修改|更新|换成|改一下|\b(?:create|save|update|change|edit)\b/i;
export const uncertain=/怎么|如何|能否|是否|假设|假如|如果|要是|比如|例如|举例|示例|引用|解释|不要|不想|不需要|不用|不必|无需|别|勿|取消|并非|不打算|不改|并不|暂时不|不希望|不准|不许|莫要|先别|不要再|要不要|能不能|可不可以|能否|你说|他说|她说|有人说|假使|要是|万一|假定|先不|暂不|^不|[?？]|[吗呢么][。！! ]*$|\b(?:if|not|never|don't|do not|how|example|suppose|would|could|should|can i)\b/i;
const ordinal=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
function numbers(text:string){
 const normalized=text.replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/gi,k=>String(ordinal.indexOf(k.toLowerCase())+1));
 return [...new Set([...normalized.matchAll(/第?\s*(\d+|[一二三四五六七八九十①②③④⑤⑥⑦⑧⑨⑩])(?:个|条|份|项|号|篇|款|种|版|[，、和跟与]|$)|第(\d+|[一二三四五六七八九十])|\b(\d+)\b/g)].map(m=>{
  const k=m[1]||m[2]||m[3];return Number(k)||'一二三四五六七八九十'.indexOf(k)+1||'①②③④⑤⑥⑦⑧⑨⑩'.indexOf(k)+1;
 }))];
}
export const cleanRequest=(s:string)=>s.trim().replace(/^(?:请问|麻烦你|麻烦|能不能|可以|能|请|帮我|帮忙|我想要|我想|请你|劳驾|再帮我|please\b|could you\b|can you\b|help me\b|i want to\b|i'd like to\b|\s)+/i,'').trim();

type Result=Trail&{reply:string;loginRequired?:boolean};
const login={loginRequired:true,reply:'请先登录，再继续对话或管理本人资产。'};
export async function localIntent(db:Db,owner:string,text:string,prior?:Search,guest=false):Promise<Result|undefined>{
 const s=cleanRequest(text);
 if(guest&&(own.test(s)||writing.test(s)||saveCopy.test(s)))return login;
 const indirect=uncertain.test(text)||/[“”「」『』"`]/.test(s);
 const editing=writing.test(s)&&!isSearch(s)&&!/^站内/.test(s)&&!/^(?:find|search|show|list|look up)\b/i.test(s);
 if(!editing&&/^(?:聊聊|换个话题|不说这个|换个问题|let's talk|new topic)/i.test(s)&&!noun.test(s)&&!reference.test(s))return;
 const compare=comparison.test(s);
 const copy=saveCopy.test(s);
 const refs=numbers(s);
 const pointing=reference.test(s)||/^\d+[条个号]?$/.test(s);
 if(prior&&!editing&&/^(?:更多|展开更多|下一页|继续显示|加载更多|显示更多|再看五条|more|next(?: page)?)[。.！! ]*$/i.test(s))
  return lookup(db,owner,'展开更多',prior);
 if(prior&&(compare||copy||pointing)&&(!editing||copy)&&!/^从我的/.test(s)&&
    !(query.test(s)&&!pointing&&!compare)){
  if(copy&&indirect)return {search:prior,reply:'没有另存。请明确指定要另存的一项。'};
  let selected=refs;
  if(compare&&/前两|first two/i.test(s))selected=[1,2];
  else if(!refs.length&&compare){
   if(prior.focus?.length===2)selected=prior.focus;
   else if(prior.shown===2)selected=[1,2];
  }
  if(!selected.length&&!compare)selected=prior.focus?.length===1?prior.focus:prior.shown===1?[1]:[];
  if(selected.length!==(compare?2:1)||selected.some(n=>n<1||n>prior.shown)||copy&&compare)
   return {search:{...prior,focus:undefined},reply:compare?'请指定两个不同的已显示编号。':'请指定已显示的一个编号，或重新说明要找的资产。'};
  const focus=selected.map(n=>'第'+n+'条').join('和');
  return lookup(db,owner,compare?'比较'+focus:copy?'用'+focus+'另存':'打开'+focus,prior);
 }
 if(/^从我的/.test(s)&&copy&&!indirect)return lookup(db,owner,s);
 const explicit=isSearch(s)||query.test(s)&&(!/^(?:怎么|如何|为什么|what|how)/i.test(s)||noun.test(s))||shared.test(s)&&noun.test(s);
 const scoped=/^有.+(?:吗|么|没|[？?])/.test(s)&&kind.test(s)||noun.test(s)||own.test(s)&&kind.test(s)||/^(?:我的|公开的?|《.+》|(?:my|public)\s)/i.test(s)||
   kind.test(s)&&!uncertain.test(s)&&!/(?:写|设计|生成|创建|新建|保存|整理|帮忙|做|给|提供|解释|介绍|\b(?:write|create|draft|make|generate|explain)\b)/i.test(s)&&!/^([a-z_ ]+|技能|提示词|工具|智能体)$/i.test(s);
 if(editing||/^取消/.test(s))return;
 if(!explicit&&!scoped&&!kind.test(s)&&/^(?:[\p{Script=Han}]{2,16}|[a-z]+(?: [a-z]+){0,3})$/iu.test(s)&&!/(?:你好|谢谢|早安|晚安|请|如何|为何|为什么|什么|怎么|帮|写|确认|保存|取消|修改|发布|创建|新建|生成|改|更多|继续|介绍|说说|聊|\b(?:hello|hi|thanks|explain|tell|what|how|why|yes|no|save|create)\b)/i.test(s)){
  // A short bare title may be an asset. Return only authorized matches.
  const result=await discover(db,filters({q:s,mode:'semantic',limit:'10'}),guest?{}:{owner,managementStatus:''});
  if(result.items.length){
   const items=result.items.map(a=>({id:a.id,revision:a.revision,public:guest}));
   return {search:{q:s,public:guest,items,shown:Math.min(5,items.length)},reply:guest?'以下是公开匹配项。':'以下是本人资产的匹配项。'};
  }
 }
 if(!explicit&&!scoped&&!(/^(?:跟|与|关于|有关|相关|有没有|有无)/.test(s)&&kind.test(s)))return;
 const pub=guest||shared.test(s)&&!own.test(s)||!own.test(s)&&!shared.test(s)&&!!prior?.public;
 const match=s.match(kind)?.[0];
 const term=s.replace(/^(?:有(?:没有)?(?:做|能做|用于|可以做|能|可以|用来|关于)?|有哪些|我之前(?:写|存|建|做)(?:过)?的)/,'').replace(kind,' ').replace(/\b(?:find|search|show|list|look up|do i have|do we have|are there|me|my|our|public|private|assets?|library|for|about|related to|in|the|any|drafts?)\b/gi,' ')
  .replace(/(?:切换到|切到|换成|只看|想看|给我看|我存过|我写过|我做过|我之前|翻翻|调一下|能看到|在哪里|在哪儿|在哪|还有没有|有无|看一看|看看|看下|看|找一找|找找|检索|翻翻|查询|查找|搜索|搜搜|查一下|找一下|搜一下|搜|找|(?<!检|巡|核|复|调)查|列出|列一下|翻出|调出|筛选|在我的|我的资产|我(?:以前|之前|上次|最近)?(?:写|存|建|做|保存|创建)(?:过|了)?的?|我的|我有|公开库|公开资产|公开的?|公共库|站内|资产库|资料库|知识库|库里|里边|里面|还有没有|有没有|有无|有没|有哪些|哪几条|在哪里|在哪儿|在哪|关于|有关|相关|标题包含|标题含|包含|关键词|一下|草稿|资产|记录|[《》“”「」"：:，,？?。！!])/g,' ')
  .trim().replace(/^(?:在|从|里|中|我|和|与|跟|有|的|做|能做|那份|那些|所有|都|哪条|一条|一个|之前|之前的|给我|一份|一些|所有|全部|\s)+|(?:的|吗|呢|吧|有|都|相关的|\s)+$/g,'').replace(/\s+/g,' ');
 const q=term||prior?.q||'';
 if(tooLong(q))return {reply:'请缩短查询条件，最多 200 字、12 个关键词。'};
 const type=match?typeNames[match.toLowerCase().replace(/[ _]|s$/g,'')]:term?undefined:prior?.type;
 const result=await discover(db,filters({q,type,mode:'semantic',limit:'10'}),pub?{}:{owner,managementStatus:''});
 const items=result.items.map(a=>({id:a.id,revision:a.revision,public:pub}));
 const shown=Math.min(5,items.length);
 const search={q,type,public:pub,items,shown};
 const label=(pub?'公开库':'我的资产（含草稿）')+(type?' · '+types[type]:'');
 return {search,reply:label+(result.fallback_reason?'，已回退全文查找':'')+(shown?'。找到 '+result.total+' 条，已显示 '+shown+' 条。':'。没有找到匹配结果，请换个关键词。')};
}
