export type Segment={page:number;text:string};
export type Step={action:string;page:number;quote:string};
export type Method={title:string;purpose:string;input:string;steps:Step[];output:string;checks:string;limits:string};
export type Trial={industry:string;input:string;steps:string[];output:string;confirmed:boolean};
export class Invalid extends Error{}
export const record=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
export function field(v:unknown,max=800){
 if(v===undefined||v===null)return '';
 if(typeof v!=='string'||v.length>max||v.includes('\0'))throw new Invalid('字段格式或长度不符');
 return v.trim();
}

// Conservatively hide labelled values up to the next field boundary, including
// free-form customer names. The author also sees and approves the exact result.
const labelled=/(?:客户(?:名称|名)?|甲方|乙方|公司名称|项目代号|报价|含税价|合同额|金额|预算|人员|姓名|联系人|负责人|经办人|顾问|员工|电话|邮箱|核对码|密码|密钥|凭证|口令|令牌|customer|client|contact|owner|price|budget|bearer|password|authorization|api[ _-]?key|secret|token)(?:\s*(?:是|为|[:=])\s*|[ \t]*[\n\r\f\u2028\u2029]\s*)([^,;。\r\n\f\u2028\u2029]+)/gi;
const normalize=(value:string)=>value.normalize('NFKC').replace(/\p{Cf}/gu,'').replaceAll('⻔','门').replaceAll('⻅','见');
export function mask(value:string){
 return normalize(value)
  .replace(/-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi,'【凭证】')
  .replace(labelled,'【已遮蔽】')
  .replace(/(?:客户|甲方|乙方|联系人|负责人|报价|预算|人员(?!(?:审核|复核|确认)(?:[。；，,.\s]|$)|(?:可以|负责|应当|需要|必须|可按|可在|可将|通过|根据)(?:收窄|调整|审核|复核|确认|查看|选择|设置|执行|处理|使用|管理|操作))|姓名|核对码|密码|密钥|凭证|口令|令牌|Bearer\s+)[ \t]*[^,;。\s】]{1,150}/gi,'【已遮蔽】')
  .replace(/[\p{Script=Han}A-Za-z0-9]{2,35}(?:有限公司|集团|股份公司|公司)|[\p{Script=Han}]{1,3}(?:先生|女士|经理|总监)/gu,'【名称】')
  .replace(/(?:https?:\/\/|www\.)[^\s,;。]+|[\w.+-]{1,128}@[\w.-]{1,128}\.[a-z]{2,}|(?:ads_|gh[pousr]_|github_pat_|sk-|AKIA|eyJ)[\w.=-]+|[a-z0-9_-]{24,}/gi,'【凭证】')
  .replace(/(?:[$¥€]|人民币|USD|CNY)\s*[\d,.]+万?|\d[\d,.]{0,30}\s*(?:万元?|亿元?|元|美元|人民币)|(?:\+?86[- ]?)?1[3-9](?:[- ]?\d){9}|\d{7,}[Xx]?/gi,'【数据】');
}
// Only the in-memory, session-bound capture keeps this bounded dictionary.
// Copy it for each edit so concurrent revisions never mutate their parent.
export class Redactions{
 private terms:Set<string>;
 private pattern?:RegExp;
 constructor(parent?:Redactions){this.terms=new Set(parent?.terms);}
 learn(text:string){
  for(const match of normalize(text).matchAll(labelled)){
   const value=match[1].trim();
   if(!value)continue;
   if(value.length>512)throw new Invalid('敏感字段过长，请先清理选段。');
   this.terms.add(value);
   this.pattern=undefined;
   if(this.terms.size>100)throw new Invalid('敏感字段过多，请先清理选段。');
  }
 }
 // End a role list at the structured audience boundary. Keep the original
 // cross-line and cross-field checks for explicit labels and credentials.
 learnFields(values:Record<string,string>){
  const parts=Object.entries(values).map(([key,value])=>
   key==='audience'&&/[^\s]人员\s*$/.test(value)?value+'。':value);
  const filled=parts.filter(v=>v.trim());
  for(const [i,value] of filled.entries()){
   this.learn(value);
   if(i+1<filled.length)this.learn(value+'\n'+filled[i+1]);
  }
 }
 clean(text:string){
  if(!this.terms.size)return mask(text);
  if(!this.pattern){
   const literals=[...this.terms].sort((a,b)=>b.length-a.length).map(term=>term.replace(/[.*+?^$(){}|[\]\\]/g,'\\$&'));
   this.pattern=new RegExp(literals.join('|'),'gu');
  }
  return mask(normalize(text).replace(this.pattern,'【已遮蔽】'));
 }
 method(m:Method):Method{
  return {title:this.clean(m.title),purpose:this.clean(m.purpose),input:this.clean(m.input),
   output:this.clean(m.output),checks:this.clean(m.checks),limits:this.clean(m.limits),
   steps:m.steps.map(s=>({...s,action:this.clean(s.action),quote:this.clean(s.quote)}))};
 }
}
export function segments(input:unknown,whole=false,redactions=new Redactions()):Segment[]{
 const limit=whole?240000:60000;
 if(whole&&Array.isArray(input)&&input.length>500)throw new Invalid('文件超过 500 页');
 if(!Array.isArray(input)||!input.length||(!whole&&input.length>60))throw new Invalid('请选择 1 至 60 页');
 const seen=new Set<number>();
 let total=0;
 const pages=input.map(item=>{
  const {page,text}=record(item),raw=field(text,limit);
  if(typeof page!=='number'||!Number.isSafeInteger(page)||page<1||page>1000000||seen.has(page)||!raw)throw new Invalid('请检查原页号和文字，页号不能重复');
  if((total+=raw.length)>limit)throw new Invalid(whole?'材料超过 24 万字，请分批处理':'选段超过六万字，请分批处理');
  seen.add(page);
  return {page,text:raw};
 });
 // Learn across page boundaries before partitioning, without moving evidence.
 redactions.learn(pages.map(p=>p.text).join('\n'));
 return pages.map(p=>({...p,text:redactions.clean(p.text)}));
}
const clean=(v:unknown,max?:number)=>mask(field(v,max));
export function methodOf(input:unknown):Method{
 const m=record(input),steps=Array.isArray(m.steps)?m.steps:[];
 if(steps.length>12||!Object.keys(m).some(k=>['title','purpose','steps','input','output'].includes(k)))throw new Invalid('候选格式不符');
 return {title:clean(m.title,120),purpose:clean(m.purpose),input:clean(m.input),output:clean(m.output),checks:clean(m.checks),limits:clean(m.limits),
  steps:steps.map(item=>{
   const step=record(item);
   return {action:clean(step.action),page:Number.isSafeInteger(step.page)?Number(step.page):0,quote:clean(step.quote)};
  })};
}
export function trialOf(input:unknown):Trial{
 const t=record(input);
 return {industry:clean(t.industry,80),input:clean(t.input),output:clean(t.output),confirmed:t.confirmed===true,
  steps:Array.isArray(t.steps)?t.steps.slice(0,12).map(s=>clean(s)):[]};
}
export function review(m:Method,pages:Segment[],trial?:Trial){
 const missing:string[]=[];
 const required=(v:string,name:string)=>{
  if(!v||/^(?:无|未知|缺失|暂缺|待补.*|不详|N\/A|TBD|[-…]+)$/i.test(v))missing.push('请补充'+name);
 };
 required(m.title,'名称');required(m.purpose,'用途');required(m.input,'输入');required(m.output,'产出');required(m.checks,'检查项');
 if(!m.steps.length)missing.push('请补充方法步骤');
 m.steps.forEach((step,i)=>{
  required(step.action,'第 '+(i+1)+' 步操作');
  if(step.quote.length<2||!/[\p{L}\p{N}]/u.test(step.quote)||!pages.some(p=>p.page===step.page&&p.text.includes(step.quote)))missing.push('第 '+(i+1)+' 步需对应已选页的原句');
 });
 if(trial){
  required(trial.industry,'另一行业');required(trial.input,'试填输入');required(trial.output,'实际产出');
  m.steps.forEach((_,i)=>required(trial.steps[i]||'','第 '+(i+1)+' 步试填结果'));
  if(!trial.confirmed||trial.input===trial.output||trial.output===m.output||
     /无法(?:产出|完成|验证)|未通过|不适用|失败|依赖原|缺少数据/.test(JSON.stringify(trial))||
     m.steps.some((s,i)=>trial.steps[i]===s.action)||pages.some(p=>trial.industry&&p.text.includes(trial.industry)))
   missing.push('请改用另一行业的独立样例，逐步核对产出');
 }
 if(/【(?:凭证|已遮蔽|名称|数据)】|\[\[|原客户|原项目|内部专用|仅限本公司/.test(JSON.stringify([m,trial])))missing.push('请移除敏感残留、专属依赖或引用标记');
 return missing;
}
export function renderBody(m:Method){
 return ['适用场景',m.purpose,'输入',m.input,'步骤',m.steps.map((s,i)=>(i+1)+'. '+s.action).join('\n'),'产出',m.output,
  ...(m.limits?['限制',m.limits]:[]),'检查项',m.checks].join('\n\n');
}
