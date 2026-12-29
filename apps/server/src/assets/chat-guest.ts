import {modelReply,usageReply,queryKey} from './studio-activity.js';
import {createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import type {FastifyInstance} from 'fastify';
import type {Db} from '../db.js';
import {dialogIntent} from '../../../web/studio-dialog.mjs';
import {localIntent} from './chat-local.js';
import {hydrate,visible,resultReply,type Search,type Trail} from './chat-search.js';

// Deliberately ephemeral. A restart expires guest selections, never private sessions.
export function guestChat(app:FastifyInstance,db:Db){
 const key=randomBytes(32),buckets=new Map<string,{until:number;count:number}>();
 const sign=(data:string)=>createHmac('sha256',key).update(data).digest('base64url');
 const guest='00000000-0000-4000-8000-000000000000';
 app.post('/workspace/chats/guest',{bodyLimit:65536},async(req,p)=>{
  const now=Date.now(),b=req.body as Record<string,unknown>;
  const invalid=()=>p.code(400).send({error:{code:'INVALID_ARGUMENT'}});
  const restore=b?.restore===true&&typeof b.context==='string'&&Object.keys(b).length===2;
  if(!restore&&(!b||Object.keys(b).some(k=>!['text','context','previous'].includes(k))||typeof b.text!=='string'||!b.text.trim()||b.text.length>2000))return invalid();
  let bucket=buckets.get(req.ip);
  if(!bucket||bucket.until<=now){
   if(buckets.size>=2048)for(const [ip,value] of buckets)if(value.until<=now)buckets.delete(ip);
   if(buckets.size>=2048)return p.code(429).send();
   bucket={until:now+60000,count:0};buckets.set(req.ip,bucket);
  }
  if(++bucket.count>40)return p.code(429).send({error:{code:'RATE_LIMITED'}});
  function read(value:unknown):Search|undefined{
   if(typeof value!=='string'||!/^[-\w]{1,6000}\.[-\w]{43}$/.test(value))return;
   const [data,sig]=value.split('.');
   if(!timingSafeEqual(Buffer.from(sign(data)),Buffer.from(sig)))return;
   const {expires,search}=JSON.parse(Buffer.from(data,'base64url').toString());
   if(expires>now&&search.public)return search;
  }
  const prior=read(b.context);
  if(b.context!==undefined&&!prior)return invalid();
  if(b.previous!==undefined&&(!Array.isArray(b.previous)||b.previous.length>8))return invalid();
  const previous:Trail[]=(b.previous as unknown[]|undefined)?.map(value=>({search:read(value)}))??[];
  const text=String(b.text).trim();
  const intent=dialogIntent(text.replace(/^(?:你好|您好)?[，,！! ]*(?:我想|想|请让我)(?:了解|知道|问问)(?:一下)?/,'')||text);
  const greeting=intent==='model'||intent==='usage'||intent==='ack'||intent==='hello'||intent==='identity'||/^(?:你|助手)(?:可以做什么|有哪些功能|支持什么功能|能帮我什么|有什么能力)[?？。！!]*$/.test(text);
  // Match an explicit subject only against signed result sets from this tab.
  const norm=(s:string)=>s.normalize('NFKC').toLowerCase().replace(/\s/g,'');
  const ordinal=norm(text).match(/(?:最早那?|起初那?|第([一二三四五六七八九十]|\d+))组/);
  const order=ordinal?.[1];
  const index=order?Number(order)||'一二三四五六七八九十'.indexOf(order)+1:1;
  const subject=intent==='follow'?norm(text).split(/第[一二两三四五六七八九十0-9]/,1)[0]:'';
  const label=subject.replace(/^(?:请|帮我|告诉我|介绍)?(?:上次|之前|刚才|前面|刚刚)?(?:查询|搜索|查到|找到|搜到)?的?/,'')
   .replace(/(?:那组|这组|结果|资产|列表|相关|里面|里|中|的)+$/,'');
  const named=label&&!/^(?:打开|看看|选择|介绍|对比|比较|用|把|选|查看|请|上次|之前|刚才|上面|这|那|结果|前面)$/.test(label)&&subject!==norm(text);
  const options=new Map<string,Search>();
  if(named)for(const found of [prior,...previous.map(t=>t.search)]){
   if(found&&norm(found.q)===label)options.set(JSON.stringify(found.items.slice(0,found.shown)),found);
  }
  const selected=ordinal?previous[index-1]?.search:named?options.values().next().value:prior;
  const ambiguous=ordinal?!selected||!order&&previous.length>=8:named&&options.size!==1;
  const instruction=ordinal?norm(text).replace(ordinal[0]+'的','').replace(ordinal[0],''):text.replace(/^(?:你好|您好)[，,！! ]*/,'');
  const decision=restore&&prior?{search:{...prior,focus:undefined},reply:'上次显示的公开结果已重新核对。'}
    :greeting||ambiguous?undefined:await localIntent(db,guest,instruction||text,selected,true);
  // Revalidate every previously displayed ref, even if this follow-up
  // selects a different item. One public read covers both result sets.
  const search=decision?.search;
  const n=search?.focus?.length===1&&/怎么用|如何用|如何使用|怎么使用|用法|操作步骤|使用方法|使用说明|how to use/i.test(String(b.text))?search.focus[0]:0;
  const usage=search&&n>0&&n<=search.shown?search.items[n-1]:undefined;
  const get=await hydrate(db,guest,[...previous,{search:prior},{search}],usage);
  const stale=(set?:Search)=>!!set?.items.slice(0,set.shown).some(ref=>!get(ref));
  // Responses identify stale slots by input position only, never by title.
  const revoked=previous.map(({search:s})=>s?s.items.slice(0,s.shown).flatMap((ref,i)=>get(ref)?[]:[i+1]):null);
  const invalidated=stale(prior)||stale(search)||revoked.some(row=>!row||row.length)||undefined;
  const changes={invalidated,revoked:invalidated?revoked:undefined};
  if(!restore&&(intent==='model'||intent==='usage'||intent==='ack')){
   const lookups=[...previous.map(t=>t.search),prior].flatMap(s=>s&&!stale(s)?[{activity:{lookup:queryKey(s.q),calls:[]}}]:[]);
   const reply=intent==='model'?modelReply(true):intent==='ack'?'好的。':usageReply(text,lookups,true);
   return {...changes,context:stale(prior)?undefined:b.context,reply};
  }
  if(ambiguous)return {...changes,context:stale(prior)?undefined:b.context,reply:'无法确定是哪一组，请在原结果中点继续问，或重新查询。'};
  if(!restore&&greeting)return {...changes,context:stale(prior)?undefined:b.context,reply:intent==='hello'
   ?'你好！想找什么公开资产？可以直接告诉我主题。'
   :'我是 AIDataStory 助手。你可以查找、比较公开资产，或按编号询问用法。登录后还能整理和编辑自己的资产。'};
  if(!decision||decision.loginRequired||decision.source)return {...changes,context:stale(prior)?undefined:b.context,loginRequired:true,reply:'请登录后继续对话或管理本人资产。'};
  let {reply}=decision;
  if(!search?.public)return {...changes,reply};
  const results=visible(get,search);
  if(stale(search)&&(!previous.length||!search.focus||results.some(row=>row.unavailable)))return {...changes,reply:'来源已变更或不可用，请重新查询。',results,more:false};
  if(usage){
   const row=get(usage),body=row?.body?.trim();
   const label='第'+n+'条';
   if(!body||body===row?.summary?.trim())reply=label+'没有公开使用说明，请打开详情核对。';
   else if(/步骤|第[一二三1-9]步|(?:^|\n)\s*(?:[-*]|\d+[.)、])|先.+再|打开|点击|输入|选择|上传|运行|执行|导入|粘贴|调用|\bstep\s*\d/is.test(body))
    reply=label+'的公开说明节选：\n'+body;
   else reply=label+'的公开正文中未识别到明确操作步骤，请打开详情核对。正文节选：\n'+body;
  }
  const data=Buffer.from(JSON.stringify({expires:now+600000,search})).toString('base64url');
  const origin=search.focus?previous.findIndex(t=>t.search?.q===search.q&&t.search.shown===search.shown&&JSON.stringify(t.search.items)===JSON.stringify(search.items)):-1;
  return {...changes,...origin>=0?{origin}:{},reply:resultReply(get,search,reply),results,more:!search.focus&&search.shown<search.items.length,context:restore?b.context:data+'.'+sign(data)};
 });
}
