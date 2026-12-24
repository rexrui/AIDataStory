// 种子脚本：批量创建演示用公开资产，让"资产宇宙"星图有内容可看。
// 用法（在 apps/server 目录下，用项目 Node 运行）：
//   node scripts/seed-demo.js              # 创建默认 120 条演示公开资产
//   node scripts/seed-demo.js --count 60   # 指定数量
//   node scripts/seed-demo.js --reset      # 删除所有演示资产（demo 账号名下）
// 数据目录默认 .data/identity（可通过 ADS_DATA_DIR 覆盖）。
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { openDb } from '../dist/db.js';
import { identityStore } from '../dist/identity/store.js';
import { hashPassword } from '../dist/identity/security.js';
import { assetStore } from '../dist/assets/store.js';
import { contentFrom } from '../dist/assets/model.js';

const args = process.argv.slice(2);
const reset = args.includes('--reset');
const countArg = args.find((a, i) => a === '--count' && args[i + 1]);
const count = countArg ? Math.max(1, parseInt(args[countArg ? args.indexOf('--count') + 1 : -1], 10) || 120) : 120;
const dataDir = resolve(process.env.ADS_DATA_DIR ?? '.data/identity');

const DEMO_EMAIL = 'demo@aidatastory.local';
const DEMO_NICKNAME = '演示账号';

// 5 个主题的演示资产模板（标题 + 用途），用于生成自然、有辨识度的资产
const TOPIC_SEEDS = {
  knowledge: {
    name: '知识管理',
    titles: ['知识库连接器', '文档智能问答', '知识整理与总结', '阅读笔记提炼', '资料归档流程', '研究助手', '会议纪要整理', '术语表生成器', '知识地图构建', 'FAQ 自动生成'],
    contexts: ['日常协作', '项目实践', '学习记录', '产品研究', '知识沉淀', '个人创作']
  },
  content: {
    name: '内容创作',
    titles: ['视频脚本创作', '分镜规划', '短视频创作助手', '素材检索工具', '口播文案打磨', '多平台内容改写', '标题生成器', '文章大纲搭建', '小红书文案', '公众号排版助手'],
    contexts: ['日常协作', '项目实践', '学习记录', '内容策划', '产品研究', '个人创作']
  },
  marketing: {
    name: '智能营销',
    titles: ['用户画像助手', '营销活动策划', '品牌文案生成', '渠道投放分析', '私域运营助手', '营销复盘流程', '广告创意生成', '竞品分析报告', '活动海报文案', '会员增长策略'],
    contexts: ['客户服务', '产品研究', '营销复盘', '渠道分析', '品牌运营', '增长实验']
  },
  finance: {
    name: '智能财务',
    titles: ['费用核查助手', '财务报表解读', '发票识别工具', '预算偏差分析', '对账工作流', '经营分析应用', '报销流程梳理', '现金流预测', '税务合规清单', '成本核算模板'],
    contexts: ['日常协作', '项目实践', '经营分析', '财务复盘', '合规审查', '预算管理']
  },
  office: {
    name: '办公效率',
    titles: ['邮件智能撰写', '文档格式转换', '日程安排 Agent', '工作流助手', '项目复盘', '会议纪要到行动清单', '周报生成器', '任务拆解工具', '跨团队同步模板', '知识问答助手'],
    contexts: ['日常协作', '项目实践', '学习记录', '客户服务', '研发周会', '知识沉淀']
  }
};
const TYPES = ['prompt', 'skill', 'tool', 'agent', 'ai_app'];
const SOURCES = ['原创', '社区整理', '内部沉淀', '开源项目', '团队共创'];
const LICENSES = ['未声明许可', 'CC BY 4.0', 'MIT', 'CC BY-SA 4.0'];

// 确定性伪随机，保证重复运行结果一致（便于 diff 观察）
let seed = 42;
const rand = () => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296);

function pick(arr) { return arr[Math.floor(rand() * arr.length)]; }

const db = await openDb({ dataDir });
const identity = identityStore(db);
const assets = assetStore(db);

// 定位（或创建）演示账号
let demo = await identity.credential(DEMO_EMAIL);
if (!demo) {
  const token = await identity.register(DEMO_EMAIL, DEMO_NICKNAME, await hashPassword('demo-account-not-for-login'), 'DemoAuthor');
  demo = await identity.credential(DEMO_EMAIL);
  console.log(`已创建演示账号 ${DEMO_EMAIL} (id=${demo.id})`);
} else {
  console.log(`复用演示账号 ${DEMO_EMAIL} (id=${demo.id})`);
}

if (reset) {
  const removed = await db.query('DELETE FROM assets WHERE owner_id=$1', [demo.id]);
  console.log(`已删除演示账号名下 ${removed.rows.length} 条资产`);
  await db.close();
  process.exit(0);
}

// 统计现有演示资产数量，避免重复
const existing = await db.query('SELECT count(*)::int AS n FROM assets WHERE owner_id=$1 AND deleted_at IS NULL', [demo.id]);
const existingCount = existing.rows[0].n;
if (existingCount > 0) {
  console.log(`演示账号名下已有 ${existingCount} 条资产。如需重建请先运行 --reset。`);
  await db.close();
  process.exit(0);
}

// 批量创建公开资产
let created = 0;
const topicIds = Object.keys(TOPIC_SEEDS);
for (let i = 0; i < count; i++) {
  const topicId = topicIds[i % topicIds.length];
  const t = TOPIC_SEEDS[topicId];
  const title = `${t.titles[i % t.titles.length]} · ${pick(t.contexts)}`;
  const type = TYPES[i % TYPES.length];
  const summary = `面向${pick(t.contexts)}场景，将「${t.titles[i % t.titles.length]}」的方法、输入要求与使用边界整理为可复用的 AI 资产。`;
  const body = `## 使用目标\n${t.titles[i % t.titles.length]}，适用于${pick(t.contexts)}。\n\n## 输入与步骤\n1. 准备不含敏感信息的示例材料。\n2. 明确任务目标、输出格式和约束。\n3. 使用 AI 完成初稿，并由人复核事实与边界。\n\n## 使用边界\n本条为演示资产，仅用于展示发现与星图效果。`;
  const content = contentFrom(type, {
    title, summary, topic: topicId,
    tags: `${t.name},${pick(t.contexts)}`,
    source: pick(SOURCES), license: pick(LICENSES),
    body,
    subtype: type === 'tool' ? pick(['mcp_server', 'api', 'cli']) : '',
    url: '',
    goal: type === 'agent' ? '协助完成日常任务，明确输出边界。' : '',
    bounds: type === 'agent' ? '仅提供建议，不替代人工决策。' : '',
    audience: type === 'ai_app' ? '个人用户与小型团队。' : ''
  });
  await assets.create(demo.id, type, content, 'draft', true);
  created++;
  if ((i + 1) % 50 === 0) console.log(`  已创建 ${i + 1} 条…`);
}

console.log(`完成：共创建 ${created} 条演示公开资产，分布于 ${topicIds.length} 个主题。`);
console.log(`刷新 http://127.0.0.1:60937/discover 即可看到星图效果。`);
await db.close();
