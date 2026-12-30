#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { constants, createReadStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { basename, dirname, resolve, join } from 'node:path';
import { open, mkdtemp, mkdir, writeFile, rename, rm, rmdir } from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {link,unlink,readdir,lstat} from 'node:fs/promises';
import { homedir,tmpdir } from 'node:os';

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
  init [--persist | --forget --confirm] | doctor
  use ID [--revision UUID] [--team|--mine] | compose ID,ID [--save skill|agent --confirm]
  install ID [--revision UUID] | list | update ID --against UUID --confirm | uninstall ID --against UUID --confirm
  download ID --out DIRECTORY [--revision UUID]
  asset trash | asset recover ID --version N --confirm
  asset package ID | asset upload ID (--directory DIR | --file FILE --type TYPE --license own) --version N --seq N --rights --confirm
  asset release|rollback ID --version N --seq N --target N --rights --confirm
  asset disable ID --version N --seq N --confirm
  login (stdin / AIDATASTORY_TOKEN) | whoami | logout | revoke --confirm
  topic list | tag list
    tag list 返回全平台共用标签的 id、name 和固定 scope=public（含未绑定、草稿和私有稿用词）。
    写入可用名称字符串或 {"id":"标签ID"}；旧版标签 ID 由服务端别名解析，失效/停用 ID 会被拒绝。
  material segments --file FILE.md|FILE.txt [--pages 2,4] [--start-page N] (离线)
  source preview --file FILE.md [--license own|MIT|Apache-2.0|BSD-2-Clause|BSD-3-Clause|CC0-1.0|unknown] [--online]
  source preview --github OWNER/REPO --commit SHA --directory DIR [--name SKILL.md]
  source import <相同来源参数> --review VALUE --confirm
    来源可加 --title 方法名 和 --note 自写笔记。确有使用权才确认，只存本人草稿。
  asset relations ID (本人工作稿的建议与已确认关系)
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
const sourceOptions=['file','github','commit','directory','name','license','title','note'];
const usage={
 init:['persist','forget','confirm'],doctor:[],list:[],install:['revision'],update:['against','revision','confirm'],uninstall:['against','confirm'],
 use:['revision','team','mine'],compose:['save','confirm','confirm-duplicate'],
 'asset trash':[],'asset recover':['version','confirm'],'asset package':[],
 'asset upload':['version','seq','confirm','rights','directory','file','type','license'],'asset disable':['version','seq','confirm'],
 'asset release':['version','seq','target','confirm','rights'],'asset rollback':['version','seq','target','confirm','rights'],
 'source preview':[...sourceOptions,'online'],'source import':[...sourceOptions,'review','confirm'],
 'material segments':['file','pages','start-page'],'asset relations':[],
 search:['team','mode','type','subtype','topic','tag','days','sort','limit','cursor','mine'],show:['team','mine','relations','limit','cursor'],pull:['revision','out','mine'],export:['revision','out','mine'],
 revoke:['confirm'],login:[],logout:[],whoami:[],'tag list':[],'topic list':[],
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
// Inspect only a named regular file. Never follow a final symlink or open a
// pipe in blocking mode. Bound actual reads in case it grows after stat().
async function localText(file,limit){
 let stream;
 try{
  stream=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  const stat=await stream.stat();
  if(!stat.isFile()||!stat.size||stat.size>limit)fail(6,'请选择非空普通文件，大小不得超过 '+limit+' 字节。');
  const bytes=Buffer.alloc(stat.size+1);
  let used=0;
  while(used<bytes.length){
   const {bytesRead}=await stream.read(bytes,used,bytes.length-used);
   if(!bytesRead)break;
   used+=bytesRead;
  }
  if(used!==stat.size)fail(6,'文件读取过程中有变化，请重试。');
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes.subarray(0,used));
  if(/[\x00-\x08\x0b\x0e-\x1f\x7f-\x9f]/u.test(text)||/^\s*(?:%PDF-|GIF8[79]a|%![Pp][Ss]-Adobe-)/.test(text))
   fail(2,'文件疑似二进制，仅支持 UTF-8 文本，演示文稿和 PDF 请在网页处理。');
  return text;
 }catch(e){if(e instanceof Failure)throw e;fail(6,'无法读取 UTF-8 普通文件，请检查路径和权限。');}
 finally{await stream?.close();}
}

