import {crc32,inflateRaw} from 'node:zlib';
import {promisify} from 'node:util';
import {decodeXML} from 'entities';
import {selectedPdf} from '../knowledge/extract.js';
import {presentationParts} from './office.js';

const inflate=promisify(inflateRaw);
const decode=(b:Buffer)=>new TextDecoder('utf-8',{fatal:true}).decode(b);
export const sourceLimit=5*1024*1024;
export type Segment={page:number;text:string;warnings:string[]};

export function selection(input:unknown):number[]{
 if(!Array.isArray(input)||!input.length||input.length>60||
    !input.every(n=>Number.isInteger(n)&&n>=1&&n<=1000000))return [];
 return [...new Set<number>(input)].sort((a,b)=>a-b);
}

// Read only presentation metadata and requested slides. Never follow external
// relationships or enumerate slide filenames as logical page numbers.
async function presentation(bytes:Buffer){
 const parts=presentationParts(bytes);
 async function xml(name:string){
   const part=parts?.get(name);
   if(!part||!part.size||part.size>2*1024*1024)throw Error('Invalid slide part');
   const raw=part.method===8?await inflate(part.data,{maxOutputLength:part.size}):part.data;
   if(raw.length!==part.size||crc32(raw)!==part.crc)throw Error('Invalid slide data');
   const text=decode(raw);
   if(/<!DOCTYPE|<!ENTITY|<!\[CDATA/i.test(text))throw Error('Unsupported XML');
   return text.replace(/<!--[\s\S]*?-->/g,'');
 }
 const rels=await xml('ppt/_rels/presentation.xml.rels');
 const links=new Map<string,string>();
 for(const [tag] of rels.matchAll(/<Relationship\s[^<>]*>/g)){
   const id=/\sId=["']([^"']+)["']/.exec(tag)?.[1];
   const file=/\sTarget=["'](?:\/ppt\/)?(slides\/slide\d+\.xml)["']/.exec(tag)?.[1];
   if(id&&file&&!/TargetMode=["']External/.test(tag))links.set(id,'ppt/'+file);
 }
 const order=Array.from((await xml('ppt/presentation.xml')).matchAll(/<p:sldId\s[^<>]*?\br:id=["']([^"']+)["']/g),m=>m[1]);
 const read=async(n:number)=>{
   const slide=await xml(links.get(order[n-1])||'');
   let text='';
   for(const m of slide.matchAll(/<a:t(?:\s[^<>]*)?>([^<]*)<\/a:t>|<\/a:p>|<a:br\b/g))
     text+=m[1]===undefined?'\n':decodeXML(m[1]);
   return {text,visual:/<(?:p:pic|p:graphicFrame|c:chart|a:blip|p:oleObj)\b/.test(slide)};
 };
 return {read,count:order.length};
}

export async function extractPages(bytes:Buffer,name:string,input:number[]):Promise<Segment[]>{
 const pages=selection(input);
 if(!pages.length||bytes.length>sourceLimit||!bytes.length)throw Error('Invalid selection');
 const ext=name.split('.').pop()?.toLowerCase();
 let remaining=60000;
 const result:Segment[]=[];
 let read:((n:number)=>Promise<{text:string;visual?:boolean;truncated?:boolean}>)|undefined;
 try{
   if(ext==='pdf'){
     const rows=await selectedPdf(bytes,pages);
     if(Array.isArray(rows))read=async n=>({...rows.find(row=>row.page===n)!,visual:true});
   }else if(ext==='pptx')read=(await presentation(bytes)).read;
   else if(ext==='txt'||ext==='md'){
     const text=decode(bytes);
     let start=0,number=1;
     read=async n=>{
       while(number<n&&start<=text.length){
         const end=text.indexOf('\f',start);
         start=end<0?text.length+1:end+1;number++;
       }
       const end=text.indexOf('\f',start);
       return {text:text.slice(start,end<0?undefined:end)};
     };
   }
 }catch{/* Keep original numbers for manual correction. */}
 for(const page of pages){
   const row:Segment={page,text:'',warnings:[]};
   result.push(row);
   if(!read){row.warnings.push(ext==='ppt'?'旧 PPT 无法转换，请另存为 PPTX 或按页补录。':'格式不支持或文件无法读取，请改传节选或补录。');continue;}
   try{
     const data=await read(page);
     row.text=data.text.slice(0,remaining).replaceAll('\0',' ').replace(/[\uD800-\uDFFF]/gu,'').trim();
     if(data.truncated||data.text.length>remaining)row.warnings.push('文字已截断，请单独重试本页或补录。');
     remaining-=row.text.length;
     if(!row.text)row.warnings.push('未提取到文字，可能是扫描页、空白或页码超出范围，请补录。');
     else if(data.visual||row.text.includes('�'))row.warnings.push('仅提取文字，图表或图片中的字可能缺失，请对照原页核实。');
   }catch{row.warnings.push('该页无法读取，请检查页码或按页补录。');}
 }
 return result;
}

// Whole-document capture rejects overflows rather than treating an excerpt as a complete document.
export async function wholeMaterial(bytes:Buffer,name:string){
 if(!bytes.length||bytes.length>20*1024*1024)throw Error('Invalid size');
 const ext=name.split('.').pop()?.toLowerCase();
 const rows:{page:number;text:string}[]=[];
 let total=0;
 function append(text:string){
  if(rows.length>=500||(total+=text.length)>240000)throw Error('Material too long');
  rows.push({page:rows.length+1,text:text.replaceAll('\0',' ').replace(/[\uD800-\uDFFF]/gu,'').trim()});
 }
 if(ext==='pdf'){
  const result=await selectedPdf(bytes,'all');
  if(!Array.isArray(result)||result.some(r=>r.truncated))throw Error('PDF unreadable or too long');
  for(const r of result)append(r.text);
 }else if(ext==='pptx'){
  const {count,read}=await presentation(bytes);
  if(count>500)throw Error('Too many slides');
  for(let page=1;page<=count;page++){
   let text='';
   try{text=(await read(page)).text;}catch{/* Explicitly report the unreadable slide below. */}
   append(text);
  }
 }else if(ext==='txt'||ext==='md'){
  if(bytes.length>4*240000)throw Error('Text too long');
  for(const part of decode(bytes).split('\f',501))append(part);
 }else throw Error('Unknown format');
 const pages=rows.filter(p=>p.text),skipped=rows.filter(p=>!p.text).map(p=>p.page);
 const warnings:string[]=[];
 if(ext==='pdf'||ext==='pptx')warnings.push('仅解析文字，图片、图表及排版可能影响识别，请核对引用。');
 if(skipped.length)warnings.push('未读到文字的页码为 '+skipped.join('、')+'，已跳过。');
 return {pages,skipped,pageCount:rows.length,warnings};
}
