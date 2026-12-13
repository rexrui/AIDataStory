import {TYPES,SUBTYPES} from './search.mjs';

const field=(key,label,kind='text',required=false)=>({key,label,kind,required});
const common=[field('title','资产名称','text',true),field('description','用途简介','short',true),field('topicId','主题','topic',true)];
const url=field('url','外部入口（HTTP / HTTPS）','url');
const extra=(...args)=>({...field(...args),extra:true});
export const DEFAULT_STATUS_FILTER='';
export const editorStatus=record=>['draft','private','public'].includes(record?.status)?record.status:'draft';
const specific={
 Prompt:[field('body','提示词正文','long',true),extra('variables','变量'),extra('example','使用示例','short')],
 Skill:[field('body','技能正文','long',true),extra('steps','执行步骤','short'),extra('dependencies','依赖'),extra('environment','适用环境')],
 Tool:[field('subtype','Tool 子类型','subtype',true),url,extra('source','来源说明'),extra('permissions','所需权限','short'),extra('dependencies','依赖'),extra('risk','风险说明','short')],
 Agent:[field('boundary','能力与使用边界','short',true),url,extra('goal','目标','short')],
 'AI App':[url,extra('audience','适用人群'),extra('material','展示材料','long')],
};
export function assetFields(type){return [...common,...(TYPES.includes(type)?specific[type]:[])];}
export function safeURL(value){
 try{const u=new URL(value);return ['http:','https:'].includes(u.protocol)&&!u.username&&!u.password?u.href:'';}catch{return '';}
}
export function validateAsset(values){
 const errors={};
 if(!TYPES.includes(values.type))errors.type='请选择资产类型。';
 for(const f of assetFields(values.type))if(f.required&&!String(values[f.key]??'').trim())errors[f.key]='请填写'+f.label+'。';
 if(values.type==='Tool'){
  if(!SUBTYPES.includes(values.subtype))errors.subtype='请选择 Tool 子类型。';
 }
 if(assetFields(values.type).some(f=>f.key==='url')&&values.url?.trim()&&!safeURL(values.url.trim()))errors.url='请输入有效的 HTTP 或 HTTPS 地址，不要包含账号密码。';
 return errors;
}
function assertValid(values){
 const fields=validateAsset(values);
 if(Object.keys(fields).length)throw Object.assign(new Error(Object.values(fields)[0]),{fields});
}
export function saveAsset(previous,fields,status,id,now){
 if(status!=='draft'&&status!=='private')throw new Error('不支持的保存状态。');
 if(status==='private')assertValid(fields);
 return {id,status,fields:{...fields},published:previous?.published??null,updated:now};
}
export function saveEditorAsset(previous,fields,status,id,now,{confirmWithdrawal=false}={}){
 if(!['draft','private'].includes(status))throw new Error('不支持的保存状态。');
 if(previous?.published&&!confirmWithdrawal)throw new Error('请先确认撤回公开版本。');
 const record=saveAsset(previous,fields,status,id,now);
 return previous?.published?withdrawAsset(record,now):record;
}
export function publishAsset(record,fields,now){
 assertValid(fields);
 const clean=Object.fromEntries(assetFields(fields.type).map(f=>[f.key,String(fields[f.key]??'').trim()]));
 const updateNote=record.published?String(fields.updateNote??'').trim().slice(0,500):'';
 return {...record,status:'public',fields:{...fields,updateNote:''},updated:now,published:{fields:{type:fields.type,...clean},updated:now,updateNote}};
}
export function deleteAsset(records,id){
 if(!records.some(r=>r.id===id))throw new Error('这条资产已不存在。');
 return records.filter(r=>r.id!==id);
}
export function withdrawAsset(record,now){
 return {...record,published:null,status:record.status==='public'?'private':record.status,updated:now};
}
export function publicAsset(record,themes,author='演示创作者'){
 if(!record?.published)return null;
 const {fields:f,updated}=record.published;
 const topic=themes.find(t=>t.id===f.topicId),name=topic?.name||'未分类';
 const n=[...record.id].reduce((hash,ch)=>(Math.imul(hash,31)+ch.charCodeAt(0))>>>0,0),angle=n%360*Math.PI/180;
 const body=assetFields(f.type).filter(k=>!['title','description','topicId','url','subtype'].includes(k.key)&&f[k.key])
  .map(k=>k.key==='body'?f[k.key]:k.label+'\n'+f[k.key]).join('\n\n');
 return {id:record.id,title:f.title,description:f.description,type:f.type,subtype:f.type==='Tool'?f.subtype:'',topic:name,tags:[name],visibility:'public',demo:true,local:true,
  author,authorId:'me',updated:updated.slice(0,10),color:topic?.color||'#527998',x:(topic?.x??500)+Math.cos(angle)*95,y:(topic?.y??285)+Math.sin(angle)*48,
  body,copyText:f.body||'',url:safeURL(f.url),updateNote:record.published.updateNote??''};
}
export function workbenchRoute(hash){
 if(hash==='#/workspace')return {page:'list'};
 if(hash==='#/workspace/saved')return {page:'saved'};
 if(hash==='#/workspace/new')return {page:'edit'};
 const match=hash.match(/^#\/workspace\/(edit|preview)\/(local-[\w-]+)$/);
 if(match)return {page:match[1],id:match[2]};
 return null;
}
