const library=document.querySelector('.tag-library');
if(library){
 const search=library.querySelector('input[type="search"]');
 const empty=library.querySelector('[role="status"]');
 const rows=Array.from(library.querySelectorAll('details[data-search]'),row=>({
  row,haystack:row.dataset.search||''
 }));
 if(search&&rows.length){
  search.hidden=false;
  search.oninput=()=>{
   const query=search.value.trim().toLowerCase();
   for(const {row,haystack} of rows)row.hidden=!haystack.includes(query);
   if(empty)empty.hidden=rows.some(({row})=>!row.hidden);
  };
 }
}
