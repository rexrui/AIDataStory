# Floating AI Capture Implementation Plan

**Goal:** 在我的资产底部悬浮记录，一次识别类型并交给用户核对。

**Architecture:** 复用整理接口，用 auto 标识请求类型判断。成功后通过同源表单将原文、类型和建议交给新建页，再校验建议、转义展示，不二次调用模型。失败时不导航。

**Tech Stack:** Node.js 24、Fastify、TypeScript、浏览器原生模块、CSS、Playwright。

## Global Constraints

- 4000 字，约 240ms，减少动态效果下不播放，亮暗主题和手机可用。
- 不进 URL 或浏览器存储；保留原文，先核对再填入；不自动发布。
- CLI 无需调整：仅网页辅助整理，原有写入协议及权限不变。

---

### Task 1: 一次分类和建议交接

- [x] 在 apps/server/test/assets.test.mjs 用模拟方舟响应遍历五类并拒绝无效类型。运行 `node --test apps/server/test/assets.test.mjs`，原版返回 400，改版通过。

~~~js
const r=await post('/studio/suggest',{csrf,type:'auto',text:'调用工具'},owner);
assert.equal(r.json().type,'tool');
~~~

- [x] apps/server/src/assets/assist.ts 复用认证、配额；仅自动请求要求输出 type。用 contentKeys 和字段长度限制可见建议。apps/server/src/app.ts 在 POST /workspace/capture 对建议再过滤、放入转义的模板。apps/web/studio-assist.mjs 将原渲染逻辑提取为 showSuggestions(suggestions)，交接时只展示。

~~~js
const type=auto?parsed.type:b.type;
if(typeof type!=='string'||!isType(type))throw Error();
return auto?{type,suggestions}:{suggestions};
~~~

- [x] `npm --prefix apps/server run build` 后重跑上述测试，预期通过；逐项检查并提交分类与交接。

### Task 2: 悬浮输入栏

- [x] apps/server/scripts/topic-check.mjs 检查列表高度、收放中间态和末行；apps/server/scripts/studio-check.mjs 模拟先失败再成功。运行 `node apps/server/scripts/topic-check.mjs` 预期旧版有选择器。

~~~js
assert.equal(await capture.locator('select').count(),0);
const before=await p.locator('.atlas-scroll').boundingBox();
await note.focus();
assert.deepEqual(await p.locator('.atlas-scroll').boundingBox(),before);
~~~

- [x] apps/server/src/assets/workspace.ts 删除选择器，加入提示、发送和状态。apps/web/atlas.css 设定位、末尾净空与动效；apps/web/atlas.mjs 处理 Esc、组合输入、防重、错误重试和成功表单交接。

~~~css
.atlas-space{position:relative}
.atlas-capture{position:absolute;inset-inline:0;margin-inline:auto}
@media(prefers-reduced-motion:no-preference){#atlas-note{transition:height 240ms ease}}
~~~

~~~js
const response=await fetch('/studio/suggest',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({csrf:form.elements.csrf.value,type:'auto',text:note.value})});
if(!response.ok)throw Error(String(response.status));
~~~

- [x] 运行上述浏览器测试及 `node apps/server/scripts/studio-check.mjs`，检查 1440、390、320 宽度与主题，提交通过的 UI 和测试。
- [x] 运行 `npm --prefix apps/server test`，159 项通过，2 项跳过，零失败。

发布步骤：核对 GitHub PR 和提交，按 ops/aidatastory/deploy/README.md 核对基线、预检、发布、检查两个域名的资源与健康状态。
