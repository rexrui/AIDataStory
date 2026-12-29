import {TextSelection} from '@tiptap/pm/state';
import {canSplit} from '@tiptap/pm/transform';
import {closeHistory} from '@tiptap/pm/history';

// A legacy paragraph may represent the entire document. Split only the hard
// breaks bordering or inside the affected lines, in one undoable transaction.
export function formatLines(editor,level){
 const {doc,selection,schema,tr}=editor.state;
 if(!(selection instanceof TextSelection))return;
 const {from,to,empty}=selection;
 const target=level?schema.nodes.heading:schema.nodes.paragraph;
 const attrs=level?{level}:null;
 const boundaries=new Set(),lines=[];
 doc.nodesBetween(from,to,(node,pos)=>{
  if(!node.isTextblock)return;
  if(!['paragraph','heading'].includes(node.type.name))return false;
  const start=pos+1,end=start+node.content.size;
  if(!empty&&(to<=start||from>end))return false;
  const breaks=[];
  node.forEach((child,offset)=>{if(child.type.name==='hardBreak')breaks.push(start+offset);});
  let line=start;
  for(const last of [...breaks,end]){
   if(from<=last&&(empty?from>=line:to>line)){
    lines.push(line);
    if(line>start)boundaries.add(line-1);
    if(last<end)boundaries.add(last);
   }
   line=last+1;
  }
  return false;
 });
 if(!lines.length)return;
 closeHistory(tr);
 for(const at of [...boundaries].reverse()){
  tr.delete(at,at+1);
  if(!canSplit(tr.doc,at))return;
  tr.split(at);
 }
 // Map offsets across the br -> block boundary replacements, keeping the
 // cursor on the original side of a break and retaining selection direction.
 const map=p=>tr.mapping.map(p,boundaries.has(p)?-1:1);
 for(const line of lines){
  const at=map(line);
  tr.setBlockType(at,at,target,attrs);
 }
 tr.setSelection(TextSelection.create(tr.doc,map(selection.anchor),map(selection.head)));
 editor.view.dispatch(tr.scrollIntoView());
 editor.view.focus();
}

export function selectionTools(editor,toolbar,button,container=document.body){
 const bar=document.createElement('div');
 bar.className='line-tools';bar.hidden=true;
 bar.setAttribute('role','group');bar.setAttribute('aria-label','选区快捷格式');
 for(const action of ['粗体','斜体','下划线']){
  const source=toolbar.querySelector('[title="'+action+'"]');
  const control=button('选区'+action,action,()=>source.click());
  control.replaceChildren(source.firstChild.cloneNode(true));bar.append(control);
 }
 for(const [level,label] of ['正文','H1','H2','H3'].entries()){
  bar.append(button('选区'+label,label,()=>formatLines(editor,level)));
 }
 container.append(bar);
 let frame;
 function position(){
  const range=editor.view.root.getSelection?.()??window.getSelection();
  bar.hidden=true;
  if(!range?.rangeCount||range.isCollapsed||!editor.view.hasFocus()||
   !editor.view.dom.contains(range.anchorNode)||!editor.view.dom.contains(range.focusNode))return;
  const rect=range.getRangeAt(0).getBoundingClientRect();
  if(rect.bottom<0||rect.top>innerHeight||!rect.height)return;
  bar.hidden=false;
  const top=rect.top-bar.offsetHeight-9;
  bar.style.top=(top>6?top:Math.min(innerHeight-bar.offsetHeight-6,rect.bottom+9))+'px';
  bar.style.left=Math.max(6,Math.min(innerWidth-bar.offsetWidth-6,rect.left+(rect.width-bar.offsetWidth)/2))+'px';
  for(const [i,key] of ['bold','italic','underline','paragraph',1,2,3].entries()){
   bar.children[i].setAttribute('aria-pressed',String(typeof key==='string'?editor.isActive(key):editor.isActive('heading',{level:key})));
  }
 }
 const schedule=()=>{cancelAnimationFrame(frame);frame=requestAnimationFrame(position);};
 const stop=new AbortController();
 for(const event of ['selectionchange','scroll','resize','focusin','focusout'])window.addEventListener(event,schedule,{capture:true,signal:stop.signal});
 editor.on('transaction',schedule);
 editor.on('destroy',()=>{stop.abort();cancelAnimationFrame(frame);bar.remove();});
}
