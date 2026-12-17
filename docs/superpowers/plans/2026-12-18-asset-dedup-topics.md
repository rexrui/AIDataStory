# 资产查重与主题优先 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 让每次正式写入按 B 方案检查重复；星图默认可找主题，资产列表显示真实主题。
**Architecture:** PostgreSQL 候选索引、服务器确认值、网页及 CLI 共用规则。星图和列表复用现有 DOM、主题和视觉系统。
**Tech Stack:** Node 24、TypeScript、Fastify、PostgreSQL、Canvas、Chrome。

## Global Constraints

普通用户仅见本人和实际公开内容。高度重复才要求明确确认，公开仍需独立确认。CLI 与网页同一业务规则。保留亮暗模式、无外部私有数据传输。以 docs/superpowers/specs/2026-12-18-asset-dedup-topics-design.md 为验收依据。

### Task 14: 星图与列表 UI

- [x] 范围：apps/web/asset-topology.mjs、atlas.css、product-discovery.mjs、discovery-polish.css、apps/server/src/assets/{workspace,store}.ts、community/routes.ts、测试与需要的列表样式。遵循设计第 4 节。保留现有 API，owned 查询增加 topic_name；不得改动 app.ts、machine、CLI、数据库迁移。
- [x] 在 apps/server/scripts/constellation-check.mjs 或新增 topic-check.mjs、测试中先断言默认主题可见或可从索引访问，例 `assert.equal(new Set(visibleTopicIds).size,20)`。Node 24 下运行脚本观察失败。
- [x] 主题先排，资产名称后排；保留焦点、旋转、交互，必要时引线和紧凑可点击主题索引。列表主题由 `LEFT JOIN topics t ON t.id=r.content->>'topic'` 或可见发布版本取得，空时未分类；不要把未知主题替换为第一主题。我的资产、发现、收藏、作者、动态、举报相关条目等统一优化。保持可读性、间距、焦点和两套配色。
- [x] Node 24 构建，隔离 Chrome 亮暗桌面和手机 320/390，验证主题、旋转和列表；运行相关测试，报告可复验脚本和截图路径，按范围提交 `feat: prioritize sky topics and align asset lists`。

### Task 15: 服务端查重、网页和治理

- [x] 在 apps/server/test/duplicates.test.mjs 用隔离数据库先验证 `assert.equal(repeated.statusCode,409)`，同名、已删、工作稿、过期确认、公开权限及管理员治理。运行 node --test apps/server/test/duplicates.test.mjs 观察失败。
- [x] apps/server/migrations/013-duplicates.sql、src/db.ts、src/assets/duplicates.ts：维护版本化指纹、候选和治理状态。实现 `inspect(db,owner,id,type,content,action,version)`，返回 matches 和短期确认。按写事务锁串行核对，服务端不能信任预检。历史分批建索引，保留现有引用和附件权限。
- [x] 在 src/app.ts、assets/views.ts、machine/management.ts、scripts/import-private-agents.mjs 集成检查，管理端发现列表提供分组对比及带权限与版本检查的治理。机器预检 `POST /api/v1/manage/assets/check`，分页 `GET /api/v1/manage/duplicates`。测试按设计 1–3 节执行。
- [x] 构建及运行专项测试后仅暂存相关文件，提交 `feat: enforce visibility-scoped duplicate review across writes`。

### Task 16: CLI 与公开指南

- [x] 修改 apps/cli/aidatastory.mjs、README.md 及 apps/server/test/cli-http.test.mjs。使用真实子进程，先断言 `assert.equal(result.code,8)` 和 matches，观察旧命令失败。
- [x] 对接 check、duplicates、--confirm-duplicate VALUE、topic_name 和 JSON 警告，保留 --confirm 和版本要求。覆盖错配、成功重试与分页，更新 `shasum -a 256 apps/cli/aidatastory.mjs`。使用 `node --test apps/server/test/cli-http.test.mjs` 验证后提交。

### Task 17: 发布

- [x] 执行 `npm --prefix apps/server test` 和 `node --test apps/marketing/marketing.test.mjs`，检查浏览器与 CLI、GitHub SHA 和 PR。备份 PostgreSQL，先事务试跑迁移再提交，候选服务预检通过后切换，失败退回上一版。
- [x] 核对双域名健康、匿名权限、公开搜索、CLI 和 README 摘要，记录发布与回退版本。

## 发布验收 · 2026-12-18

- 代码版本：`2070922060698b99c9db1b835f6f217e1687ae51`。基于 #9 的草稿 PR #10，直接从提交构建，未合并主分支。CLI：已同步预检、重复列表、按次确认、退出码 8、警告、主题名、公开 README 和脚本摘要。
- Node 24：服务端 146/146（含独立 PostgreSQL、合成 Agent 样本、千条性能测试、CLI 子进程），首页 3/3。查重专项 PostgreSQL 与内嵌数据库各 8/8。覆盖并发、跨作者授权、隐私、旧公开版与工作稿、管理员恢复、预览返回、查重异常时保留输入和独立撤回。未向模型外发查重内容。
- Chrome 本地：默认、重置、旋转、点选、缩放、索引、切换列表、工作稿与公开主题、仍然保存和分组处理。1/5/7/20 主题；桌面、320 和 390 像素，亮暗检查。线上两个域名核对健康、星图、列表、匿名拒绝、公开 CLI 下载及 README；主域名用公开搜索和 Chrome 六种宽度/配色组合验收，未写入用户资产。
- 上线前完成数据库备份并验证归档可读，013 事务试跑回滚后正式应用，按批回填活动修订，确认无遗漏；以服务账号预检，切换后健康检查通过。上版 `53b7bb30f4c88b39f489cfa66c2490f87842fef2`。回退时核对服务器 release-info 中的 previous 与当前版本，将 current 原子指回旧版并重启服务，复查双域名健康、发现页和 CLI；保留新增表及审计，不覆盖期间的新写入。
