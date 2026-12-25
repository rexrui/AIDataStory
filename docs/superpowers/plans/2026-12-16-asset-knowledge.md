# Asset-native knowledge P3–P5 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 把双链、嵌套说明和附件检索直接交给五类资产。
**Architecture:** Asset ID + 版本可见性 + 子文档 + 关系投影；发现是同一集合的三个视图。
**Tech Stack:** Node 24 / Fastify / PostgreSQL / PGlite / Tiptap / Playwright

## Global Constraints（以下限制适用于开发与测试，发布由主任务执行）

只保留五类资产。未授权标题、ID、正文、反链不可见。仅使用合成测试数据，不改线上或推送。Node.js 24；2C2G 不新增服务。

### Task 5: P3～P5 资产原生知识一体化改造

按照 docs/superpowers/specs/2026-12-16-asset-knowledge-design.md 开发。只保留五类资产。未授权标题、ID、正文、反链不可见。仅使用合成测试数据，不改线上或推送。Node.js 24；2C2G 不新增服务。 不做 P6。统一设计，沿用原双主题、响应式布局、原有用户业务数据与五类差异字段。主任务负责远端、发布、最终验收。
- [x] RED：先调整 apps/server/test/knowledge.test.mjs、apps/server/scripts/knowledge-check.mjs 合成用例，执行 `node --test apps/server/test/knowledge.test.mjs` 观察预期失败。保留原权限/解析安全测试意图。覆盖五类、引用往返与改名、删引用、手动和自动关系、共享、越权和撤回、搜索、子文档版本与层级、空表清理和非空升级保护。例如 `assert.ok(!guest.body.includes(privateId))`，检查正文、检索、图谱和反链。
- [x] P3：修改 apps/server/src/db.ts，新增 apps/server/migrations/010-asset-knowledge.sql，确保重复启动不重建废表；PG 与 PGlite 兼容。迁移对旧节点、钉选、边先锁定，非空则中止并保持原状；不改历史用户资产。重构 apps/server/src/knowledge/{routes,store,views,network,search}.ts，保留 extract.ts 和 knowledge_files。替换独立库为资产内有版本冲突保护的嵌套子文档，可创建、编辑、查看、移除；默认私有，可选择随资产可见且上级限制生效。旧库、旧个人图、旧表单/菜单、钉选、旧代码及无用样式删干净；旧 GET 可跳转，旧写路由取消。导航见 apps/server/src/identity/views.ts。
- [x] P4：改 apps/server/src/assets/{store,views,documents,document-view,model}.ts、apps/server/src/app.ts、apps/server/client/{document-editor,markdown-desk}.mjs 及相关模块。全五类资产正文及子文档原生双链，输入 `[[` 选可见资产/子文档，稳定 ID，富文本与 Markdown 往返，正式保存同步自动引用，按可见版本展示引用/反链，移除引用、改名、隐藏、逻辑删除后正确。私有目标不外泄到 HTML、API、搜索或图谱。资产查看和编辑内集成关系、文档、附件检索；手动关系支持七类、私有默认、显式共享且两端公开，支持移除。apps/web/knowledge.mjs + knowledge.css 复用统一关系说明，关系选择和关系图谱附近可发现，默认隐藏，悬停/键盘焦点/触屏点击可看含义和方向，支持 Esc。编辑时避免丢失未保存输入。
- [x] P5：修改 apps/server/src/discovery/store.ts、apps/web/product-discovery.mjs、相关路由样式；/discover?view=relations 关系图谱与默认主题星云、列表并列；scope=mine 我的资产 / 默认全部可见，保留关注和筛选。统一搜索正文、已授权子文档与当前授权附件，命中归属资产，沿用手动解析和安全限制。图谱不泄露不可见关系。更新过期断言和前端测试，勿修改生成物。
- [x] GREEN：Node 24 `npm --prefix apps/server test`、`node --test apps/marketing/marketing.test.mjs`、Playwright knowledge-check（含真实交互、亮暗、桌面与移动端、无横向溢出）。回归脚本 document-check、studio-check 2、discovery-refine-check 由主任务复验。逐项暂存并检查敏感信息和 diff，再按单一目的提交 feat: integrate documents and bidirectional links into assets 等。报告包含接口、部署、测试与截图路径。

## 发布与验收记录 · 2026-12-16

- 已发布应用提交 `baeb287ac841d6eac3f84915ea5fd71240905419`，回退应用提交 `2e8bb550946fa4694cff12aae710d269f3229ea8`。对应 [PR #5](https://github.com/rexrui/AIDataStory/pull/5)，基于 #4，发布不代表已合并。
- 新增回归覆盖粘贴带附注的 Markdown、编辑器格式转换、撤权后的历史对照和超过 300 条反链时的手动关系分页。历史记录按当前权限显示，未覆盖历史正文。旧正文和子文档的搜索投影分批读取；历史候选量较大时需继续关注检索耗时。
- Node.js 24：服务端 82 通过、0 失败、2 条件跳过（私有批次样本、需单独启用的性能基线）；宣传首页 3/3。knowledge-check、document-check、discovery-refine-check、studio-check 2 通过，覆盖桌面和手机宽度（1440、390、320 px）、亮暗主题、编辑与只读预览。
- PostgreSQL 隔离事务演练：旧表非空时中止、空表升级及重复执行、公开和私有关系、文档权限、反链与撤回、检索、历史、301 条入站引用后解除关系、回退保留新文档。事务已回滚，无演练数据残留。
- 上线前制作数据库备份，校验归档目录及完整读取；停止应用，迁移角色执行 010 并授予运行角色新表读写权限。确认仅移除空的 knowledge_nodes、knowledge_edges、knowledge_pins，资产、版本与附件索引行数不变；原子切换应用版本并重启。部署清单在服务器端记录版本、归档摘要、上版和备份位置。
- 线上：主域名及 www 各 16 项只读请求符合预期，四个关键前端文件逐字节一致。桌面与手机验证亮暗主题、星图/关系图谱/列表切换、节点操作、关系说明默认隐藏、悬停或轻触展开及 Esc 关闭。应用、代理、数据库、附件预览监听均为 active。
- 回退：暂停应用，先用上版 009 恢复旧空表及运行角色的 SELECT、INSERT、UPDATE、DELETE 授权，保留 asset_documents、asset_links 和 knowledge_files。按部署清单切回上版并启动，复查健康、发现页及旧入口。旧版不展示新增文档；不使用整库覆盖回退。
