import {wholeMaterial} from './material-pages.js';
import {Invalid,field,mask,Redactions,segments,type Method,type Segment} from './extract-review.js';

export type Material=Awaited<ReturnType<typeof wholeMaterial>>;
export async function readMaterial(data:Record<string,unknown>,redactions:Redactions):Promise<Material>{
 const text=field(data.text,240000);
 if(text&&(data.filename||data.data))throw new Invalid('请一次发送一份材料。');
 const filename=text?'message.txt':field(data.filename,255);
 const encoded=text?'':field(data.data,27962028);
 if(!text&&(!/\.(pdf|pptx|txt|md)$/i.test(filename)||!encoded||/[^a-zA-Z0-9+/=]/.test(encoded)))throw new Invalid('请发送 PDF、PPTX、TXT、Markdown 或文字。');
 let result:Material;
 try{
  result=await wholeMaterial(text?Buffer.from(text):Buffer.from(encoded,'base64'),filename);
 }catch{
  throw new Invalid('无法完整解析。请检查文件是否加密、受损或超出 20 MiB、500 页、24 万字限制，文字文件请使用 UTF-8。');
 }
 if(!result.pages.length)throw new Invalid('未读到文字。扫描件请先识别文字或粘贴正文。');
 // Mask before partitioning so labelled sensitive terms on distant pages are removed together.
 return {...result,pages:segments(result.pages,true,redactions)};
}

export function partition(pages:Segment[]){
 const chunks:Segment[][]=[];
 let chunk:Segment[]=[],remaining=40000;
 for(const {page,text} of pages){
  let from=0;
  while(from<text.length){
   if(chunk.length>=60||remaining<text.length-from&&chunk.length){
    chunks.push(chunk);chunk=[];remaining=40000;
   }
   let end=Math.min(text.length,from+remaining);
   if(end<text.length&&/[\uD800-\uDBFF]/.test(text[end-1]))end--;
   chunk.push({page,text:text.slice(from,end)});
   remaining-=end-from;
   from=end;
  }
 }
 if(chunk.length)chunks.push(chunk);
 return chunks;
}

// Extract short task phrases, never verbatim paragraphs. Keep evidence separate from the saved steps.
const verbs=/分析|梳理|提取|复核|核对|生成|计算|明确|确认|设计|配置|验证|输出|评估|整理|对齐|筛选|对比|检查|记录|汇总|识别|拆解|制定|收集|定义|优化|执行|建立|总结|选择|澄清|匹配|圈选|复盘|校验|拆分|拆包|挖掘|分配|审核|沉淀|推进|锁定|追溯|核查/;
function action(phrase:string){
 if(/核对|校验|验证|确认|复核|检查|核查/.test(phrase))return phrase+'，对照预期逐项标出差异，列出需重新确认的条件。';
 if(/分析|评估|复盘|对比|计算|统计/.test(phrase))return phrase+'，写明指标口径、对照基准、主要差异和依据。';
 if(/澄清|梳理|明确|拆解|锁定/.test(phrase))return phrase+'，将目标、约束和未确认的问题分别列出。';
 if(/筛选|圈选|匹配|拆分|拆包/.test(phrase))return phrase+'，记录采用的规则和命中范围，抽样检查遗漏与重复。';
 return phrase+'，记录产出及其对应的输入条件。';
}
function outline({page,text}:Segment){
 const phrases=[...new Set(text.replace(/【[^】]+】/g,'。').split(/[。！？；\n,，:：;·•]/).flatMap(s=>s.length<=40?[s]:s.match(/.{1,36}/gu)??[]).map(s=>s.trim().replace(/^[\d.、★\s]+/,'')).filter(s=>
  s.length>=2&&s.length<=40&&/[\p{L}]/u.test(s)&&!/[【】@<>“”「」"'‘’=]|公司|集团|企业|客户|平台|项目|专用|^(?:PAGE|例|例如|某|http)/i.test(s)))];
 const heading=phrases.find(s=>s.length>=4&&s.length<=36&&!/\s.*\s/.test(s));
 const tasks=[...new Set(phrases.filter(s=>s!==heading).flatMap(s=>s.split(/\s+|\|/)).filter(s=>verbs.test(s)&&s.length>=4))];
 return {page,heading,tasks,phrases};
}
export function localMethods(pages:Segment[],request:string,previous?:Method){
 const title=/(?:命名为|改名为|标题改为|叫做|改成标题|改成名字)[\s“「]*([^”」。\n,，]{2,60})/.exec(request)?.[1];
 if(previous){
  const steps=/精简|简短|缩短/.test(request)?previous.steps.slice(0,2):previous.steps;
  const output=/(?:产出|输出)(?:改成|改为|为)[“「]?([^”」。\n]{2,120})/.exec(request)?.[1];
  return [{...previous,steps,title:title?title+' | Action Checklist':previous.title,output:output||previous.output}];
 }
 const sections=pages.map(outline);
 const limit=/精简|简短/.test(request)?2:5;
 const focus=request.match(/[\p{Script=Han}]{2,}/gu)?.flatMap(x=>Array.from(x.slice(1),(_,i)=>x.slice(i,i+2)))??[];
 const score=(s:ReturnType<typeof outline>)=>Math.min(s.tasks.length,10)+(s.heading?.includes('-')?15:0)+(focus.some(term=>s.heading?.includes(term))?100:0);
 let selected=sections.filter(s=>s.heading&&s.tasks.length>=2).sort((a,b)=>score(b)-score(a)).slice(0,title?1:3);
 if(!selected.length){
  const first=sections.find(s=>s.phrases.length);
  if(!first)throw new Invalid('未找到可引用的短句，请补充操作描述或分行整理材料。');
  selected=[{...first,tasks:[...new Set(sections.flatMap(s=>s.heading&&verbs.test(s.heading)?[s.heading,...s.tasks]:s.tasks.length?s.tasks:s.phrases))].slice(0,limit)}];
 }
 return selected.map(s=>{
  const topic=mask(title||s.heading?.split(/[-—]/).filter(Boolean).at(-1)||s.tasks[0]).trim();
  const steps=s.tasks.slice(0,limit).map(quote=>({
   page:pages.some(p=>p.page===s.page&&p.text.includes(quote))?s.page:pages.find(row=>row.text.includes(quote))!.page,
   quote,action:action(quote)
  }));
  return {title:topic+' | Action Checklist',purpose:'围绕「'+topic+'」整理执行步骤，明确每一步的结果与核验依据。',input:topic+'的目标、可用数据、限制条件和验收标准',steps,
   output:'交付「'+topic+'」执行记录，包括关键结果、差异和后续动作。',checks:'对照目标核验各步结果，注明数据缺口和待确认项。',limits:'依据材料中的短句整理，使用前请核实上下文和适用条件。'};
 });
}
