import {MAX_TOPICS,customTopicSlot} from './atlas.mjs';
const seeds=[
 {id:'knowledge',slot:0,name:'知识管理',color:'#7161cf',x:260,y:165,titles:['知识库连接器','文档智能问答','知识整理与总结','阅读笔记提炼','资料归档流程','研究助手']},
 {id:'content',slot:1,name:'内容创作',color:'#008cc0',x:875,y:160,titles:['视频脚本创作','分镜规划','短视频创作助手','素材检索工具','口播文案打磨','多平台内容改写']},
 {id:'marketing',slot:3,name:'智能营销',color:'#b27a22',x:205,y:440,titles:['用户画像助手','营销活动策划','品牌文案生成','渠道投放分析','私域运营助手','营销复盘流程']},
 {id:'finance',slot:4,name:'智能财务',color:'#168e86',x:830,y:450,titles:['费用核查助手','财务报表解读','发票识别工具','预算偏差分析','对账工作流','经营分析应用']},
 {id:'office',slot:2,name:'办公效率',color:'#087cc3',x:555,y:307,titles:['会议纪要 → 行动清单','邮件智能撰写','文档格式转换','日程安排 Agent','工作流助手','项目复盘']}
];
const contexts=['通用方法','日常协作','项目实践','学习记录','内容策划','产品研究','研发周会','客户服务','知识沉淀','个人创作'];
const types=['Prompt','Skill','Tool','Agent','AI App'];
const authors=['林远航','念舟','清和','蓝冰IceBlue','知夏'];
export const sampleAuthors=authors.map((name,index)=>({id:'sample-'+index,name,bio:'AIDataStory 的示例作者资料，仅用于演示公开浏览。'}));
export function buildCatalog(overrides=[]){
 const byId=new Map(seeds.map(t=>[t.id,t]));
 for(const {id,name:raw} of overrides){
  const name=String(raw??'').trim();
  if(!name||name.length>20)throw new Error('主题名称须为 1–20 个字符。');
  byId.set(id,{...byId.get(id),id,name});
 }
 if(byId.size>MAX_TOPICS)throw new Error('最多可设置 20 个主题（含默认主题）。');
 let customIndex=0;
 const themes=[...byId.values()].map(t=>t.titles?t:{...t,...customTopicSlot(customIndex++)});
 if(new Set(themes.map(t=>t.name.toLowerCase())).size!==themes.length)throw new Error('主题名称不能重复。');
 const assets=themes.filter(t=>t.titles).flatMap(t=>t.titles.flatMap((title,j)=>contexts.map((context,k)=>{
 const ti=t.slot;
 const i=j*contexts.length+k,type=types[(j+k)%5];
 const rand=n=>{const v=Math.sin(n*127.1+(ti+1)*311.7)*43758.5453;return v-Math.floor(v);};
 const theta=rand(i*3+1)*Math.PI*2,rad=Math.sqrt(rand(i*3+2));
 const dx=Math.cos(theta)*rad*160,dy=Math.sin(theta)*rad*70+Math.sin(dx/75+ti)*15;
 const name=k===0?title:`${title} · ${context}`;
 return {id:`asset-${ti}-${j}-${k}`,type,subtype:type==='Tool'?(j%2?'CLI':'MCP Server'):'',title:name,description:`面向${context}，将${title}的方法、输入要求与使用边界整理为可复用的 AI 资产。`,tags:[t.name,context],topic:t.name,visibility:'public',demo:true,color:t.color,author:authors[(j+k)%authors.length],updated:`2026-11-${String(10-(i%9)).padStart(2,'0')}`,x:t.x+dx+dy*.25,y:t.y+dy,featured:k===0&&j<3,body:`## 使用目标\n${title}，适用于${context}。\n\n## 输入与步骤\n1. 准备不含敏感信息的示例材料。\n2. 明确任务目标、输出格式和约束。\n3. 使用 AI 完成初稿，并由人复核事实与边界。\n\n## 使用边界\n本条为交互原型示例，不代表已发布的真实工具或应用。${type==='Agent'||type==='AI App'?'本平台仅展示记录，不提供站内运行。':'复制示例内容前，请按自己的任务调整。'}`};
 })));
 return {themes,assets:assets.map(a=>({...a,authorId:sampleAuthors[authors.indexOf(a.author)].id}))};
}
export const {themes,assets}=buildCatalog();
// Relationships are explicit demonstration links, never inferred execution dependencies.
export const links=[['asset-2-0-0','asset-2-1-0'],['asset-2-0-0','asset-2-4-0'],['asset-0-0-0','asset-0-1-0'],['asset-0-1-0','asset-2-0-0'],['asset-1-0-0','asset-1-3-0']];
