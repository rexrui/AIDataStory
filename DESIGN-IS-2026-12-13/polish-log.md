# 本地验证记录

同一套 10 条合成记录，覆盖五种资产，使用隔离数据库。截图保留在本地 outputs/asset-index-review/，未上传仓库。对照文件例如 before-discover-1440-dark.png 和 final-discover-1440-dark.png、before-workspace-390-light.png 和 final-workspace-390-light.png。

1. 重排信息：1440 × 900 管理员视角，发现列表顶部从 y=386 移到 y=286（首行内容 y=287），首屏完整记录从 3 条增加到 7 条。保留标题和用途作为打开入口，定位星图为独立操作。
2. 校正图标和布局：消除收藏图标与星光重名、浅底暗色标签、平板时间隐藏及手机筛选栏断行。工作台为快速记录单独留出空间，矮屏按普通文档滚动。
3. 交互回归：修复空态主题、页脚对比度与标签回车重复加载。覆盖输入、菜单键盘导航、星图往返、无结果、模拟失败和重试。320、390、768、820、940、1024、1440 宽度下将焦点切至最后一条，记录底部均在快速记录区上方。

## 可复现检查

Node 24。先运行 npm --prefix apps/server test（30 通过，私有导入及性能基线默认跳过），node --test apps/marketing/marketing.test.mjs（3 通过）。提供 ADS_PLAYWRIGHT_MODULE 和 ADS_CHROME 后运行：

- node apps/server/scripts/discovery-refine-check.mjs：通过 1440、390、320 三档。
- node apps/server/scripts/studio-check.mjs 2：两页相关资产及账号流程通过同样三档。
- 完整 studio-check.mjs 第三阶段在 /admin/reports 当前导航断言停止。原共享导航没有将管理页标题映射到当前项，未改动管理页或跳过该断言。该阶段后续管理页面用例尚未通过验证。
