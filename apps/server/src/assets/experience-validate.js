import {createHash} from 'node:crypto';
import {posix} from 'node:path';

// Shared verbatim with the standalone CLI. Never import or evaluate bundle code.
export function inspectBundle(files){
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
