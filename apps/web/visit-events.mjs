// A display is a top-level visible document, including each real return
// from the back/forward cache. Tab switches never create a second display.
const proof=document.querySelector('script[data-visit-proof]')?.dataset.visitProof;
if(proof&&window===window.top){
 let view=0,sent=false,away=false;
 function display(){
  if(sent||away||document.visibilityState!=='visible'||document.prerendering||view>63)return;
  sent=true;
  try{
   if(document.cookie.split(';').some(v=>v.trim()==='ads_visit_choice=no'))return;
   void fetch('/visits/view',{
    method:'POST',mode:'same-origin',credentials:'same-origin',cache:'no-store',
    referrerPolicy:'no-referrer',redirect:'error',keepalive:true,
    headers:{'Content-Type':'application/json'},body:JSON.stringify({proof,view}),
    signal:AbortSignal.timeout(6000)
   }).catch(()=>{});
  }catch{ /* Optional measurement must never block the site. */ }
 }
 addEventListener('pagehide',()=>{away=true;});
 addEventListener('pageshow',event=>{
  if(event.persisted&&away&&sent){view++;sent=false;}
  away=false;
  display();
 });
 document.addEventListener('visibilitychange',display);
 document.addEventListener('prerenderingchange',display);
 display();
}