async function segments(v){
 const number=/^[1-9]\d{0,5}$|^1000000$/;
 if(!/\.(?:md|txt)$/i.test(v.file??''))fail(2,'本地清单仅支持 TXT 和 Markdown（.md），PPTX 和 PDF 请在网页选择原页。');
 if(!number.test(v['start-page']??'1'))fail(2,'起始原页号须为 1 到 1000000 的整数。');
 const start=Number(v['start-page']??1);
 const selected=new Set();
 if(v.pages!==undefined)for(const part of v.pages.split(/[,，、]/)){
  const match=/^\s*(\d+)\s*(?:-\s*(\d+))?\s*$/.exec(part);
  const a=Number(match?.[1]),b=Number(match?.[2]??a);
  if(!match||!number.test(match[1])||!number.test(match[2]??match[1])||a<start||b<a||b-a>=60)
   fail(2,'请核实原页码范围，每批最多选择 60 页。');
  for(let i=a;i<=b;i++)selected.add(i);
  if(selected.size>60)fail(2,'每批最多 60 页，请分批选择。');
 }
 const text=await localText(v.file,5*1024*1024);
 const parts=text.split('\f',1000001);
 const pages=selected.size?[...selected].sort((a,b)=>a-b):Array.from({length:Math.min(parts.length,61)},(_,i)=>i+start);
 if(pages.length>60||pages.at(-1)>1000000)fail(2,'每批最多 60 页，请用 --pages 指定原页码。');
 if(pages.at(-1)-start>=parts.length)fail(2,'原页码超出本次文件范围，请核实起始页和选页。');
 let remaining=60000;
 return {pages:pages.map(page=>{
  const part=parts[page-start];
  if(part.length>remaining)fail(2,'所选文字超过 60000 字，请分批或改用网页校对。');
  const value=part.trim();
  remaining-=value.length;
  return {page,chars:value.length,warnings:!value?['该页无文字，请补录']:value.includes('�')?['可能有缺字，请校对']:[]};
 })};
}

async function sourceInput(v){
 const common={title:v.title,note:v.note};
 if((v.title??'').length>120||(v.note??'').length>800)fail(2,'方法名最多 120 字，笔记最多 800 字。');
 if(v.github!==undefined){
  if(v.file!==undefined||v.license!==undefined||!v.github||!v.directory||!/^[a-f0-9]{40}$/.test(v.commit??''))
   fail(2,'请指定 GitHub 仓库、固定提交及子目录，许可从指定文件核对。');
  return {kind:'github',repo:v.github,commit:v.commit,directory:v.directory,filename:v.name??'SKILL.md',...common};
 }
 if(!v.file||[v.directory,v.name,v.commit].some(x=>x!==undefined)||!/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]*\.md$/iu.test(basename(v.file))||basename(v.file).length>100)
  fail(2,'请选择本机 Markdown 文件或指定 GitHub 来源。');
 const license=v.license??'unknown';
 if(!['own','MIT','Apache-2.0','BSD-2-Clause','BSD-3-Clause','CC0-1.0','unknown'].includes(license))fail(2,'许可未识别，请改用 unknown 仅保存自写笔记。');
 const data=await localText(v.file,160*1024);
 const text=license==='unknown'?undefined:data.trim();
 if(text!==undefined&&(!text||text.length>40000))fail(2,'正文须为 1–40000 字。');
 if(text===undefined&&!v.note?.trim()&&v.online)fail(2,'许可不明，请先用 --note 写下自己的笔记。');
 return {kind:'local',filename:basename(v.file),license,text,...common};
}


