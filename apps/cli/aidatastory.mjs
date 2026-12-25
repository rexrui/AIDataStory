#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { createReadStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, resolve, join } from 'node:path';
import { mkdtemp, mkdir, writeFile, rename, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';

class Failure extends Error{constructor(code,message){super(message);this.code=code;}}
const fail=(code,message)=>{throw new Failure(code,message);};
const maxFileBytes=100*1024*1024;
const uuid=/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/;
const key=/^ads_[a-f0-9]{64}$/;
const service='AIDataStory CLI';
const mac=process.platform==='darwin'&&process.env.ADS_NO_KEYCHAIN!=='1';
const linux=process.platform==='linux'&&Boolean(process.env.DBUS_SESSION_BUS_ADDRESS)&&process.env.ADS_NO_KEYCHAIN!=='1';
const quote=s=>'"'+s.replace(/[\\"]/g,'\\$&')+'"';
function credential(action,origin,token){
 const options={encoding:'utf8',timeout:5000,stdio:['pipe','pipe','pipe']};
 try{
  if(mac){
   if(action==='write')return spawnSync('security',['-i'],{...options,input:'add-generic-password -U -s '+quote(service)+' -a '+quote(origin)+' -w '+quote(token)+'\nquit\n'}).status===0&&credential('read',origin)===token;
   const result=spawnSync('security',[action==='read'?'find-generic-password':'delete-generic-password','-s',service,'-a',origin,...(action==='read'?['-w']:[])],options);
   return action==='read'?result.stdout?.trim():result.status===0;
  }
  if(linux){
   const args=action==='write'?['store','--label='+service]:[action==='read'?'lookup':'clear'];
   const r=spawnSync('secret-tool',[...args,'service','aidatastory','origin',origin],{...options,input:token});
   return action==='read'?r.stdout?.trim():r.status===0;
  }
 }catch{}
}
async function fromStdin(){
 if(process.stdin.isTTY)fail(2,'请通过标准输入或 AIDATASTORY_TOKEN 提供凭证。');
 let result='';for await(const chunk of process.stdin){result+=chunk;if(result.length>512)fail(2,'凭证格式错误。');}
 return result.trim();
}
const commands=`aidatastory [--url ORIGIN] [--json] <command>
  服务地址优先级  --url > AIDATASTORY_URL > http://127.0.0.1:60937
  附件连续 60 秒无数据时退出，可设 AIDATASTORY_DOWNLOAD_IDLE_MS (1000–600000)
  login (stdin / AIDATASTORY_TOKEN) | whoami | logout
  topic list | tag list
    tag list 返回全平台共用标签的 id、name 和固定 scope=public（含未绑定、草稿和私有稿用词）。
    写入可用名称字符串或 {"id":"标签ID"}；旧版标签 ID 由服务端别名解析，失效/停用 ID 会被拒绝。
  asset list [--status draft|private|public] [--type TYPE] [--topic ID] [--tag TAG] [--days 7|30|90] [--sort updated|old|title] [--query TEXT] [--limit N] [--cursor CURSOR]
  asset get ID [--revision UUID]
  asset history ID [--limit 1-50] [--cursor UUID]
  asset revision ID --revision UUID
  asset compare ID --revision UUID [--against UUID]
  asset restore ID --revision UUID --version N --confirm [--confirm-duplicate VALUE]
  asset check [ID --version N] [--file JSON_FILE|-]
  asset duplicates [--limit N] [--cursor CURSOR]
  asset create [--file JSON_FILE|-] [--confirm-duplicate VALUE]
    title: 中文名 | 英文名 (required for private and published assets; drafts may be incomplete)
  asset update ID --version N [--file JSON_FILE|-] [--confirm-duplicate VALUE]
  asset publish ID --version N --confirm [--confirm-duplicate VALUE]
  asset withdraw|delete ID --version N --confirm
  search [关键词] [--mode fulltext|semantic] [--mine] [--type TYPE] [--subtype SUBTYPE] [--topic ID] [--tag TAG] [--days 7|30|90] [--sort updated|old|title] [--limit N] [--cursor CURSOR]
  show ID [--mine] [--relations [--limit 1-50] [--cursor TOKEN]]
  pull|export ID --out DIRECTORY [--revision UUID] [--mine]
文档: https://iceblueai.com/cli/README.md`;
const usage={
 search:['mode','type','subtype','topic','tag','days','sort','limit','cursor','mine'],show:['mine','relations','limit','cursor'],pull:['revision','out','mine'],export:['revision','out','mine'],
 login:[],logout:[],whoami:[],'tag list':[],'topic list':[],
 'asset list':['status','type','topic','tag','days','sort','query','limit','cursor'],'asset get':['revision'],
 'asset history':['limit','cursor'],'asset revision':['revision'],'asset compare':['revision','against'],
 'asset restore':['revision','version','confirm','confirm-duplicate'],
 'asset check':['file','version'],'asset duplicates':['limit','cursor'],
 'asset create':['file','confirm-duplicate'],'asset update':['file','version','confirm-duplicate'],
 'asset publish':['version','confirm','confirm-duplicate'],'asset withdraw':['version','confirm'],'asset delete':['version','confirm']
};
const errorNames={2:'INVALID_ARGUMENT',3:'INVALID_CREDENTIAL',4:'ASSET_NOT_FOUND',5:'SERVICE_ERROR',6:'FILE_ERROR',7:'VERSION_CONFLICT'};
async function inputObject(file){
 const stdin=!file||file==='-';
 if(stdin&&process.stdin.isTTY)fail(2,'请从标准输入传入 JSON，或使用 --file。');
 const pieces=[];
 let bytes=0;
 try{
  const source=stdin?process.stdin:createReadStream(file);
  for await(const part of source){
   bytes+=part.length;
   if(bytes>262144)fail(2,'JSON 输入超过 256 KiB。');
   pieces.push(part);
  }
 }catch(e){if(e instanceof Failure)throw e;fail(6,'无法读取 JSON 文件。');}
 let data;
 try{data=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(Buffer.concat(pieces)));}catch{fail(2,'请输入合法的 UTF-8 JSON。');}
 if(!data||typeof data!=='object'||Array.isArray(data)||!Object.keys(data).length)fail(2,'请提供非空 JSON 对象。');
 if(Object.hasOwn(data,'confirm_duplicate'))fail(2,'请在用户确认后显式传入 --confirm-duplicate，不能写入 JSON。');
 if(Object.hasOwn(data,'asset_id'))fail(2,'请通过命令行指定资产 ID，不要写入 JSON。');
 return data;
}
async function main(){
 let args;
 const options=Object.fromEntries(['url','mode','type','subtype','topic','tag','days','sort','limit','cursor','revision','against','out','query','status','file','version','confirm-duplicate'].map(k=>[k,{type:'string'}]));
 for(const k of ['mine','json','help','confirm','relations'])options[k]={type:'boolean'};
 try{args=parseArgs({allowPositionals:true,options,tokens:true});}catch{fail(2,commands);}
 const v=args.values;
 const names=args.tokens.filter(t=>t.kind==='option').map(t=>t.name);
 if(names.length!==new Set(names).size)fail(2,'请勿重复传入参数。');
 if(v.help){console.log(v.json?JSON.stringify({usage:commands}):commands);return;}
 const [first,...parts]=args.positionals;
 const group=['asset','topic','tag'].includes(first);
 const command=group?first+' '+parts.shift():first;
 const arg=parts[0];
 if(!Object.hasOwn(usage,command)||parts.length>1||Object.keys(v).some(k=>!['url','json',...usage[command]].includes(k)))fail(2,commands);
 if(v.mode!==undefined&&!['fulltext','semantic'].includes(v.mode))fail(2,'检索模式须为 fulltext 或 semantic。');
 if(command==='show'&&((v.cursor!==undefined||v.limit!==undefined)&&!v.relations||
   v.limit!==undefined&&!/^(?:[1-9]|[1-4]\d|50)$/.test(v.limit)||v.cursor!==undefined&&!/^[\w-]{1,1200}$/.test(v.cursor)))
   fail(2,'关系分页需要 --relations，有效游标及 1–50 的条数。');
 const preview=command==='asset check';
 const duplicate=v['confirm-duplicate'];
 if(duplicate!==undefined&&!duplicate.trim())fail(2,'请提供有效的重复确认值。');
 if(preview&&arg===undefined&&v.version!==undefined)fail(2,'编辑预检需要同时传入资产 ID 和 --version。');
 const needsId=(preview&&arg!==undefined)||['show','pull','export','asset history','asset revision','asset compare','asset restore','asset get','asset update','asset publish','asset withdraw','asset delete'].includes(command);
 if(['asset revision','asset compare','asset restore'].includes(command)||command==='asset get'&&v.revision!==undefined){
  if(!uuid.test(v.revision??'')||v.against!==undefined&&!uuid.test(v.against))fail(2,'需要有效的修订 UUID。');
 }
 if(command==='asset history'&&(v.cursor!==undefined&&!uuid.test(v.cursor)||v.limit!==undefined&&!/^(?:[1-9]|[1-4]\d|50)$/.test(v.limit)))fail(2,'请检查历史游标及每页条数（1–50）。');
 if(needsId&&!uuid.test(arg??''))fail(2,'资产 ID 格式错误。');
 if(!needsId&&command!=='search'&&parts.length)fail(2,'不接受额外参数或命令行凭证。');
 const keyword=(command==='search'?arg:v.query)?.trim()||'';
 if(Array.from(keyword).length>200||keyword.split(/\s+/).length>12)fail(2,'搜索最多 200 个字符、12 个关键词，请缩短后再试。');
 if(v.days!==undefined&&!['7','30','90'].includes(v.days))fail(2,'时间范围须为 7、30 或 90 天。');
 const manage=group||command==='whoami'||command==='login';
 let base;try{base=new URL(v.url??process.env.AIDATASTORY_URL??'http://127.0.0.1:60937');}catch{fail(2,'服务地址无效。');}
 if(base.username||base.password||base.pathname!=='/'||base.hash||base.search||!(base.protocol==='https:'||base.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(base.hostname)))fail(2,'非本地服务必须使用 HTTPS 地址。');
 if(v.url&&process.env.AIDATASTORY_TOKEN){
  const pinned=process.env.AIDATASTORY_URL;
  let endpoint;try{endpoint=new URL(pinned??'https://iceblueai.com').origin;}catch{fail(2,'环境变量中的服务地址无效。');}
  if(base.origin!==endpoint&&(pinned||!['localhost','127.0.0.1','[::1]'].includes(base.hostname)))
   fail(2,'不能将环境凭证发送到另一个站点，请在可信环境设置 AIDATASTORY_URL。');
 }
 const print=result=>console.log(JSON.stringify(result,null,v.json?0:2));
 if(command==='logout'){const cleared=Boolean(credential('delete',base.origin));print({local_credential_removed:cleared,environment_token:process.env.AIDATASTORY_TOKEN!==undefined});return;}
 const token=command==='login'?(process.env.AIDATASTORY_TOKEN??await fromStdin()):(process.env.AIDATASTORY_TOKEN??(credential('read',base.origin)||undefined));
 if(token!==undefined&&!key.test(token))fail(3,'凭证格式错误。');
 if(!token&&(command==='login'||manage||v.mine))fail(3,'缺少凭证，请先登录或设置 AIDATASTORY_TOKEN。');
 const opts={redirect:'error',headers:{'x-ads-files':'all',...(token?{authorization:'Bearer '+token}:{})}};
 const request=async(path,params={},binary=false,body)=>{
  const url=new URL('/api/v1/'+(manage?'manage':'assets')+path,base);
  for(const [k,val] of Object.entries(params))if(val!==undefined)url.searchParams.set(k,val);
  if(v.mine)url.searchParams.set('scope','mine');
  const init=body?{...opts,method:'POST',headers:{...opts.headers,'content-type':'application/json'},body:JSON.stringify(body)}:opts;
  const writing=body&&!preview;
  const idle=Number(process.env.AIDATASTORY_DOWNLOAD_IDLE_MS??60000);
  if(binary&&(!Number.isInteger(idle)||idle<1000||idle>600000))fail(2,'附件空闲超时须为 1000 至 600000 毫秒。');
  const controller=new AbortController();
  let timer;
  const reset=()=>{
   clearTimeout(timer);
   timer=setTimeout(()=>controller.abort(),binary?idle:15000);
   timer.unref();
  };
  reset();
  try{
  let r;
  try{r=await fetch(url,{...init,signal:controller.signal});}
  catch{
   if(writing)fail(5,'无法确认写入结果，请查询后再决定是否重试。');
   if(binary&&controller.signal.aborted)fail(5,'附件连接超时，请稍后重试。');
   fail(5,'无法连接资产服务，请检查 --url、AIDATASTORY_URL 及服务端口。');
  }
  if(!r.ok){
   const code=({400:2,401:3,403:3,404:4,409:7,413:2,422:2})[r.status]??5;
   const result=await r.json().catch(()=>null);
   const err=new Failure(code,'资产请求失败（HTTP '+r.status+'）。');
   const e=result?.error;
   if(typeof e?.code==='string'&&/^[A-Z_]{2,48}$/.test(e.code))err.kind=e.code;
   if(typeof e?.message==='string'&&e.message.length<=256&&!/[\u0000-\u001f]|ads_[a-f0-9]{64}/i.test(e.message))err.message=e.message;
   if(typeof result?.request_id==='string'&&/^[a-zA-Z0-9-]{1,50}$/.test(result.request_id))err.requestId=result.request_id;
   if(r.status===422&&err.kind==='TAG_AMBIGUOUS'&&Array.isArray(e.candidates)){
    err.candidates=e.candidates.flatMap(item=>
      typeof item?.id==='string'&&/^[0-9a-f-]{36}$/i.test(item.id)&&['mine','public'].includes(item.scope)
      ?[{id:item.id,scope:item.scope}]:[]);
   }
   if(r.status===409&&err.kind==='DUPLICATE_CONFIRMATION_REQUIRED'){
    err.code=8;
    err.review={matches:result.matches,confirmation:result.confirmation};
   }
   throw err;
  }
  try{
   if(!binary)return await r.json();
   const reader=r.body?.getReader();if(!reader)fail(5,'附件响应为空。');
   let bytes=0;const output=Buffer.allocUnsafe(binary);
   try{for(;;){const chunk=await reader.read();if(chunk.done)break;if(chunk.value.length)reset();if(bytes+chunk.value.length>binary)fail(5,'附件长度超出清单。');output.set(chunk.value,bytes);bytes+=chunk.value.length;}}
   finally{await reader.cancel().catch(()=>{});}
   if(bytes!==binary)fail(5,'附件长度不匹配，请重试。');
   return output;
  }catch(e){if(e instanceof Failure)throw e;if(binary)fail(5,controller.signal.aborted?'附件长时间无数据，请检查网络后重试。':'附件下载中断，请重试。');fail(5,writing?'写入响应无效，请查询后再决定是否重试。':'服务返回了无效响应。');}
  }finally{clearTimeout(timer);}
 };
 if(command==='login'){
  const identity=await request('/whoami');
  if(!identity?.user_id||!Array.isArray(identity.scopes))fail(5,'服务返回了无效身份。');
  const stored=Boolean(credential('write',base.origin,token));
  print({authorized:true,stored,scopes:identity.scopes,expires_at:identity.expires_at,
   ...(!stored?{hint:'凭证库不可用；后续调用请注入 AIDATASTORY_TOKEN。'}:{})});
  return;
 }
 if(manage){
  if(command==='whoami'){print(await request('/whoami'));return;}
  if(first==='topic'||first==='tag'){print(await request('/'+first+'s'));return;}
  if(command==='asset list'){
   print(await request('/assets',{q:v.query,type:v.type,topic_id:v.topic,tag:v.tag,days:v.days,sort:v.sort,status:v.status,limit:v.limit,cursor:v.cursor}));return;
  }
  if(command==='asset duplicates'){
   print(await request('/duplicates',{limit:v.limit,cursor:v.cursor}));return;
  }
  const path='/assets'+(arg?'/'+arg:'');
  const history=path+'/history',revision=history+'/'+v.revision;
  if(command==='asset history'){print(await request(history,{limit:v.limit,cursor:v.cursor}));return;}
  if(command==='asset revision'||command==='asset get'&&v.revision){print(await request(revision));return;}
  if(command==='asset compare'){print(await request(revision+'/compare',{against:v.against}));return;}
  if(command==='asset get'){print(await request(path));return;}
  let payload;
  if(command==='asset create'||(preview&&!arg))payload=await inputObject(v.file);
  else{
   const version=Number(v.version);
   if(!/^[1-9]\d*$/.test(v.version??'')||!Number.isSafeInteger(version))fail(2,'需要 --version 正整数，请先使用 asset get。');
   if(preview||command==='asset update')payload={version,changes:await inputObject(v.file)};
   else{
    if(!v.confirm)fail(2,'操作需要显式确认，请核实当前资产后加 --confirm。');
    payload={version,confirm:true};
   }
  }
  if(preview){
   if(arg)payload.asset_id=arg;
   print(await request('/assets/check',{},false,payload));return;
  }
  if(duplicate)payload.confirm_duplicate=duplicate;
  if(command==='asset restore'){print(await request(revision+'/restore',{},false,payload));return;}
  const suffix=arg?'/'+command.slice('asset '.length):'';
  print(await request(path+suffix,{},false,payload));return;
 }
 if(command==='search'){
  const result=await request('',{q:arg,mode:v.mode,type:v.type,subtype:v.subtype,topic_id:v.topic,tag:v.tag,days:v.days,sort:v.sort,limit:v.limit,cursor:v.cursor});
  if(!v.json&&result.requested_mode==='semantic')console.error(result.fallback_reason?'语义检索暂不可用，已用全文检索'+(result.pagination_reset?'，已从第一页开始':''):'正在使用语义检索');
  print(result);return;
 }
 if(!uuid.test(arg??'')||v.revision&&!uuid.test(v.revision))fail(2,'资产或修订 ID 格式错误。');
 if(command==='show'){
  const result=await request('/'+arg,v.relations?{include:'relations',limit:v.limit,cursor:v.cursor}:{});
  print(result);
  if(!v.json&&result.stats)console.error(result.stats.rating_count?'平均 '+result.stats.rating_average+' 分':'暂无评分');
  return;
 }
 if(!v.out)fail(2,'请用 --out 指定一个尚不存在的目录。');
 const out=resolve(v.out);let stage,reserved=false;
 try{stage=await mkdtemp(join(dirname(out),'.aidatastory-'));}
 catch{fail(6,'无法在目标目录旁创建临时目录。');}
 try{
  const rev=v.revision??(await request('/'+arg)).revision_id;
  if(!uuid.test(rev??''))fail(5,'修订 ID 无效。');
  const route='/'+arg+'/revisions/'+rev,a=await request(route);
  if(a.asset_id!==arg||a.revision_id!==rev||!Array.isArray(a.files)||a.files.length>10)fail(5,'资产清单格式无效。');
  await writeFile(join(stage,'manifest.json'),JSON.stringify(a,null,2)+'\n',{mode:0o600});
  for(const file of a.files){
   if(!uuid.test(file.id??'')||!Number.isInteger(file.size)||file.size<1||file.size>maxFileBytes)fail(5,'附件清单无效。');
   const bytes=await request(route+'/files/'+file.id,{},file.size);
   await mkdir(join(stage,'files'),{mode:0o700,recursive:true});
   const name=basename(String(file.name??'').replace(/[\\/\x00-\x1f\x7f]/g,'_')).slice(0,120)||'attachment';
   await writeFile(join(stage,'files',file.id+'-'+name),bytes,{flag:'wx',mode:0o600});
  }
  if(command==='export'&&typeof a.payload?.body==='string')await writeFile(join(stage,'content.txt'),a.payload.body,{mode:0o600});
  await mkdir(out,{mode:0o700});reserved=true;
  await rename(stage,out);stage=undefined;reserved=false;
  print({asset_id:arg,revision_id:rev,directory:out});
 }catch(e){if(e instanceof Failure)throw e;fail(6,'无法写入导出目录，或目录已存在。');}
 finally{if(stage)await rm(stage,{recursive:true,force:true});if(reserved)await rmdir(out).catch(()=>{});}
}
main().catch(e=>{
 const code=e instanceof Failure?e.code:5;
 const error={...(e.candidates?{candidates:e.candidates}:{}),code:e.kind??errorNames[code],message:e instanceof Failure?e.message:'命令执行失败。'};
 const json=process.argv.includes('--json');
 console.error(json||e.review?JSON.stringify({error,request_id:e.requestId,...e.review},null,json?0:2):error.message);
 process.exitCode=code;
});
