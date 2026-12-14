#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { spawnSync } from 'node:child_process';
import { basename, dirname, resolve, join } from 'node:path';
import { mkdtemp, mkdir, writeFile, rename, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';

class Failure extends Error{constructor(code,message){super(message);this.code=code;}}
const fail=(code,message)=>{throw new Failure(code,message);};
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
const commands='aidatastory search [关键词] | show <id> | pull <id> --out <目录> | export <id> --out <目录> | login | logout';
async function main(){
 let args;
 try{args=parseArgs({allowPositionals:true,options:{url:{type:'string'},type:{type:'string'},subtype:{type:'string'},topic:{type:'string'},limit:{type:'string'},cursor:{type:'string'},revision:{type:'string'},out:{type:'string'},mine:{type:'boolean'},json:{type:'boolean'},help:{type:'boolean'}}});}
 catch{fail(2,commands);}
 const [command,arg,...rest]=args.positionals,v=args.values;
 if(v.help){console.log(commands);return;}
 if(rest.length||!['search','show','pull','export','login','logout'].includes(command))fail(2,commands);
 if(arg&&['login','logout'].includes(command))fail(2,'不要把凭证作为命令行参数传入。');
 const allowed={search:['type','subtype','topic','limit','cursor','mine','json'],show:['mine','json'],pull:['revision','out','mine','json'],export:['revision','out','mine','json'],login:['json'],logout:['json']}[command];
 if(Object.keys(v).some(k=>k!=='url'&&!allowed.includes(k)))fail(2,commands);
 let base;try{base=new URL(v.url??process.env.AIDATASTORY_URL??'http://127.0.0.1:60939');}catch{fail(2,'服务地址无效。');}
 if(base.username||base.password||base.pathname!=='/'||base.hash||base.search||!(base.protocol==='https:'||base.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(base.hostname)))fail(2,'非本地服务必须使用 HTTPS 地址。');
 const print=(result)=>console.log(JSON.stringify(result,null,v.json?0:2));
 const token=command==='login'?(process.env.AIDATASTORY_TOKEN??await fromStdin()):(process.env.AIDATASTORY_TOKEN??credential('read',base.origin));
 if(command==='logout'){const cleared=Boolean(credential('delete',base.origin));print({local_credential_removed:cleared,environment_token:process.env.AIDATASTORY_TOKEN!==undefined});return;}
 if(token!==undefined&&!key.test(token))fail(3,'凭证格式错误。');
 if(command==='login'&&!token)fail(3,'缺少凭证。');
 const opts={redirect:'error',signal:undefined,headers:{'x-ads-files':'all',...(token?{authorization:'Bearer '+token}:{})}};
 const request=async(path,params={},binary=false)=>{
  const url=new URL('/api/v1/assets'+path,base);
  for(const [k,val] of Object.entries(params))if(val!==undefined)url.searchParams.set(k,val);
  if(v.mine)url.searchParams.set('scope','mine');
  let r;try{r=await fetch(url,{...opts,signal:AbortSignal.timeout(15000)});}catch{fail(5,'无法连接资产服务。');}
  if(!r.ok){const status=r.status;fail([401,403].includes(status)?3:status===404?4:status===400?2:5,'资产请求失败（HTTP '+status+'）。');}
  try{
   if(!binary)return await r.json();
   const reader=r.body?.getReader();if(!reader)fail(5,'附件响应为空。');
   let bytes=0;const chunks=[];
   try{for(;;){const chunk=await reader.read();if(chunk.done)break;bytes+=chunk.value.length;if(bytes>5242880)fail(5,'附件超过本地安全上限。');chunks.push(chunk.value);}}
   finally{await reader.cancel().catch(()=>{});}
   return Buffer.concat(chunks);
  }catch(e){if(e instanceof Failure)throw e;fail(5,'服务返回了无效响应。');}
 };
 if(command==='login'){await request('',{limit:1});const stored=Boolean(credential('write',base.origin,token));print({authorized:true,stored,...(!stored?{hint:'凭证库不可用；后续调用请注入 AIDATASTORY_TOKEN。'}:{})});return;}
 if(command==='search'){print(await request('',{q:arg,type:v.type,subtype:v.subtype,topic_id:v.topic,limit:v.limit,cursor:v.cursor}));return;}
 if(!uuid.test(arg??'')||v.revision&&!uuid.test(v.revision))fail(2,'资产或修订 ID 格式错误。');
 if(command==='show'){print(await request('/'+arg));return;}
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
   if(!uuid.test(file.id??'')||!Number.isInteger(file.size)||file.size<1||file.size>5242880)fail(5,'附件清单无效。');
   const bytes=await request(route+'/files/'+file.id,{},true);if(bytes.length!==file.size)fail(5,'附件长度不匹配。');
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
main().catch(e=>{console.error(e instanceof Failure?e.message:'命令执行失败。');process.exitCode=e instanceof Failure?e.code:5;});
