# 编辑与附件 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 按实际选区排版和可靠上传大文件。
**Architecture:** 由编辑器事务处理换行；服务器共享上传限额，Nginx 只放宽资产入口。
**Tech Stack:** Node 24、TipTap、Fastify、TOS、Chrome。
## Global Constraints
单文件 100 MiB；10 个附件；不更改授权和发布语义。
---
### Task 1: 按行格式化
- [ ] apps/server/scripts/editor-lines-check.mjs：三行取中间一行，验证 `assert.equal(await body.locator('h2').innerText(),'中间')`，运行 node apps/server/scripts/editor-lines-check.mjs 复现整篇错误。
- [ ] apps/server/client/document-editor.mjs、markdown-desk.mjs 与 apps/web/document-workspace.css：保留换行、按选区变更块样式，提供选区常用操作。构建并重跑浏览器测试，验证撤销、亮暗及窄屏，提交编辑器改动。
### Task 2: 附件
- [ ] apps/server/test/attachments.test.mjs 及 CLI 子进程测试：验证 100*1024*1024 字节可用、超一字节失败。node --test apps/server/test/attachments.test.mjs 先观察旧限额拒绝。
- [ ] 同步 apps/server/src/assets/files.ts、office.ts、documents.ts、tos.ts、preview-routes.ts、app.ts 和 client/document-tools.mjs、ops/aidatastory/nginx-ip.conf、apps/cli/aidatastory.mjs，隔离大文件内存并保留预览降级。更新 README、脚本 SHA，重跑并提交。
### Task 3: 发布
- [ ] Node 24 运行 npm --prefix apps/server test、node --test apps/marketing/marketing.test.mjs、桌面手机 Chrome。GitHub PR 对齐提交，备份 Nginx 与旧服务，候选验证后切换，核对健康、CLI 与大文件入口；失败指回旧服务和配置。
