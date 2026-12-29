# AIDataStory 宣传首页

仅宣传首页 `/` 的三屏与联系弹层固定暗色，首绘与星图底色为 `#050a0e`。发现、登录注册和工作区等 AI 资产页面继续固定亮色。两侧都不提供配色切换，不读取或覆盖已存的外观偏好。三屏构图、品牌图、五类资产切换和按授权读写的 CLI 说明沿用官网设计。产品站在运行时填入公开示例和已登录入口。

## 构建和测试

使用 Node.js 24，在仓库根目录运行以下命令。

```sh
ADS_DISCOVER_URL=/discover ADS_REGISTER_URL=/register node apps/marketing/build.mjs
node --test apps/marketing/marketing.test.mjs
```

默认构建同样指向本站的 `/discover`、`/register` 和 `/login`。跨站联调需同时设置两个目标地址，使用绝对 HTTPS URL 或站点根路径。可将空输出目录作为构建脚本第一个参数。

构建以 `outputs/aidatastory-homepage/` 为源，输出到 `apps/marketing/dist/`。请将 `index.html`、`galaxy.js` 和原图 `iceblue-wechat.jpg` 配套交付。脚本地址用内容摘要区分缓存版本，浏览器通过完整性校验拒绝不匹配的脚本。首次绘制前或脚本不可用时，内联 SVG 在暗底上显示冰蓝与暖橙静态星轨，首屏文案和入口可用。减少动态效果时画布保留静帧。

## 本地演示

仅供本机原型预览时运行 `ADS_MARKETING_DEMO=1 node apps/marketing/build.mjs`。从项目根目录启动 `python3 -m http.server 60882 --bind 127.0.0.1` 后访问 `http://127.0.0.1:60882/apps/marketing/dist/`。演示依赖工作区中的产品原型，不要单独部署。正式构建只包含官网文件。
