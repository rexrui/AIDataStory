// One authoritative proposal. Editors submit a patch against its exact version.
const types={ai_app:'AI App',skill:'Skill',prompt:'Prompt',agent:'Agent',tool:'Tool'};
const names={title:'名称',summary:'用途',audience:'适用人群',body:'使用说明',url:'使用入口',subtype:'工具类型',permissions:'权限',dependencies:'依赖',risks:'风险',goal:'目标',bounds:'能力边界',workflow:'工作流程',topic:'主题',tags:'标签',license:'许可',releaseNote:'版本说明',source:'来源'};
const fields={ai_app:['audience','body','url'],skill:['body'],prompt:['body'],agent:['goal','audience','workflow','bounds','dependencies','body','url'],tool:['subtype','url','permissions','dependencies','risks','body']};
const el=(tag,text='',cls='')=>Object.assign(document.createElement(tag),{textContent:text,className:cls});
export function fieldLabel(type,key){
 if(key==='body')return {prompt:'Prompt 正文',skill:'Skill 正文',tool:'工具说明',agent:'场景与能力说明（可选）',ai_app:'展示说明'}[type];
 return ({summary:'用途说明',url:'外部入口',permissions:'权限说明',risks:'风险提示'})[key]||names[key];
}
function button(text,onclick,cls=''){
 return Object.assign(el('button',text,cls),{type:'button',onclick});
}
// The server uses this order before projecting text to the model.
export function documentKeys(type,values,before={}){
 return [...new Set(['title','summary',...fields[type],...Object.keys(values).filter(k=>values[k]||before?.[k])])];
}
export function documentCard(state,act,ask,notice,openEditor){
 const {draft,target,parent,sources,before,undoValues}=state;
 const values={...target?before:{},...draft.values};
 const keys=documentKeys(draft.type,values,before);
 const compact=true;
 const card=el('article','','studio-card studio-compact');
 const pausedEdit=state.paused&&target&&!values.title;
 const open=el('a',state.saved?'进入正式工作版':pausedEdit?'继续编辑':'打开编辑','studio-open');
 open.href=target?'/workspace/'+encodeURIComponent(target.id):'/workspace/new?type='+encodeURIComponent(draft.type);
 open.onclick=e=>{
  e.preventDefault();
  if(!card.inert)openEditor(state);
 };
 const selecting=()=>{const s=getSelection();return s&&!s.isCollapsed&&card.contains(s.anchorNode)&&s.toString();};
 card.onclick=e=>{
  if(!e.target.closest('button,select,textarea,a,details,.studio-compare')&&!selecting())open.click();
 };
 card.setAttribute('aria-label','资产预览');
 const header=el('header'),type=el('select');
 type.setAttribute('aria-label','资产类型');
 for(const [value,label] of Object.entries(types))type.add(new Option(label,value,false,value===draft.type));
 type.disabled=!!state.projectionLimited||!!state.paused;
 type.onchange=()=>{const value=type.value;type.value=draft.type;ask('转成 '+types[value]+' 资产',{type:value});};
 header.append(type);
 if(target)header.append(el('small','工作版 v'+target.version));
 header.append(el('small',state.saved?'工作版已保存':target?'修改未保存':'预览 · 未保存','studio-save-state'));
 card.append(header);
 if(parent)card.append(button('← 返回 '+parent.title,()=>act('parent')));
 const body=el('section','','studio-paper');
 if(target&&before){
  const changed=keys.filter(k=>names[k]&&(before[k]||'')!==(values[k]||''));
  if(changed.length)body.append(el('small','仅修改 '+changed.map(k=>names[k]).join('、')+' · 其余字段不变'));
 }
 const title=el('h3');
 const link=el('a',values.title||(pausedEdit?'已暂停的修改':'待补名称'),'studio-title-link');
 link.href=open.href;link.onclick=e=>{e.preventDefault();if(!selecting())open.click();};
 title.append(link);
 body.append(title,el('p',pausedEdit?'基于工作版 v'+target.version:state.paused?'对话已转到其他话题，请打开编辑核对内容。':values.summary||'待补摘要'));
 if(state.paused){
  const foot=el('footer');foot.append(open);card.append(body,foot);
  return {card,compact,compare:()=>notice('请先返回原稿。')};
 }
 open.title=open.textContent+' · '+title.textContent;
 if(sources.some(s=>s.warnings?.length)||/节选|截断|部分内容/.test(values.body||'')){
  body.append(el('small','材料可能有节选，请核对原文。'));
 }
 if(draft.type==='ai_app'&&!values.url)body.append(el('small',state.workSummary?.includes('入口已按脱敏')?'入口已隐藏，请在工作区补充。':'请在工作区补充入口。'));
 const citations=el('details');
 for(const e of draft.evidence||[]){
  const source=sources.find(s=>s.id===e.source);
  if(!source)continue;
  citations.append(el('small',fieldLabel(draft.type,e.field)+' · '+(source.kind==='text'?'用户输入':source.name+' · 第 '+e.page+' 页')),el('blockquote',e.quote));
 }
 if(citations.childElementCount){citations.prepend(el('summary','核对原文'));body.append(citations);}
 const foot=el('footer'),details=el('section','','studio-compare');
 function compare(undo,confirm=false){
  details.replaceChildren(el('strong',undo?'撤销后的变化':target?'工作版差异':'核对预览'));
  const old=undo?before:before||{},next=undo?undoValues:values;
  details.append(el('h3',types[draft.type]+' · '+(next.title||target?.title||'未命名')));
  for(const k of new Set([...Object.keys(old),...Object.keys(next)])){
   if(!names[k]||(old[k]||'')===(next[k]||''))continue;
   details.append(el('h4',fieldLabel(draft.type,k)));
   if(old[k]&&next[k]?.startsWith(old[k])){
    details.append(el('small','原文保留，末尾新增'),el('ins',next[k].slice(old[k].length)));
    continue;
   }
   if(old[k])details.append(el('del',old[k]));
   details.append(el('ins',next[k]||'清空'));
  }
  if(sources.length)details.append(el('p','本轮材料 · '+sources.map(s=>s.kind==='text'?'用户输入':s.name).join('、')));
  details.append(el('p',target?'更新「'+target.title+'」工作版 v'+target.version+'（'+(state.status==='private'?'私有工作版':'本人草稿')+'），仅本人可见。保留现有 '+state.files+' 个附件。已发布的公开版和团队版不变。':'新建本人草稿，仅自己可见。'),
   el('p','仅保存文字，不附本次材料原件。'));
  if(confirm)details.append(button(undo?'确认撤销':'确认保存',()=>act(undo?'undo':'save',{confirmed:true}),'chat-primary'));
  details.append(button('返回',()=>{details.hidden=true;body.hidden=false;foot.hidden=false;}));
  body.hidden=foot.hidden=true;details.hidden=false;details.scrollTop=0;details.scrollIntoView({block:'nearest'});
 }
 details.hidden=true;
 foot.append(open);
 if(!state.saved&&before)foot.append(button('对比',()=>compare(false)));
 if(state.canRevert)foot.append(button('撤销修改',()=>act('edit',{revert:true})));
 if(state.canUndo)foot.append(button('撤销保存',()=>compare(true,true)));
 if(!state.saved)foot.append(button(target?'更新工作版…':'保存草稿…',()=>compare(false,true),'chat-primary'));
 card.append(body,details,foot);
 return {card,compact,compare};
}

