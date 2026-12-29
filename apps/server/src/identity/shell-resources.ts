import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import type {FastifyInstance} from 'fastify';

// Fixed public files only. Snapshot and fingerprint the exact bytes served by this process.
const read=(name:string)=>readFileSync(new URL('../../../web/'+name,import.meta.url),'utf8');
const bundles=new Map<string,{url:string;plain:Buffer;gzip:Buffer}>();
function bundle(path:string,source:string){
 const plain=Buffer.from(source);
 const url=path+'?v='+createHash('sha256').update(plain).digest('hex').slice(0,20);
 bundles.set(path,{url,plain,gzip:gzipSync(plain)});
 return url;
}
const common=['product-app','product-workbench','product-account','product-controls','product-shell','duplicate-review','atlas'];
function styles(name:string,extra:string[]){
 return bundle('/shell-'+name+'.css',[...common,...extra,'assistant-entry'].map(file=>read(file+'.css')).join('\n'));
}
export const shellStyles={
 base:styles('base',['app-theme']),
 discovery:styles('discovery',['discovery-polish','app-theme','knowledge']),
 document:styles('document',['app-theme','document-workspace','knowledge'])
};
export const discoveryScript=bundle('/shell-product-discovery.mjs',
 readFileSync(new URL('../assets/discovery-client.mjs',import.meta.url),'utf8'));
const dialogCSS=bundle('/shell-chat.css',read('capture-chat.css'));
// The immutable dialog must also work after rollback removes the material route.
// Scope one shared intent parser above both inlined consumers.
const intents=read('studio-dialog.mjs').replace(/^export /gm,'');
const material=read('chat-material.mjs')
 .replace("import {summaryEdit as isSummaryEdit} from './studio-dialog.mjs';","const isSummaryEdit=summaryEdit;")
 .replace("import {refusesRemote} from './material-policy.mjs';",()=>read('material-policy.mjs'))
 .replace(/^export /gm,'');
const paper=read('studio-document.mjs').replace(/^export /gm,'');
const workspaceBridge=bundle('/shell-workspace-bridge.mjs',read('studio-editor.mjs'));
const studio=read('chat-studio.mjs').replace("'./studio-editor.mjs'",JSON.stringify(workspaceBridge)).replace(/^import .*$/gm,'').replace(/^export /gm,'');
const dialog=intents+'\n'+read('capture-chat.mjs')
 .replace("import {mountTimeline} from './chat-timeline.mjs';",()=>read('chat-timeline.mjs').replace(/^export /gm,''))
 .replace("import {materialChat} from './chat-material.mjs';",()=>"const {materialChat,materialIntent,refusesRemote}=(()=>{\n"+material+"\nreturn {materialChat,materialIntent,refusesRemote};})();")
 .replace("import {mountStudio} from './chat-studio.mjs';",()=>"const {documentCard,fieldLabel}=(()=>{\n"+paper+"\nreturn {documentCard,fieldLabel};})();\n"+
  "const mountStudio=(()=>{\n"+studio+"\nreturn mountStudio;})();");
const dialogJS=bundle('/shell-chat.mjs',dialog);
const launch=read('assistant.mjs').replace("'/capture-chat.mjs'",JSON.stringify(dialogJS)).replace("'/capture-chat.css'",JSON.stringify(dialogCSS));
export const shellScript=bundle('/shell-theme.js',read('app-theme.js')+
 "\ndocument.addEventListener('DOMContentLoaded',()=>{\n"+launch+"\n});");
export function registerShellResources(app:FastifyInstance){
 for(const [path,file] of bundles)app.get(path,async(req,reply)=>{
  if(req.url===file.url)reply.header('cache-control','public, max-age=31536000, immutable');
  const compressed=/\bgzip\b(?!\s*;)/i.test(req.headers['accept-encoding']??'');
  reply.header('vary','Accept-Encoding').type(path.endsWith('.css')?'text/css':'text/javascript');
  if(compressed)reply.header('content-encoding','gzip');
  return reply.send(compressed?file.gzip:file.plain);
 });
}
