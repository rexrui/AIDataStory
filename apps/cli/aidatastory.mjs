#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { constants, createReadStream } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { posix, basename, dirname, resolve, join } from 'node:path';
import { open, mkdtemp, mkdir, writeFile, rename, rm, rmdir } from 'node:fs/promises';
import { createHash, randomBytes } from 'node:crypto';
import { readdir, lstat, realpath } from 'node:fs/promises';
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
  线上指引 https://iceblueai.com/cli  ·  线上服务 --url https://iceblueai.com
  服务地址优先级  --url > AIDATASTORY_URL > http://127.0.0.1:60937
  附件连续 60 秒无数据时退出，可设 AIDATASTORY_DOWNLOAD_IDLE_MS (1000–600000)
  login (stdin / AIDATASTORY_TOKEN) | whoami | logout
  sociosync prepare --owner UUID --scope read|write|import (set ADS_SOCIOSYNC_PROFILE to a new private directory)
  sociosync migrate --backup DIR --owner UUID --mode preflight|apply|verify [--digest SHA256 --confirm]
  sociosync list|get|history|create|update|command|resolve|report|weekly|upload [--file PATH] (JSON stdin or image file)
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
  asset check [asset_uuid] --app ./dist --performance [--against ./previous]  (offline static diagnostics, no execution)
    PG: create without --app first, get offline --performance sha256, request asset UUID + digest approval, then update
    V3.1: 128 MiB total, 3 MiB chunks, sandbox.blockers / sandbox.warnings, window.IceBlue SDK
    Legacy PG app SDK /_sdk.js: files.upload(base64) for images, files.upload(base64,name,type) for TXT/MD/CSV/PDF downloads
  asset check [--app ./dist] [ID --version N] [--file JSON_FILE|-]
  asset duplicates [--limit N] [--cursor CURSOR]
  asset create [--app ./dist] [--file JSON_FILE|-] [--confirm-duplicate VALUE]
    title: 中文名 | 英文名 (required for private and published assets; drafts may be incomplete)
  asset update ID --version N [--app ./dist | --remove-app] [--file JSON_FILE|-] [--confirm-duplicate VALUE]
  asset publish ID --version N --confirm [--confirm-duplicate VALUE]
  asset withdraw|delete ID --version N --confirm
  search [关键词] [--mode fulltext|semantic] [--mine] [--type TYPE] [--subtype SUBTYPE] [--topic ID] [--tag TAG] [--days 7|30|90] [--sort updated|old|title] [--limit N] [--cursor CURSOR]
  show ID [--mine] [--relations [--limit 1-50] [--cursor TOKEN]]
  pull|export ID --out DIRECTORY [--revision UUID] [--mine]
