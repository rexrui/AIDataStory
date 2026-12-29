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
 const {draft,target,seq,parent,sources,before,undoValues}=state;
 const values={...target?before:{},...draft.values};
 const keys=documentKeys(draft.type,values,before);
 const compact=state.saved||Object.values(values).some(v=>typeof v==='string'&&v.length>200);
 const card=el('article','','studio-card'+(compact?' studio-compact':''));
 const open=button('打开编辑',()=>editor?editor.focus():openEditor(state),'studio-open');


 card.setAttribute('aria-label','资产预览');
 const header=el('header'),type=el('select');
 type.setAttribute('aria-label','资产类型');
 for(const [value,label] of Object.entries(types))type.add(new Option(label,value,false,value===draft.type));
 type.onchange=()=>{const value=type.value;type.value=draft.type;ask('转成 '+types[value]+' 资产',{type:value});};
 header.append(type,el('small',target?'更新工作版 v'+target.version:'新建预览 · v'+seq));
 header.append(el('small',state.saved?'已保存':'未保存'));
 card.append(header);
 if(parent)card.append(button('← 返回 '+parent.title,()=>act('parent')));
 const body=el('section','','studio-paper');
 if(target&&before){
  const changed=keys.filter(k=>names[k]&&(before[k]||'')!==(values[k]||''));
  if(changed.length)body.append(el('small','仅修改 '+changed.map(k=>names[k]).join('、')+' · 其余字段不变'));
 }
 let editor;
 function start(row,k,read){
  if(editor){editor.focus();return;}
  const input=el('textarea');
  input.value=values[k]||'';input.rows=k==='body'?10:3;input.setAttribute('aria-label',names[k]);
  editor=input;
  row.replaceChildren(input,button('应用',()=>act('edit',{values:{[k]:input.value}}),'chat-primary'),button('取消',()=>{editor=null;read();}));
  input.focus();
 }
 if(compact){
  body.append(el('h3',values.title||'待补名称'),el('p',values.summary||'待补摘要'));
  if(sources.some(s=>s.warnings?.length)||/节选|截断|部分内容/.test(values.body||'')){
   body.append(el('small','材料可能仅含节选，请核对本轮材料和完整正文。'));
  }
 }
 if(!compact)for(const k of keys){
  if(k==='audience'&&draft.type==='ai_app'){
   const outline=el('ol','','studio-outline');
   for(const {title,description} of appOutline(values.body||'')){
    const item=el('li',title);
    if(description)item.append(el('span',description));
    outline.append(item);
   }
   if(outline.childElementCount)body.append(outline);
  }
  const row=el('div','','studio-field studio-'+k);
  function read(){
   const value=values[k];
   const field=button(value||'待补充',()=>start(row,k,read),'studio-value');
   field.setAttribute('aria-label','编辑'+names[k]);
   row.replaceChildren();
   if(!['title','summary'].includes(k))row.append(el('strong',names[k]));
   row.append(field);
   if(!value)return;
   if(draft.manual?.includes(k)){row.append(el('small','手动编辑'));return;}
   const refs=draft.evidence.filter(e=>e.field===k&&sources.some(s=>s.id===e.source));
   if(!refs.length){
    if(value!==before?.[k])row.append(el('small','建议 · 待确认'));
    return;
   }
   const citations=el('details');
   citations.append(el('summary','核对原文 · '+[...new Set(refs.map(e=>sources.find(s=>s.id===e.source)?.kind==='text'?'用户输入':'第 '+e.page+' 页'))].join('、')));
   for(const e of refs){
    const source=sources.find(s=>s.id===e.source);
    citations.append(el('small',source.kind==='text'?'用户输入':source.name+' · '+(source.kind==='image'?'图片识别，待核对':'第 '+e.page+' 页')),el('blockquote',e.quote));
   }
   if(k==='title'&&value.includes('|')&&!refs.some(e=>e.quote.includes(value.split('|').at(-1).trim())))row.append(el('small','英文拟译 · 待确认'));
   row.append(citations);
  }
  read();
  if(k==='body'&&draft.type==='ai_app'&&values[k]?.length>200){
   const expand=el('details','','studio-full');
   expand.open=matchMedia('(min-width: 721px)').matches;
   expand.append(el('summary','展开完整说明'),row);body.append(expand);
  }else body.append(row);
 }
 const foot=el('footer'),details=el('section','','studio-compare');
 function compare(undo,confirm=false){
  if(editor){notice('请先应用或取消当前字段的编辑。');editor.focus();return;}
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
 if(!state.saved)foot.append(open);
 if(state.saved&&target)foot.append(Object.assign(el('a','进入正式工作版','studio-working'),{href:'/workspace/'+encodeURIComponent(target.id)}));
 if(!state.saved&&before)foot.append(button('对比',()=>compare(false)));
 if(state.canRevert)foot.append(button('撤销修改',()=>act('edit',{revert:true})));
 if(state.canUndo)foot.append(button('撤销保存',()=>compare(true,true)));
 if(!state.saved)foot.append(button(target?'更新工作版…':'保存草稿…',()=>compare(false,true),'chat-primary'));
 card.append(body,details,foot);
 function pending(active){
  card.querySelector('.pending-edit')?.remove();
  if(active)header.after(el('p','有未应用的修改 · 仅暂存在本页，请继续编辑后应用或放弃。','pending-edit'));
  open.textContent=active?'继续编辑':'打开编辑';
  for(const control of card.querySelectorAll('button,select'))if(control!==open)control.disabled=active;
 }
 return {card,compact,compare,pending,editing:()=>!!editor};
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
