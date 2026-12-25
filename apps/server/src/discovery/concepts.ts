// Fixed, local, bilingual sparse features. Each row names one concept.
// Keep ambiguous short words out of the vocabulary; preserve all unknown
// words as mandatory literal constraints. Bump the version on any change.
export const modelVersion='bilingual-concepts-2';
const vocabulary=`
营业结束|闭店|打烊|关店|store closing|closing time
开店|开门营业|开业|store opening
门店|商店|店铺|零售店|store|shop|retail outlet
巡检|检查|巡查|核查|查验|inspection|inspect|check|audit
清单|列表|checklist|check list|list
流程|步骤|规程|操作指南|workflow|process|procedure|steps|sop
标准|规范|准则|standard|guideline|specification
手册|指南|教程|manual|handbook|guide|tutorial
模板|范本|样板|模版|template|boilerplate
复核|审核|审查|评审|review|verify|verification
质量|品质|品控|quality
安全|安保|safety|security
风险|隐患|risk|hazard
故障|异常|问题|故障排查|trouble|troubleshooting|failure|issue
修复|修理|维修|repair|fix
维护|保养|maintenance
仓库|库房|仓储|仓房|仓储中心|warehouse|warehouses|warehousing|storeroom|stockroom|depot
库存|存货|存量|stock|inventory|inventories
入库|收货|验收货物|receiving|goods receipt|inbound
出库|发货出库|出货|dispatch|outbound
货架|库位|储位|shelf|rack|storage location
拣货|分拣|拣选|picking|order picking|sorting
补货|补库存|补仓|replenishment|restocking
调拨|移库|库存转移|stock transfer|inventory transfer
盘点|清点|stocktaking|stocktake
商品|产品|货品|product|goods|merchandise
订单|订购|order|orders
运输|配送|发货|物流|shipping|logistics|delivery
供应商|供货商|供应方|supplier|vendor
采购|购买|采买|procurement|purchase|purchasing
价格|定价|售价|price|pricing
优惠|打折|折扣|discount|coupon
活动|促销|推广活动|campaign|promotion|event
营销|市场推广|推广|marketing
广告|广告投放|advertising|advertisement|ads
文案|宣传语|广告语|copywriting|copy|slogan
销售|售卖|销量|sales|selling
业绩|绩效|表现|performance
客户|顾客|用户|消费者|customer|client|consumer|user|customers|users
客服|客户服务|客户支持|customer service|customer support|helpdesk
售后|售后服务|after sales|after-sales
投诉|客诉|抱怨|complaint|complaints
评价|反馈|意见|点评|feedback|rating
满意度|满意程度|satisfaction
退货|退换货|退换|returns|return
退款|退费|返款|refund|reimbursement
沟通|交流|communication
回复|答复|回应|解答|reply|response|respond
话术|对话脚本|应答脚本|script|talk track
问答|常见问题|faq|questions and answers
邮件|电子邮件|邮箱|email|e-mail|mail
通知|通告|公告|notice|announcement|notification
会议|开会|例会|会议记录|meeting|conference|meetings
纪要|记录|笔记|minutes|notes|record
摘要|总结|概括|提炼|归纳|总结要点|summary|summarize|summarise|recap|abstract
复盘|回顾|事后分析|retrospective|postmortem|debrief
报告|汇报|报表|report|reporting|reports
日报|每日总结|daily report
周报|每周总结|weekly report|weekly update
月报|月度总结|monthly report
计划|规划|安排|plan|planning|schedule
方案|策略|对策|strategy|proposal|solution
任务|待办|行动项|task|todo|action item
项目|工程|project
进度|进展|progress|status
目标|指标|关键指标|goal|target|metric|kpi
团队|小组|团队协作|team
员工|职员|人员|雇员|employee|staff|employees
招聘|招募|招人|hiring|recruitment|recruiting
简历|履历|resume|cv
面试|面谈|interview
入职|新人报到|新员工培训|onboarding|orientation
培训|训练|学习|training|learning
知识库|知识中心|知识管理|knowledge base|knowledgebase
财务|财会|会计|finance|accounting
费用|成本|开支|支出|expense|cost|expenses
报销|费用报销|expense claim
发票|票据|账单|单据|帐单|invoice|invoices|bill|bills|billing|receipt|receipts
收据|收款凭证|回执|receipt|payment receipt
付款|支付|缴费|payment|payments
对账|账目核对|核账|reconciliation|reconcile
记账|入账|簿记|bookkeeping|posting
应收款|应收账款|accounts receivable|receivables
应付款|应付账款|accounts payable|payables
税务|税收|税款|tax|taxation
凭证|会计凭证|voucher|vouchers
预算|经费|budget
收入|营收|收益|revenue|income
合同|协议|合约|contract|agreement
法律|法务|legal|law
合规|遵规|compliance
隐私|个人信息保护|privacy
权限|授权|访问控制|permission|access control|authorization
密码|口令|password|passphrase
账号|账户|帐号|account
登录|登入|登陆|login|sign in
数据|资料|data
分析|解析|研判|analysis|analytics|analyze|analyse
统计|计数|statistics|count
图表|可视化|数据展示|chart|visualization|visualisation
仪表盘|看板|dashboard
表格|电子表格|工作表|spreadsheet|excel|table
文档|文件|document|file|documentation
检索|搜索|查询|查找|搜尋|search|retrieval|lookup|find
匹配|比对|对比|比较|compare|comparison|matching
去重|重复检测|消重|deduplication|deduplicate
清洗|清理|清洁|cleaning|cleanup|clean
提取|抽取|提炼信息|extract|extraction
分类|归类|分组|classification|categorization|classify
标签|标记|tag|label
推荐|建议|recommendation|suggestion
翻译|互译|译文|translate|translation
改写|重写|润色|优化措辞|rewrite|polish|paraphrase
校对|纠错|勘误|proofreading|proofread
写作|撰写|写稿|writing|compose
生成|制作|创建|创作|generate|generation|create
图片|图像|照片|配图|image|photo|picture
视频|影片|短片|video|movie
音频|声音|语音|audio|speech|voice
演示文稿|幻灯片|演示稿|slides|presentation|ppt
设计|创意设计|design
提示词|提示语|指令词|prompt|prompts
智能体|代理程序|agent|agents
大模型|语言模型|llm|language model
人工智能|智能化|artificial intelligence|ai
自动化|自动执行|automation|automate
代码|源码|程序|code|source code
开发|编程|development|programming
测试|验证|测验|test|testing|validation
部署|发布|上线|deployment|release|deploy
监控|监测|监视|monitoring|monitor
日志|运行记录|log|logs
备份|备份文件|backup
恢复|还原|回滚|restore|recovery|rollback
数据库|数据仓库|database|db
接口|应用程序接口|api|interface
网络|联网|network
性能|效率|效能|efficiency|speed
延迟|耗时|响应时间|latency|response time
`.trim().split('\n').map(row=>row.split('|'));

const terms=vocabulary.flatMap(group=>group.map(term=>({term,group}))).sort((a,b)=>b.term.length-a.term.length);
const ascii=(c:string|undefined)=>!!c&&/[a-z0-9]/.test(c);
export function concepts(query:string){
 const q=query.toLowerCase().replace(/\s+/g,' ');
 const features:string[][]=[];
 let literal='';
 const flush=()=>{if(literal)features.push([literal]);literal='';};
 for(let i=0;i<q.length;){
  if(q[i]===' '){flush();i++;continue;}
  const match=terms.find(({term})=>q.startsWith(term,i)&&
    !(ascii(q[i-1])&&ascii(term[0]))&&!(ascii(term.at(-1))&&ascii(q[i+term.length])));
  if(!match){literal+=q[i++];continue;}
  flush();features.push(match.group);i+=match.term.length;
 }
 flush();
 return [...new Set(features)];
}
