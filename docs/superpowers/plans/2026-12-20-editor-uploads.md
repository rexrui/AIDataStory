# 编辑与附件 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [x]`) syntax for tracking.

**Goal:** 按实际选区排版和可靠上传大文件。
**Architecture:** 由编辑器事务处理换行；服务器共享上传限额，Nginx 只放宽资产入口。
**Tech Stack:** Node 24、TipTap、Fastify、TOS、Chrome。
## Global Constraints
单文件 100 MiB；10 个附件；不更改授权和发布语义。
---
### Task 1: 按行格式化
- [x] apps/server/scripts/editor-lines-check.mjs：三行取中间一行，验证 `assert.equal(await body.locator('h2').innerText(),'中间')`，运行 node apps/server/scripts/editor-lines-check.mjs 复现整篇错误。
- [x] apps/server/client/document-editor.mjs、markdown-desk.mjs 与 apps/web/document-workspace.css：保留换行、按选区变更块样式，提供选区常用操作。构建并重跑浏览器测试，验证撤销、亮暗及窄屏，提交编辑器改动。
### Task 2: 附件
- [x] apps/server/test/attachments.test.mjs 及 CLI 子进程测试：验证 100*1024*1024 字节可用、超一字节失败。node --test apps/server/test/attachments.test.mjs 先观察旧限额拒绝。
- [x] 同步 apps/server/src/assets/files.ts、office.ts、documents.ts、tos.ts、preview-routes.ts、app.ts 和 client/document-tools.mjs、ops/aidatastory/upload-location.inc、apps/cli/aidatastory.mjs，隔离大文件内存并保留预览降级。更新 README、脚本 SHA，重跑并提交。
### Task 3: 发布
- [x] Node 24 运行 npm --prefix apps/server test、node --test apps/marketing/marketing.test.mjs、桌面手机 Chrome。GitHub PR 对齐提交，备份 Nginx 与旧服务，候选验证后切换，核对健康、CLI 与大文件入口；失败指回旧服务和配置。

## 发布验收（2026-12-20）
- 正式应用提交 `0cb0dd6bea9b784284bea7c3638f7294b4c4ceb6`，见 [PR #11](https://github.com/rexrui/AIDataStory/pull/11)。生产切换不代表合并。未变更数据库结构。
- Node 24 服务端 150/150（含本地 PostgreSQL、HTTP、性能、真实 CLI 子进程）；首页 3/3。Chrome 三组脚本覆盖 5 类资产、跨段、旧换行、混合样式、撤销、亮暗与 1440/390/320 像素、失败重试、未授权访问。
- 本地真实浏览器 100 MiB 分 25 片，保存、私有预览、下载成功，超过 1 字节拒绝。CLI：已同步（pull/export 上限、长度与超时、README、SHA-256）；浏览器分片不新增 CLI 上传权限。
- 公网整包请求曾 504，最终网页改用每片 4 MiB；上线后未登录 4 MiB 请求返回 403。真实 TOS 测试用 6 MiB 文件写入、读回校验、删除后 404；旧的 100 MiB 单次测试未跑完。未在生产账号上执行完整 100 MiB 端到端写入。两个域名健康检查正常，编辑器、样式、CLI 与 README 摘要均匹配。
- 回退分片改动：恢复到 `756c0c9`（整包传输有超时风险）。完整回退：恢复到 `2070922060`，还原发布目录的 nginx-before.conf，nginx -t 后重载，重启应用并检查 /healthz。版本与路径保留在服务器 release-info.txt。回退前先确认没有正在写入的任务，旧版无法预览超出旧上限的文件。
