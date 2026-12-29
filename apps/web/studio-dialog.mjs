// Run the same preflight before the web consent prompt and before any server
// transport. No model output or client-selected mode can grant access.
export function dialogIntent(raw){
 const s=raw.normalize('NFKC').trim().replace(/[。!?,~\s]+$/g,'');
 if(/^(?:你好|您好)[, !]*(?=(?:请|帮我|查|搜|找|我|有没有|公开|团队))/.test(s))
  return dialogIntent(s.replace(/^(?:你好|您好)[, !]*/,''));
 const compact=s.replace(/\s/g,'');
 if(/^(?:哦+|噢+|嗯+|明白了?|好的?|了解了|知道了|收到|好吧|行)(?:了|呀|啊)?$/.test(compact))return 'ack';
 if(topicCommand(raw))return 'topic';
 if(/模型|LLM/i.test(compact)){
  const self=compact.replace(/^(?:现在的?|目前的?|当前的?)?(?:AI)?助手/i,'你');
  if(/^(?:请问|想问一下|告诉我)?(?:你们?|助手|系统|当前|现在|这里|后台)?(?:目前|底层|当前|现在|正在|默认|实际)?(?:是|在|的)?(?:基于|调用|接入|连的|配置|使用|用|搭载|运行)?(?:的|了)?(?:是)?(?:哪(?:个|种|款|一个|家)|什么|啥)(?:AI|语言|大语言|大)?模型(?:在回答|回答的|呀|呢|啊|吗)?$/i.test(self)||
    /^(?:请问)?(?:你|当前|现在|目前|系统|助手)(?:的|用的|使用的|接入的|实际使用的)?(?:底层|大|语言|大语言)?模型(?:是|叫|名称是|是什么|叫什么|是哪一个|是哪款|是什么名字|是什么型号)$/.test(self))return 'model';
  if(!/^(?:帮我|请帮我|给我|我想|请)(?:查|搜|检索|找|创建|新建|整理|录入)|^(?:查询|搜索|查找|检索).*(?:模型|LLM).*资产/i.test(compact)&&
    /(?:调[用过]|用(?:过|了|到)|使用|有没有用|是否用|有用|没用|经过|参与|走了|请求|用没用)/.test(compact)&&
    /(?:第.{1,4}轮|刚才|上次|之前|刚刚|先前|前面|这个回答|上[一个条轮回]|查询|检索|搜索|查找|搜[的到过]|查[的到过]|时|用了|调用过|用过|用到|有没有用|有用|用没用)/.test(compact))return 'usage';
 }
 if(/^(?:今天.{0,12})?(?:先不做了|先暂停|先放一放|先别保存|取消|取消编辑|不要保存|保存了吗|先不保存)$/.test(s))return 'pause';
 if(/^(?:介绍为|介绍成)一?个?\s*AI\s*App$/i.test(s))return 'source';
 if(/^(?:你好呀?|您好|嗨|哈喽|在吗|早上好|下午好|晚上好|hello|hi|hey|早安|晚安|谢谢|多谢)$/i.test(s))return 'hello';
 if(/^(?:(?:你好|您好)[, ]*)?(?:请问)?(?:你是谁|你叫什么(?:名字)?|你是做什么的|你能保存吗|你能做什么|你能帮我做什么|介绍一下你自己|自我介绍|who are you)$/i.test(s))return 'identity';
 if(/^(?:回到|返回|继续编辑)(?:刚才的?|之前的?)?(?:草稿|原稿|预览|编辑|当前稿)$/.test(s))return 'resume';
 if(/^(?:请|帮我|请帮我)?(?:只看|再看公开|再看团队|清除筛选|筛选|切换到|换到|看全部|全部范围|所有类型|取消筛选|我自己的呢$|我的资产$|公开库$|团队库$)/.test(s))return 'filter';
 if(/^(?:展开更多|更多|加载更多|下一页|继续显示|再看五条|显示更多)$/.test(s))return 'more';
 // Keep standalone existing-asset updates on the versioned target path.
 if(!/^(?:请|请帮我|帮我)?(?:更新|维护|修改|编辑)(?:之前|上次|原来)/.test(s)&&
  /(?:刚才|刚刚|之前|上面|前面|先前|刚选中?|刚查到)(?:选中)?的?(?:那|这)?一?(?:条|个|项|份|款|结果|资产|工作版)|(?:那|这)一?(?:条|项|款|个|份)(?:资产|结果)/.test(s))return 'follow';
 if(/^(?:我(?:的|有)|团队|公开|库里|站内|平台上).*(?:找|搜|查|有哪些|有没|哪[条个些])|^(?:find|search|list|look up|show my)\b/i.test(s))return 'search';
 if(/^(?:再|请问?|麻烦|能否?|帮我|给我|我想|想|看看|可以|你|在|从|全站|站内|库里|库中|我的|个人|团队|公开|资产库|里|中|\s)*(?:查找|检索|搜索|找|搜|查《|查一下|查询|查查|列出|有哪些资产|有没有)|(?:资产|技能|工具|提示词|智能体|skill|agent|app|prompt|tool).*(?:有哪些|有没有|在哪)|(?:有哪些|推荐|有没有|找一?下|搜一下).*(?:资产|技能|工具|提示词|智能体|skill|agent|app|prompt|tool)/i.test(s))return 'search';
 if(/第\s*(?:\d+|[一二两三四五六七八九十])\s*(?:个|条|项|份|款|$)|前[两二2]|^(?:比较|对比|打开|选中|介绍一下这|改短它|另存我的草稿|取消选择|取消来源|它|这个|那个|刚才的|这些|上面|哪一|哪个|哪条)|(?:搜索|查询)结果/.test(s))return 'follow';
}

