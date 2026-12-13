export const TYPES=['Prompt','Skill','Tool','Agent','AI App'];
export const SUBTYPES=['MCP Server','API','CLI','插件','其他'];
export function normalizeQuery(q={}) {
 const type=TYPES.includes(q.type)?q.type:'';
 return {text:String(q.text||'').trim().slice(0,200),type,subtype:type==='Tool'&&SUBTYPES.includes(q.subtype)?q.subtype:'',topic:String(q.topic||'').slice(0,60)};
}
export function searchAssets(assets,query={}) {
 const q=normalizeQuery(query), words=q.text.toLocaleLowerCase().split(/\s+/).filter(Boolean);
 return assets.filter(a=>a.visibility==='public'&&(!q.type||a.type===q.type)&&(!q.subtype||a.subtype===q.subtype)&&(!q.topic||a.tags.includes(q.topic))&&words.every(w=>[a.title,a.description,...a.tags].join(' ').toLocaleLowerCase().includes(w)));
}
