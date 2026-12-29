import {inlineCommand,summaryEdit,summaryOperation} from '../../../web/studio-dialog.mjs';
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

// Field literals are commands only when the complete clause is affirmative.
// Keep the target selector separate from the value (which can itself name a type).
export function fieldEdit(text:string){
 const line=text.normalize('NFKC').trim();
 const match=line.match(/^(?:(?:请)?(?:帮我)?更新(?:我名下的|我的|我自己的)?\s*([^,;。\n]{1,120})[,;。]\s*)?(?:请)?(?:帮我)?(?:只|仅)?(?:修改|更改|改)\s*(名称|标题|名字|用途|摘要|简介)\s*(?:为|成)\s*([^,;。!?\n]+?)(?:[,;]\s*(?:其余|其他|正文)(?:别动|不动|不变|保持不变))?[。!]?$/);
 if(!match)return;
 const value=match[3].trim().replace(/^[「“‘"'](.+)[」”’"']$/,'$1');
 if(!value||/(?:吗|么|呢)$|(?:同时|另外|并且|并)(?:改|修改|更新)|(?:别|不要|不能|不许|禁止|勿)(?:再)?(?:改|修改|更新)/.test(value))return;
 const target=match[1]?.trim().replace(/^[《「“"](.+)[》」”"]$/,'$1');
 const field=/名称|标题|名字/.test(match[2])?'title' as const:'summary' as const;
 return {field,value,target};
}

// Extract the subject without discarding the unit. An index, a different
// object or a count in another unit is not evidence for this question.
export function quantityQuestion(text:string){
 const line=text.normalize('NFKC').replace(/\s/g,'').split(/[?。!,;]/)[0];
 const match=line.match(/^(?:请问|请告诉我|帮我看看|请说说)?(?:(?:这份)?(?:附件|文档|材料|文件|原文)(?:里|中)?的?)?(.{1,60}?)(?:一共|总共|共计|合计|共)?(?:有|是|为)?(?:多少|几)(件|个|台|张|套|箱|本|人|次|家|份|笔|批|条|位|辆|组|支)(?:呢|啊|吗)?$/);
 if(match&&!match[1].includes('【'))return {subject:match[1],unit:match[2]};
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
 return !!quantityQuestion(line)||/(?:怎么|怎样|如何)(?:算|计算|统计|定义|得[来出]|确定|区分|理解|处理)|是多少|是什么|有哪些|哪几|哪两|计算(?:方式|方法|口径|公式)|(?:口径|分母|分子|公式)(?:是|为|用|取|指|呢)|^(?:请|先|帮我|再|简单|详细)*(?:说说|说一下|讲讲|讲一下|解释|请问|介绍一下|说明一下|告诉我|概括)|[?](?:[,。!]*(?:请|先)?(?:别|不要|不|无需|不能)(?:保存|外发|发送|建稿)[。!]*)$/.test(line);
}

export function refusesReading(text:string){
 const line=text.normalize('NFKC').replace(/[\s\p{Cf}]/gu,'');
 return /(?:别|不要|禁止|不能|不可|不得|勿|不允许|不准|不必|不用|无需|拒绝|不)(?:再|去|直接|擅自)?(?:读(?:取)?|看|解析|使用)(?:这[些份个张]?|我的|上传的|任何)*(?:附件|文件|材料|文档|原文|图片|[。!?,;、]|$)/.test(line)||
  /禁读|(?:别|不要|禁止|不能|不可|不得|勿|不允许|不准|拒绝|不)(?:再|直接|擅自)?(?:把[^。!?,;]{0,12})?(?:上传|上载)/.test(line);
}

// A mention of a protected field is not an instruction to rewrite it.
// Accept one unambiguous operation on the selected asset, not a new lookup.
export function purposeEdit(text:string){
 const line=text.normalize('NFKC').replace(/\n/g,';').replace(/[\s\p{Cf}]/gu,'');
 if(!summaryEdit(line)&&!summaryOperation(line)){
  // Direct field literals use the existing patch parser. Unrecognised
  // material edits with a body constraint must not become a broad rewrite.
  if(!/正文/.test(line)||!/(?:修改|改写|调整|更新|完善|补充).{0,30}(?:用途|简介|摘要)/.test(line))return false;
 }
 const parts=line.split(/[,。;!]+/).filter(Boolean);
 let operations=0;
 for(const part of parts){
  const command=part.replace(/^(?:请|帮我|麻烦|只|仅)*(?:(?:按(?:照)?|依据|根据|参考|结合|用)[^?《》「」“”]{0,24}(?:材料|资料|文档|文件|附件|PDF))?(?:只|仅)?/i,'');
  if(summaryOperation(command)===command&&
     !/不|别|勿|禁|另[一外]|换用|删除|同时/.test(part)){operations++;continue;}
  if(/^(?:请)?(?:先)?(?:(?:仅|只)(?:在)?(?:站内|本地)(?:处理)?|(?:不要|别|不|禁止|不能|不得|勿)(?:外发|发给模型|发送到外部|调用模型|保存))$/.test(part))continue;
  const clause=part.replace(/^(?:请|把|让)*/,'');
  const hold=clause.replace(/(?:保持(?:原样|不变|不动)|保留原样|照旧|(?:别|请勿|不要|不|禁止|不能|勿|不得)(?:动|变|改动?|修改|变化|更新|改写|替换|覆盖))/,'');
  if(hold!==clause&&/^(?:(?:正文|受众|标题|名称|链接|入口|其他字段|其余字段|其他|其余|内容|附件|引用)(?:和|与|、|及|都|也)?)+$/.test(hold))continue;
  throw new Invalid('修改范围不明确，已保留原稿。请核对目标和要更新的字段。');
 }
 if(operations!==1)throw new Invalid('请核对用途的修改要求，原稿已保留。');
 return true;
}

export function materialTopic(text:string){
 const quantity=quantityQuestion(text);
 if(quantity)return quantity.subject.toLowerCase();
 // Only strip instructions and question words, never the evidence itself.
 return text.normalize('NFKC').toLowerCase().replace(/\s/g,'').slice(0,400)
  .replace(/(?:请|先|暂时)?(?:别|不要|不用|不|无需|禁止|不能)(?:保存|外发|发送|建稿|入库)/g,'')
  .replace(/根据|按照|依据|结合|参考|这[些份个张]|那[些份个张]|附件|文档|材料|文件|原文|文中|里面|提到|提及|给出|请问|想知道|请教|帮我|给我|告诉我|简单|详细|说说|说一下|讲讲|讲一下|解释|说明|介绍|一下|如何|怎么|怎样|什么是|是什么|多少|哪[几个两些]项?|计算(?:方法|方式|公式)?|算出来|算出|算的|统计|口径|定义|公式|分母|分子|是指|[?。!,、;:“”「」]/g,'')
  .replace(/^(?:请|先|里|中的?|的|关于|按|问下|能否|能|可以|麻烦|我)+|(?:算|得出|来的|出来|是|为|用|取|指|有|的|呢|吗|什么|多少|可以吗)+$/g,'');
}

// A type name in a question, or a colon inside a request to edit an existing
// asset, is not a request to create one. Only the leading command is parsed.
export function inlineRecord(text:string){
 const match=inlineCommand(text);
 if(!match||refusesReading(text)||existingRequest(match.body))return;
 const type=match.kind==='应用'?'ai_app':requestedType(match.kind);
 if(type)return {type,body:match.body};
}
