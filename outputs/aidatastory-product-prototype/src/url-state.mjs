import {initialState} from './state.mjs';
import {normalizeQuery} from './search.mjs';
export function encodeState(s) {
 const q=normalizeQuery(s.query),p=new URLSearchParams();
 for(const [k,v] of Object.entries({q:q.text,type:q.type,subtype:q.subtype,topic:q.topic,view:s.view,id:s.selectedId||''})) if(v)p.set(k,v);
 return p.toString();
}
export function decodeState(search='') {
 const p=new URLSearchParams(search.replace(/^\?/,'')),s=initialState(p.get('view')==='list'?'list':'graph');
 const query=normalizeQuery({text:p.get('q'),type:p.get('type'),subtype:p.get('subtype'),topic:p.get('topic')});
 return {...s,query,draftText:query.text,selectedId:/^[a-zA-Z0-9_-]{1,64}$/.test(p.get('id')||'')?p.get('id'):null};
}
