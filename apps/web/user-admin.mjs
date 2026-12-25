const $=selector=>document.querySelector(selector);
const root=$('#user-admin'),panel=$('#ua-panel'),form=$('#ua-filter'),list=$('#ua-list'),tail=$('#ua-tail');
const {owner,csrf}=root.dataset;
const role=value=>value==='admin'?'管理员':'普通用户';
const account=(code,id)=>code?'@'+code:'ID '+id.slice(0,8);
const label=u=>u.nickname+' '+account(u.user_code,u.id);
const time=(timestamp,dateOnly=false)=>new Date(timestamp).toLocaleString('zh-CN',{
  timeZone:'Asia/Shanghai',dateStyle:'medium',...dateOnly?{}:{timeStyle:'medium'}
});
const changes={
  promote:['普通用户 → 管理员','将获得用户管理及其他管理权限。','设为管理员'],
  demote:['管理员 → 普通用户','将立即失去管理权限，普通账号仍可使用。','改为普通用户'],
  disable:['正常 → 已停用','立即阻止登录和现有会话、授权凭据访问。账号和历史记录保留。','停用'],
  restore:['已停用 → 正常','允许重新登录，原失效会话与凭据不会恢复。','恢复']
};
function el(tag,text='',cls=''){
  const node=document.createElement(tag);
  node.className=cls;
  node.textContent=text;
  return node;
}
function button(text,run,cls='secondary'){
  const b=el('button',text,cls);
  b.type='button';
  b.onclick=run;
  return b;
}
let expired=false,epoch=0,busy=false,next='',total=0,delayed,composing=false,sending=false,back;
const seen=new Set();
function deny(){
  if(expired)return;
  expired=true;
  epoch++;
  observer.disconnect();
  clearTimeout(delayed);
  panel.close();
  panel.replaceChildren();
  list.replaceChildren();
  seen.clear();
  const link=el('a','返回发现');
  link.href='/discover';
  document.body.replaceChildren(el('p','管理权限已变更或登录已失效。若账号已停用，请联系管理员。'),link);
}
async function request(path,body){
  const response=await fetch('/admin/users'+path,{cache:'no-store',signal:AbortSignal.timeout(12000),
    ...body?{method:'POST',body:new URLSearchParams({...body,csrf})}:{}});
  if([401,403].includes(response.status))deny();
  if(!response.ok)throw new Error(String(response.status));
  const data=await response.json();
  if(expired||data.owner!==owner||data.csrf&&data.csrf!==csrf){deny();throw new Error('403');}
  return data;
}
function userRow(u){
  const row=el('article','','ua-row'),identity=el('div'),status=el('span',u.disabled?'已停用':'正常',u.disabled?'ua-disabled':'ua-active');
  row.dataset.id=u.id;
  identity.append(el('strong',u.nickname+(u.id===owner?' · 你':'')),el('small',account(u.user_code,u.id)));
  const manage=button('管理',()=>detail(u));
  manage.setAttribute('aria-label','管理 '+label(u));
  row.append(identity,el('span',role(u.role)),status,el('span',time(u.created_at,true)),manage);
  return row;
}
const observer=new IntersectionObserver(entries=>{
  if(entries.some(e=>e.isIntersecting))load();
},{rootMargin:'320px'});
async function load(){
  if(busy||expired||next===null||document.hidden||panel.open||composing)return;
  busy=true;
  observer.disconnect();
  const ticket=epoch,query=new URLSearchParams(new FormData(form));
  if(next)query.set('cursor',next);
  const timer=setTimeout(()=>{if(ticket===epoch)tail.textContent='正在加载更多…';},150);
  try{
    const data=await request('/list?'+query);
    if(ticket!==epoch)return;
    if(!next)total=data.total;
    const fresh=data.items.filter(u=>!seen.has(u.id));
    for(const u of fresh){seen.add(u.id);list.append(userRow(u));}
    next=fresh.length&&data.cursor!==next?data.cursor:null;
    $('#ua-count').textContent='共 '+total+' 位用户';
    tail.textContent=seen.size?'已显示 '+seen.size+' / '+total:'没有符合条件的用户';
    if(next){
      tail.append(button('加载更多',load));
      observer.observe(tail);
    }else if(!seen.size)tail.append(button('清除筛选',()=>form.reset()));
    else if(seen.size>25){
      tail.textContent='已全部显示 · 共 '+seen.size+' 条';
      tail.append(button('返回顶部',()=>form.elements.q.focus()));
    }
  }catch{
    if(ticket===epoch)tail.replaceChildren('加载失败',button('重试',load));
  }finally{
    clearTimeout(timer);
    if(ticket===epoch)busy=false;
  }
}
function reset(delay=0){
  clearTimeout(delayed);
  epoch++;
  busy=false;
  observer.disconnect();
  next='';
  seen.clear();
  list.replaceChildren();
  tail.replaceChildren();
  $('#ua-count').textContent='';
  $('#ua-note').textContent='';
  delayed=setTimeout(load,delay);
}
form.onreset=()=>reset();
form.onsubmit=e=>{e.preventDefault();if(!composing)reset();};
form.onchange=e=>{if(e.target.tagName==='SELECT')reset();};
form.elements.q.oncompositionstart=()=>{composing=true;clearTimeout(delayed);};
form.elements.q.oncompositionend=()=>{composing=false;reset(250);};
form.elements.q.oninput=()=>{if(!composing)reset(250);};

