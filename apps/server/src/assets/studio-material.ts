import type {AnswerCheck,Source} from './studio-protocol.js';

// Text-layer fonts can use CJK radical code points that NFKC alone does
// not fold. Only repair spacing inside fragmented CJK runs, never codes,
// numeric data or Latin word boundaries.
export function pdfLine(line:string){
 const text=line.normalize('NFKC').replace(/⻘/g,'青').replace(/⻔/g,'门').replace(/⻓/g,'长').replace(/⻚/g,'页').trim();
 if(!/(?:\p{Script=Han}[ \t]+){2}\p{Script=Han}/u.test(text))return text;
 // A numbered row may have a letterspaced heading followed by plain prose.
 if(/^\d{1,3}\s/.test(text))return text.replace(/(?:\p{Script=Han}[ \t]+){2,}\p{Script=Han}(?!\p{Script=Han})/gu,run=>run.replace(/\s/g,''));
 return text.replace(/(?<=[\p{Script=Han}，,。:;])[ \t]+(?=[\p{Script=Han}，,。:;!?])/gu,'')
  .replace(/(人员)(?=用(?:它|该|此|这个))/g,'$1,');
}

export const furniture=/^(?:page(?:\s+\d+(?:\s*(?:of|\/)\s*\d+)?)?|第\s*\d+\s*页)$/i;
export const appHeading=/^AI\s*App\s*[|:]\s*(.{2,70})$/i;
export const hiddenEntry=/^(?:应用|使用|访问|系统|操作|登录|服务|启动|App)?入口[ :\t]*(?:\n\s*)?【(?:凭证|已遮蔽)】[ \t]*$/im;

