import {isType,type AssetType} from './model.js';
import {Invalid} from './extract-review.js';

// Explicit choices constrain the planner; the planner still interprets the
// actual task, including ambiguous, conversational or multi-part requests.
export function requestedType(text:string,explicit?:unknown):AssetType|undefined{
 if(explicit!==undefined){
  if(typeof explicit!=='string'||!isType(explicit))throw new Invalid('资产类型无效。');
  return explicit;
 }
 const command=text.normalize('NFKC').split(/[:\n]/)[0];
 const match=[...command.matchAll(/ai\s*[_-]?\s*app|ai\s*应用|\bapp\b|app资产|提示词|prompt|技能|skill|智能体|agent|工具|tool/gi)].at(-1);
 if(!match||/(?:不是|不要|排除|不做)\s*$/u.test(command.slice(0,match.index)))return;
 const name=match[0].toLowerCase();
 if(/app|应用/.test(name))return 'ai_app';
 if(/提示词|prompt/.test(name))return 'prompt';
 if(/技能|skill/.test(name))return 'skill';
 if(/智能体|agent/.test(name))return 'agent';
 return 'tool';
}
export function existingRequest(text:string){
 const line=text.normalize('NFKC').split(/[:\n]/)[0];
 return /(?:更新|修改|维护|替换|覆盖|编辑|完善|补充).{0,35}(?:已有|现有|之前|原有|原来|原先|上次|那个|我的|已保存|库里|库中|《|「|“)|(?:已有|现有|之前|上次|已保存|原有).{0,30}(?:更新|修改|维护|编辑)|^(?:请|帮我|请帮我)?更新.{0,40}(?:应用|资产|app|skill|agent|tool|prompt|工具|提示词|智能体)/i.test(line);
}

// A new upload with a maintenance verb refers to the supplied material,
// unless the user actually identifies a stored target or a search result.
export function intake(text:string){
 return !existingRequest(text)&&/^(?:(?:请|帮我|请你|麻烦|快速|尽快|把|将|这[份个项]|一下|先|我想|需要)\s*)*(?:维护|录入|登记|收录|整理|沉淀)(?!.*(?:结果|选中|刚才|上面|第[一二三四五\d]))/.test(text.trim());
}

// Only short, self-contained style requests can reuse a conversation
// answer. A reference to a draft or attachment takes the normal policy path.
export function restyle(text:string){
 if(text.length>80||/文档|材料|预览|附件|图片|资产|原稿|正文|标题|保存|删除/.test(text))return false;
 const line=text.normalize('NFKC').replace(/\s/g,'')
  .replace(/^(?:请|能否|可以|帮我|能|再|麻烦你?)*/,'')
  .replace(/^(?:把|将)?(?:上[一面]?句|上一条|上次的回答|刚才那段|刚才的话|它)?/,'')
  .replace(/(?:好吗|吗|呢)?[。?!]*$/,'');
 return /^(?:短[一点些]+|简短些|换个例子解释|用一句话概括|继续解释|详细点|换[一种个]*.{0,12}(?:说法|语气|措辞|表达)|说得.{1,8}[点些]|改[成为]更?.{1,12}(?:语气|风格|表达)|(?:更|再)?(?:口语化|自然|正式|简洁|轻松|活泼)一?点)$/.test(line);
}

// A question may end with a constraint rather than a question mark. Keep the
// complete instruction for the permission checks and subsequent conversation.
export function materialQuestion(text:string){
 const line=text.normalize('NFKC').replace(/\s/g,'');
 if(/整理[成为]|转[成为]|提炼[成为]|生成|创建|改[成为叫]|换成|拆[成为]|补充到|写入|加到|修改|删掉/.test(line))return false;
 return /(?:怎么|怎样|如何)(?:算|计算|统计|定义|得[来出]|确定|区分|理解|处理)|是多少|是什么|有哪些|哪几|哪两|计算(?:方式|方法|口径|公式)|(?:口径|分母|分子|公式)(?:是|为|用|取|指|呢)|^(?:请|先|帮我|再|简单|详细)*(?:说说|说一下|讲讲|讲一下|解释|请问|介绍一下|说明一下|告诉我|概括)|[?](?:[,。!]*(?:请|先)?(?:别|不要|不|无需|不能)(?:保存|外发|发送|建稿)[。!]*)$/.test(line);
}

export function refusesReading(text:string){
 return /(?:别|不要|禁止|不能|不得|勿|不允许|不准|不必|不用|无需|不)(?:再|去|直接|擅自)?(?:读(?:取)?|看|解析|使用)(?:这[些份个张]?|我的|上传的|任何)*(?:附件|文件|材料|文档|原文|图片|[，。！？,.!?]|$)/.test(text.replace(/[\s\p{Cf}]/gu,''));
}

export function materialTopic(text:string){
 // Only strip instructions and question words, never the evidence itself.
 return text.normalize('NFKC').toLowerCase().replace(/\s/g,'').slice(0,400)
  .replace(/(?:请|先|暂时)?(?:别|不要|不用|不|无需|禁止|不能)(?:保存|外发|发送|建稿|入库)/g,'')
  .replace(/根据|按照|依据|结合|参考|这[些份个张]|那[些份个张]|附件|文档|材料|文件|原文|文中|里面|提到|提及|给出|请问|想知道|请教|帮我|给我|告诉我|简单|详细|说说|说一下|讲讲|讲一下|解释|说明|介绍|一下|如何|怎么|怎样|什么是|是什么|多少|哪[几个两些]项?|计算(?:方法|方式|公式)?|算出来|算出|算的|统计|口径|定义|公式|分母|分子|是指|[?。!,、;:“”「」]/g,'')
  .replace(/^(?:请|先|里|中的?|的|关于|按|问下|能否|能|可以|麻烦|我)+|(?:算|得出|来的|出来|是|为|用|取|指|有|的|呢|吗|什么|多少|可以吗)+$/g,'');
}

// A type name in a question, or a colon inside a request to edit an existing
// asset, is not a request to create one. Only the leading command is parsed.
export function inlineRecord(text:string){
 const match=text.trim().match(/^(?:(?:只在站内处理|不要外发|不能外发|禁止外发)[，,。 ]*)?(?:请(?:你)?\s*)?(?:帮我\s*)?(?:记录|记下|新建|创建|录入|整理成|整理为)\s*(?:一个|一条|一份)?\s*(AI\s*App|App|AI\s*应用|应用|Prompt|提示词|Skill|技能|Tool|工具|Agent|智能体)(?:资产)?[ \t]*[:：\n]\s*([\s\S]+)$/i);
 if(!match||refusesReading(text)||/(?:先别|先不|不要|禁止|无需)(?:保存|建稿|创建|记录)/.test(text))return;
 const type=match[1]==='应用'?'ai_app':requestedType(match[1]);
 const body=match[2].trim();
 if(type&&body&&!existingRequest(body))return {type,body};
}