function show(title,subtitle,goBack){
  back=goBack;
  const header=el('header','','ua-bar'),heading=el('h2',title);
  heading.id='ua-title';
  header.append(heading,button('关闭',()=>panel.close()));
  panel.replaceChildren(header,el('p',subtitle));
  if(!panel.open)panel.showModal();
  panel.scrollTop=0;
}
panel.oncancel=e=>{
  if(sending||back)e.preventDefault();
  if(!sending)back?.();
};
panel.onclose=()=>{
  panel.replaceChildren();
  back=null;
  if(next!==null&&!busy&&!expired)observer.observe(tail);
};
async function history(container,id='',cursor=''){
  const foot=el('div','正在读取…','ua-bar');
  container.append(foot);
  try{
    const data=await request('/history?'+new URLSearchParams({id,cursor}));
    if(!foot.isConnected)return;
    foot.remove();
    if(!data.items.length)container.append(el('p','暂无变更记录'));
    for(const event of data.items){
      const node=el('article','','ua-event');
      const who=key=>event[key]+' '+account(event[key+'_code'],event[key+'_id']);
      node.append(el('small',time(event.created_at)+' · 北京时间'),el('strong',changes[event.action][2]+' · '+changes[event.action][0]),
        el('div',who('actor')+' 操作 '+who('target')),el('div','原因 · '+event.reason),el('small','编号 '+event.id));
      container.append(node);
    }
    if(data.cursor)container.append(button('更多记录',e=>{e.currentTarget.remove();history(container,id,data.cursor);}));
  }catch{
    if(foot.isConnected)foot.replaceChildren(button('重新读取',()=>{foot.remove();history(container,id,cursor);}));
  }
}
$('#ua-history').onclick=()=>{
  show('变更记录','按操作时间倒序排列');
  const records=el('div');
  panel.append(records);
  history(records);
};
function detail(u){
  show(u.nickname,account(u.user_code,u.id)+' · '+role(u.role)+' · '+(u.disabled?'已停用':'正常'));
  panel.append(el('h3','角色'));
  if(u.id===owner)panel.append(el('p','不能降低自己的权限或停用自己。请先设置另一位正常管理员，再由对方操作。'));
  else if(!u.disabled){
    const select=el('select');
    select.setAttribute('aria-label','选择角色');
    for(const value of ['member','admin'])select.add(new Option(role(value),value,false,value===u.role));
    const check=button('检查变更',()=>confirmChange(u,select.value==='admin'?'promote':'demote'));
    check.disabled=true;
    select.onchange=()=>{check.disabled=select.value===u.role;};
    panel.append(select,check);
  }else panel.append(el('p',role(u.role)));
  panel.append(el('h3','账号状态'));
  if(u.disabled&&!u.restorable)panel.append(el('p','已注销或历史停用，无法恢复。'));
  else if(u.id!==owner)panel.append(button(u.disabled?'恢复':'停用',()=>confirmChange(u,u.disabled?'restore':'disable')));
  else panel.append(el('p','正常'));
  const records=el('div');
  panel.append(el('h3','最近变更'),records);
  history(records,u.id);
}
function confirmChange(u,action){
  const [transition,impact,verb]=changes[action],cancel=()=>detail(u);
  show('确认'+verb,label(u)+' · '+transition,cancel);
  const reason=el('input'),hint=el('label','变更原因'),error=el('p'),actions=el('div','','ua-bar');
  error.setAttribute('role','alert');
  reason.maxLength=80;
  reason.required=true;
  reason.placeholder='必填，最多 80 字，请勿写敏感信息';
  hint.append(reason);
  const stop=button('取消',cancel),submit=button('确认'+verb,save,action==='disable'?'primary ua-danger':'primary');
  actions.append(stop,submit);
  panel.append(el('p',impact+(action==='restore'?'恢复后角色为'+role(u.role)+'。':action==='disable'?'':'已有会话及授权凭据将失效。')),hint,error,actions);
  stop.focus();
  async function save(){
    const value=reason.value.trim();
    if(!value||value.length>80||/[\p{Cc}]|ads_|rec_|bearer\s|password|密码|令牌|[0-9a-f]{32}/iu.test(value)){
      error.textContent='请填写 1–80 字原因，请勿写入敏感信息。';reason.focus();return;
    }
    if(sending)return;
    sending=true;
    panel.querySelectorAll('button,input').forEach(node=>node.disabled=true);
    const row=list.querySelector('[data-id="'+u.id+'"]');
    try{
      const {user}=await request('',{id:u.id,action,reason:value,version:u.version,confirm:'1'});
      if(!row?.isConnected)return;
      const {role,status}=form.elements;
      const remove=role.value&&role.value!==user.role||status.value&&status.value!==(user.disabled?'disabled':'active');
      const updated=userRow(user),focus=remove?(row.nextElementSibling||row.previousElementSibling):updated;
      if(remove){row.remove();seen.delete(u.id);total--;$('#ua-count').textContent='共 '+total+' 位用户';}
      else row.replaceWith(updated);
      $('#ua-note').textContent=label(user)+' 已'+verb+(remove?'，已移出当前筛选结果。':'。');
      if(remove){
        if(!seen.size&&!next)tail.replaceChildren('没有符合条件的用户',button('清除筛选',()=>form.reset()));
        else if(tail.firstChild?.nodeType===3)tail.firstChild.textContent='已显示 '+seen.size+' / '+total;
      }
      detail(user);
      panel.addEventListener('close',()=>{(focus?.querySelector('button')||form.elements.q).focus({preventScroll:true});},{once:true});
    }catch(e){
      if(expired)return;
      panel.close();
      reset();
      $('#ua-note').textContent=e.message==='409'?'该用户状态已更新，请重新核对。':'未能确认结果，正在重新读取，请核对变更记录。';
    }finally{sending=false;}
  }
}
async function check(){
  if(expired||document.hidden)return;
  try{await request('/session');if(!expired)root.hidden=false;}
  catch{deny();}
}
document.addEventListener('visibilitychange',()=>{
  if(document.hidden)root.hidden=true;
  else check().then(()=>{if(!expired&&next!==null&&!panel.open)observer.observe(tail);});
});
window.addEventListener('pagehide',()=>{root.hidden=true;});
window.addEventListener('pageshow',()=>check());
setInterval(check,5000);
load();
