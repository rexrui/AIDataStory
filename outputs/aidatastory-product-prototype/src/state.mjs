import {normalizeQuery} from './search.mjs';
export function initialState(view='graph') {return {view,query:normalizeQuery(),draftText:'',selectedId:null,camera:{x:0,y:0,scale:1},list:{sort:'relevance',scrollTop:0}};}
export function transition(s,a) {
 switch(a.type) {
 case 'SET_VIEW':return {...s,view:['graph','list'].includes(a.view)?a.view:s.view};
 case 'SUBMIT_QUERY':return {...s,query:normalizeQuery(a.query),draftText:a.keepDraft?s.draftText:normalizeQuery(a.query).text};
 case 'SET_DRAFT':return {...s,draftText:String(a.text||'').slice(0,200)};
 case 'SET_TOPIC':return {...s,query:normalizeQuery({...s.query,topic:a.topic})};
 case 'RESET_QUERY':return {...s,query:normalizeQuery(),draftText:'',selectedId:null};
 case 'SELECT_ASSET':return {...s,selectedId:a.id||null};
 case 'SET_CAMERA':return {...s,camera:{...a.camera}};
 case 'SET_LIST_POSITION':return {...s,list:{...s.list,...a.list}};
 default:return s;
 }
}
export function reconcile(s,assets) {return s.selectedId&&!assets.some(a=>a.id===s.selectedId)?{...s,selectedId:null}:s;}
