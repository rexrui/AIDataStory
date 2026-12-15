# Knowledge P3–P5 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 私有知识库、权限安全的关系和正文/附件搜索。

**Architecture:** PostgreSQL 以账号、版本、资产和文件约束可见性。Fastify SSR 与现有 Tiptap 渐进增强，预览服务继续转换 Office。

**Tech Stack:** Node 24 / Fastify / PostgreSQL / Tiptap / Playwright

## Global Constraints

2C2G，不增设常驻服务；普通文档不进入五类资产。未授权标题、摘要、反链、文件不可见。仅合成写入。独立分支；不提交私密数据和编译产物。

---

### Task 3: P5 解析器（独立底层模块，供工作区调用）

**Files:** 新建 apps/server/src/knowledge/extract.ts、apps/server/test/extract.test.mjs。如需 PDF.js 独立运行模块可加 apps/server/client/extract-pdf.mjs、修改 apps/server/scripts/build-document.mjs 生成 apps/server/dist/knowledge/extract-pdf.mjs 及所需 PDF worker，不改已有浏览器输出；上线会额外打包必要生成文件，请报告具体路径。不增加运行时依赖。Node 24；2C2G，不新增常驻服务；合成数据。
**Interface:** export async function extractText(file:Attachment, bytes:Buffer, officeDir?:string):Promise<{state:'ready';text:string;truncated:boolean}|{state:'pending'|'unsupported'|'failed'}>。不负责鉴权、存储、查询、轮询，并发由调用方限制 1。
- [ ] 先编写 `assert.equal((await extractText(f,bytes)).state,'ready')` 等用例，`node --test apps/server/test/extract.test.mjs` 在没有实现时失败。
- [ ] TXT/MD/JSON UTF8，PDF 真实文本抽取（可用已装的 pdfjs-dist，独立 Node 子进程，剔除环境密钥，禁外部资源、权限限制、时间和内存限制，不能在 Fastify 主进程解析 PDF，不写临时明文），Office 用 `new OfficePreviewCache(officeDir).ensure(file,bytes)` 的有界就绪 PDF，未就绪返回 pending。核实输入长度、存在的摘要和上限 5 MiB，输出最多 60000 字符，PDF 上限 60 页，处理截断标志；无字符、损坏、超时、缺依赖可控返回，ZIP/图片 unsupported。不向日志输出文档。
- [ ] 测试成功和损坏 PDF、文本、界限、Office pending/ready（合成预览缓存）、冲突摘要、unsupported。`npm --prefix apps/server test` 通过后按文件提交 `feat: extract bounded text from protected document attachments`，git -c user.name=rexrui -c user.email=3296149+rexrui@users.noreply.github.com commit --only，勿推送；主任务负责 GitHub。

### Task 4: P3 / P4 / P5 工作区集成

**Files:** 新增 apps/server/migrations/009-knowledge.sql、apps/server/src/knowledge/{routes,store,views,search}.ts、apps/web/knowledge.css、apps/web/knowledge.mjs、apps/server/test/knowledge.test.mjs、apps/server/scripts/knowledge-check.mjs；接入 apps/server/src/{app,db,identity/views,discovery/store,assets/store}.ts，复用编辑器和阅读器。
- [ ] `assert.equal((await get('/knowledge')).statusCode,200)`，建库、文件夹和文档，跨账号读取 404，循环移动 409；`node --test apps/server/test/knowledge.test.mjs` 初次失败。
- [ ] `knowledge(app,db,context,files,officePreviewDir)` 注册 GET 和带 CSRF 校验的 POST。`UPDATE knowledge_nodes SET version=version+1 WHERE owner_id=$1 AND id=$2 AND version=$3 RETURNING id`；同一作者的树写入串行化。目录、普通文档及多处引用分别检查权限。私有文档复用编辑器与安全渲染。
- [ ] `assert.doesNotMatch((await guest.get('/knowledge/graph')).body,/私有标题/)`；按稳定 ID 建立引用、调用和依赖，读时过滤两端可见性，关联和反链共用关系查询，个人和公开图谱独立。
- [ ] `assert.match((await get('/knowledge?q=正文词')).body,/正文词/)`，覆盖无权文件与撤回。接入 `extractText(file,bytes,officeDir)`，串行按需解析，索引与当前版本逐文件比对，不存恢复稿。发现与工作区补全文检索。
- [ ] `npm --prefix apps/server test`、`node --test apps/marketing/marketing.test.mjs`、`node apps/server/scripts/knowledge-check.mjs`、`node apps/server/scripts/document-check.mjs` 验证桌面手机、亮暗、编辑保存及权限。提交 `feat: organize and search personal knowledge with permission-aware links`。复查差异，推送独立分支，草稿 PR，备份、迁移、验证、原子切换并记载回退。
