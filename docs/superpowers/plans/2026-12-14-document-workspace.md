# 资产文档工作区 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 对齐实际部署，让五种资产能直接读写正文和按需查看属性。

**Architecture:** Fastify SSR 生成权限对应的页面，Tiptap 只增强编辑表单，失败保留普通文本区。只读端按已过滤数据生成目录；原附件路由鉴权。

**Tech Stack:** Node.js 24、TypeScript、Tiptap、Playwright、PostgreSQL、TOS。

## Global Constraints

- 仅发布已验证的分支版本；保留旧版本，不迁移数据。
- 草稿、私有、公开使用同一字段。隐私附件不随资产发布。手机与桌面、亮暗均验收。

---

### P0 · 对齐基线

- [x] 比对 `apps/server/migrations` 的逐文件 SHA256、依赖锁、`apps/server/src/main.ts` 及线上页面的 `data-document-reader`，确认不需要数据库写入。
- [x] 在新发布目录运行 `npm ci --omit=dev --ignore-scripts`，检查 `node --input-type=module -e "await import('./dist/app.js')"` 退出 0，单独验证 ops/aidatastory 下现有 Office 预览服务。

### P1 · 阅读与写作

- [x] 在 `apps/server/test/rich-content.test.mjs` 中断言 `assert.ok(markup.indexOf('data-rich-editor') < markup.indexOf('id="editor-01"'))`，并验证只读预览不出现二次返回、公开正文只出现一个复制入口。运行 `node --test apps/server/test/rich-content.test.mjs` 确认基线失败。
- [x] 修改 `apps/server/src/assets/views.ts` 的 editor()，独立排版正文与属性，保持原表单键名。修改 `apps/server/src/assets/document-view.ts` 和 `apps/server/src/community/routes.ts`，将公开复制入口移至正文并沿用计数路径。
- [x] 在 `apps/web/document-reader.mjs` 与 `apps/server/client/document-editor.mjs` 处理目录、键盘、保存状态和无损切换；在 `apps/web/document-workspace.css` 共用正文排版、双主题和窄屏规则。
- [x] `npm --prefix apps/server test` 和 `node --test apps/marketing/marketing.test.mjs` 全部通过。运行 `node apps/server/scripts/document-check.mjs`，覆盖富文本、发布与权限、附件、移动端、双主题；检查截图。
- [x] 逐文件检查暂存差异；提交、推送独立分支，核对 GitHub SHA、创建 PR。原子切换并验证健康检查、静态模块、真实公开资产及原有路由；失败切回旧目录并重启，记录结果。

### 隔离预览服务验收

- [x] 在 systemd 250 的独立任务上复现并解决命名空间启动失败；用只读空目录覆盖转换进程中的 /run/systemd。验证任务能读自己的输入，不能通过原路径访问任务缓存、管理套接字或应用配置。
- [x] 将 `ops/aidatastory/ads-preview-app.conf` 用作应用的 systemd drop-in。缓存根目录由应用用户持有、转换组共享，模式 2750；专用转换用户不具备应用身份。转换器保持断网、单任务、宏禁用及资源限制。
- [x] 用合成 DOCX 验证转换、自动派发与 PDF 文件头；以只读连接检查候选应用的公开页面及文档模块。服务端 32 项通过，私有夹具和独立性能库 2 项未启用；宣传页 3 项通过。专项 document-check、studio-check 2、discovery-refine-check 通过。额外的 studio-check 3 在管理员举报审核导航未标记 aria-current 处停止，与未修改的 main 基线一致。

### 2026-12-14 · 发布结果

- [PR #2](https://github.com/rexrui/AIDataStory/pull/2) 独立分支发布，应用构建来自 `bf3fd70`，包含预览隔离兼容修复的发布提交为 `0d78640`。未合并发现列表实验。
- 两个域名的首页、登录、发现双视图、公开资产及独立子站可用。线上 7 份脚本与样式的 SHA256 与构建一致。桌面 / 手机公开详情访问、亮暗、返回列表、匿名访问编辑页转登录通过。保存、发布、剪贴板与附件权限使用本地合成数据测试；未改写线上资产。
- 回退所需的上一版本路径、发布目录和摘要留在主机的 `release-info.txt`，不将机器配置和环境文件放入仓库。必要时原子切回上一版本并重启应用，检查健康接口、发现和登录。旧阅读器只显示纯文本，回退期间避免覆盖富文本内容。
