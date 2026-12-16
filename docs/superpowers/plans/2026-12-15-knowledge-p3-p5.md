# Knowledge P3–P5 Implementation Plan

> 历史发布记录。现行方案和升级步骤见[资产原生知识 P3～P5](2026-12-16-asset-knowledge.md)，勿将以下旧流程用于新版初始化。

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 私有知识库、权限安全的关系和正文/附件搜索。

**Architecture:** PostgreSQL 以账号、版本、资产和文件约束可见性。Fastify SSR 与现有 Tiptap 渐进增强，预览服务继续转换 Office。

**Tech Stack:** Node 24 / Fastify / PostgreSQL / Tiptap / Playwright

## Global Constraints

2C2G，不增设常驻服务；普通文档不进入五类资产。未授权标题、摘要、反链、文件不可见。仅合成写入。独立分支；不提交私密数据和编译产物。

---

### Task 3: P5 解析器（独立底层模块，供工作区调用）

**Files:** 新建 apps/server/src/knowledge/extract.ts、apps/server/test/extract.test.mjs。如需 PDF.js 独立运行模块可加 apps/server/client/extract-pdf.mjs、修改 apps/server/scripts/build-document.mjs 生成 apps/server/dist/knowledge/extract-pdf.mjs 及所需 PDF worker，不改已有浏览器输出；上线会额外打包必要生成文件，请报告具体路径。不增加运行时依赖。Node 24；2C2G，不新增常驻服务；合成数据。
**Interface:** export async function extractText(file:Attachment, bytes:Buffer, officeDir?:string):Promise<{state:'ready';text:string;truncated:boolean}|{state:'pending'|'unsupported'|'failed'}>。不负责鉴权、存储、查询、轮询，并发由调用方限制 1。
- [x] 先编写 `assert.equal((await extractText(f,bytes)).state,'ready')` 等用例，`node --test apps/server/test/extract.test.mjs` 在没有实现时失败。
- [x] TXT/MD/JSON UTF8，PDF 真实文本抽取（可用已装的 pdfjs-dist，独立 Node 子进程，剔除环境密钥，禁外部资源、权限限制、时间和内存限制，不能在 Fastify 主进程解析 PDF，不写临时明文），Office 用 `new OfficePreviewCache(officeDir).ensure(file,bytes)` 的有界就绪 PDF，未就绪返回 pending。核实输入长度、存在的摘要和上限 5 MiB，输出最多 60000 字符，PDF 上限 60 页，处理截断标志；无字符、损坏、超时、缺依赖可控返回，ZIP/图片 unsupported。不向日志输出文档。
- [x] 测试成功和损坏 PDF、文本、界限、Office pending/ready（合成预览缓存）、冲突摘要、unsupported。`npm --prefix apps/server test` 通过后按文件提交 `feat: extract bounded text from protected document attachments`，git -c user.name=rexrui -c user.email=3296149+rexrui@users.noreply.github.com commit --only，勿推送；主任务负责 GitHub。

### Task 4: P3 / P4 / P5 工作区集成

**Files:** 新增 apps/server/migrations/009-knowledge.sql、apps/server/src/knowledge/{routes,store,views,search}.ts、apps/web/knowledge.css、apps/web/knowledge.mjs、apps/server/test/knowledge.test.mjs、apps/server/scripts/knowledge-check.mjs；接入 apps/server/src/{app,db,identity/views,discovery/store,assets/store}.ts，复用编辑器和阅读器。
- [x] `assert.equal((await get('/knowledge')).statusCode,200)`，建库、文件夹和文档，跨账号读取 404，循环移动 409；`node --test apps/server/test/knowledge.test.mjs` 初次失败。
- [x] `knowledge(app,db,context,files,officePreviewDir)` 注册 GET 和带 CSRF 校验的 POST。`UPDATE knowledge_nodes SET version=version+1 WHERE owner_id=$1 AND id=$2 AND version=$3 RETURNING id`；同一作者的树写入串行化。目录、普通文档及多处引用分别检查权限。私有文档复用编辑器与安全渲染。
- [x] `assert.doesNotMatch((await guest.get('/knowledge/graph')).body,/私有标题/)`；按稳定 ID 建立引用、调用和依赖，读时过滤两端可见性，关联和反链共用关系查询，个人和公开图谱独立。
- [x] `assert.match((await get('/knowledge?q=正文词')).body,/正文词/)`，覆盖无权文件与撤回。接入 `extractText(file,bytes,officeDir)`，串行按需解析，索引与当前版本逐文件比对，不存恢复稿。发现与工作区补全文检索。
- [x] `npm --prefix apps/server test`、`node --test apps/marketing/marketing.test.mjs`、`node apps/server/scripts/knowledge-check.mjs`、`node apps/server/scripts/document-check.mjs` 验证桌面手机、亮暗、编辑保存及权限。提交 `feat: organize and search personal knowledge with permission-aware links`。复查差异，推送独立分支，草稿 PR，备份、迁移、验证、原子切换并记载回退。