const home=join(homedir(),'.iceblueai');
async function directory(path){
 await mkdir(path,{mode:0o700,recursive:true});
 const stat=await lstat(path);
 if(!stat.isDirectory()||stat.mode&0o022)fail(6,'请选择本人独占目录。');
}
async function packageFiles(root){
 const files=Object.create(null);
 let size=0,count=0;
 async function walk(dir,prefix){
  if(!(await lstat(dir)).isDirectory()||prefix.length>180)fail(6,'目录路径无效。');
  for(const item of await readdir(dir,{withFileTypes:true})){
   const path=join(dir,item.name),name=prefix+item.name;
   if(++count>96||item.name.startsWith('.')||item.isSymbolicLink()||name.includes('\\'))fail(6,'目录含隐藏项、链接或超过数量限制。');
   if(item.isDirectory()){await walk(path,name+'/');continue;}
   if(!item.isFile()||!(/^(?:iceblue\.json|workflow\.json|LICENSE|(?:TOOL|AGENT|PROMPT|APP|SKILL)\.md|app\/(?:index\.html|[\w-]+\.css)|(?:attachments|examples|references)\/.+\.(?:txt|json|csv|md))$/.test(name)))fail(6,'有不支持的文件，请先检查目录。');
   const text=await localText(path,256*1024);
   if((size+=Buffer.byteLength(text))>512*1024||/(?:ads_[0-9a-f]{64}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:api[_-]?key|secret|password|authorization|access[_-]?token)["']?\s*[:=]\s*["']?[^\s"']{4}|(?:sk-|ghp_|AKIA)[\w-]{12})/i.test(text))fail(6,'文件超限或疑似含凭据。');
   files[name]=text;
  }
 }
 await walk(resolve(root),'');
 return files;
}
async function localInstall(command,base,arg,request,v){
 await directory(home);
 const dir=join(home,createHash('sha256').update(base.origin).digest('hex'));
 await directory(dir);
 if(command==='list'){
  const items=[];
  for(const name of await readdir(dir))if(name.endsWith('.json')&&uuid.test(name.slice(0,-5))){
   const data=JSON.parse(await localText(join(dir,name),2**20));
   items.push({asset_id:data.asset_id,revision_id:data.revision_id,title:data.title});
  }
  return {items,directory:dir};
 }
 const path=join(dir,arg+'.json');
 const old=await lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
 if(command==='install'?old:!old?.isFile())fail(6,'请检查安装状态。');
 if(old){
  const data=JSON.parse(await localText(path,2**20));
  if(data.asset_id!==arg||!v.confirm||data.revision_id!==v.against)fail(7,'请用 list 核对当前修订并提供 --against UUID --confirm。');
 }
 if(command==='uninstall'){await unlink(path);return {removed:arg};}
 const a=await request('/'+arg+(v.revision?'/revisions/'+v.revision:''));
 if(a.asset_id!==arg||!uuid.test(a.revision_id)||v.revision&&a.revision_id!==v.revision)fail(5,'清单与修订不一致。');
 const tmp=join(dir,randomUUID()+'.tmp');
 try{
  await writeFile(tmp,JSON.stringify(a),{mode:0o600,flag:'wx'});
  if(old)await rename(tmp,path);else await link(tmp,path);
 }finally{await unlink(tmp).catch(()=>{});}
 return {asset_id:arg,revision_id:a.revision_id,path,executed:false};
}

