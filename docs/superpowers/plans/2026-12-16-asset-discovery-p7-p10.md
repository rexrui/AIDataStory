# AIDataStory P7–P10 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 一项资产只记录一次；用同一张星图探索真实关系，用一个入口管理资料，让有依据的 AI 建议辅助作者。
**Architecture:** 沿用 Fastify 服务端授权和现有 Canvas 星图。先建一跳查询，再复用授权关系和版本模型接入资料，最后将推测放在与正式关系隔离的队列中。
**Tech Stack:** Node 24 / TypeScript / PostgreSQL / PGlite / Tiptap / Playwright / 火山方舟。

## Global Constraints

Node.js 24；2C2G 不新增常驻服务。仅五类资产；可见版本和资料先鉴权再投影；不改变已有公开范围。亮暗主题、1440/390/320 px、键盘和触屏。仅使用合成数据和模拟模型，不调用真实付费接口，不部署。

规范：[评审通过的设计与验收路径](../specs/2026-12-16-asset-discovery-p7-p10-design.md)。所有任务先运行失败用例，修正后运行同一测试及全量服务端测试；复用项目双主题和清晰紧凑的排版，不改宣传首页。分批审查后由负责人独立复验、同步当前 PR。

---


### Task 7: P7 星图内的关系探索

按 docs/superpowers/specs/2026-12-16-asset-discovery-p7-p10-design.md 的 P7 和验收路径执行。Node.js 24；2C2G 不新增常驻服务。仅五类资产；可见版本和资料先鉴权再投影；不改变已有公开范围。亮暗主题、1440/390/320 px、键盘和触屏。仅使用合成数据和模拟模型，不调用真实付费接口，不部署。

- [x] RED：在 apps/server/test/knowledge.test.mjs、apps/server/scripts/knowledge-check.mjs 加入真实一跳查询、文档折叠、撤权、分页（筛选匹配但不在首屏）、空态、切换中心、返回、旧链接与键盘触屏测试。示例：`assert.equal(await page.locator('#relations-view').count(),0)`。运行 `node --test apps/server/test/knowledge.test.mjs` 或 `node apps/server/scripts/knowledge-check.mjs` 观察预期失败。
- [x] 查询：在 apps/server/src/{app,discovery/store,knowledge/network,knowledge/routes,assets/prototype}.ts 落地聚焦接口，按需增加独立模块。可见范围复用 discover 过滤条件，不按本地首屏截断；按资产归并有权读取的双向边及出处，独立翻页。接口形状：`type FocusGroup={id:string;title:string;edges:{kind:string;direction:'in'|'out';source:string}[]}`。保留内部授权查询供资料和兼容接口复用，两个旧页面入口归一到 graph。
- [x] UI：修改 apps/web/{product-discovery,asset-topology,knowledge}.mjs 与相关 CSS。仅星图与列表，突出当前中心及邻居、方向、侧栏和手机底栏，保留七种关系说明。复用原星图和状态，支持暂停恢复、上一步、全景、Esc、搜索定位、丢弃迟到响应、加载更多与重试；相似推荐不计连线；删独立图谱渲染和陈旧样式。脚本若拆分需在服务端注册。可修改受影响回归脚本，不删已有测试意图。
- [x] GREEN：`npm --prefix apps/server test`、`node apps/server/scripts/knowledge-check.mjs`、`node apps/server/scripts/discovery-refine-check.mjs` 均无失败，抽查三宽度亮暗截图。逐项暂存、检查差异、敏感信息后 `git commit -m "feat: explore authorized relationships inside the asset universe"`。

### Task 8: P8 + P9 同一份资料、同一条关系

按 docs/superpowers/specs/2026-12-16-asset-discovery-p7-p10-design.md 的 P8、P9 和验收路径执行。Node.js 24；2C2G 不新增常驻服务。仅五类资产；可见版本和资料先鉴权再投影；不改变已有公开范围。亮暗主题、1440/390/320 px、键盘和触屏。仅使用合成数据和模拟模型，不调用真实付费接口，不部署。

- [x] RED：扩展 apps/server/test/knowledge.test.mjs 及 apps/server/scripts/{document-check,knowledge-check}.mjs。对照已保存/工作/公开版本、访客与作者、双链和资料指向同一目标、撤回、重命名、复制搜索与历史。例：`assert.ok(!guest.body.includes(privateTarget))`。执行 `node --test apps/server/test/knowledge.test.mjs`，先观察失败。
- [x] 版本及接口：在 apps/server/src/assets/{model,store,files,documents,views,document-view}.ts、app.ts 和 knowledge/{routes,views,search,network,store}.ts 及必要的独立模块中，沿用文档树、附件与索引；新增版本化 `type Material={kind:'asset';id:string;access:'private'|'follow'}|{kind:'url';name:string;url:string;access:'private'|'follow'}`。安全校验、重新鉴权，防止标题、链接或 ID 从自动保存/版本恢复/匿名接口外泄。资料引用与正文引用、手动关系分开维护，接入 P7 的一跳查询，按对端去重、显示出处，隐藏失权项，不丢旧数据。
- [x] 始终保留原五类编辑和预览行为。在 apps/web/knowledge.{css,mjs} 和 apps/server/client 下相关编辑/阅读脚本实现正文、资料、关联、历史的统一紧凑导航和就地操作。无资料不占空栏；资料菜单覆盖四种来源，清楚区分仅自己和跟随资产；在线文档可嵌套编辑，文件行内解析/重试、预览下载，关联两方向、关系说明、解除、分页，切换不丢未保存内容。只读按身份给入口，历史可沿用原路由但需防丢稿。保留 P10 待确认区的插入位置；本任务不做模型。
- [x] GREEN：运行 `npm --prefix apps/server test`、`node apps/server/scripts/document-check.mjs`、`node apps/server/scripts/knowledge-check.mjs` 到无失败。检查明暗三宽度、暂存差异和敏感信息后 `git commit -m "feat: unify asset materials and maintain authorized relationship sources"`。