// Isolated numbers can also be data cells. Protect labelled counts, identifiers,
// step markers and values with units even when they coincide with a page number.
const cell=/(?:倒数|倒计时|倒序|顺位|代码表|数据表|编号表|年份|年度|读数|数|量|率|合计|总计|金额|得分|编号|号码|序号|型号|批次|批号|代号|编码|代码|等级|步骤|工序|顺序|版本|款式|人数|页数|[:=]|[A-Za-z][-#])\s*$/i;
const numeric=/^\d{1,4}$/;
function dataCell(lines:string[],i:number){
 return cell.test(lines[i-1]??'')||/^(?:号|件|个|台|套|人|批|箱|张|次|元|%|步|级|kg|km|ms)(?:\s|$)/i.test(lines[i+1]??'');
}
function margin(line:string){
 return line.length>=2&&line.length<=100&&!/[\d。!?:,;=【】%]|仅限|限制|不得|必须|严禁|禁止|不可|不能|只供|仅供|需经|务必|须经|上限|下限|最多|至少|不超过|不低于/.test(line)&&!cell.test(line)&&
  !numeric.test(line)&&!appHeading.test(line);
}

// A detached reverse index immediately below a contents heading is
// redundant only when the same numbers label the entries that follow it.
function contentsIndex(lines:string[]){
 const start=lines.findIndex(s=>/^(?:目录|章节目录|内容目录|章节导航|contents)$/i.test(s))+1;
 if(!start)return;
 const count=Number(lines[start]);
 if(!Number.isInteger(count)||count<3||count>9)return;
 for(let i=0;i<count;i++){
  if(lines[start+i]!=='0'+(count-i))return;
 }
 for(let i=0;i<count;i++){
  const entry=lines[start+count+i]?.match(/^(\d{1,2})[、.)\s]+[^\d\s]/);
  if(!entry||Number(entry[1])!==i+1){
   // With an explicit contents heading but no matching numbered list,
   // preserve every value in one compact row rather than guessing.
   lines.splice(start,count,lines.slice(start,start+count).join(' '));
   return;
  }
 }
 lines.splice(start,count);
}

// Compare only corresponding edges of this PDF. A running title and a page
// marker need not be on the same line, and extraction order may be reversed.
export function projectedPages(source:Source){
 if(source.kind!=='file'||!source.name.toLowerCase().endsWith('.pdf'))return source.pages;
 const heads=new Map<string,number>(),feet=new Map<string,number>();
 const pages=source.pages.map(({page,text})=>{
  const lines=text.trim().split('\n').map(pdfLine);
  const marker=furniture.test(lines[0]);
  if(marker)lines.shift();
  const top=(lines[0]??'').replace(/^page\s+\d{1,4}(?=\s|[|:/]|$)/i,'PAGE #');
  const last=lines.at(-1)??'';
  const numbered=last.match(/^(?:(.{2,100}?)\s+)?(\d{1,4})$/);
  const counter=numbered&&!cell.test(numbered[1]??'')&&(numbered[1]||!dataCell(lines,lines.length-1))
   ?Number(numbered[2]):undefined;
  // A separate PAGE label can sit between the repeated imprint and its
  // number. The label alone is never proof that the preceding text is noise.
  const detached=counter!==undefined&&numeric.test(last)&&/^page$/i.test(lines.at(-2)??'');
  const stem=counter===undefined?last:numbered?.[1]??lines.at(detached?-3:-2)??'';
  if(margin(top)&&(marker||/^page(?:\s+|[|/])/i.test(top)||/\s[|/·]\s/.test(top)))heads.set(top,(heads.get(top)??0)+1);
  if(margin(stem)&&(counter!==undefined||/\s[|/·]\s/.test(stem)))feet.set(stem,(feet.get(stem)??0)+1);
  return {page,lines,marker,top,last,counter,detached,stem};
 });
 const reversed=pages.length>=2&&pages.every((p,i)=>p.counter===pages.length-i);
 const badges:{lines:string[];index:number;token:string}[]=[];
 for(const {lines,page,marker,top,last,counter,detached,stem} of pages){
  const running=(heads.get(top)??0)>1&&!lines.some((l,i)=>i>0&&l.startsWith(top)&&l.length>top.length);
  if(running)lines.shift();
  const paged=marker||running;
  const footer=(feet.get(stem)??0)>1;
  if(furniture.test(last))lines.pop();
  else if(counter!==undefined&&(counter===page||reversed)&&(paged||footer||detached)){
   if(numeric.test(last)){
    lines.pop();
    if(detached)lines.pop();
    if(footer)lines.pop();
   }else if(footer)lines.pop();
  }else if(counter===undefined&&footer)lines.pop();
  contentsIndex(lines);
  // Only consider isolated, zero-padded markers inside a decorated page.
  // Textual step numbers (01. / 02 …), ascending lists and single values stay.
  if(paged)lines.forEach((token,index)=>{
   if(/^0\d{1,2}$/.test(token)&&Number(token)>0&&!numeric.test(lines[index-1]??'')&&!dataCell(lines,index)&&
      lines[index+1]&&!/^\d/.test(lines[index+1]))badges.push({lines,index,token});
  });
 }
 if(reversed&&badges.length>=3&&badges[0].lines!==badges.at(-1)!.lines&&
    badges.every(({token},i)=>token.length===badges[0].token.length&&Number(token)===badges.length-i)){
  for(const {lines,index} of badges.reverse())lines.splice(index,1);
 }
 return pages.map(({page,lines})=>({page,text:lines.join('\n')}));
}

// A substring of a negated label is not evidence for the positive metric.
// Keep meaningful qualifiers; only a leading period can be omitted on follow-up.
export function mentions(text:string,term:string){
 if(!term)return false;
 let from=0;
 for(;;){
  const i=text.indexOf(term,from);
  if(i<0)return false;
  if(!i||!/[不未非无]/.test(text[i-1]))return true;
  from=i+term.length;
 }
}
function sameMetric(label:string,topic:string){
 return label===topic||label.replace(/^[一二三四五六七八九十百\d]+[日天周月]/,'')===topic;
}

// Only infer a ratio when a single rule explicitly names the denominator
// and a single adjacent example labels both like-unit counts unambiguously.
export function workedRate(text:string,topic?:string){
 const rules=[...text.matchAll(/按([\p{Script=Han}]{2,14}?)(人|件|次|单|笔|条|个|份|户|家|台|张)数(?:来)?计算((?:[一二三四五六七八九十百\d]+[日天周月])?([\p{Script=Han}]{2,12}?)率)/gu)];
 const matches=topic?rules.filter(m=>sameMetric(m[3],topic)):rules;
 if(matches.length!==1)return;
 const [rule,base,unit,metric,part]=matches[0];
 const next=rules[rules.indexOf(matches[0])+1];
 const samples=text.slice(matches[0].index!+rule.length,next?.index).split(/\n\s*\n/)[0].split(/[。\n;!?]/).filter(v=>/示例|算例|举例|例如/.test(v));
 if(samples.length!==1||samples[0].length>250||/%|(?:上|前)(?:周|月|期)|约|不足|超过|万/.test(samples[0]))return;
 const clauses=samples[0].replace(/(\d),(?=\d{3}\b)/g,'$1').split(',');
 function number(label:string){
  const matches=clauses.filter(c=>mentions(c,label));
  if(matches.length!==1)return;
  const segment=matches[0].split(label);
  // Substring matches such as 合格 in 不合格 invert the metric.
  if(segment.length!==2||!/^\s*(?:(?:演示)?(?:算例|示例|举例|例如)(?:为|:)?\s*)?(?:[一二三四五六七八九十百\d]+[天日周月]内)?\s*$/.test(segment[0]))return;
  const count=segment[1].match(/^\s*(?:为|共|有|:)?\s*(\d+)\s*(.)\s*$/u);
  if(count?.[2]===unit)return Number(count[1]);
 }
 const total=number(base),value=number(part);
 if(!total||value===undefined||!Number.isSafeInteger(total)||value>total||base.includes(part))return;
 const percent=value/total*100;
 if(Math.abs(percent*100-Math.round(percent*100))>1e-7)return;
 return {topic:metric,base,sample:samples[0],formula:value+' ÷ '+total+' = '+Number(percent.toFixed(2))+'%'};
}

type Passage={source:string;page:number;text:string};
const ordinal=/第\s*(\d{1,3}|[一二两三四五六七八九十])\s*(?:个|项|道)?(?:环节|步骤|阶段|流程|工序|操作)/;
const readings=/(?<![\d.+-])(-?\d+(?:\.\d+)?)\s*(°C|度|℃|分贝|%|米|秒)\s*(?:正好|恰好|持续|连续|保持|达到|满|达|了|\s)*(\d+(?:\.\d+)?)\s*(秒钟?|分钟|小时)/gi;
export function refersToMaterial(text:string){
 return ordinal.test(text)&&/谁|什么|哪|怎么|如何|[?？]/.test(text)||
  !!text.match(readings)&&/[?？]|呢|是否|会不会/.test(text)||
  /率.{0,10}(?:怎么|如何|怎样|是多少|有多少|为何|计算方法|计算口径|计算公式|分[母子]是)/.test(text);
}

function compareReadings(text:string,question:string){
 const cases=[...question.matchAll(readings)];
 if(!cases.length||cases.length>8)return;
 const rules=[...text.matchAll(/(高于|超过|大于|低于|小于|不低于|不高于)\s*(-?\d+(?:\.\d+)?)\s*(°C|度|℃|分贝|%|米|秒)\s*(?:连续|持续)(?:满|达到|至少|达)?\s*(\d+(?:\.\d+)?)\s*(秒钟?|分钟|小时)\s*才(?:会)?(?:触发|发出|预警|报警|告警|提醒)/gi)];
 if(rules.length!==1)return;
 const [,op,n,unit,duration,period]=rules[0];
 const normalize=(v:string)=>v.toLowerCase().replace(/度|℃/g,'°c').replace('秒钟','秒');
 if(cases.some(c=>normalize(c[2])!==normalize(unit)||normalize(c[4])!==normalize(period)))return;
 const checks=cases.map(([label,value,,time])=>{
  const x=Number(value),bound=Number(n);
  const meets=op==='不低于'?x>=bound:op==='不高于'?x<=bound:/低于|小于/.test(op)?x<bound:x>bound;
  return label+'：'+(meets&&Number(time)>=Number(duration)?'触发':'不触发');
 });
 return '按本页所列条件，'+checks.join('；')+'。';
}

// For a table split across rows require the denominator's label as well as
// matching units, a unique count and the printed percentage on the same page.
function tableRatio(lines:string[],topic:string){
 const matching=lines.filter(s=>mentions(s,topic)&&s.includes('%'));
 if(matching.length!==1)return;
 const row=matching[0];
 const part=row.match(/([\p{Script=Han}]{2,10}?)(人|件|次|单|笔|条|个|份|户|家|台|张|批)(?:次|数)?中(?:有|共|为)?\s*(\d+)\s*\2(?!\d)/u);
 const rate=row.match(/(\d+(?:\.\d+)?)%/);
 const metric=row.split(/[，,;。]/).find(s=>s.includes('%'));
 if(!metric||!mentions(metric,topic))return;
 if(!part||!rate||row.split('%').length!==2)return;
 const totals=lines.flatMap(line=>[...line.matchAll(/([\p{Script=Han}]{2,14})\s*(\d+)\s*(人|件|次|单|笔|条|个|份|户|家|台|张|批)/gu)])
  .filter(m=>m[1]===part[1]&&m[3]===part[2]);
 if(totals.length!==1)return;
 const total=Number(totals[0][2]),value=Number(part[3]);
 if(!total||!Number.isSafeInteger(total)||value>total||Math.abs(value/total*100-Number(rate[1]))>1e-7)return;
 return '以'+part[1]+'数量为分母，'+value+' ÷ '+total+' = '+rate[0]+'。';
}

// Both operands must be defined literally by the same ratio, followed by
// one unambiguous pair of like counts. Never infer a complementary metric.
function definedRatio(text:string,topic:string){
 const rules=[...text.matchAll(/(?:^|[。\n])\s*([\p{Script=Han}]{2,16}率)(?:为|是|:)\s*([\p{Script=Han}]{2,14}?)(批次|[件人台份张笔条户个单]数)\s*除以\s*([\p{Script=Han}]{2,14}?)\3[。;][ \t]*\n?[ \t]*([^。;\n]{5,100})(?=[。;\n]|$)/gu)]
  .filter(m=>sameMetric(m[1],topic));
 if(rules.length!==1)return;
 const [quote,,part,unit,total,sample]=rules[0];
 if(part===total)return;
 const pair=sample.split(',').map(v=>v.trim().match(/^([\p{Script=Han}]{2,14})\s*(\d+)\s*(.)$/u));
 if(pair.length!==2||pair.some(m=>m?.[3]!==unit[0]))return;
 const n=Number(pair.find(m=>m?.[1]===part)?.[2]),d=Number(pair.find(m=>m?.[1]===total)?.[2]);
 if(!Number.isSafeInteger(n)||!Number.isSafeInteger(d)||!d||n>d)return;
 const rate=100*n/d;
 if(Math.abs(rate*100-Math.round(rate*100))>1e-7)return;
 return {answer:n+' ÷ '+d+' = '+Number(rate.toFixed(2))+'%。',quote:quote.replace(/^[。\s]+/,'')};
}

export function structuredAnswer(question:string,topic:string,pages:Passage[]):AnswerCheck|undefined{
 const index=question.match(ordinal)?.[1];
 const results:AnswerCheck[]=[];
 for(const {source,page,text} of pages){
  const lines=text.split('\n').filter(Boolean);
  let answer='',calculated=false,quote='';
  if(index){
   const n=Number(index)||'零一二三四五六七八九十'.indexOf(index.replace('两','二'));
   const items=lines.map(s=>s.match(/^(\d{1,3})(?:[.)、]|\s+)\s*(.+)/)).filter(m=>!!m);
   if(items.length<2||items.some((item,i)=>Number(item[1])!==i+1))continue;
   quote=items[n-1]?.[2]??'';
   if(!quote||/谁|哪位/.test(question)&&!/签字|签名|签署|批准|审批|负责|确认|审核/.test(quote))continue;
   answer='第 '+n+' 项的原文如下。';
  }else{
   const metric=topic.endsWith('率')&&topic.length>=3;
   const defined=metric?definedRatio(text,topic):undefined;
   const ratio=defined?.answer||(metric?tableRatio(lines,topic):undefined);
   calculated=!!ratio;
   answer=ratio||compareReadings(text,question)||'';
   if(!answer)continue;
   quote=defined?.quote??lines.filter(l=>!l.includes('【')).join('\n');
   if(quote.length>1000)continue;
  }
  results.push({text:answer+'\n材料 '+source.slice(1)+' 第 '+page+' 页 · '+quote,refs:[{source,page}],calculated});
 }
 if(results.length===1)return results[0];
 if(results.length>1)return {text:'多页材料都可能匹配，请指定材料和页码。',refs:[],calculated:false};
}
