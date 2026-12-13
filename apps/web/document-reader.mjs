for(const reader of document.querySelectorAll('[data-document-reader]')){
 const body=reader.querySelector('[data-document-body]'),nav=reader.querySelector('.document-outline nav');
 body?.querySelectorAll('h1,h2,h3').forEach((h,i)=>{h.id='document-heading-'+i;const a=document.createElement('a');a.href='#'+h.id;a.textContent=h.textContent;a.className='document-outline-child';nav?.insertBefore(a,nav.children[i+1]||null);});
 const links=[...reader.querySelectorAll('.document-outline a')];
 const observer=new IntersectionObserver(entries=>{for(const entry of entries)if(entry.isIntersecting){links.forEach(a=>{if(a.hash==='#'+entry.target.id)a.setAttribute('aria-current','location');else a.removeAttribute('aria-current');});}},{rootMargin:'-15% 0px -65% 0px'});
 for(const link of links){const target=reader.querySelector(link.hash);if(target)observer.observe(target);}
 const copy=reader.querySelector('[data-document-copy]'),status=reader.querySelector('[data-document-copy-status]');
 copy?.addEventListener('click',async()=>{try{await navigator.clipboard.writeText(body?.innerText||'');status.textContent='正文已复制';}catch{status.textContent='浏览器未授权复制，可以选中文字后复制。';}});
}
