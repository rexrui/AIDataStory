const library=document.querySelector('.tag-library');
const search=library.querySelector('input[type="search"]');
const empty=library.querySelector('[role="status"]');
const tags=Array.from(library.querySelectorAll('details'),row=>({
 row,name:row.querySelector('input[name="old"]').value.toLowerCase()
}));
if(tags.length){
 search.hidden=false;
 search.oninput=()=>{
  const query=search.value.trim().toLowerCase();
  for(const {row,name} of tags)row.hidden=!name.includes(query);
  empty.hidden=tags.some(({row})=>!row.hidden);
 };
}
