# ec7a722，静态证据与本地复现
## 结构
outputs/aidatastory-product-prototype/index.html:12–34、src/views.mjs:4（同目录）、apps/server/src/app.ts:115–120、apps/web/product-discovery.mjs:62–72,113–122：无筛选访客约 10 + 3N 个主体交互，登录加 2，管理加 1，更多加 1。深度 8。标题和查看按钮重复 N 次。工作台 apps/server/src/assets/workspace.ts:6–16 深度 7，16 + 2N 个主体交互，预览与编辑不同。未发现入口未用入参或导入。1440×900 管理员实测第一行从 y=386 开始，只能完整看 3 项。
## 层次
apps/web/atlas.css:72–78、app-theme.css:23–26,59–82、discovery-polish.css:30–63：字号 11 至 28，间隔 2 至 30，三表约 171 种十六进制色值（含覆盖值）。暗色侧栏浅底悬停有低至 1.09:1 风险（推算）。390px 快速记录挡住下方行。跳转链接先于导航、筛选、结果、记录。发现有空态、加载、失败重试、成功、焦点、禁用；工作台缺提交中及本地错误提示。
## 文案
apps/server/src/app.ts:94–102、apps/web/product-discovery.mjs:63–72、apps/server/src/assets/workspace.ts:16：登录可搜本人草稿但提示仅公开；关注动态范围不准；整理去向仅在 title 中。未见强制操作或夸大宣传。
## 开销
apps/web/product-discovery.mjs:1–7,104–122、atlas.mjs:1–6、apps/server/src/identity/views.ts:14：源码冷启动估算 JS 39,984 / 3,506 字节，五类齐全时约 25 / 20 请求。两页无常驻弹窗和闲时动画。未测 TTI。
