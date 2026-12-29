// Run the same preflight before the web consent prompt and before any server
// transport. No model output or client-selected mode can grant access.
export function dialogIntent(raw){
 const s=raw.normalize('NFKC').trim().replace(/[。!?,~\s]+$/g,'');
 if(/^(?:你好|您好)[, !]*(?=(?:请|帮我|查|搜|找|我|有没有|公开|团队))/.test(s))
  return dialogIntent(s.replace(/^(?:你好|您好)[, !]*/,''));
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
