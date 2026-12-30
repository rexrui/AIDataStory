import {createHash} from 'node:crypto';
import {posix} from 'node:path';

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
