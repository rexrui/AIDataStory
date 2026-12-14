# 资产文档工作区 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 对齐实际部署，让五种资产能直接读写正文和按需查看属性。

**Architecture:** Fastify SSR 生成权限对应的页面，Tiptap 只增强编辑表单，失败保留普通文本区。只读端按已过滤数据生成目录；原附件路由鉴权。

**Tech Stack:** Node.js 24、TypeScript、Tiptap、Playwright、PostgreSQL、TOS。

## Global Constraints

- 仅发布已验证的分支版本；保留旧版本，不迁移数据。
- 草稿、私有、公开使用同一字段。隐私附件不随资产发布。手机与桌面、亮暗均验收。

---

### P0 · 对齐基线

- [ ] 比对 `apps/server/migrations` 的逐文件 SHA256、依赖锁、`apps/server/src/main.ts` 及线上页面的 `data-document-reader`，确认不需要数据库写入。
- [ ] 在新发布目录运行 `npm ci --omit=dev --ignore-scripts`，检查 `node --input-type=module -e "await import('./dist/app.js')"` 退出 0，单独验证 ops/aidatastory 下现有 Office 预览服务。

### P1 · 阅读与写作

- [ ] 在 `apps/server/test/rich-content.test.mjs` 中断言 `assert.ok(markup.indexOf('data-rich-editor') < markup.indexOf('id="editor-01"'))`，并验证只读预览不出现二次返回、公开正文只出现一个复制入口。运行 `node --test apps/server/test/rich-content.test.mjs` 确认基线失败。
- [ ] 修改 `apps/server/src/assets/views.ts` 的 editor()，独立排版正文与属性，保持原表单键名。修改 `apps/server/src/assets/document-view.ts` 和 `apps/server/src/community/routes.ts`，将公开复制入口移至正文并沿用计数路径。
- [ ] 在 `apps/web/document-reader.mjs` 与 `apps/server/client/document-editor.mjs` 处理目录、键盘、保存状态和无损切换；在 `apps/web/document-workspace.css` 共用正文排版、双主题和窄屏规则。
- [ ] `npm --prefix apps/server test` 和 `node --test apps/marketing/marketing.test.mjs` 全部通过。运行 `node apps/server/scripts/document-check.mjs`，覆盖富文本、发布与权限、附件、移动端、双主题；检查截图。
- [ ] 逐文件检查暂存差异；提交、推送独立分支，核对 GitHub SHA、创建 PR。原子切换并验证健康检查、静态模块、真实公开资产及原有路由；失败切回旧目录并重启，记录结果。