文档: https://iceblueai.com/cli/README.md`;
const sourceOptions=['file','github','commit','directory','name','license','title','note'];
const usage={
 'sociosync prepare':['owner','scope'],
 'sociosync migrate':['backup','owner','mode','digest','confirm'],
 ...Object.fromEntries('list get history create update command resolve report weekly upload'.split(' ').map(op=>['sociosync '+op,['file']])),
 'source preview':[...sourceOptions,'online'],'source import':[...sourceOptions,'review','confirm'],
 'material segments':['file','pages','start-page'],'asset relations':[],
 search:['mode','type','subtype','topic','tag','days','sort','limit','cursor','mine'],show:['mine','relations','limit','cursor'],pull:['revision','out','mine'],export:['revision','out','mine'],
 login:[],logout:[],whoami:[],'tag list':[],'topic list':[],
 'asset list':['status','type','topic','tag','days','sort','query','limit','cursor'],'asset get':['revision'],
 'asset history':['limit','cursor'],'asset revision':['revision'],'asset compare':['revision','against'],
 'asset restore':['revision','version','confirm','confirm-duplicate'],
 'asset check':['app','performance','against','file','version'],'asset duplicates':['limit','cursor'],
 'asset create':['app','file','confirm-duplicate'],'asset update':['app','remove-app','file','version','confirm-duplicate'],
 'asset publish':['version','confirm','confirm-duplicate'],'asset withdraw':['version','confirm'],'asset delete':['version','confirm']
};
const errorNames={2:'INVALID_ARGUMENT',3:'INVALID_CREDENTIAL',4:'ASSET_NOT_FOUND',5:'SERVICE_ERROR',6:'FILE_ERROR',7:'VERSION_CONFLICT'};
async function inputObject(file,limit=262144){
 const stdin=!file||file==='-';
 if(stdin&&process.stdin.isTTY)fail(2,'请从标准输入传入 JSON，或使用 --file。');
 const pieces=[];
 let bytes=0;
 try{
  const source=stdin?process.stdin:createReadStream(file);
  for await(const part of source){
   bytes+=part.length;
   if(bytes>limit)fail(2,'JSON 输入超过 '+(limit/1024)+' KiB。');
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
async function localText(file,limit,binary=false){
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
  if(binary)return bytes.subarray(0,used);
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

// Only explicit, stopped OW4 schema-3 backups. Never discover or open a live library.
async function migrateSocioSync(v,request){
 if(!v.backup||!uuid.test(v.owner??'')||!['preflight','apply','verify'].includes(v.mode)||
    (v.mode==='apply'?!v.confirm||!/^([a-f0-9]{64})$/.test(v.digest??''):v.confirm||v.digest))
  fail(2,'请指定 --backup 冷备目录、--owner 用户 UUID、--mode preflight|apply|verify。仅 apply 需要 --digest 预检摘要和 --confirm。');
 const identity=await request('/import/identity');
 if(identity.user_id!==v.owner||!identity.scopes?.includes('sociosync:import'))fail(3,'迁移凭证或目标账号不符。');
 const {lstat,readdir,realpath}=await import('node:fs/promises');
 const {gzipSync}=await import('node:zlib');
 const {DatabaseSync}=await import('node:sqlite');
 const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const root=resolve(v.backup),originals=join(root,'assets'),dbFile=join(root,'sociosync.sqlite');
 const check=(ok,message='请使用完整、停机、无符号链接且仅本人可读的 schema 3 冷备副本。')=>{if(!ok)fail(6,message);};
 const safe=async(path,dir=false)=>{
  const stat=await lstat(path);
  check((dir?stat.isDirectory():stat.isFile()&&stat.nlink===1)&&!(stat.mode&0o077)&&
   (typeof process.getuid!=='function'||stat.uid===process.getuid())&&await realpath(path)===path);
 };
 const image=async hash=>{
  const file=join(originals,hash);
  await safe(file);
  const bytes=await localText(file,16*1024*1024,true);
  check(sha(bytes)===hash,'备份图片摘要不一致。');
  return bytes;
 };
 let backup;
 try{
  await safe(root,true);await safe(originals,true);await safe(dbFile);
  const marker=join(root,'sociosync-s3.json');
  await safe(marker);
  check(await localText(marker,1024)==='{"application":"SocioSync","schema":3}\n');
  const names=await readdir(root);
  check(!names.some(n=>n.startsWith('sociosync.sqlite-')||n==='.sociosync-running'||n==='.sociosync-local'));
  const images=(await readdir(originals)).sort();
  for(const h of images){check(/^[a-f0-9]{64}$/.test(h));await image(h);}
  const db=new DatabaseSync(dbFile,{readOnly:true,allowExtension:false});
  try{
   db.exec('PRAGMA query_only=ON; PRAGMA trusted_schema=OFF; BEGIN');
   const read=sql=>db.prepare(sql).all();
   check(read('PRAGMA application_id')[0].application_id===0x53534333&&read('PRAGMA user_version')[0].user_version===3&&read('PRAGMA quick_check')[0].quick_check==='ok');
   const tables=read("SELECT name FROM sqlite_schema WHERE type='table'").map(r=>r.name);
   check(tables.includes('history')&&tables.includes('active')&&tables.includes('wx_drafts')===tables.includes('wx_assets'));
   const history=read('SELECT n,id,seq,state,label,at,command,signature FROM history ORDER BY n');
   const active=read('SELECT id,account,rid FROM active ORDER BY id,account');
   const drafts=tables.includes('wx_drafts')?read('SELECT account,work,kind,version,stage,expected,pendingId,mediaId,baseline FROM wx_drafts ORDER BY account,work,kind'):[];
   const assets=tables.includes('wx_assets')?read('SELECT account,role,hash,value FROM wx_assets ORDER BY account,role,hash'):[];
   backup={owner:v.owner,history,images,active,drafts,assets};
  }finally{db.close();}
 }catch(e){if(e instanceof Failure)throw e;fail(6,'无法读取冷备，请核对路径、权限及 schema 3 完整性。');}
 const json=Buffer.from(JSON.stringify(backup)),digest=sha(json);
 check(json.length<=128*1024*1024,'备份元数据超过 128 MiB，已停止。');
 const compressed=gzipSync(json);
 check(compressed.length<=16*1024*1024,'备份元数据压缩后超过 16 MiB，已停止。');
 if(v.mode==='apply'&&digest!==v.digest)fail(7,'冷备或目标已变化，请重新预检。');
 const send=async mode=>{
  const result=await request('/import/'+mode,{},false,compressed);
  if(result.owner!==v.owner||result.digest!==digest)fail(7,'回执与目标或备份不一致，停止。');
  return result;
 };
 if(v.mode==='verify')return send('verify');
 const prior=await send('preflight');
 if(v.mode==='preflight'||prior.status==='verified')return prior;
 if(prior.status!=='ready')fail(7,'预检未通过。');
 for(const hash of backup.images){
  const result=await request('/upload',{},false,await image(hash));
  if(result.hash!==hash)fail(7,'上传回执与原件不符，停止。');
 }
 await send('apply');
 return send('verify');
}

// One private directory per site, account and scope. Never overwrite an existing grant.
async function socialProfile(dir,origin,prepare,v){
 if(!dir||resolve(dir)!==dir||!process.getuid)fail(2,'请指定 ADS_SOCIOSYNC_PROFILE 绝对目录（macOS/Linux）。');
 const file=join(dir,'credential');
 const scopes=['read','write','import'];
 if(prepare&&(!uuid.test(v.owner??'')||!scopes.includes(v.scope)))fail(2,'请指定本人 UUID 和 read、write 或 import。');
 try{
  if(prepare){
   if(await realpath(dirname(dir))!==dirname(dir))throw Error();
   await mkdir(dir,{mode:0o700});
  }
  const folder=await lstat(dir);
  if(!folder.isDirectory()||folder.uid!==process.getuid()||(folder.mode&0o077)||await realpath(dir)!==dir)throw Error();
  if(prepare){
   const token='ads_'+randomBytes(32).toString('hex');
   const {owner,scope}=v;
   await writeFile(file,JSON.stringify({origin,owner,scope,token}),{flag:'wx',mode:0o600});
   return {origin,owner,scope,token_hash:createHash('sha256').update(token).digest('hex')};
  }
  const handle=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const stat=await handle.stat();
   if(!stat.isFile()||stat.uid!==process.getuid()||stat.nlink!==1||(stat.mode&0o077)||stat.size>4096)throw Error();
   const profile=JSON.parse(await handle.readFile('utf8'));
   if(profile.origin!==origin||!uuid.test(profile.owner)||!scopes.includes(profile.scope)||!key.test(profile.token))throw Error();
   return profile;
  }finally{await handle.close();}
 }catch{fail(6,'本机授权目录不可用，请核对站点、真实路径和私有权限。生成时须使用全新目录。');}
}

// Shared verbatim with the standalone CLI. Never import or evaluate bundle code.
export function inspectBundle(files,verified=false){
 const requireValid=(valid,message)=>{if(!valid)throw Error(message)};
 requireValid(Array.isArray(files)&&files.length>0&&files.length<=512,'文件数量须为 1–512');
 const contents=new Map(),names=new Set(),hash=createHash('sha256');
 let bytes=0;
 for(const file of files){
  const {path,data}=file??{};
  requireValid(typeof path==='string'&&path.length<=180&&path.split('/').length<=10&&path.split('/').every(s=>/^[\w-][\w.-]*$/.test(s)&&!/^node_modules$/i.test(s))&&
    /\.(html|css|js|mjs|json|png|jpe?g|webp|gif|avif|ico|svg|woff2?|mp3|mp4)$/i.test(path)&&!/(^|\/)(package(-lock)?|tsconfig|credentials|secrets)\.json$/i.test(path)&&!names.has(path.toLowerCase()),'非法或重复的静态文件名');
  requireValid(!/^_(?:sdk\.js|data\/|open$)/i.test(path),'文件名与平台接口冲突');
  names.add(path.toLowerCase());
  if(verified){
   requireValid(Number.isSafeInteger(file.size)&&file.size>0&&(bytes+=file.size)<=134217728&&/^[a-f0-9]{64}$/.test(file.sha256),'单件与总量最多 128 MiB');
   hash.update(JSON.stringify([path,file.sha256]));
   contents.set(path,file.text??Buffer.alloc(0));
   continue;
  }
  requireValid(typeof data==='string'&&data.length<=12*1024*1024,'文件编码或大小错误');
  const value=Buffer.from(data,'base64');
  bytes+=value.length;
  requireValid(value.length>0&&value.length<=8388608&&bytes<=16777216&&value.toString('base64')===data,'文件须非空，单件最多 8 MiB，总计最多 16 MiB');
  hash.update(JSON.stringify([path,createHash('sha256').update(value).digest('hex')]));
  contents.set(path,value);
 }
 for(const name of names){
  const parts=name.split('/');
  while(parts.length>1){parts.pop();requireValid(!names.has(parts.join('/')),'文件与目录重名');}
 }
 requireValid(contents.has('index.html'),'缺少 index.html');
 const decode=value=>new TextDecoder('utf-8',{fatal:true}).decode(value);
 for(const [path,value] of contents){
  if(!/\.(html|css|js|mjs|json|svg)$/i.test(path))continue;
  const source=decode(value);
  requireValid(!source.includes('\0'),'文本含 NUL');
  requireValid(!/(?:-----BEGIN [A-Z ]*PRIVATE KEY-----|\bads_[a-fA-F0-9]{64}|\b(?:gh[pousr]_|github_pat_|sk-[A-Za-z0-9]{8})[A-Za-z0-9_-]{16,}|\bAKIA[A-Z0-9]{16}\b)/.test(source),'疑似凭证，请检查静态产物');
  if(path==='index.html')requireValid(/<(?:html|body|main|div|script|head|p|h1)\b/i.test(source),'入口不是可识别的 HTML');
  if(/\.json$/i.test(path)){JSON.parse(source);continue;}
  const patterns=/\.html$/i.test(path)?[/(?:\s(?:src|poster)|<link\b[^>]*?\bhref)\s*=\s*["']([^"']+)["']/gi]:[];
  if(/\.(html|css|svg)$/i.test(path))patterns.push(/url\(\s*['"]?([^'")\s]+)|@import\s+['"]([^'"]+)/gi);
  if(/\.(html|m?js)$/i.test(path))patterns.push(/\b(?:import\s*(?:\(\s*)?|from\s*)["']([^"']+)["']/g);
  for(const pattern of patterns)for(const match of source.matchAll(pattern)){
   const ref=(match[1]||match[2]).split(/[?#]/)[0];
   if(!ref||/^data:image\//i.test(ref)||ref==='/_sdk.js')continue;
   if(/^(import|from)/.test(match[0]))requireValid(/^\.{1,2}\//.test(ref),'模块须用相对路径');
   const target=posix.normalize(posix.join(posix.dirname(path),ref));
   requireValid(!/^(?:\/|[a-z]+:)/i.test(ref)&&contents.has(target),'依赖缺失或不在包内，检查 '+path);
  }
 }
 const schema=contents.has('schema.json')?JSON.parse(decode(contents.get('schema.json'))):null;
 if(contents.has('schema.json')){
  const validObject=v=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length>0&&Object.keys(v).length<=32;
  const field=k=>/^[a-z][a-z0-9_]{0,39}$/.test(k)&&!['constructor','prototype'].includes(k);
  requireValid(validObject(schema)&&Object.keys(schema).length===1&&validObject(schema.collections)&&
    Object.entries(schema.collections).every(([k,fields])=>field(k)&&validObject(fields)&&
      Object.entries(fields).every(([f,t])=>field(f)&&['string','number','boolean'].includes(t))),'schema.json 仅支持 collections 和声明式字段类型');
 }
 return {contents,bytes,sha256:hash.digest('hex'),schema};
}

// Advisory only. A clean scan cannot establish confinement of arbitrary code.
export function sandboxReport(contents){
 const blockers=[],scripts=[],warnings=[];
 const rules=[
  ['active_markup',/<(?:iframe|frame|object|embed|base|form|svg|math|portal|meta\s+http-equiv)\b|\s(?:on\w+|srcdoc|srcset|action|ping)\s*=/i,'移除嵌套文档、活动标记、事件属性和多源引用'],
  ['navigation',/<a\b|\b(?:location|open|history|navigate)\s*[.(=]/i,'移除导航，改用应用内状态'],
  ['network',/\b(?:fetch|XMLHttpRequest|WebSocket|EventSource|sendBeacon|RTCPeerConnection|Worker|serviceWorker)\b/,'移除网络、跨窗和后台请求，数据仅用声明式 SDK'],
  ['messaging',/\bpostMessage\b/,'核实仅使用应用内部 MessageChannel，不向其他窗口发送数据'],
  ['dynamic',/\b(?:eval|Function|import)\s*\(|\bimport\.meta\b/,'构建单一离线 JS 入口，关闭动态导入和运行时编译'],
  ['legacy_sdk',/\/_sdk\.js\b|\/_data\//,'改用专属端口 SDK，禁止直接访问站点路径'],
  ['external',/(?:https?:|javascript:|data:|blob:|\/\/[a-z0-9-]+\.)/i,'移除外链与内嵌 URL，资源随包提供'],
 ];
 for(const [path,value] of contents){
  if(path==='schema.json')continue;
  if(path!=='index.html'&&!/\.(?:m?js|css|json|png|jpe?g|webp|gif|mp3|mp4)$/i.test(path)){
   blockers.push({path,id:'format',action:'仅保留 index.html、本地 JS/CSS/JSON 和 PNG/JPEG/WebP/GIF/MP3/MP4'});continue;
  }
  if(!/\.(?:html|m?js|css)$/i.test(path))continue;
  const source=value.toString();
  if(/\.m?js$/i.test(path))scripts.push(path);
  for(const [id,pattern,action] of rules)if(pattern.test(source)){
   // Framework bundles contain inert namespace URLs and internal symbol names.
   const advisory=/\.m?js$/i.test(path)&&['external','active_markup','navigation','messaging'].includes(id);
   (advisory?warnings:blockers).push({path,id,action});
  }
  if(/\.m?js$/i.test(path)&&/\b(?:import\s*['"]|from\s*['"])/.test(source))
   blockers.push({path,id:'module_graph',action:'将依赖与入口构建为单文件 IIFE'});
  if(path==='index.html'&&value.length>2097152)
   warnings.push({path,id:'entry_size',action:'将内联资源拆为本地独立资源，使入口 HTML 不超过 2 MiB'});
 }
 return {runtime:'requires_server_check',scripts,blockers,warnings,summary:'仅静态扫描，未运行应用，未实测耗时。运行权限由服务端复核。'+
   (blockers.length?'需适配 '+blockers.length+' 项。':'仍须隔离验证。'+(warnings.length?'需人工核对 '+warnings.length+' 项。':''))};
}

async function packApp(directory,performance){
 const files=[];
 let total=0,entries=0;
 async function scan(dir,prefix=''){
  if((await lstat(dir)).isSymbolicLink()||prefix.split('/').length>10)fail(2,'不接受符号链接或过深目录。');
  for(const entry of await readdir(dir,{withFileTypes:true})){
   if(++entries>1024)fail(2,'目录条目过多。');
   const path=prefix+entry.name,full=join(dir,entry.name);
   if(entry.isDirectory())await scan(full,path+'/');
   else{
    if(!entry.isFile()||(await lstat(full)).nlink!==1||files.length>=512)fail(2,'仅接受最多 512 个普通文件。');
    const size=(await lstat(full)).size;
    if(!size||total+size>134217728)fail(2,'单件及总量最多 128 MiB。');
    const sha=createHash('sha256');
    for await(const b of createReadStream(full,{flags:constants.O_RDONLY|constants.O_NOFOLLOW}))sha.update(b);
    const text=/\.(html|css|m?js|json|svg)$/i.test(path)?await localText(full,134217728,true):undefined;
    files.push({path,size,sha256:sha.digest('hex'),text,full});
    total+=size;

   }
  }
 }
 try{
  await scan(resolve(directory));
  files.sort((a,b)=>a.path<b.path?-1:a.path>b.path?1:0);
  const {sha256,bytes,contents,schema}=inspectBundle(files,true);
  if(!performance){
   if(total>4*1024*1024)return {staged:files,sha256,bytes,declaration:schema?.collections};
   const inline=[];
   for(const {path,full} of files)inline.push({path,data:(await localText(full,4194304,true)).toString('base64')});
   return {files:inline,sha256};
  }
  const targets_ms={shell:500,main_or_cover:1000,ordinary_images:2000,api_p95:300,back:200};
  const large=files.filter(f=>f.size>256*1024).map(({path,size})=>({path,bytes:size}));
  const html=contents.get('index.html').toString();
  const findings=[];
  if(large.length)findings.push({id:'weight',files:large.map(f=>f.path)});
  if(/<script\b(?![^>]*\b(?:async|defer|module)\b)[^>]*\bsrc=/i.test(html))findings.push({id:'blocking_script'});
  if((html.match(/<img\b/gi)||[]).length>6&&!/loading=["']lazy/i.test(html))findings.push({id:'eager_images'});
  if(/<img[^>]*\.gif/i.test(html))findings.push({id:'animated_original'});
  return {...(schema?{declaration:schema.collections}:{}),kind:'static',data:schema?'postgres':'static',requires_approval:!!schema,sandbox:sandboxReport(contents),findings,sha256,bytes,files:files.length,large,initial_image_tags:(html.match(/<img\b/gi)||[]).length,
   measured:[],unmeasured:Object.keys(targets_ms),targets_ms,exceptions:files.filter(f=>/\.(gif|mp4|mp3)$/i.test(f.path)).map(f=>f.path),
   suggestions:[
    ['batch','首屏小批分页，详情按需获取，大模块延迟导入'],['thumbnail','仅加载可视缩略图，GIF 展示首帧，按需打开原件'],
    ['delivery','核对压缩、缓存及撤回时的重新授权'],['requests','限制并发、去重、隔离单项失败'],
    ['back','记录滚动位置和列表状态，返回时恢复'],...(schema?[['index','按用户和集合检查分页索引与慢查询']]:[])
   ].map(([id,action])=>({id,action})),
   safe_optimizations:['只在副本压缩静态资源并验证哈希','保留原件并生成缩略图'],modified:false,
   retest:'在获授权的隔离环境用同一合成数据、设备、网络分别冷启和热返，记录各目标、样本数和接口 p95，特殊媒体单列，再对比两次静态报告。'};
 }catch(e){if(e instanceof Failure)throw e;fail(2,e.code||e instanceof SyntaxError?'无法读取体验目录或 JSON。':e.message);}
}

async function uploadBundle(bundle,request,asset_id){
 const send=body=>request('/app-upload',{},false,body);
 const {upload,legacy}=await send({op:'begin',size:bundle.bytes,...(bundle.declaration?{review:{asset_id,sha256:bundle.sha256,declaration:bundle.declaration}}:{})});
 if(legacy){
  if(bundle.bytes>16777216||bundle.staged.some(f=>f.size>8388608))fail(2,'旧托管仅支持单件 8 MiB、总量 16 MiB。');
  const files=[];
  for(const {path,full} of bundle.staged)files.push({path,data:(await localText(full,8388608,true)).toString('base64')});
  return {files,sha256:bundle.sha256};
 }
 const buffer=Buffer.alloc(3*1024*1024);
 let used=0,offset=0;
 async function flush(){
  const part=buffer.subarray(0,used);
  const body={op:'part',upload,offset,sha256:createHash('sha256').update(part).digest('hex'),data:part.toString('base64')};
  const result=await send(body).catch(e=>{if(e.code!==5)throw e;return send(body);});
  if(result.offset!==offset+used)fail(5,'上传偏移不一致。');
  offset+=used;used=0;
 }
 try{
  for(const {full,size} of bundle.staged){
   const f=await open(full,constants.O_RDONLY|constants.O_NOFOLLOW);
   try{
    const stat=await f.stat();
    if(!stat.isFile()||stat.size!==size||stat.nlink!==1)fail(2,'上传文件已变化。');
    let left=size;
    while(left){
     const {bytesRead}=await f.read(buffer,used,Math.min(buffer.length-used,left));
     if(!bytesRead)fail(2,'文件读取失败。');
     left-=bytesRead;used+=bytesRead;
     if(used===buffer.length)await flush();
    }
   }finally{await f.close();}
  }
  if(used)await flush();
  return {upload,sha256:bundle.sha256,files:bundle.staged.map(({path,size,sha256})=>({path,size,sha256}))};
 }catch(e){await send({op:'cancel',upload}).catch(()=>{});throw e;}
}

async function main(){
 let args;
 const options=Object.fromEntries([...sourceOptions,'app','scope','backup','owner','digest','review','pages','start-page','url','mode','type','subtype','topic','tag','days','sort','limit','cursor','revision','against','out','query','status','version','confirm-duplicate'].map(k=>[k,{type:'string'}]));
 for(const k of ['performance','remove-app','mine','json','help','confirm','relations','online'])options[k]={type:'boolean'};
 try{args=parseArgs({allowPositionals:true,options,tokens:true});}catch{fail(2,commands);}
 const v=args.values;
 const names=args.tokens.filter(t=>t.kind==='option').map(t=>t.name);
 if(names.length!==new Set(names).size)fail(2,'请勿重复传入参数。');
 if(v.help){console.log(v.json?JSON.stringify({usage:commands}):commands);return;}
 const [first,...parts]=args.positionals;
 const group=['asset','topic','tag','source','material','sociosync'].includes(first);
 const command=group?first+' '+parts.shift():first;
 const arg=parts[0];
 if(!Object.hasOwn(usage,command)||parts.length>1||Object.keys(v).some(k=>!['url','json',...usage[command]].includes(k)))fail(2,commands);
 if(command!=='sociosync migrate'&&v.mode!==undefined&&!['fulltext','semantic'].includes(v.mode))fail(2,'检索模式须为 fulltext 或 semantic。');
 if(command==='show'&&((v.cursor!==undefined||v.limit!==undefined)&&!v.relations||
   v.limit!==undefined&&!/^(?:[1-9]|[1-4]\d|50)$/.test(v.limit)||v.cursor!==undefined&&!/^[\w-]{1,1200}$/.test(v.cursor)))
   fail(2,'关系分页需要 --relations，有效游标及 1–50 的条数。');
 const preview=command==='asset check';
 if(v.app!==undefined&&!v.app.trim()||v.app&&v['remove-app'])fail(2,'请选择应用目录或显式移除。');
 if(preview&&v.against!==undefined&&(!v.performance||!arg||!v.against.trim()))fail(2,'对照包需要资产 UUID 和 --performance。');
 if(v.performance&&(!v.app||arg!==undefined&&!uuid.test(arg)||v.file!==undefined||v.version!==undefined))fail(2,'请单独使用 asset check --app ./dist --performance。');
 const bundle=v.app?await packApp(v.app,v.performance):undefined;
 if(v.performance){
  if(arg){
   const previous=v.against?await packApp(v.against,true):undefined;
   const before=previous?.declaration??{},after=bundle.declaration??{},changes=[];
   for(const collection of new Set([...Object.keys(before),...Object.keys(after)])){
    const a=before[collection]??{},b=after[collection]??{};
    for(const field of new Set([...Object.keys(a),...Object.keys(b)])){
     if(a[field]!==b[field])changes.push({collection,field,from:a[field]??null,to:b[field]??null,
      action:!a[field]?'add':!b[field]?'retain':'incompatible'});
    }
   }
   bundle.review={asset_id:arg,sha256:bundle.sha256,baseline_sha256:previous?.sha256??null,changes};
  }
  console.log(JSON.stringify(bundle,null,v.json?0:2));return;
 }
 const duplicate=v['confirm-duplicate'];
 if(duplicate!==undefined&&!duplicate.trim())fail(2,'请提供有效的重复确认值。');
 if(preview&&arg===undefined&&v.version!==undefined)fail(2,'编辑预检需要同时传入资产 ID 和 --version。');
 const needsId=(preview&&arg!==undefined)||['show','pull','export','asset relations','asset history','asset revision','asset compare','asset restore','asset get','asset update','asset publish','asset withdraw','asset delete'].includes(command);
 if(['asset revision','asset compare','asset restore'].includes(command)||command==='asset get'&&v.revision!==undefined){
  if(!uuid.test(v.revision??'')||v.against!==undefined&&!uuid.test(v.against))fail(2,'需要有效的修订 UUID。');
 }
 if(command==='asset history'&&(v.cursor!==undefined&&!uuid.test(v.cursor)||v.limit!==undefined&&!/^(?:[1-9]|[1-4]\d|50)$/.test(v.limit)))fail(2,'请检查历史游标及每页条数（1–50）。');
 if(needsId&&!uuid.test(arg??''))fail(2,'资产 ID 格式错误。');
 if(!needsId&&command!=='search'&&parts.length)fail(2,'不接受额外参数或命令行凭证。');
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
 const manage=group||command==='whoami'||command==='login';
 let base;try{base=new URL(v.url??process.env.AIDATASTORY_URL??'http://127.0.0.1:60937');}catch{fail(2,'服务地址无效。');}
 if(base.username||base.password||base.pathname!=='/'||base.hash||base.search||!(base.protocol==='https:'||base.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(base.hostname)))fail(2,'非本地服务必须使用 HTTPS 地址。');
 if(v.url&&process.env.AIDATASTORY_TOKEN){
  const pinned=process.env.AIDATASTORY_URL;
  let endpoint;try{endpoint=new URL(pinned??'https://iceblueai.com').origin;}catch{fail(2,'环境变量中的服务地址无效。');}
  if(base.origin!==endpoint&&(pinned||!['localhost','127.0.0.1','[::1]'].includes(base.hostname)))
   fail(2,'不能将环境凭证发送到另一个站点，请在可信环境设置 AIDATASTORY_URL。');
 }
 if(command==='logout'){const cleared=Boolean(credential('delete',base.origin));print({local_credential_removed:cleared,environment_token:process.env.AIDATASTORY_TOKEN!==undefined});return;}
 const dir=process.env.ADS_SOCIOSYNC_PROFILE;
 if(command==='sociosync prepare'){print(await socialProfile(dir,base.origin,true,v));return;}
 const profile=dir!==undefined&&(first==='sociosync'||command==='whoami')?await socialProfile(dir,base.origin,false,v):null;
 const token=profile?.token??(command==='login'?(process.env.AIDATASTORY_TOKEN??await fromStdin()):(process.env.AIDATASTORY_TOKEN??(credential('read',base.origin)||undefined)));
 if(token!==undefined&&!key.test(token))fail(3,'凭证格式错误。');
 if(!token&&(command==='login'||manage||v.mine))fail(3,'缺少凭证，请先登录或设置 AIDATASTORY_TOKEN。');
 const opts={redirect:'error',headers:{'x-ads-files':'all',...(token?{authorization:'Bearer '+token}:{})}};
 const request=async(path,params={},binary=false,body)=>{
  const social=first==='sociosync'&&path!=='/whoami';
  const url=new URL((social?'/APP/RexHua/SocioSync/api':'/api/v1/'+(manage?'manage':'assets'))+path,base);
  for(const [k,val] of Object.entries(params))if(val!==undefined)url.searchParams.set(k,val);
  if(v.mine)url.searchParams.set('scope','mine');
  const init=body?{...opts,method:'POST',headers:{...opts.headers,...(v.owner?{'x-sociosync-owner':v.owner}:{}),...(v.digest?{'x-sociosync-digest':v.digest}:{}),'content-type':Buffer.isBuffer(body)?'application/octet-stream':'application/json'},body:Buffer.isBuffer(body)?body:JSON.stringify(body)}:opts;
  const writing=body&&(!social||['/command','/upload','/import/apply'].includes(path))&&!preview&&command!=='source preview';
  const idle=Number(process.env.AIDATASTORY_DOWNLOAD_IDLE_MS??60000);
  if(binary&&(!Number.isInteger(idle)||idle<1000||idle>600000))fail(2,'附件空闲超时须为 1000 至 600000 毫秒。');
  const controller=new AbortController();
  let timer;
  const reset=()=>{
   clearTimeout(timer);
   timer=setTimeout(()=>controller.abort(),binary?idle:command==='sociosync migrate'?300000:15000);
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
   const err=new Failure(code,(social?'作品库':'资产')+'请求失败（HTTP '+r.status+'）。');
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
 if(profile){
  const identity=await request('/whoami');
  if(identity?.user_id!==profile.owner||identity.scopes?.length!==1||identity.scopes[0]!=='sociosync:'+profile.scope)
   fail(3,'本机授权与当前账号或权限不符。');
  if(command==='whoami'){print(identity);return;}
 }
 if(command==='login'){
  const identity=await request('/whoami');
  if(!identity?.user_id||!Array.isArray(identity.scopes))fail(5,'服务返回了无效身份。');
  const stored=Boolean(credential('write',base.origin,token));
  print({authorized:true,stored,scopes:identity.scopes,expires_at:identity.expires_at,
   ...(!stored?{hint:'凭证库不可用；后续调用请注入 AIDATASTORY_TOKEN。'}:{})});
  return;
 }
 if(command==='sociosync migrate'){print(await migrateSocioSync(v,request));return;}
 if(first==='sociosync'){
  let op=command.split(' ')[1];
  if(op==='upload'){
   if(!v.file)fail(2,'请用 --file 指定图片文件。');
   print(await request('/upload',{},false,await localText(v.file,16*1024*1024,true)));return;
  }
  const body=!v.file&&['list','report','weekly'].includes(op)?{}:await inputObject(v.file,4*1024*1024);
  if(op==='create'||op==='update'){
   if(body.op!==undefined||!body.draft||!uuid.test(body.id)||!uuid.test(body.key)||!Number.isSafeInteger(body.base)||(op==='create'?body.base!==0:body.base<1))
    fail(2,'需要 id、key、base 和 draft。新建 base=0，更新使用当前 seq。');
   body.op='save';op='command';
  }
  const result=await request('/'+op,{},false,body);
  if(result?.id&&uuid.test(result.id))result.current_url=new URL('/APP/RexHua/SocioSync/?work='+result.id,base).href;
  print(result);return;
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
   if(preview||command==='asset update')payload={version,changes:!v.file&&(bundle||v['remove-app'])?{}:await inputObject(v.file)};
   else{
    if(!v.confirm)fail(2,'操作需要显式确认，请核实当前资产后加 --confirm。');
    payload={version,confirm:true};
   }
  }
  const fields=arg?payload.changes:payload;
  if(fields){
   if(['app','remove_app'].some(k=>Object.hasOwn(fields,k)))fail(2,'请使用 --app 或 --remove-app。');
   if(bundle)fields.app=bundle.staged?await uploadBundle(bundle,request,arg):bundle;
   if(v['remove-app'])fields.remove_app=true;
  }
  let upload=fields?.app?.upload;
  try{
  if(preview){
   if(arg)payload.asset_id=arg;
   print(await request('/assets/check',{},false,payload));return;
  }
  if(duplicate)payload.confirm_duplicate=duplicate;
  if(command==='asset restore'){print(await request(revision+'/restore',{},false,payload));return;}
  const suffix=arg?'/'+command.slice('asset '.length):'';
  const result=await request(path+suffix,{},false,payload);upload=undefined;print(result);return;
  }finally{if(upload)await request('/app-upload',{},false,{op:'cancel',upload}).catch(()=>{});}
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