## 2026-12-15 上线记录

- 代码：`2e8bb550946fa4694cff12aae710d269f3229ea8`，分支 `codex/knowledge-p3-p5`，[草稿 PR #4](https://github.com/rexrui/AIDataStory/pull/4)，基于 P2。部署不等于合并。
- 进入「知识库」创建私有库和子目录，写文档或引用资产。输入 `[[` 选择目标。普通文档不公开，也不计入五类资产。一人最多 500 条目录/文档记录、12 层，每篇最多 50 个正文引用。手动保存；版本冲突时保留输入。
- 「关联知识与附件检索」可以加入目录、维护引用/依赖/调用。只有主动勾选公开、两端都是当前公开资产的关系才会展示在公开图谱。图谱限量展示；列表截断不影响正文引用。默认发现入口仍是主题星云。
- 资产作者点「解析附件」才会建立检索索引。TXT、MD、JSON 需 UTF-8，PDF 提取文字，Office 使用既有预览服务。每个源文件 ≤ 5 MiB，最多 60 页、60,000 字符；无 OCR。Office 如显示转换中，稍后再点解析；终止失败后等待至少一分钟再试。检索按权限和当前版本匹配，支持空格分隔多个词，未批量索引存量内容。

### 验证

- Node.js 24：`npm --prefix apps/server test` 65 通过，0 失败。私有样本导入及外接性能数据库的两项测试未启用；没有对生产环境做压测。`node --test apps/marketing/marketing.test.mjs` 3 通过。
- 浏览器：`knowledge-check.mjs`、`document-check.mjs`、`studio-check.mjs 2`、`discovery-refine-check.mjs` 通过。覆盖三种宽度和双主题、Markdown 引用往返、保存冲突、搜索、图谱与原有资产功能。专项回归包含 301 条反链、改名和撤回、同一文件改私有、超长转义标题。
- 正式机：应用账号在隔离的 512 MiB 临时服务运行 9 项合成解析测试，包括 PDF 子进程中断恢复、Office 合成缓存和失败重排。切换前后均以 PostgreSQL 临时表、合成账号、模拟附件验证写入、引用、检索和撤回，事务回滚。不写入真实资产，不使用真实 TOS 文件。
- 两个域名分别检查首页、登录、发现两视图、API、儿童项目、静态包、知识库、图谱和访问限制，共 26 个响应符合预期。1440/390 宽度亮暗浏览器验收通过。应用健康检查正常。

### 部署和回退

1. 对照当前 P2 发布、锁文件和候选包摘要，单独解包，保留原营销页、原型和未变化的生产依赖。构建必须包含 `dist/knowledge/extract-pdf.mjs`，Linux 需 `/usr/bin/prlimit`。
2. 先用 PostgreSQL 自定义格式备份并核验目录，再用迁移角色执行 `009-knowledge.sql`。仅为应用角色授予四张新增表的 SELECT、INSERT、UPDATE、DELETE 权限。验证候选只读路由、合成数据流程和文件摘要。
3. 原子切换发布链接并重启应用。检查健康、知识图谱、编辑器资源、预览和代理服务。发布目录的 `release-info.txt` 记录提交、前一版本路径、包摘要与迁移版本。
4. 如需回退，核对上一版本为 P2 `86104ac9d517d9c27b958311c820e903cb147756`，原子切回该目录、重启并复查健康和访问权限。保留新增表与上线后写入，不用旧备份覆盖当前库。
