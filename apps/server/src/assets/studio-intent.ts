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
