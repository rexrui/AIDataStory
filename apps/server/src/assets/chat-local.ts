import type {Db} from '../db.js';
import {discover,filters} from '../discovery/store.js';
import {tooLong} from './catalog.js';
import {isSearch,lookup,type Search,type Trail} from './chat-search.js';
import {types,type AssetType} from './model.js';

const typeNames:Record<string,AssetType>={skill:'skill',技能:'skill',prompt:'prompt',提示词:'prompt',tool:'tool',工具:'tool',agent:'agent',智能体:'agent',aiapp:'ai_app',ai应用:'ai_app'};
const kind=/\b(?:skills?|prompts?|tools?|agents?|ai[ _]?apps?)\b|技能|提示词|工具|智能体|AI应用/i;
const own=/我自己|我早先|我以前|我此前|我曾|我名下|我那|我这|我的|我(?:自己)?(?:之前|以前|上次|最近|写|存|建|做|保存|收藏|有)|草稿|私有|本人|\b(?:my|mine|private|drafts?)\b/i;
const shared=/公开|公共|大家|别人|全站|\bpublic\b/i;
const noun=/资产|资料库|知识库|库里|站内|站里|站上|平台里|平台上|库中|库内|资料夹|工作版|记录|草稿|公开库|\b(?:assets?|library|catalog|drafts?)\b/i;
const retrieval=/列(?:出|下|一列|一下|给我)|调阅|调取|拿(?:出|来)|取出|展示|找出|翻出|翻下|检索|调出|搜寻|查阅|拉出|列举|罗列|显示|打开|浏览|\b(?:retrieve|locate|pull up|fetch|display|bring up|browse)\b/i;
const collection=/收藏|书签|星标|点过赞|\b(?:bookmarks?|favourites?|favorites?|starred)\b/i;
const possession=/我(?:自己|名下|个人|曾经?|以前|之前|最近|上次|早先|此前|早前|前阵子)?(?:存|写|保存|上传|发布|建|创建|做|整理|收录|录入|收藏)(?:过|好|下|了|的)|我名下|我自己的|\b(?:i (?:saved|created|wrote)|my own)\b/i;
const query=/^有(?:做|能|可以|用来|关|没有)|找|搜|检索|查查|查一?下|查找|查询|翻出|调出|列出|列一下|筛选|有没有|有哪些|哪几|有没|看看|看下|看一看|想看|给我看|我存过|我写过|我做过|我之前|翻翻|调一下|能看到|在哪里|在哪儿|在哪|还有没有|有无|有啥|还有啥|还在吗|还留着|能找到|翻一下|调出来|列给我|帮我看|\b(?:find|search|show|list|look up|do (?:i|we) have|are there|any)\b/i;
const comparison=/对照|不一样|放在一起|放一块|比比|相似|异同|怎么选|有何区别|各自|分别|哪个适合|哪个比较|谁更|对比|比较|比一比|比一下|区别|差异|差在|差别|有何不同|有何异同|不同|一样吗|哪个更|哪条更|\b(?:compare|difference|differ|versus|vs)\b/i;
const reference=/[0-9一二三四五六七八九十]号|头两|前俩|两者|前者|后者|这几|那几|刚选|选中|末尾|最前|最后|首条|头一|前面|这份|那份|该项|该条|上一项|下一项|第[一二两三四五六七八九十\d]|[①-⑩]|前两|这两|两条|两份|这俩|它们?|那两|上述|上面|这些|那个|这个|这条|那条|刚才|刚刚|其中|上一个|后一条|前一条|结果|来源|原文|摘要|正文|附件|\b(?:those|these|them|it|first|second|third|last|results?|previous|above|the two)\b/i;
const saveCopy=/整理(?:为|成)(?:我的|本人)?(?:新)?草稿|复制到我的|保存到我的|另存|另建副本|存一份|存个副本|另存一份|做个副本|保存一份|复制一份|存(?:为|成)(?:我的)?(?:新)?草稿|\bsave (?:a copy|.+ as (?:a )?draft)\b/i;
const writing=/建(?:一?个|一?份|一?条)|改(?:个)?名|更名|重命名|存下|存些|存一|存下来|新增|收录|做成|换一下|换个|改一改|调整|编辑|设为|创建|新建|保存|写入|整理[成为]|存[成入为到]|记[为成]|收进|改[成为下]|修改|更新|换成|改一下|\b(?:create|save|update|change|edit)\b/i;
export const uncertain=/怎么|如何|能否|是否|假设|假如|如果|要是|比如|例如|举例|示例|引用|解释|不要|不想|不需要|不用|不必|无需|别|勿|取消|并非|不打算|不改|并不|暂时不|不希望|不准|不许|莫要|先别|不要再|要不要|能不能|可不可以|能否|你说|他说|她说|有人说|假使|要是|万一|假定|先不|暂不|^不|[?？]|[吗呢么][。！! ]*$|\b(?:if|not|never|don't|do not|how|example|suppose|would|could|should|can i)\b/i;
const ordinal=['first','second','third','fourth','fifth','sixth','seventh','eighth','ninth','tenth'];
function numbers(text:string){
 const normalized=text.replace(/\b(first|second|third|fourth|fifth|sixth|seventh|eighth|ninth|tenth)\b/gi,k=>String(ordinal.indexOf(k.toLowerCase())+1));
 return [...new Set([...normalized.matchAll(/第?\s*(\d+|[一二三四五六七八九十①②③④⑤⑥⑦⑧⑨⑩])(?:个|条|份|项|号|篇|款|种|版|[，、和跟与]|$)|第(\d+|[一二三四五六七八九十])|\b(\d+)\b/g)].map(m=>{
  const k=m[1]||m[2]||m[3];return Number(k)||'一二三四五六七八九十'.indexOf(k)+1||'①②③④⑤⑥⑦⑧⑨⑩'.indexOf(k)+1;
 }))];
}
export const cleanRequest=(s:string)=>s.trim().replace(/^(?:请问|麻烦你|麻烦|能不能|可以|能|请|帮我|帮忙|我想要|我想|请你|劳驾|再帮我|please\b|could you\b|can you\b|help me\b|i want to\b|i'd like to\b|\s)+/i,'').trim()
 .replace(/^(?:给我|为我|替我)?建(?:一?个|一?份|一?条)/,'新建一个');

const page=/(?:向|往|再|继续)?[下后]翻|翻[下后]|翻动|翻篇|后面(?:的|还有|呢|几)|再(?:给我|显示|看|来|多看|展示|列出|多来)(?:下|后|几|些|一点|[0-9五]|一[批页组])|继续(?:翻|往|列|加载|展示)|下[一个]*[页批组]|翻(?:到|一|下|后|页)|往后翻|下一批|下一页|下五条|后五条|再来(?:几|五|一批)|接着看|再往后|继续看|展开更多|查看更多|加载更多|显示更多|^(?:展开|更多|继续显示|再看五条|more|next(?: page)?)[。.！! ]*$|\b(?:next page|show more|more results)\b/i;
const localObject=/我(?:名下|那|这|的(?:那|这)|保存的|之前的)|这(?:条|项|份|篇|款)|那(?:条|项|份|篇|款)|(?:上|下|前|后)(?:一|个)?(?:条|项|份|篇)|(?:第|前|后)[一二两三四五六七八九十0-9]+(?:条|项|份|篇)|《|原文|附件|摘记|检索结果|查询结果|工作版|已发布|\b(?:my (?:saved|private|published)|previous item|last item)\b/i;
const operation=/改|换|存|删|发给|送给|交给|外发|转发|导出|上传|分享|发布|下架|撤回|公开|复制|移动|整理|重命名|润色|翻译|总结|模型|AI|\b(?:send|share|save|edit|rename|delete|publish|export|summarize)\b/i;
// Enforce locality independently of whether a precise command was understood.
export function privateRequest(s:string){
 return retrieval.test(s)||collection.test(s)||possession.test(s)||/^(?:就|是|用|要|选|说的)?(?:它|这个|那个|刚才那个|这一条|那一个|它们|这俩|两者|前者|后者)(?:呀|啊|吧|呢|啦|了|嘛|呗|[ ?？。！!])*$/i.test(s)||/(?:改(?:个|下|一下)?名|更名|重命名|rename|另起个名|换(?:个|一下)?名字)|^(?:我想|想要?|给我|能否|能|帮忙)?(?:存(?!在|款|储量)|保存|记下|收录|收藏|留下|归档|更新|编辑|变更|写入|收进|录入)|^(?:改|调整|修改|处理)(?:下|一下|一改|改|吧|它|那个|这个)?[。！! ]*$|^(?:把|将|给|用|让|为)?(?:它|那个|这个|上个|下个|第[一二三四五六七八九十0-9]+个).*(?:更新|调整|修改|保存|删除|发布|替换|改名|编辑)|^(?:把|将)第[一二三四五六七八九十0-9]+个.*改|^(?:update|edit|delete|publish|save|store)\b/i.test(s)||
  shared.test(s)&&operation.test(s)||noun.test(s)||localObject.test(s)||page.test(s)||isSearch(s)||saveCopy.test(s)||
  own.test(s)&&(operation.test(s)||kind.test(s)||query.test(s))||
  /(?:名字|标题|名称|摘要|正文|用途).{0,4}(?:改|换|调整|更新|修改)|(?:把|将).*(?:交给|发给|传给|外发|上传).*(?:模型|AI)|^(?:上一页|下一页|打开第|选第|用第|翻页|另存|保存|改名|重命名|取消|撤销)/i.test(s);
}
// Recognize the requested work, not merely a question mark, salutation or
// polite prefix. Scope and reference checks also apply to recalled turns.
const adviceQuestion=/(?:为啥|啥意思|是啥|啥区别|哪种更|有什么(?:看法|意见|思路|窍门|技巧|推荐)|有何(?:意见|思路|技巧)|有啥(?:建议|技巧|看法)|好不好用|靠谱吗|行不行|合不合适|该不该|可以吗|怎么样|有必要吗|值不值得)/;
const adviceRequest=/(?:请教|教教我|指点|支招|出(?:个|点|些|一些)主意|给(?:我)?(?:个|点|些|一些|几个|两点|三条)(?:例子|思路|灵感|意见|建议|方案|理由)|推荐|提提建议|提个建议|出出主意|帮(?:忙|我)(?:排|算|想|分析|规划|设计|写|拟|讲|解释|举例|说明)|(?:做|拟|写|编|想|策划|设计)(?:一?个|一?份|一?段|一?篇|几条|几句|两句|一?封|几种|一?首)|(?:给|为).{1,40}(?:取名|起名|命名|设计|拟定))/;
const topicRequest=/^.{1,60}(?:建议|看法|意见|思路|窍门|技巧|优缺点|区别|差别|利弊|攻略|注意事项)[ ？?呢吗][呀吧啊 ?？!！。]*$/;
const englishAdvice=/^(?:any (?:tips|ideas|suggestions|advice) (?:for|on|about)|tips for|advice (?:on|for)|best way to|what about|what(?:'s| is| are| does| makes| should)|why|when should|how|recommend|suggest|plan|help (?:me )?(?:plan|write|choose|understand)|give me|tell me|teach me|explain|describe|write|translate|brainstorm|compare the pros and cons of)\b/i;
export function conversationalRequest(input:string){
 const raw=input.normalize('NFKC').trim();
 const s=cleanRequest(raw);
 if(!s||siteMaterial(raw)||privateRequest(s)||own.test(s)||kind.test(s)||shared.test(s.replace(/\bpublic speaking\b/i,''))||reference.test(s)||
    writing.test(s)||/查|调阅|翻阅|资料|清单|笔记|回忆|记得|过往|帮我看|那时|当时|之前|当初|曾经|上次|这次|先前|前几天|放哪|在哪|放在|存在|哪儿|库中|库内|来源|条目|哪条|哪个|哪篇|结果|最近用|最近写|用过|做过|保存|建稿|上传|下载|发布|删除|撤销|取消|\b(?:our|saved|stored|previously|recent|old|prior|past|last|earlier|access|open|list|read|show|where|which|records?|notes?|history|collection|results?|workspace|internal)\b/i.test(raw))return false;
 if(/^(?:请教|帮忙|帮我|麻烦|请问|推荐)(?:一下|下|个问题)?[吗呢呀啊 ?!。]*$/.test(raw))return false;
 return adviceQuestion.test(s)||adviceRequest.test(raw)||topicRequest.test(s)||englishAdvice.test(s);
}

// Independent terminology and writing questions have no asset target. Never
// use this exception for quoted records, ownership, or requests to retrieve.
export function generalAdvice(s:string){
 return !noun.test(s)&&!possession.test(s)&&!collection.test(s)&&!localObject.test(s)&&!shared.test(s)&&!own.test(s)&&
  !isSearch(s)&&!retrieval.test(s)&&!/(?:搜|找|检索|查询|原文|第[一二三四五六七八九十0-9]|这份|那个|来源|模型|发布|删除|另存)/.test(s)&&
  /^(?:啥叫|什么叫|什么是|啥是|解释一下|介绍一下|怎么写|如何写|怎样写|为什么|如何理解|what is|what are|explain |how (?:can|do|to) )|^(?:假如|如果|要是|假设)?(?:把|将)?(?:标题|名称|摘要|正文)(?:改|换|调整).*(?:会不会|是不是|合适吗|好不好|怎么样|好么|如何)/i.test(s);
}
type Result=Trail&{reply:string;loginRequired?:boolean};
const login={loginRequired:true,reply:'请先登录，再继续对话或管理本人资产。'};
export async function localIntent(db:Db,owner:string,text:string,prior?:Search,guest=false):Promise<Result|undefined>{
 const s=cleanRequest(text);
 if(guest&&(possession.test(s)||collection.test(s)||own.test(s)||writing.test(s)||saveCopy.test(s)))return login;
 if(ambiguousLookup(s))return guest?login:{search:prior,reply:'想在我的资产里查找哪一项？请提供标题或关键词。'};
 if(collection.test(s))return {reply:'请在「我的收藏」中查看，助手目前可查本人资产和公开库。'};
 if(!prior&&!guest&&conversationalRequest(text))return;
 if(generalAdvice(s)&&(!prior||!reference.test(s)))return;
 const indirect=uncertain.test(text)||/[“”「」『』"`]/.test(s);
 const editing=writing.test(s)&&!isSearch(s)&&!/^站内/.test(s)&&!/^(?:find|search|show|list|look up)\b/i.test(s);
 if(!editing&&/^(?:聊聊|换个话题|不说这个|换个问题|let's talk|new topic)/i.test(s)&&!noun.test(s)&&!reference.test(s))return;
 if(shared.test(s)&&/(?:改名|更名|修改|更新|重命名|(?:摘要|标题|名称|正文).*(?:换|改|设为)|\b(?:edit|update|rename|change)\b)/i.test(s)&&!isSearch(s))
  return {reply:'公开结果不能修改。请在我的资产中选择本人的工作版。'};
 const compare=comparison.test(s);
 if(page.test(s)&&!editing){
  if(!prior)return {reply:'请先说要查找的资产或关键词。'};
  return lookup(db,owner,'展开更多',prior);
 }
 if(/^(?:上一页|往前翻|previous page)/i.test(s))return {search:prior&&{...prior,focus:undefined},reply:'已展示的结果可按原编号查看。'};
 if(/(?:交给|发给|转发给|传给|送到|送给|上传到|调用|外发|让).*(?:外部|模型|方舟|AI)|(?:模型|方舟|外部).*(?:总结|改写|分析|润色)/i.test(s)&&(prior||privateRequest(s)))
  return {search:prior,reply:'站内资产和查询结果不会交给外部模型。'};
 if(/(?:不要|先别|别再|先不|不必|不想|不用|取消|放弃|不要再|勿|不准|禁止|do not|don't|never).*(?:保存|另存|改|删|发布|写入|save|edit|delete|publish)/i.test(s)&&!isSearch(s))return {reply:'未执行操作。'};
 const copy=saveCopy.test(s);
 const refs=numbers(s);
 const pointing=reference.test(s)||/^\d+[条个号]?$/.test(s);
 if(guest&&!prior&&pointing&&refs.length)return {reply:'请先重新查询公开资产，再按已显示的编号追问。'};
 if(!prior&&(copy&&!/^从我的/.test(s)||compare&&pointing&&!editing||/^(?:打开|选中|查看|展开)?第[一二三四五六七八九十0-9]+(?:条|项|份|个|篇)?[呢。？? ]*$/.test(s)))return {reply:'请先查找资产，再指定已显示的编号。'};
 if(prior&&(compare||copy||pointing)&&(!editing||copy)&&!/^从我的/.test(s)&&
    !(query.test(s)&&!pointing&&!compare)){
  if(copy&&(indirect||/什么意思|是什么|不合适|行不行|好不好|怎么样|值不值|不可以|不行|不对|不太|想了解|功能|含义|原理|教程/.test(s)))
   return {search:prior,reply:'仅查看结果，未执行操作。'};
  let selected=refs;
  if(compare&&/前(?:面)?[两二2俩]|头两|first (?:two|2)/i.test(s))selected=[1,2];
  else if(!compare&&prior.focus?.length===2&&/前者|后者/.test(s))selected=[prior.focus[s.includes('前者')?0:1]];
  else if(!compare&&/最后|末尾|末条|末项|\blast\b/i.test(s))selected=[prior.shown];
  else if(!compare&&/最前|首条|第一|头一/.test(s)&&refs.length<=1)selected=[1];
  else if(!compare&&/(?:上|下|前|后)一(?:个|条|项|份|篇)/.test(s))selected=[prior.focus?.length===1?prior.focus[0]+(/[上前]一/.test(s)?-1:1):0];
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
 const explicit=isSearch(s)||retrieval.test(s)||possession.test(s)||query.test(s)&&(!/^(?:怎么|如何|为什么|what|how)/i.test(s)||noun.test(s))||shared.test(s)&&noun.test(s);
 const scoped=/^有.+(?:吗|么|没|[？?])/.test(s)&&kind.test(s)||noun.test(s)||own.test(s)&&kind.test(s)||/^(?:我的|公开的?|《.+》|(?:my|public)\s)/i.test(s)||
   kind.test(s)&&!uncertain.test(s)&&!/(?:写|设计|生成|创建|新建|保存|整理|帮忙|做|给|提供|解释|介绍|\b(?:write|create|draft|make|generate|explain)\b)/i.test(s)&&!/^([a-z_ ]+|技能|提示词|工具|智能体)$/i.test(s);
 if(editing||/^取消/.test(s))return;
 if(prior&&!explicit&&/^(?:再|继续|接着)?(?:总结|润色|改写|换个说法|展开说|说详细|介绍一下|讲讲|说说|详细点|缩短|精简|summarize|rewrite)(?:一下|点|些|吧|呢|吗|它们?)?[。？?！! ]*$/i.test(s))return {search:prior,reply:'请指定要查看的编号。站内内容不会发给模型。'};
 if(prior&&!explicit&&!scoped&&/^(?:再|继续|接着)?(?:详细|展开说|多说|用途|适用|适合|说清楚|说具体|有何|有什么|怎么用|如何用|优缺点|讲清楚|讲讲看|多讲|推荐哪个)/.test(s))
  return {search:prior,reply:'请指定想了解的结果编号。'};
 if(!explicit&&!scoped&&privateRequest(s))return {search:prior,reply:'请说明要查找的资产或具体操作。'};
 if(!explicit&&!scoped&&!kind.test(s)&&/^(?:[\p{Script=Han}]{2,16}|[a-z]+(?: [a-z]+){0,3})$/iu.test(s)&&!/(?:你好|谢谢|早安|晚安|请|如何|为何|为什么|什么|怎么|帮|写|确认|保存|取消|修改|发布|创建|新建|生成|改|更多|继续|介绍|说说|聊|\b(?:hello|hi|thanks|explain|tell|what|how|why|yes|no|save|create)\b)/i.test(s)){
  // A short bare title may be an asset. Return only authorized matches.
  const result=await discover(db,filters({q:s,mode:'semantic',limit:'10'}),guest?{}:{viewer:owner});
  if(result.items.length){
   const items=result.items.map(a=>({id:a.id,revision:a.revision,public:guest||a.mine===false,team:a.team_grant??undefined}));
   return {search:{q:s,public:guest,items,shown:Math.min(5,items.length)},reply:guest?'以下是公开匹配项。':'以下是可见资产的匹配项。'};
  }
 }
 if(!explicit&&!scoped&&!(/^(?:跟|与|关于|有关|相关|有没有|有无)/.test(s)&&kind.test(s)))return;
 const pub=guest||shared.test(s)&&!own.test(s)||!own.test(s)&&!shared.test(s)&&!!prior?.public;
 const match=s.replace(/[《“「"][^》”」"]+[》”」"]/g,'').match(kind)?.[0];
 // Strip request framing before applying type and scope. Quoted titles are
 // literal and keep embedded verbs, punctuation and words such as "Skill".
 const quoted=s.match(/[《“「"]([^》”」"]+)[》”」"]/);
 const phrase=s.replace(/^(?:再|先|给我|请把|把|将|帮我|来|替我|你能|我想|我需要|能否|能不能|麻烦|来点|给我来|能给我|有没得)+/,'')
  .replace(/我(?:自己|个人|名下|曾经?|以前|之前|最近|上次|早先|此前|早前|前阵子)?(?:存|写|做|保存|整理|上传|发布|建|创建|收录|录入)(?:过|好|下|了)?的?|我自己的?|我个人的?|本人(?:的)?|自己(?:的)?|(?:有没|有没得|有)么|(?:的)?(?:那|这)(?:些|一?[份个条篇套])|的东西|帮我|给我|替我|翻出来|拿出来|拿出|取出来|调出来|列出来|列一下|哪些|哪几份|哪几个|哪几条|什么样的|看一下|看一眼|关于|相关的?|有关的?/g,' ')
  .replace(new RegExp(retrieval,'gi'),' ').replace(/\b(?:i saved|i created|i wrote|own|a|an|that|on|containing|named|called|please)\b/gi,' ');
 const term=quoted?.[1]||phrase.replace(/(?:我名下的?|我那(?:套|条|份|个|篇)|我这(?:套|条|份|个|篇)|站里|站上|站点|平台上|平台里|库中|库内|还留着|还在吗|有啥|有没有讲|有没有做|有没有关于|能找到|翻一下|调出来|列给我|有没有能|可用的|能用的|有没有适合|讲的是|叫做|名为|叫作|叫|名下的?)/g,' ').replace(/^(?:有(?:没有)?(?:做|能做|用于|可以做|能|可以|用来|关于)?|有哪些|我之前(?:写|存|建|做)(?:过)?的)/,'').replace(kind,' ').replace(/\b(?:find|search|show|list|look up|do i have|do we have|are there|me|my|our|public|private|assets?|library|for|about|related to|in|the|any|drafts?)\b/gi,' ')
  .replace(/(?:切换到|切到|换成|只看|想看|给我看|我存过|我写过|我做过|我之前|翻翻|调一下|能看到|在哪里|在哪儿|在哪|还有没有|有无|看一看|看看|看下|看|找一找|找找|检索|翻翻|查询下|查询|查找|搜索|搜搜|查一查|查查|查一下|找一下|搜一下|搜|找|(?<!检|巡|核|复|调)查|列出|列一下|翻出|调出|筛选|在我的|我的资产|我(?:以前|之前|上次|最近)?(?:写|存|建|做|保存|创建)(?:过|了)?的?|我的|我有|公开库|公开资产|公开的?|公共库|站内|资产库|资料库|知识库|库里|里边|里面|还有没有|有没有|有无|有没|有哪些|哪几条|在哪里|在哪儿|在哪|关于|有关|相关|标题包含|标题含|包含|关键词|一下|草稿|资产|记录|[《》“”「」"：:，,？?。！!])/g,' ')
  .trim().replace(/^(?:在|从|里|中|我|和|与|跟|有|的|做|讲|能做|有关|适合|用于|那份|那些|所有|都|哪条|一条|一个|之前|之前的|给我|一份|一些|所有|全部|\s)+|(?:的|资料|东西|吗|呢|吧|呀|啊|嘛|么|呗|有|都|相关的|\s)+$/g,'').replace(/\s+/g,' ');
 if(!term&&!match&&!shared.test(s)&&!own.test(s)&&!noun.test(s))return {search:prior,reply:'想查找什么？请告诉我标题、类型或关键词。'};
 // Keep quoted titles literal. Action prefixes describe the request, not its topic.
 const topic=guest&&!quoted?term.replace(/^(?:(?:可用于|用来|用于|可以|能够|能|适合)\s*)*(?:制作|生成|做)\s*(?=\S)/,''):term;
 const q=topic||prior?.q||'';
 if(tooLong(q))return {reply:'请缩短查询条件，最多 200 字、12 个关键词。'};
 const type=match?typeNames[match.toLowerCase().replace(/[ _]|s$/g,'')]:term?undefined:prior?.type;
 const result=await discover(db,filters({q,type,mode:'semantic',limit:'10'}),pub?{}:own.test(s)?{owner,managementStatus:''}:{viewer:owner});
 const items=result.items.map(a=>({id:a.id,revision:a.revision,public:pub||a.mine===false,team:a.team_grant??undefined}));
 const shown=Math.min(5,items.length);
 const search={q,type,public:pub,items,shown};
 const label=(pub?'公开库':own.test(s)?'我的资产（含草稿）':'全部可见资产')+(type?' · '+types[type]:'');
 return {search,reply:label+(result.fallback_reason?'，已回退全文查找':'')+(shown?'。找到 '+result.total+' 条，已显示 '+shown+' 条。':'。没有找到匹配结果，请换个关键词。')};
}

// Unresolved recollections are not fresh search terms or general conversation.
export function ambiguousLookup(s:string){
 return /(?:好像|似乎|印象中|记得|仿佛|是不是|应该|可能|大概|貌似|不记得|忘了|记不清).{0,32}(?:存过|留过|放过|放在|收过|记过|写过|建过|做过|传过|保存|收录|收藏|有一|有个|那份|那张|那条)|(?:我|自己|本人).{0,24}(?:放过|留过|收过|存了没|放哪|搁哪|丢哪|藏哪|存没存|存在哪|存哪了)|\b(?:did i|have i|i think i|i remember|where did i)\b.{0,48}\b(?:save|keep|put|store|upload|write|create|stash|file|have|saved|stored|had|wrote|uploaded|kept)\b/i.test(s);
}

// Positive chat evidence is required even when command parsing found nothing.
// Apply the same site boundary to recalled messages before building model input.
export function siteMaterial(input:string){
 const s=input.normalize('NFKC').replace(/[\p{Cf}\s]/gu,'');
 const personal=/(?:我|自己|本人|咱们)(?:在|于|的|曾经?|好像|可能|似乎|有|前|上|下|今|昨|去|这|那|刚|周|月|年|天|次|几|个|星期|一|二|三|两|[0-9]){0,14}(?:放|留|收|藏|存|记|传|录|写|编|做|整理|保存|创建|新建|备份|归档|发布|上传)(?:好|下|过|了|着|的|那|这|在|没)/;
 return personal.test(s)||ambiguousLookup(input)||ambiguousLookup(s)||noun.test(input)||collection.test(input)||possession.test(input)||
  /我的|我自己|我个人|我名下|我(?:早先|曾经?|以前|之前|最近|上次|上周|上月|上个月|此前|前几天|昨天|刚才|那|这)|本人|私有|私密|个人库|那(?:张|份|条|篇|个|套|本|款)|这(?:份|条|篇|套)资料|保存过|放过|存过|留过|建过|写过|收录过|工作区|资料夹|文档|文件|《|附件|摘记|另存|搜索结果|查询结果|站内|资产|草稿|库里|找|搜|查查|查一查|查找|查询|查阅|检索|筛选|调取|我有|我还|我曾|我放|我存|我留|我上传|我保存|我收藏|我创建|我写的|我做的|我记得|我是否|我是不是|我之前|我好像|我可能|我似乎|我印象|我看过|我用过|我建的|我传的|我整理的|拿出来|列一下|调出来|那版|哪份|哪篇|哪个版本|别人的|那本|那张|那篇|那款|那条|调出|翻出|翻翻|列出|有没有|有没|有无|在哪|还在|还留|有过|打开|看下|看看|第.{1,3}(?:条|份|项|篇)/.test(s)||
  /\b(?:my|mine|private|saved|files?|documents?|look up|lookup|search|find|retrieve|locate|show me|pull up|have i|did i|i had|do i have|previous results?)\b/i.test(input);
}