async function main(){
 let args;
 const options=Object.fromEntries([...sourceOptions,'seq','target','save','review','pages','start-page','url','mode','type','subtype','topic','tag','days','sort','limit','cursor','revision','against','out','query','status','version','confirm-duplicate'].map(k=>[k,{type:'string'}]));
 for(const k of ['persist','forget','rights','team','mine','json','help','confirm','relations','online'])options[k]={type:'boolean'};
 try{args=parseArgs({allowPositionals:true,options,tokens:true});}catch{fail(2,commands);}
 const v=args.values;
 const names=args.tokens.filter(t=>t.kind==='option').map(t=>t.name);
 if(names.length!==new Set(names).size)fail(2,'请勿重复传入参数。');
 if(v.help){console.log(v.json?JSON.stringify({usage:commands}):commands);return;}
 let [first,...parts]=args.positionals;
 if(first==='download')first='export';
 if(v.team&&v.mine)fail(2,'不能同时指定团队与本人。');
 const group=['asset','topic','tag','source','material'].includes(first);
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
 const needsId=(preview&&arg!==undefined)||['asset recover','asset package','asset upload','asset release','asset rollback','asset disable','install','update','uninstall','use','show','pull','export','asset relations','asset history','asset revision','asset compare','asset restore','asset get','asset update','asset publish','asset withdraw','asset delete'].includes(command);
 if(['asset revision','asset compare','asset restore'].includes(command)||command==='asset get'&&v.revision!==undefined){
  if(!uuid.test(v.revision??'')||v.against!==undefined&&!uuid.test(v.against))fail(2,'需要有效的修订 UUID。');
 }
 if(command==='asset history'&&(v.cursor!==undefined&&!uuid.test(v.cursor)||v.limit!==undefined&&!/^(?:[1-9]|[1-4]\d|50)$/.test(v.limit)))fail(2,'请检查历史游标及每页条数（1–50）。');
 if(needsId&&!uuid.test(arg??''))fail(2,'资产 ID 格式错误。');
 if(!needsId&&!['search','compose'].includes(command)&&parts.length)fail(2,'不接受额外参数或命令行凭证。');
 const print=result=>console.log(JSON.stringify(result,null,v.json?0:2));
 if(command==='material segments'){print(await segments(v));return;}
 let source;
 if(first==='source'){
  if(command==='source import'&&(!v.confirm||!/^\d{13}\.[a-f0-9]{64}\.[a-f0-9]{64}$/.test(v.review??'')))
   fail(2,'请先在线预览并核实许可，再传入 --review 和 --confirm。');
  source=await sourceInput(v);
  if(command==='source preview'&&source.kind==='local'&&!v.online){
   const {filename,license,title,note,text}=source;
   print({offline:true,source:filename,license,title,mode:text===undefined?'note':'text',body:text??note??'',summary:text===undefined?'':note??''});
   return;
  }
 }
 const keyword=(command==='search'?arg:v.query)?.trim()||'';
 if(Array.from(keyword).length>200||keyword.split(/\s+/).length>12)fail(2,'搜索最多 200 个字符、12 个关键词，请缩短后再试。');
 if(v.days!==undefined&&!['7','30','90'].includes(v.days))fail(2,'时间范围须为 7、30 或 90 天。');
 const manage=group||command==='revoke'||command==='whoami'||command==='login';
 const config=join(home,'site');
 const persisted=await lstat(config).then(async st=>st.isFile()&&st.size===21&&(await localText(config,64))==='https://iceblueai.com',()=>false);
 let base;try{base=new URL(v.url??process.env.AIDATASTORY_URL??(persisted?'https://iceblueai.com':'http://127.0.0.1:60937'));}catch{fail(2,'服务地址无效。');}
 if(base.username||base.password||base.pathname!=='/'||base.hash||base.search||!(base.protocol==='https:'||base.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(base.hostname)))fail(2,'非本地服务必须使用 HTTPS 地址。');
 if(v.url&&process.env.AIDATASTORY_TOKEN){
  const pinned=process.env.AIDATASTORY_URL;
  let endpoint;try{endpoint=new URL(pinned??'https://iceblueai.com').origin;}catch{fail(2,'环境变量中的服务地址无效。');}
  if(base.origin!==endpoint&&(pinned||!['localhost','127.0.0.1','[::1]'].includes(base.hostname)))
   fail(2,'不能将环境凭证发送到另一个站点，请在可信环境设置 AIDATASTORY_URL。');
 }
 if(['init','doctor'].includes(command)){
  if(v.persist&&v.forget||v.forget&&!v.confirm||v.persist&&base.origin!=='https://iceblueai.com')fail(2,'仅可持久化官网地址，移除需 --confirm。');
  if(v.persist&&!persisted){await directory(home);await writeFile(config,base.origin,{mode:0o600,flag:'wx'});}
  if(v.forget&&persisted){await directory(home);await unlink(config);}
  print({node:process.versions.node,ready:Number(process.versions.node.split('.')[0])>=24,site:base.origin,profile:config,persisted:!v.forget&&(persisted||!!v.persist),next:'node aidatastory.mjs --url '+base.origin+' search TASK --limit 5 --json',uploads:false});return;
 }
 if(command==='logout'){const cleared=Boolean(credential('delete',base.origin));print({local_credential_removed:cleared,environment_token:process.env.AIDATASTORY_TOKEN!==undefined});return;}
 if(['list','uninstall'].includes(command)){print(await localInstall(command,base,arg,null,v));return;}
 const token=command==='login'?(process.env.AIDATASTORY_TOKEN??await fromStdin()):(process.env.AIDATASTORY_TOKEN??(credential('read',base.origin)||undefined));
 if(token!==undefined&&!key.test(token))fail(3,'凭证格式错误。');
 if(!token&&(command==='login'||manage||v.mine||v.team||v.save))fail(3,'缺少凭证，请先登录或设置 AIDATASTORY_TOKEN。');
 const opts={redirect:'error',headers:{'x-ads-files':'all',...(token?{authorization:'Bearer '+token}:{})}};
 const request=async(path,params={},binary=false,body,management=manage)=>{
  const url=new URL('/api/v1/'+(management?'manage':'assets')+path,base);
  for(const [k,val] of Object.entries(params))if(val!==undefined)url.searchParams.set(k,val);
  if(v.team)url.searchParams.set('scope','team');
  if(v.mine)url.searchParams.set('scope','mine');
  const init=body?{...opts,method:'POST',headers:{...opts.headers,'content-type':'application/json'},body:JSON.stringify(body)}:opts;
  const writing=body&&!preview&&command!=='source preview';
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

 if(['install','list','update','uninstall','use'].includes(command)){
  if(v.revision!==undefined&&!uuid.test(v.revision))fail(2,'修订无效。');
  if(command==='use'){
   const data=await request('/'+arg+(v.revision?'/revisions/'+v.revision:''));
   if(data.asset_id!==arg||v.revision&&v.revision!==data.revision_id)fail(5,'请重新核对版本。');
   print({untrusted:true,execute:false,local_only:true,asset:data});return;
  }
  print(await localInstall(command,base,arg,request,v));return;
 }
 if(command==='compose'){
  const ids=arg?.split(',')??[];
  if(ids.length<2||ids.length>8||ids.some(id=>!uuid.test(id))||new Set(ids).size!==ids.length)fail(2,'请提供 2–8 个不同的公开资产 ID。');
  const plan=await request('/compose',{ids:arg});
  if(!v.save){print(plan);return;}
  if(!['skill','agent'].includes(v.save)||!v.confirm||!plan.compatible||plan.steps?.length!==ids.length)fail(2,'请先核对组合并使用 --save skill|agent --confirm。');
  const steps=plan.steps.map((step,i)=>{
   if(step.asset_id!==ids[i]||!uuid.test(step.revision_id))fail(5,'组合步骤异常。');
   return {asset_id:ids[i],revision_id:step.revision_id,package_version:step.package_version,input:i?'step'+i+'.output':'{{input}}',bindings:Object.fromEntries((step.parameters??[]).filter(p=>typeof p==='string'&&/^[\p{L}\p{N}_-]{1,48}$/u.test(p)).map((p,j)=>[p,i&&j===0?'step'+i+'.output':'{{step'+(i+1)+'.'+p+'}}']))};
  });
  const body=JSON.stringify({schema_version:1,steps},null,2);
  const verified=await request('/compose',{ids:arg});
  if(!verified.compatible||verified.steps.length!==steps.length||steps.some((s,i)=>s.asset_id!==verified.steps[i].asset_id||s.revision_id!==verified.steps[i].revision_id||s.package_version!==verified.steps[i].package_version))fail(7,'组合版本已变化，请重新预览。');
  const saved=await request('/assets',{},false,{type:v.save,title:'组合工作流 | Local workflow',summary:'按固定版本顺序执行，使用前重新检查依赖与权限。',body,status:'draft',confirm_duplicate:v['confirm-duplicate']},true);
  print({...saved,'workflow.json':JSON.parse(body)});return;
 }
 if(command==='asset trash'){print(await request('/trash'));return;}
 if(['asset recover','asset package','asset upload','asset release','asset rollback','asset disable'].includes(command)){
  const path='/assets/'+arg+(command==='asset recover'?'/recover':'/reuse');
  if(command==='asset package'){print(await request(path));return;}
  const version=Number(v.version),seq=Number(v.seq),target=Number(v.target),action=parts.length?command.slice(6):'';
  if(!v.confirm||!Number.isSafeInteger(version)||version<1)fail(2,'请核对版本并指定 --version N --confirm。');
  const payload={version,confirm:true};
  if(action!=='recover'){
   if(!Number.isSafeInteger(seq)||seq<0||action!=='disable'&&!v.rights)fail(2,'请核对包序号 --seq 和使用权 --rights。');
   Object.assign(payload,{action,seq,rights:v.rights});
   if(action==='upload'){
    if(Boolean(v.directory)===Boolean(v.file))fail(2,'请指定一个文件或目录。');
    if(v.directory)payload.files=await packageFiles(v.directory);
    else{
     const names={skill:'SKILL.md',tool:'TOOL.md',agent:'AGENT.md',prompt:'PROMPT.md',ai_app:'APP.md'};
     if(!Object.hasOwn(names,v.type)||v.license!=='own'||!/[.](md|txt)$/i.test(v.file))fail(2,'仅本人原创 .md/.txt 文件可用 --type TYPE --license own。');
     const text=await localText(v.file,256*1024);
     if(/(?:ads_[0-9a-f]{64}|-----BEGIN [A-Z ]*PRIVATE KEY|(?:api[_-]?key|secret|password|authorization|access[_-]?token)["']?\s*[:=]|(?:sk-|ghp_|AKIA)[\w-]{12})/i.test(text))fail(6,'文件疑似包含凭据。');
     payload.files={'iceblue.json':JSON.stringify({type:v.type,source:'author',license:'own'}),[names[v.type]]:text};
    }
   }else if(action!=='disable'){
    if(!Number.isSafeInteger(target)||target<1)fail(2,'请提供 --target 序号。');
    payload.target=target;
   }
  }
  print(await request(path,{},false,payload));return;
 }
 if(command==='login'){
  const identity=await request('/whoami');
  if(!identity?.user_id||!Array.isArray(identity.scopes))fail(5,'服务返回了无效身份。');
  const stored=Boolean(credential('write',base.origin,token));
  print({authorized:true,stored,scopes:identity.scopes,expires_at:identity.expires_at,
   ...(!stored?{hint:'凭证库不可用；后续调用请注入 AIDATASTORY_TOKEN。'}:{})});
  return;
 }
 if(command==='revoke'){
  if(!v.confirm)fail(2,'撤销当前授权需 --confirm。');
  print(await request('/revoke',{},false,{confirm:true}));return;
 }
 if(manage){
  if(source){
   const save=command==='source import';
   print(await request(save?'/source/save':'/source/preview',{},false,save?{...source,confirm:true,rights:true,review:v.review}:source));return;
  }
  if(command==='asset relations'){print(await request('/assets/'+arg+'/relations'));return;}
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
  if(!v.json&&result.stats){
   const {views,downloads}=result.stats;
   result.stats={views,downloads};
  }
  if(!v.json&&result.relations)result.relations.status='confirmed';
  print(result);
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
  if(command==='export'&&a.capability?.package_version&&!v.mine){
   const pkg=await request(route+'/package');
   if(pkg.asset_id!==arg||pkg.revision_id!==rev||pkg.seq!==a.capability.package_version||createHash('sha256').update(JSON.stringify(pkg.files)).digest('hex')!==pkg.sha256)fail(7,'资源包已变化，请重新获取。');
   for(const [path,text] of Object.entries(pkg.files)){
    if(path.split('/').some(p=>!/^[_\p{L}\p{N}-][_\p{L}\p{N}. -]*$/u.test(p))||typeof text!=='string')fail(5,'资源路径无效。');
    const target=join(stage,'package',path);
    await mkdir(dirname(target),{mode:0o700,recursive:true});
    await writeFile(target,text,{flag:'wx',mode:0o600});
   }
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
