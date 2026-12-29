// Only a short-lived lookup key crosses the navigation boundary.
export async function openWorkspaceEditor({state,csrf,account,signal,beforeNavigate}){
 const {chatId,seq,proposalId}=state;
 const response=await fetch('/workspace/assistant/editor',{
  method:'POST',cache:'no-store',redirect:'error',signal,
  headers:{'content-type':'application/json'},
  body:JSON.stringify({chatId,seq,proposalId,account,csrf})
 });
 if(!response.ok)throw Object.assign(Error('提案或权限已变化，请重新核对。'),{status:response.status});
 const {path}=await response.json();
 if(!/^\/workspace\/(?:new\?type=(?:prompt|agent|tool|skill|ai_app)&handoff=[a-f0-9-]{36}|[a-f0-9-]{36}(?:\?handoff=[a-f0-9-]{36})?)$/.test(path))throw Error('无法打开工作区。');
 signal?.throwIfAborted();
 await beforeNavigate(path);
 signal?.throwIfAborted();
 location.assign(path);
}
