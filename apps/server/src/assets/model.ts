import { topics } from '../identity/store.js';
import {cleanRich,richText} from './rich-content.js';

export const types={prompt:'Prompt',skill:'Skill',tool:'Tool',agent:'Agent',ai_app:'AI App'} as const;
export type AssetType=keyof typeof types;
export const subtypes={mcp_server:'MCP Server',api:'API',cli:'CLI',plugin:'插件',other:'其他'};
export const isType=(v:string):v is AssetType=>Object.hasOwn(types,v);
export const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export type Attachment={id:string;name:string;size:number;objectKey?:string;sha256?:string;access?:'private'};
export const fields={title:120,summary:800,topic:50,tags:240,source:240,license:120,body:40000,subtype:30,url:1024,permissions:300,dependencies:300,risks:300,goal:500,bounds:600,audience:300,releaseNote:500,workflow:3000};
export type Material={kind:'asset';id:string;access:'private'|'follow'}|{kind:'url';name:string;url:string;access:'private'|'follow'};
export type MaterialView=Material&{title:string;href:string;type:string};
export type Content=Record<keyof typeof fields,string>&{experience?:import('./experience-package.js').Experience|null;attachment?:Attachment;attachments?:Attachment[];bodyHtml?:string;refs?:string[];materials?:Material[];materialViews?:MaterialView[]};
export function fileList(c:Content):Attachment[]{return c.attachments??(c.attachment?[c.attachment]:[]);}
export function withFiles(c:Content,list:Attachment[]):Content {
  return {...c,attachment:list[0],attachments:list.length>1?list:undefined};
}
export type Form=Record<string,unknown>;
export const field=(form:Form,key:string)=>typeof form[key]==='string'?form[key].trim():'';
export function contentKeys(type:AssetType){
  const common=['title','summary','topic','tags','source','license','releaseNote'];
  const specific={prompt:['body'],skill:['body'],tool:['subtype','url','permissions','dependencies','risks','body'],agent:['goal','bounds','url','body','audience','dependencies','workflow'],ai_app:['audience','url','body']}[type];
  return [...common,...specific] as (keyof typeof fields)[];
}
export function contentFrom(type:AssetType,form:Form,attachment?:Attachment,preserveEditorText=false):Content {
  const allowed=new Set<string>(contentKeys(type));
  const values=Object.fromEntries(Object.keys(fields).map(k=>[k,allowed.has(k)?(preserveEditorText&&typeof form[k]==='string'?form[k]:field(form,k)):''])) as unknown as Content;
  if(!preserveEditorText)values.title=bilingualTitle(values.title)||values.title;
  const html=typeof form.bodyHtml==='string'?cleanRich(form.bodyHtml):'';
  if(html){values.body=richText(html);values.bodyHtml=html;}
  return {...values,attachment};
}
// Keep incomplete names intact in drafts. Never discard a segment.
export function bilingualTitle(value:string){
  const parts=value.split(/[|｜]/).map(part=>part.trim());
  if(parts.length!==2)return '';
  const chinese=(part:string)=>/\p{Script=Han}/u.test(part);
  if(chinese(parts[1]))parts.reverse();
  const [zh,en]=parts;
  if(!chinese(zh)||chinese(en)||!/[a-z]/i.test(en)||/[\r\n]/.test(value))return '';
  return zh+' | '+en;
}
export const titleError='名称请按「中文名 | 英文名」填写，例如：会议提纲 | Meeting Outline。';
export function validate(type:AssetType,c:Content,complete:boolean,available:readonly (readonly [string,string])[]=topics,requireName=complete){
  if(Object.entries(fields).some(([k,max])=>(c[k as keyof typeof fields]??'').length>max)) return '字段超过长度上限。';
  if(c.url && (!/^https?:\/\//i.test(c.url)||!URL.canParse(c.url)||new URL(c.url).username||new URL(c.url).password)) return '外部入口必须为有效的 HTTP 或 HTTPS 地址。';
  if(c.topic && !available.some(([id])=>id===c.topic)) return '请选择有效主题。';
  if(requireName&&!bilingualTitle(c.title))return titleError;
  if(!complete) return '';
  if(!c.title||!c.summary||!c.topic) return '请填写名称、用途和主题。';
  if((type==='prompt'&&!c.body)||(type==='skill'&&!c.body&&!c.attachment)) return '请填写正文，或为 Skill 上传小附件。';
  if(type==='tool'&&(!Object.hasOwn(subtypes,c.subtype)||!c.url||!c.permissions||!c.dependencies||!c.risks)) return '请补齐工具类型、入口、权限、依赖和风险。';
  if(type==='agent'&&(!c.goal||!c.bounds)) return '请填写目标和能力边界。';
  if(type==='ai_app'&&(!c.audience||(!c.experience&&!c.url&&!c.attachment&&!c.body))) return '请填写适用人群，并提供展示材料或外部入口。';
  return '';
}
