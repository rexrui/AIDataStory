export const defaultProfile={name:'演示创作者',bio:''};
export const sections={profile:'个人资料',interests:'兴趣设置',privacy:'隐私与可见性',cli:'CLI 授权',security:'账号安全'};
const interestsKey='aidatastory-workbench-v1-interests';
export function normalizeInterests(ids,themes){
 const configured=new Set(themes.map(t=>t.id));
 return [...new Set(Array.isArray(ids)?ids:[])].filter(id=>configured.has(id));
}
export function readInterests(storage,themes){
 try{return normalizeInterests(JSON.parse(storage.getItem(interestsKey)||'[]'),themes);}catch{return [];}
}
export function writeInterests(storage,ids,themes){
 storage.setItem(interestsKey,JSON.stringify(normalizeInterests(ids,themes)));
}
export function accountRoute(hash){
 if(hash==='#/register')return {page:'register'};
 const author=hash.match(/^#\/author\/(me|sample-[0-9]+)(\?visitor=1)?$/);
 if(author)return {page:'author',id:author[1],...(author[2]?{visitor:true}:{})};
 const settings=hash.match(/^#\/settings(?:\/(profile|interests|privacy|cli|security))?$/);
 return settings?{page:'settings',section:settings[1]||'profile'}:null;
}
export function authorAssets(records,id){
 return records.filter(a=>a.authorId===id&&a.visibility==='public').sort((a,b)=>b.updated.localeCompare(a.updated));
}
export function validateProfile(fields){
 const name=String(fields.name??'').trim(),bio=String(fields.bio??'').trim();
 if(!name||name.length>32)throw new Error('昵称须为 1–32 个字符。');
 if(bio.length>180)throw new Error('简介最多 180 个字符。');
 return {name,bio};
}
export function createGrant(fields,id,created){
 const name=String(fields.name??'').trim();
 if(!name||name.length>40)throw new Error('授权名称须为 1–40 个字符。');
 return {id,name,scope:fields.privateRead===true?'public-and-own-private':'public',created,revoked:null,lastUsed:null};
}
export function revokeGrant(grants,id,at){
 return grants.map(g=>g.id===id&&!g.revoked?{...g,revoked:at}:g);
}
