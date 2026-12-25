# AIDataStory 宣传首页（DEV-01）

从项目根目录运行 `node apps/marketing/build.mjs`，生成 `apps/marketing/dist/`，默认链接同站点的 `/discover`、`/register`、`/login`。仅在本机需要原型预览时运行 `ADS_MARKETING_DEMO=1 node apps/marketing/build.mjs`。在项目根目录启动本地静态服务，例如 `python3 -m http.server 60882 --bind 127.0.0.1`，打开 `/apps/marketing/dist/`。演示构建依赖工作区里的产品原型，请勿单独部署该构建。

跨站点联调时，同时设置 `ADS_DISCOVER_URL`、`ADS_REGISTER_URL` 为真实产品地址（绝对 HTTPS URL 或站点根路径），并指定空的发布输出目录作为构建脚本第一个参数。输出包含 `index.html`、`galaxy.js` 和公众号原图 `iceblue-wechat.jpg`；不复制账号系统或演示资产。本批次不部署站点，不接真实注册。

视觉源仍是已确认的 `outputs/aidatastory-homepage/`。构建器只替换首屏入口区，三屏布局、滚动和星链脚本继续使用原版。入口测试：`node --test apps/marketing/marketing.test.mjs`。
