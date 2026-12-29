import {digest} from '../identity/security.js';
import {arkModel} from './assist.js';
import type {Activity,Remote} from './studio-protocol.js';

// Keep configuration, actual transport, parsing and adoption separate.
// The deployment identifier may be personal. Only this public alias is known.
const publicModel='豆包 Seed 2.1 Lite';
export function modelReply(guest=false){
 const model=process.env.ARK_EXTRACT_MODEL?.trim()||arkModel;
 const description=guest?'游客对话只使用站内功能，不调用外部模型。':
  !process.env.ARK_API_KEY?.trim()?'当前未启用外部模型。':
  model===arkModel?'工作台获授权后可使用'+publicModel+'。':
  '工作台配置了自定义模型，无法确认底层模型名称。';
 return '我是 AIDataStory 助手。'+description+'本次说明没有调用模型。';
}

// Calls are sequential. Bind adoption to the specific parsed response, even
// if a subsequent batch fails and the whole generated draft is discarded.
export function parsed(remote:Remote){
 const call=remote.calls?.at(-1);
 if(call)call.parsed=true;
 return ()=>{if(call)call.used=true;};
}

const normalize=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/[\s《》「」“”"?,。!]/g,'');
export const queryKey=(s:string)=>digest(normalize(s).replace(/(?:的)?资产$/,''));
function subject(text:string){
 const t=text.replace(/^(?:请问|你们?|刚才|在|刚刚|上次|之前|上一轮|前面|先前|当时|那次|这个|这次|那轮|使用|进行|帮我|的|做|对|关于|是|第(?:\d+|[一二三四五六七八九十]+)轮)+/,'');
 const parts=t.split(/检索|搜索|查询|查找|搜|查/,2);
 if(parts.length<2)return;
 const target=parts[0]||parts[1].replace(/^(?:一下|过|到|了|的)+/,'').split(/(?:的?时候|时|有没有|是否|用了|使用|用过|有用|调用|用没用|结果|那轮|那次|用到|这个|是用)/,1)[0];
 return target.replace(/(?:的)?资产$/,'').replace(/的$/,'');
}
const stages={plan:'规划',draft:'整理预览',answer:'回答',vision:'识图'};
export function usageReply(raw:string,turns:{activity?:Activity}[],guest=false){
 const text=normalize(raw),topic=subject(text);
 const number=text.match(/第(\d+|[一二三四五六七八九十])轮/)?.[1];
 const position=number?Number(number)||'一二三四五六七八九十'.indexOf(number)+1:undefined;
 const match=(a?:Activity)=>!!a?.lookup&&(!topic||a.lookup===queryKey(topic));
 const lastOnly=/上一轮|上轮|上一个回答|上一条/.test(text);
 const turn=position!==undefined?turns[position-1]:topic!==undefined&&!lastOnly?
  turns.findLast(t=>match(t.activity)):turns.at(-1);
 const activity=turn?.activity;
 if(!activity||topic!==undefined&&!match(activity)||guest&&(!!position||lastOnly||topic===undefined)||
   !number&&/第.{1,6}轮/.test(text))
  return '没有找到可核实的对应轮次，无法确认当时是否调用了模型。本次核对没有调用模型。';
 const label=guest?'这次公开资产查询':('第 '+(turns.indexOf(turn!)+1)+' 轮'+(activity.lookup?'的资产查询':''));
 const {calls}=activity;
 if(!calls.length)return label+'仅在站内处理，未调用大模型。本次核对也未调用模型。';
 const model=calls.every(c=>c.standard)?publicModel:'配置的外部模型';
 const used=calls.filter(c=>c.used),unused=calls.filter(c=>c.parsed&&!c.used);
 const failed=calls.length-used.length-unused.length;
 const parts=[used.length?'已采用 '+used.length+' 次（'+[...new Set(used.map(c=>stages[c.stage]))].join('、')+'）':'',
  unused.length?'返回有效结果但未采用 '+unused.length+' 次':'',
  failed?'请求失败或未取得可用结果 '+failed+' 次':''].filter(Boolean);
 return label+'向'+model+'发起了 '+calls.length+' 次请求，'+parts.join('，')+'。本次核对未调用模型。';
}
