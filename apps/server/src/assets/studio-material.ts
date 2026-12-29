import type {Source} from './studio-protocol.js';

// Text-layer fonts can use CJK radical code points that NFKC alone does
// not fold. Only repair spacing inside fragmented CJK runs, never codes,
// numeric data or Latin word boundaries.
export function pdfLine(line:string){
 const text=line.normalize('NFKC').replace(/⻘/g,'青').replace(/⻔/g,'门').trim();
 if(!/(?:\p{Script=Han}[ \t]+){2}\p{Script=Han}/u.test(text))return text;
 return text.replace(/(?<=[\p{Script=Han}，,。:;])[ \t]+(?=[\p{Script=Han}，,。:;!?])/gu,'')
  .replace(/(人员)(?=用(?:它|该|此|这个))/g,'$1,');
}

export const furniture=/^(?:page(?:\s+\d+(?:\s*(?:of|\/)\s*\d+)?)?|第\s*\d+\s*页)$/i;
export const appHeading=/^AI\s*App\s*[|:]\s*(.{2,70})$/i;
export const hiddenEntry=/(?:^|\n)(?:应用|使用|访问|系统|App)?入口[ :\t]*(?:\n\s*)?【(?:凭证|已遮蔽)】/i;

export function projection(source:Source,page:{page:number;text:string}){
 if(source.kind!=='file'||!source.name.toLowerCase().endsWith('.pdf'))return page.text;
 const lines=page.text.trim().split('\n').map(pdfLine);
 const numbered=furniture.test(lines[0]);
 if(numbered)lines.shift();
 const last=lines.at(-1)??'';
 // A bare count, a business ID or a zero in a table is not a page footer.
 if(furniture.test(last)||numbered&&/^0*\d{1,4}$/.test(last)&&Number(last)===page.page&&
    !/(?:总)?(?:数|数量|合计|金额|得分|编号)\s*:?$/.test(lines.at(-2)??''))lines.pop();
 return lines.join('\n');
}

// Only infer a ratio when a single rule explicitly names the denominator
// and a single adjacent example labels both like-unit counts unambiguously.
export function workedRate(text:string){
 const rules=[...text.matchAll(/按([\p{Script=Han}]{2,14}?)(人|件|次|单|笔|条|个|份|户|家|台|张)数(?:来)?计算((?:[一二三四五六七八九十百\d]+[日天周月])?([\p{Script=Han}]{2,12}?)率)/gu)];
 if(rules.length!==1)return;
 const [rule,base,unit,topic,part]=rules[0];
 const samples=text.slice(rules[0].index!+rule.length).split(/\n\s*\n/)[0].split(/[。\n;!?]/).filter(v=>/示例|算例|举例|例如/.test(v));
 if(samples.length!==1||samples[0].length>250||/%|(?:上|前)(?:周|月|期)|约|不足|超过|万/.test(samples[0]))return;
 const clauses=samples[0].replace(/(\d),(?=\d{3}\b)/g,'$1').split(',');
 function number(label:string){
  const matches=clauses.filter(c=>c.includes(label));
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
 return {topic,base,sample:samples[0],formula:value+' ÷ '+total+' = '+Number(percent.toFixed(2))+'%'};
}
