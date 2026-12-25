# Quick Capture Sessions Implementation Plan

**Goal:** 会话中生成和修订五类资产卡片，浏览历史，从任一版本预填新增资产。

**Architecture:** 使用已有私有工作稿存储，独立类型与版本空间。服务器保存每轮请求、回复与卡片快照；浏览器只发送本轮需求、会话版本和基准卡片编号。

**Tech Stack:** Node 24、Fastify、PostgreSQL、原生 dialog、Playwright。

## Global Constraints

- 登录账号隔离，单条最多 4000 字，来源及 CSRF 校验；模型结果不决定公开状态。
- 历史消息内展示，每轮独立版本。导入不落正式资产，不重新请求模型。
- CLI 无需调整：会话只用于网页辅助编辑，资产命令、权限、校验及返回值不变。

---

### Task 1: 会话接口和指定版本导入

- [x] apps/server/test/documents.test.mjs 增加端到端模拟模型测试；运行 `node --test --test-name-pattern=capture apps/server/test/documents.test.mjs` 确认路由尚未实现。

~~~js
const result=await owner.post('/workspace/chats/turn',{text:'生成巡检助手'});
assert.equal(result.statusCode,200);
const {id}=result.json();
assert.equal((await other.get('/workspace/chats/'+id)).statusCode,404);
~~~

- [x] 新建 apps/server/src/assets/capture-chat.ts；在 apps/server/src/assets/assist.ts 共享限流和模型请求；apps/server/src/assets/documents.ts 隔离普通工作稿。apps/server/src/app.ts 注册路由和静态文件，按 owner、id、version 取服务端快照，用 editor 预填。

~~~sql
SELECT seq::text,content FROM document_drafts
WHERE owner_id=$1 AND doc_id=$2 AND kind='capture_chat' AND base_version=-1
~~~

- [x] `npm --prefix apps/server run build` 后重跑测试，覆盖历史、旧版、跨账号、失效版本、删除和草稿隔离，全部通过后提交。

### Task 2: 消息流与版本卡片

- [x] apps/server/scripts/studio-check.mjs 覆盖失败后重试、追问、历史续聊和卡片交接；apps/server/scripts/topic-check.mjs 保留键盘与响应式回归。

~~~js
await page.getByRole('dialog').waitFor();
await page.getByRole('button',{name:'确认并带入新增'}).first().click();
await page.getByRole('heading',{name:'新建资产 · Agent'}).waitFor();
~~~

- [x] apps/server/src/assets/workspace.ts 和 apps/web/atlas.mjs 保留悬浮栏入口，添加历史；apps/web/capture-chat.mjs、apps/web/capture-chat.css 管理历史侧栏、消息卡片和输入状态。卡片操作指定版本，服务端再次验证。

~~~js
const request={text,csrf,id:session.id,seq:session.seq,base};
dialog.showModal();
~~~

- [x] `node apps/server/scripts/studio-check.mjs` 与 `node apps/server/scripts/topic-check.mjs` 通过 1440、390、320 亮暗主题后提交；运行 `npm --prefix apps/server test` 零失败。

发布步骤：同步 PR，按 ops/aidatastory/deploy/README.md 预检、部署、验证双域名与回退点。
