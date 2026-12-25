export const idPattern=/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i;
export function referencePath(href){
 if(!href)return;
 let path=href;
 if(/^https?:\/\//i.test(href)){
  if(!URL.canParse(href))return;
  const url=new URL(href);
  if(url.origin!==globalThis.location?.origin)return;
  path=url.pathname;
 }
 const [base,scope,id,docs,doc,...rest]=path.split(/[?#]/,1)[0].replace(/\/$/,'').split('/');
 if(base!==''||!['assets','workspace'].includes(scope)||!idPattern.test(id)||rest.length)return;
 if(docs!==undefined&&(docs!=='docs'||!idPattern.test(doc)))return;
 return ('/assets/'+id+(doc?'/docs/'+doc:'')).toLowerCase();
}
