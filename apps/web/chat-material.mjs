import {refusesRemote} from './material-policy.mjs';
// Source bytes and unsaved proposals stay in the current panel, never in chat memory.
const link=/https:\/\/github\.com\/[^\s，。！？、）)<>]+/i;
const record=/^(?:请|帮我|请帮我)?(?:把|将)?(?:以下|这段|这份)?(?:文本|材料|方案|内容)?(?:提炼|沉淀|整理成|转成|生成|记录为)(?:为|成)?\s*(?:一个|多个|几个)?\s*(?:skills?|技能|方法|资产)[：:\s]+([\s\S]+)/i;
const edit=/改名|命名为|改成|改为|修改|调整|补充|重写|重新提炼|再提炼|细化|合并|拆成|精简|去掉|脱敏|突出|聚焦|保留|换成|更通用/;
// A veto belongs to the active batch by default. Only separate an explicit
// new source, or a self-contained procedure with actions and their objects.
function independentPaste(line){
 const parts=line.normalize('NFKC').replace(/\p{Cf}/gu,'').split(/[。！？!?；;，,\n]+/).map(s=>s.trim()).filter(Boolean);
 const veto=s=>refusesRemote(s)&&/^(?:请|务必|千万)?(?:(?:不要|别|禁止|严禁|不得|拒绝|勿|不)(?:外发|外传|上传|联网|发给(?:第三方|模型|火山方舟))|(?:仅|只)?(?:限|在|做)?(?:本地|本机|离线|站内)(?:处理|提炼)?)$/.test(s.replace(/\s/g,''));
 if(parts.length&&veto(parts[0])&&!record.test(parts[0]))parts.shift();
 const match=parts.join('\n').match(record);
 const body=(match?match[1].split('\n'):parts).map(s=>s.trim()).filter(s=>s&&!veto(s));
 if(!body.length)return false;
 const marked=/^(?:(?:以下|下面)是)?(?:另一份|另外一份|全新|新(?:的|一份|一段)?)(?:材料|文件|正文|文本|内容|资料)(?:如下)?(?:[:\s]|$)/;
 if(marked.test(body[0])){
  body[0]=body[0].replace(marked,'').trim();
  return body.some(s=>s&&!refusesRemote(s));
 }
 if(!match)return false;
 // Unmarked text needs a concrete subject. Do not infer independence
 // from a verb, a generic output request or the length of a sentence.
 // Other domains can use an explicit new-source marker above.
 const operation=/^(?:核对|核验|检查|统计|清点|盘点|确认|计算|收集|汇总|测量|验证|比对|复核|查询|分析|整理|登记|记录|更新|监测)(?:本周|本月|每日|每月|当日|实际|门店|仓库|商品|仓库的)?(?:库存|货位|货架|商品|货物|包裹|订单|物流|入库|出库|访问量|销量|销售额|价格|成本|账款|发票|温度|湿度|设备|水位|客流量|订单量)(?:差异|变化|数量|状态|金额|明细)?$/;
 const heading=/^(?:每日|每月|门店|仓库|配送|盘点|值班|交接|巡检|入库|出库|仓库值班)(?:流程|操作|记录|检查|盘点|规程|清单|手册|方案|计划)$/;
 const supporting=/^(?:记录|登记|计算|确认|生成)(?:差异|短缺|状态|清单|异常|结果|新材料)$/;
 if(body.length>1&&heading.test(body[0]))body.shift();
 const steps=body.flatMap(s=>s.split(/并且|并|然后|之后/));
 return steps.some(s=>operation.test(s))&&steps.every(s=>operation.test(s)||supporting.test(s));
}
export function materialIntent(text,file,active){
 const line=text.trim().replace(/第\s+([1-9])/g,"第$1");
 if(!file&&active&&/^(?:取消|放弃|结束)(?:提炼|记录|导入|保存)?$/.test(line))return {kind:'cancel'};
 // A standalone body guard scopes this edit to the selected working
 // version. Keep the original text for every permission check and request.
 const summaryEdit=!!file&&/(?:更新|修改|改写|调整|补充|完善)\s*(?:(?:现有|当前|已有|这个|这份|该)\s*)?(?:工作版|资产)\s*的?\s*(?:用途|摘要|简介)(?=\s*(?:[，,。；;！!\n]|$))/.test(line)&&
  /(?:^|[，,。；;！!\n])\s*正文\s*(?:保持原样|保持不变|别动|别改|不要动|不要改|不要修改|不动|不变|不改动?)(?=\s*(?:[，,。；;！!\n]|$))/.test(line);
 // Size affects validation only. A failed import must never switch to extraction.
 if(refusesRemote(line))return {kind:'hold',...summaryEdit?{summaryEdit}:{},restrictActive:!file&&active==='skill'&&!independentPaste(line)};
 // In an attachment instruction 识别 is a verb. Preserve a separate 别 or any other denial.
 // Only classify the object of a quality constraint here. Permission
 // checks above and the actual submitted instruction always use the full text.
 const reuse=file&&/沿用|复用|同一份/.test(line)?line.replace(/不要重复取材(?=[，,。；;！!\s]|$)/g,''):line;
 const routed=file&&/生成|整理|提炼|创建|维护/.test(line)?
  reuse.replace(/不要编造(?:网址|页号|页码|链接)(?:(?:或|和|、)(?:网址|页号|页码|链接))*(?=[，,。；;！!\s]|$)/g,''):reuse;
 // Ignore only complete field-preservation clauses in an edit. The original
 // instruction and any separate refusal still reach their respective guards.
 const editRoute=summaryEdit||file&&/(?:标题|名称|摘要|简介|用途|受众|正文)\s*(?:改为|改成|换成|设为|改短|精简|缩短)/.test(line)?
  routed.replace(/(^|[，,。；;！!\n])\s*(?:正文|标题|名称|摘要|简介|用途|受众)\s*(?:保持原样|保持不变|别动|别改|不要动|不要改|不要修改|不动|不变|不改动?)(?=\s*(?:[，,。；;！!\n]|$))/g,'$1'):routed;
 const negative=/(?:不|禁止|严禁|拒绝|取消|别|勿|无需|避免|do not)/i.test((file?editRoute.replace(/识别/g,''):line)
  .replace(/^(?:不对|不正确|不是这个意思|理解错了|错了)[，,。!！、\s]*/,'')
  .replace(/^不是\s*(?:AI\s*App|Skill|Agent|Prompt|Tool|智能体|工具|提示词|应用)[，,。\s]+(?=是|我要|改成)/i,'')
  .replace(/(?:其[他它余]|剩下)(?:部分|字段|内容)?(?:保持)?(?:不动|不变|不改动?|不要动|不要改)/g,''));
 const extract=/提炼|归纳|总结|生成|拆分/.test(line);
 const importOnly=/(?:仅|只)(?:需|要)?导入/.test(line);
 if(summaryEdit)return {kind:negative?'hold':'file',summaryEdit};
 if(file&&/\.md$/i.test(file.name)&&(negative||importOnly||!extract))return {kind:'markdown'};
 if(importOnly&&file||negative&&(file||extract||active&&/改|调整|精简|补充|重写|合并|细化|突出|聚焦/.test(line)))return {kind:'hold'};
 if(file)return {kind:'file'};
 const content=line.match(record)?.[1];
 if(content)return {kind:'text',text:content};
 const url=line.match(link)?.[0];
 if(url&&(line===url||/导入|保存|记录|收录|添加|记下/.test(line)))return {kind:'github',url};
 if(active){
  const n=line.match(/(?:第|^(?:请|帮我|只|就|请帮我)?(?:保存|存下|存为私稿|收录|导入))\s*([1-9]\d*|[一二三四五六七八九])\s*(?:项|条|个|份)?/);
  const index=n?(Number(n[1])||'一二三四五六七八九'.indexOf(n[1])+1)-1:undefined;
  if(/^(?:请|帮我|只|就|请帮我)?(?:保存|存下|存为私稿|收录|导入)(?:第?\s*(?:[1-9]\d*|[一二三四五六七八九])\s*(?:项|条|个|份)?)?[。！]?$/.test(line))return {kind:'save',index};
  if(active==='skill'&&(n||/^(?:这条|这个|它)?(?:怎么用|怎么做|如何使用|适合什么|依据是什么|需要什么输入)/.test(line))&&/怎么用|怎么做|如何使用|适合什么|依据是什么|展开第|看看第|需要什么输入/.test(line))return {kind:'explain',index};
  if(active==='skill'&&edit.test(line))return {kind:'refine',index};
 }
}
const el=(tag,text='',cls='')=>Object.assign(document.createElement(tag),{textContent:text,className:cls});
function action(label,fn,primary=false){
 const b=el('button',label,primary?'chat-primary':'');
 b.type='button';b.onclick=fn;return b;
}
function details(title,body){
 const d=el('details');d.append(el('summary',title),el('div',body,'material-body'));return d;
}
export async function markdownBody(file){
 if(file.size>160*1024)throw Error('直接导入的 Markdown 不能超过 160 KiB。文件已保留，请拆分后导入。');
 const body=new TextDecoder('utf-8',{fatal:true}).decode(await file.arrayBuffer());
 if(body.length>40000)throw Error('直接导入限四万字。文件已保留，请拆分后导入。');
 return body;
}
function encode(file){
 return new Promise((resolve,reject)=>{
  const reader=new FileReader();
  reader.onload=()=>resolve(reader.result.split(',')[1]);
  reader.onerror=()=>reject(Error('文件读取失败，请重新选择。'));
  reader.readAsDataURL(file);
 });
}
export function materialChat({dialog,entry,log,csrf,account,ready,run,notice,managed=false}){
 const picker=dialog.querySelector('.material-picker'),pill=dialog.querySelector('.material-file');
 const attach=dialog.querySelector('.material-attach'),groups=[];
 let stack=el('section','','material-stack');
 let file,active,controller,noteFile,fileLocal=false;
 function choose(next,internal=false){
  if(next&&entry.readOnly&&!internal)return;
  if(next&&(!/\.(pdf|pptx|txt|md)$/i.test(next.name)||!next.size||next.size>20*1024*1024)){
   notice('请选择 20 MB 以内的非空 PDF、PPTX、TXT 或 Markdown 文件。');return;
  }
  noteFile=undefined;
  if(next!==file)fileLocal=false;
  if(next!==file)log.querySelectorAll('.material-ownership button').forEach(b=>b.remove());
  file=next;picker.value='';pill.hidden=!file;pill.replaceChildren();
  if(file)pill.append(el('span',file.name),el('small',Math.ceil(file.size/1024)+' KB'),action('移除',()=>choose()));
  entry.required=!file;
  entry.placeholder=file?'直接发送，或说明想提炼什么…':'提问、粘贴 GitHub 链接或拖入材料…';
  ready();entry.focus();
 }
 attach.onclick=()=>picker.click();
 picker.onchange=()=>choose(picker.files[0]);
 function accept(e){
  const files=e.dataTransfer?.files||e.clipboardData?.files;
  if(!files?.length)return;
  e.preventDefault();
  if(files.length!==1)return notice('请一次发送一份材料。');
  choose(files[0]);
 }
 dialog.addEventListener('dragover',e=>{if(e.dataTransfer.types.includes('Files'))e.preventDefault();});
 if(!managed)dialog.addEventListener('drop',accept);
 if(!managed)entry.addEventListener('paste',accept);
 // Material turns remain private to this page. Place each group before
 // subsequent server turns, even when the user pages back through history.
 function advance(){
  if(stack.childElementCount)groups.push({stack,after:0});
  stack=el('section','','material-stack');
  for(const group of groups)group.after++;
 }
 function show(){
  const turns=log.querySelectorAll(':scope > .chat-user');
  for(const group of groups)log.insertBefore(group.stack,turns[Math.max(0,turns.length-group.after)]||null);
  if(stack.childElementCount){log.querySelector('.chat-empty')?.remove();log.append(stack);}
 }
 function clear(){
  controller?.abort();active=undefined;groups.splice(0).forEach(g=>g.stack.remove());stack.replaceChildren();choose();
 }
 async function post(path,input){
  const response=await fetch('/workspace/'+path,{method:'POST',redirect:'error',cache:'no-store',
   headers:{'Content-Type':'application/json'},body:JSON.stringify({...input,csrf}),
   signal:AbortSignal.any([controller.signal,AbortSignal.timeout(180000)])});
  const data=await response.json().catch(()=>null);
  if(!response.ok||!data)throw Error(data?.error?.message||(typeof data?.error==='string'?data.error:null)||
    ({403:'登录状态已变，请刷新。',413:'材料超过处理上限，请拆分文件。',409:'候选已过期，请重新发送材料。'}[response.status]||'处理失败，请稍后再试。'));
  return data;
 }
 function deactivate(){
  for(const group of [...groups,{stack}])group.stack.querySelectorAll('button').forEach(b=>b.remove());
  active=undefined;
 }
 function card(item,index,source){
  const c=el('article','','material-card');
  const compact=!source&&item.title.endsWith(' | Action Checklist');
  const pages=source?'':[...new Set(item.steps.map(s=>s.page))].join('、');
  c.append(el('small',source?'导入 Skill · '+(item.license==='own'?'本人原创':item.license):'SKILL  /  '+String(index+1).padStart(2,'0')+'  ·  第 '+pages+' 页'),
   el('h3',compact?item.title.split(' | ')[0]:item.title),el('p',source?item.source:compact?item.steps.slice(0,3).map(s=>s.quote).join(' → '):item.purpose));
  if(source){
   if(item.mode==='note')c.append(el('p','许可不明，仅保存来源与自己的笔记。'));
   if(item.change==='existing')c.append(el('p','已导入相同版本，可直接打开。'));
   else if(item.previous)c.append(details('查看已有稿 · 新版将另存',item.previous.body));
   if(item.body)c.append(details('查看内容',item.body));
   for(const match of item.similar)c.append(Object.assign(el('a','可能相似 · '+match.title),{href:match.href}));
  }else{
   if(!compact)c.append(el('p','产出 · '+item.output));
   const steps=item.steps.map((s,i)=>(i+1)+'. '+s.action+'  ·  第 '+s.page+' 页').join('\n');
   c.append(details('查看 '+item.steps.length+' 个步骤及依据','输入 · '+item.input+'\n\n'+steps+'\n\n检查 · '+item.checks+'\n限制 · '+item.limits+'\n\n'+item.steps.map(s=>'第 '+s.page+' 页　'+s.quote).join('\n')));
   if(item.missing?.length)c.append(el('p','待补充 · '+item.missing.join('、')));
  }
  const row=el('div','','material-actions');
  row.append(action(item.change==='existing'?'打开已有稿':source&&item.mode!=='note'?'确认有权并保存私稿':'保存私稿',()=>run({kind:'save',index,button:true}),true));
  if(!source)row.append(action('继续调整',()=>{if(!entry.value)entry.value='把第 '+(index+1)+' 条改成';entry.focus();ready();}));
  c.append(row);return c;
 }
 async function execute(intent,text,choice,valid){
  controller=new AbortController();
  const {kind,index}=intent;
  if(kind==='hold'){
   if(refusesRemote(text)){
    if(file)fileLocal=true;
    else if(active?.batch&&intent.restrictActive){
     const item=active;
     item.local=true;
     if(!item.restricted){
      try{
       const response=await post('extract/assistant/local',{batch:item.batch});
       if(response.local!==true)throw Error();
       item.restricted=true;
      }catch{
       throw Error('未发送。本页已停止外发，尚未确认其他批次的限制，请重试。');
      }
     }
     throw Error('未发送。此材料的所有批次已限制为站内处理。');
    }
   }
   throw Error('未发送。请核对处理要求，或在设置中关闭远程 AI 后仅使用站内功能。');
  }
  if(kind==='save'&&file)throw Error('请先移除输入框中的新材料或发送它。');
  const bubble=el('div',[file?.name,intent.button?'':text].filter(Boolean).join('\n'),'chat-user');
  const pending=el('div',kind==='save'?'正在保存…':kind==='github'?'正在读取公开来源…':'正在阅读材料，整理可用的方法…','chat-pending');
  if(bubble.textContent)stack.append(bubble);
  stack.append(pending);show();log.scrollTop=log.scrollHeight;
  const done=el('div','','chat-response');
  try{
   if(kind==='cancel'){
    deactivate();done.append(el('p','已结束本次整理。'));
   }else if(kind==='explain'){
    const pick=index??(active.rows.length===1?0:-1);
    const row=active.rows[pick];
    if(!row)throw Error('请指定编号，例如“第 2 条怎么用？”');
    done.append(el('h3',row.querySelector('h3').textContent),el('div',row.querySelector('.material-body').textContent,'material-body'));
    if(!row.querySelector('.draft-link'))done.append(action('保存私稿',()=>run({kind:'save',index:pick,button:true}),true));
   }else if(kind==='save'){
    const pick=index??(active?.rows.length===1?0:-1);
    const row=active?.rows[pick];
    if(!row)throw Error('请指定要保存的编号，例如“保存第 1 条”。');
    if(row.querySelector('.draft-link'))throw Error('该项已经保存。');
    if(active.requiresRights&&!intent.button)throw Error('请点击候选上的“确认有权并保存私稿”完成导入。');
    const data=active.source?await post('import/save',{...active.source,rights:true,confirm:true}):
     await post('extract/assistant/save',{batch:active.batch,index:pick,confirmed:true});
    if(!valid())return;
    const url='/workspace/'+encodeURIComponent(data.asset_id||data.id);
    row.querySelector('.material-actions').replaceChildren(Object.assign(el('a','打开私稿 ↗','draft-link'),{href:url}));
    done.append(Object.assign(el('a',(data.reused?'已有私稿':'已存为私稿')+' · '+row.querySelector('h3').textContent+' ↗','draft-link'),{href:url}));
   }else if(kind==='github'||kind==='markdown'||kind==='owned'||kind==='note'){
    let source;
    if(kind==='note'){
     const note=text.replace(/^笔记[：:]\s*/,'').trim();
     if(!note||note.length>800)throw Error('请写下 1 至 800 字的笔记。');
     source={kind:'local',filename:noteFile,license:'unknown',note};
    }else if(kind==='github'){
     source=await post('import/resolve',{link:intent.url});
     source.note=text.replace(intent.url,'').replace(/^(请|帮我|把|导入|保存|记录|收录|添加|记下|[：:\s])+/g,'').trim().slice(0,800);
    }else{
     const body=await markdownBody(file);
     const license=body.match(/^(?:---\r?\n(?:(?!^---)[^\n]*\n){0,30}license:\s*|SPDX-License-Identifier:\s*)(MIT|Apache-2\.0|BSD-[23]-Clause|CC0-1\.0)\s*$/m)?.[1];
     if(!license&&kind!=='owned'){
      deactivate();
      done.classList.add('material-ownership');
      done.append(el('p','没有找到许可声明。若这是你的原创，可以直接导入。也可只记录自己的笔记。'),
       action('本人原创，预览导入',()=>run({kind:'owned'})),
       action('仅记笔记',()=>{const name=file.name;choose();noteFile=name;entry.value='笔记：';entry.focus();ready();}));
      pending.replaceWith(done);return {keep:true};
     }
     source={kind:'local',filename:file.name,license:license||'own',text:body};
    }
    if(!valid())return;
    let preview;
    try{preview=await post('import/preview',source);}
    catch(e){
     if(!valid()||kind!=='github'||/\/blob\//.test(intent.url)||source.filename!=='SKILL.md')throw e;
     source.filename='README.md';preview=await post('import/preview',source);
    }
    if(!valid())return;
    deactivate();
    const row=card(preview,0,true);active={rows:[row],requiresRights:preview.mode!=='note'&&preview.change!=='existing',source:{...source,review:preview.review}};done.append(row);
   }else{
    if(kind==='refine'&&index!==undefined&&!active?.rows[index])throw Error('请指定当前候选中的编号。');
    const input=kind==='file'?{filename:file.name,data:await encode(file)}:kind==='text'?{text:intent.text}:
     {batch:active.batch,index};
    if(!valid())return;
    const data=await post('extract/assistant',{...input,account,revision:choice.revision,
     local:choice.state!=='allowed'||kind==='file'&&fileLocal||kind==='refine'&&!!active.local,instruction:kind==='text'?'':text});
    if(!valid())return;
    const rows=data.methods.map((item,i)=>card(item,i,false));
    deactivate();active={rows,batch:data.batch,local:data.local};
    done.append(el('p','共 '+data.pageCount+' 页，整理出 '+rows.length+' 个 Skill。可以直接说“保存第 1 条”或告诉我怎么改。'));
    if(data.local)done.append(el('small','已按原文整理步骤，请核对后保存。'));
    if(data.warnings?.length)done.append(details('解析说明 · '+(data.skipped?.length?'跳过 '+data.skipped.length+' 页':'查看范围'),data.warnings.join('\n')));
    done.append(...rows);
   }
   if(valid()){pending.replaceWith(done);done.scrollIntoView({block:'start'});}
  }catch(error){bubble.remove();pending.remove();throw error;}
 }
 return {choose,show,advance,clear,execute,hasFile:()=>!!file,pick:attach.onclick,
  intent:text=>noteFile&&/^笔记[：:]/.test(text)?{kind:'note'}:materialIntent(text,file,active?.source?'source':active?'skill':null)};
}
