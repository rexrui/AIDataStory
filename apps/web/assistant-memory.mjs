// Ephemeral hand-off between same-tab navigations. No transcript or credentials.
const tabs=new Map();
self.onconnect=({ports:[port]})=>{
 port.onmessage=({data:{key,action,value}})=>{
  if(action==='read')port.postMessage(tabs.get(key)?.value);
  else{
   clearTimeout(tabs.get(key)?.timer);
   tabs.delete(key);
   if(action==='save')tabs.set(key,{value,timer:setTimeout(()=>tabs.delete(key),120000)});
  }
 };
};