### Task 10: P10 作者授权的增量关系建议

按 docs/superpowers/specs/2026-12-16-asset-discovery-p7-p10-design.md 的 P10、运行和数据边界及验收路径执行。Node.js 24；2C2G 不新增常驻服务。仅五类资产；可见版本和资料先鉴权再投影；不改变已有公开范围。亮暗主题、1440/390/320 px、键盘和触屏。仅使用合成数据和模拟模型，不调用真实付费接口，不部署。

- [x] RED：新增 apps/server/test/relationship-ai.test.mjs 和 apps/server/scripts/relationship-ai-check.mjs。使用注入的模型传输和 PGlite 验证未授权无调用、公开保存增量、取消与撤权、私有片段二次确认、伪造目标、伪造证据、去重、忽略与确认、主动解除、超时和权限隔离。例：`assert.equal(requests.length,0)`；`assert.equal(confirmed.shared,false)`。先运行 `node --test apps/server/test/relationship-ai.test.mjs` 检查行为缺口。
- [x] 隔离建议：新增 apps/server/migrations/011-relationship-ai.sql，接入 apps/server/src/db.ts、app.ts、main.ts。分模块实现 apps/server/src/knowledge 下的关系建议服务、模型适配器、队列和授权路由。沿用 apps/server/src/assets/assist.ts 的服务端方舟配置。模型输入仅含经验证的必要文字与编号，输出 `type Proposal={candidate:number;kind:string;evidence:string}` 依据必须在授权原文中可定位且与候选相关。数据库单并发、任务租约、可关闭、版本和授权复核、重复处理幂等。无配置时不阻塞保存，禁止把请求内容或凭据写入日志。
- [x] 在 apps/server/src/knowledge/views.ts、apps/web/knowledge.{css,mjs} 或独立模块实现作者设置、主动预览授权、状态与重试、待确认区，可改类型、确认、忽略、复核；确认使用现有出站关系，默认不共享，不降级已有共享关系；正式计数、访客、星图、公开 API 不纳入待确认项。服务端对所有写操作校验身份、CSRF 和当前权限；已忽略证据不因格式变化再推。
- [x] GREEN：`npm --prefix apps/server test`、`node apps/server/scripts/relationship-ai-check.mjs` 全部无失败。检查授权、错误和亮暗界面，逐项暂存核查后 `git commit -m "feat: add opt-in evidence-backed relationship suggestions"`。

## 2026-12-17 · 实施与验收记录

- P7：发现页只保留星图和列表，旧入口转入星图。真实关联按可见对端合并，显示各自来源；聚焦可返回、翻页与重试。管理员已删除视图不参与关系计算。
- P8、P9：保留原文档、附件 ID 和历史版本，资产引用与外部链接随修订保存。文件解析默认仅供站内检索，不等于授权外发。某项引用失权导致保存失败时，不回显失权目标，保留其他有效输入。关联页每页最多显示 30 项不同的关联资产。
- P10：单进程内的工作器使用 PostgreSQL 任务表，不新增常驻服务。默认不自动分析。手动预览以当前作者、资产、已保存范围、内容指纹和限时授权绑定。只使用可核实的短句与公开候选；模型不得自动改写关系。复杂表达可能没有建议，仍可用双链或手动关联。
- 扩展回归：修正已删除资产在星图中的标识，单独修复既有管理导航及标签筛选检查所需的交互。没有改变后台权限。
- 跨版本复验：分别从无引用的历史版本、已移除引用的恢复稿和已将引用设为私有的恢复稿开始，经过预览、再次自动保存与公开，均未恢复旧共享。模拟请求验证候选标题与原句中的五类凭据或联系方式样本被排除，正常建议保留。
- Node.js 24：`npm --prefix apps/server test` 122 通过、0 失败、2 项按环境跳过（私有批次样本、独立 PostgreSQL 压测）；`node --test apps/marketing/marketing.test.mjs` 3 项通过。
- Chrome：在仓库根目录执行 `node apps/server/scripts/<脚本名>.mjs`，脚本为 `knowledge-check`、`document-check`、`discovery-refine-check`、`relationship-ai-check` 和 `studio-check`（分别传入参数 2、3）。验证亮暗主题、1440/390/320 px、键盘和触控交互。
- 独立复验：PGlite 上重复执行 011 迁移，对比既有资产、修订、资料、文档及共享关系；跨账号与访客检查、超过首批 300 条的星图定位、切换页签与恢复稿、模拟方舟 HTTP 请求及并发去重。未调用真实付费模型，未在生产环境执行迁移或发布。

### 上线前与回退

1. 先确认部署授权、当前运行版本和备份；验证迁移及应用账号权限。升级前可先设置 `ADS_RELATIONSHIP_AI=0`，验证资产读写后再决定是否启用服务能力。作者授权与部署开关相互独立。
2. 单独停用关系分析时，关闭开关并重启，核对排队任务再恢复。已发出的外部请求不可撤回。不要清空资料、建议表、历史或 TOS 文件。
3. 如需回退应用，先停写并保留新表与新资料。仅恢复已核实兼容的读写版本；旧版不识别新资料时只能提供只读入口，禁止以旧编辑器覆盖新版本。
