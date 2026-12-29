import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {Db} from '../db.js';
import {localIntent} from './chat-local.js';
import {hydrate,visible,resultReply,type Search} from './chat-search.js';

// Deliberately ephemeral. A restart expires guest selections, never private sessions.
export function guestChat(app:FastifyInstance,db:Db){
 const key=randomBytes(32),buckets=new Map<string,{until:number;count:number}>();
 const sign=(data:string)=>createHmac('sha256',key).update(data).digest('base64url');
 const guest='00000000-0000-4000-8000-000000000000';
 app.post('/workspace/chats/guest',{bodyLimit:12288},async(req,p)=>{
  const now=Date.now(),b=req.body as Record<string,unknown>;
  const invalid=()=>p.code(400).send({error:{code:'INVALID_ARGUMENT'}});
  const restore=b?.restore===true&&typeof b.context==='string'&&Object.keys(b).length===2;
  if(!restore&&(!b||Object.keys(b).some(k=>!['text','context'].includes(k))||typeof b.text!=='string'||!b.text.trim()||b.text.length>2000))return invalid();
  let bucket=buckets.get(req.ip);
  if(!bucket||bucket.until<=now){
   if(buckets.size>=2048)for(const [ip,value] of buckets)if(value.until<=now)buckets.delete(ip);
   if(buckets.size>=2048)return p.code(429).send();
   bucket={until:now+60000,count:0};buckets.set(req.ip,bucket);
  }
  if(++bucket.count>40)return p.code(429).send({error:{code:'RATE_LIMITED'}});
  let prior:Search|undefined;
  if(b.context!==undefined){
   if(typeof b.context!=='string'||!/^[-\w]{1,6000}\.[-\w]{43}$/.test(b.context))return invalid();
   const [data,sig]=b.context.split('.');
   if(!timingSafeEqual(Buffer.from(sign(data)),Buffer.from(sig)))return invalid();
   const {expires,search}=JSON.parse(Buffer.from(data,'base64url').toString());
   if(expires<=now||!search.public)return invalid();
   prior=search;
  }
  const decision=restore&&prior?{search:{...prior,focus:undefined},reply:'上次显示的公开结果已重新核对。'}
    :await localIntent(db,guest,String(b.text),prior,true);
  // Revalidate every previously displayed ref, even if this follow-up
  // selects a different item. One public read covers both result sets.
  const search=decision?.search;
  const n=search?.focus?.length===1&&/怎么用|如何用|如何使用|怎么使用|用法|操作步骤|使用方法|使用说明|how to use/i.test(String(b.text))?search.focus[0]:0;
  const usage=search&&n>0&&n<=search.shown?search.items[n-1]:undefined;
  const get=await hydrate(db,guest,[{search:prior},{search}],usage);
  const stale=(set?:Search)=>!!set?.items.slice(0,set.shown).some(ref=>!get(ref));
  const invalidated=stale(prior)||stale(search)||undefined;
  if(!decision||decision.loginRequired||decision.source)return {invalidated,context:invalidated?undefined:b.context,loginRequired:true,reply:'请登录后继续对话或管理本人资产。'};
  let {reply}=decision;
  if(!search?.public)return {invalidated,reply};
  const results=visible(get,search);
  if(stale(search))return {invalidated,reply:'来源已变更或不可用，请重新查询。',results,more:false};
  if(usage){
   const row=get(usage),body=row?.body?.trim();
   const label='第'+n+'条';
   if(!body||body===row?.summary?.trim())reply=label+'没有公开使用说明，请打开详情核对。';
   else if(/步骤|第[一二三1-9]步|(?:^|\n)\s*(?:[-*]|\d+[.)、])|先.+再|打开|点击|输入|选择|上传|运行|执行|导入|粘贴|调用|\bstep\s*\d/is.test(body))
    reply=label+'的公开说明节选：\n'+body;
   else reply=label+'的公开正文中未识别到明确操作步骤，请打开详情核对。正文节选：\n'+body;
  }
  const data=Buffer.from(JSON.stringify({expires:now+600000,search})).toString('base64url');
  return {invalidated,reply:resultReply(get,search,reply),results,more:!search.focus&&search.shown<search.items.length,context:restore?b.context:data+'.'+sign(data)};
 });
}