// Only list capabilities marked by the author. Unstructured paragraphs remain in the document.
export function appOutline(text){
 const lines=text.split(/[\r\n\u2028\u2029]+/).map(s=>s.trim()).filter(Boolean);
 const numbered=/^(?:#{1,6}\s*)?(?:(?:功能|能力)\s*)?(?:[（(][0-9一二三四五六七八九十]+[）)]|[0-9一二三四五六七八九十]+(?:[、:：)）]|\.(?!\d)))\s*(.+)$/u;
 const plain=/^(?:[-*•]\s+|#{1,6}\s+|(?:功能|能力)\s*[:：]\s*)(.+)$/u;
 // With no markers, require a heading followed by a sentence or an inline definition.
 const section=/^(?:输入|输出|用途|来源|限制|对象|受众|场景|目标|入口|适用人群|(?:使用)?说明|(?:使用|能力)?边界|适用条件|注意事项|权限|依赖|https?)\s*(?:$|[:：])/u;
 const unmarked=/^([^。？！；，,：:]{1,20}[：:].+)$/u;
 const pattern=lines.some(s=>numbered.test(s))?numbered:lines.some(s=>plain.test(s))?plain:unmarked;
 const paired=pattern===unmarked&&!lines.some(s=>!section.test(s)&&unmarked.test(s));
 const items=[];
 for(const [i,line] of lines.entries()){
  const pair=paired&&/^[^。？！；，,：:]{1,20}$/u.test(line)&&/[。！]$/u.test(lines[i+1]||'');
  const heading=pair?line:pattern.exec(line)?.[1];
  if(section.test(heading||line))continue;
  if(heading){
   if(items.length===2)break;
   const [,title,detail]=heading.match(/^(.+?)(?:[：:]\s*(.+))?$/u);
   items.push({title,description:detail||''});
  }else if(items.length&&!items.at(-1).description&&!/[?？]$/.test(line)&&!plain.test(line)){
   items.at(-1).description=line.split(/[。！？]/u)[0];
  }
 }
 return items;
}