// Shared command boundary for the browser's local route and server capture.
// Keep the body literal. Type-like words in the body are not instructions.
export function inlineCommand(text){
 const match=text.trim().match(/^(?:(?:(?:只|仅)(?:在)?站内(?:处理)?|不要外发|不能外发|禁止外发)[，,。 ]*)?(?:请(?:你)?\s*)?(?:帮我\s*)?(?:快速\s*)?(?:记录|记下|新建|创建|录入|整理成|整理为)\s*(?:一个|一条|一份)?\s*(AI\s*App|App|AI\s*应用|应用|Prompt|提示词|Skill|技能|Tool|工具|Agent|智能体)\s*(?:资产)?[ \t]*(?:[:：]|\r?\n)\s*([\s\S]+)$/i);
 if(!match||/(?:先别|先不|不要|禁止|无需)(?:保存|建稿|创建|记录)/.test(text))return;
 const body=match[2].trim();
 if(body)return {kind:match[1],body};
}

// Route the same selected-version operation in the browser and the server.
// This is a field constraint only. Never strip clauses from permission checks.
export function summaryOperation(text){
 return text.match(/(?:更新|修改|改写|调整|补充|完善)\s*(?:(?:现有|当前|已有|这个|这份|该)\s*)?(?:工作版|资产)\s*的?\s*(?:用途|摘要|简介)(?=\s*(?:[，,。；;！!\n]|$))/)?.[0];
}
export function summaryEdit(text){
 return !!summaryOperation(text)&&/(?:^|[，,。；;！!\n])\s*正文\s*(?:保持原样|保持不变|别动|别改|不要动|不要改|不要修改|不动|不变|不改动?)(?=\s*(?:[，,。；;！!\n]|$))/.test(text);
}

// An uploaded file can describe another asset, even if the type matches.
// Shared by the composer and the server, before any material is read.
export function explicitCreation(text){
 const s=text.normalize('NFKC').replace(/\s/g,'').split(/[:\n]/)[0];
 return !/(?:不要|禁止|别|先不|无需|不必)(?:创建|新建|新增|另建|另录|建稿)/.test(s)&&
  /(?:新建|创建|新增|另建|另录|另外建|建一[个份条]|录入(?:一个|一份|一条)?新)/.test(s)&&
  /资产|稿|应用|AIApp|App|提示词|Prompt|Skill|技能|工具|Tool|Agent|智能体/i.test(s)&&
  !/^(?:怎么|怎样|如何|为什么|请问)|[?]$/.test(s);
}
export function freshAttachment(text){
 if(explicitCreation(text))return true;
 const s=text.normalize('NFKC').replace(/\s/g,'').split(':')[0];
 if(/追加|补充|合并|并入|换用|改用|替换|只用|仅用|更新|修改|调整|改成|改为|完善|改写|已有|现有|原有|上次|之前|选中|工作版|原稿|预览|《|「|“/.test(s))return false;
 return /(?:维护|录入|登记|收录)(?:一下)?(?:这[个份项条]|一[个份项条]|该|这个新|新)?(?:AIApp|App|AI应用|应用|Prompt|提示词|Skill|技能|工具|Tool|Agent|智能体)?(?:资产|材料|文档|附件|文件|PDF|$)/i.test(s);
}

export function topicCommand(raw){
 const s=raw.trim().replace(/[。！!]+$/,'');
 if(/[？?]|(?:不要|禁止|别|先不|无需)(?:保存|创建|建稿|录入)/.test(s))return;
 const m=s.match(/^(?:请(?:你)?\s*)?(?:帮我|给我|我想|麻烦你?)?\s*(?:创建|新建|新增|建|录入)\s*(?:一?[个份条])?\s*关于\s*([^，,。；;：:\n]{1,80}?)\s*的\s*(AI\s*App|App|AI\s*应用|应用|Prompt|提示词|Skill|技能|工具|Tool|Agent|智能体|资产)\s*(?:资产)?(?:[，,；; ]+\s*((?:用于|用来|用途[是为:：]|主要用于|主要给).+))?$/i);
 if(m&&m[1].trim())return {name:m[1].trim(),kind:m[2]==='资产'?undefined:m[2],purpose:m[3]};
}
