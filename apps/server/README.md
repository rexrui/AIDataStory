# AIDataStory 本地账号与资产服务

技术栈：TypeScript、Node.js 24 LTS、Fastify 5、`pg`、版本化 PostgreSQL SQL。火山 TOS 是可选附件存储。

## 预览

在工作区根目录，用 Node.js 24 执行：

```sh
npm ci --prefix apps/server
npm test --prefix apps/server
ADS_DISCOVER_URL=/discover ADS_REGISTER_URL=/register node apps/marketing/build.mjs apps/server/.data/marketing
cd apps/server
ADS_MARKETING_DIR=.data/marketing npm start
```

打开 `http://127.0.0.1:60937/`。也可在已安装依赖后运行 `bash apps/server/start-dev.sh`。省略 `ADS_MARKETING_DIR` 时，根路径转到发现页。未配置 `DATABASE_URL` 时，回环地址的开发模式使用 `.data/identity` 内的持久 PGlite 数据；可用 `ADS_DATA_DIR` 另选空目录、`ADS_ATTACHMENT_DIR` 指定对应的独立附件目录。不要让两个进程同时打开同一个 PGlite 数据目录；`.data` 不提交。请用测试邮箱和密码。

## 独立 PostgreSQL 路径

- 本地验证：将 `ADS_TEST_DATABASE_URL` 指向专用的本机 `ads_test` 数据库，运行 `npm test`。测试只接受回环地址，在随机测试 schema 中执行并清理自己的 schema。无该变量时，测试使用独立临时 PGlite 目录。
- 迁移清单（`src/db.ts` 显式维护，禁止按目录自动补号）：`001`–`008`、`010`–`018`。`009-knowledge.sql` 属于已退役的旧知识树（无代码引用，被 `010` 取代），**不在现行清单**；存量库若含 `009` 的 `knowledge_nodes/pins/edges`，升级前按运维文档备份并核对 `010` 的旧表 DO 块。`015-owner-tags.sql` 引入按所有者稳定 ID 的 `tags`、修订绑定 `asset_revision_tags`，一次性重建当前工作/公开修订的标签、保留停用状态并隔离无主旧词，同时移除 `ads_saved_tags` 旧触发器。
- `016-platform-tags.sql` 按当前展示名归并全平台标签，排除隔离词，保留最早的 ID 和旧 ID 映射，任一停用则合并后停用。原稿正文保持不变。`017-assistant.sql` 保存用户、操作和请求号对应的回执，24 小时内可查询。两项按顺序升级，跳过已登记的迁移。
- 升级前先停写并备份，在隔离库确认能恢复，核对标签、修订、用户和资产，试跑升级及只读启动。上线后核对 `/readyz`、旧标签 ID、私有资产权限和助手保存。若需要回退，保持停写，先保全新增数据，再恢复升级前数据库和对应程序，复查后开放流量。只切换程序无法恢复被归并的旧标签。
- `018-assistant-search.sql` 增加标题索引和查重队列。运行账号需要 `duplicate_pending` 的 SELECT、INSERT、UPDATE（行锁）、DELETE。先在隔离恢复库验证升级和回退，停写备份后再上线。检查启动及队列消化情况。回退时旧应用须配套恢复 017 数据库状态，若已恢复写入，先保全并核对增量。
- 迁移账本与启动自检：首次运行新版时创建 `ads_schema_migrations(filename PK, applied_at)`。检测到 `8d32168` 完整基线（探针 SELECT 成功）的旧库会把 `001`–`008`、`010`–`014` 一次性戳记为已应用并**显式跳过整批重放（包括 `007` 的全局回填和触发器重建）**，随后按顺序执行 `015` 至 `018`；空库按顺序执行全部文件（`007` 仍会建触发器，`015` 随即删除）。此后重启只运行账本中缺失的文件，`015` 回填与停用名单不会重复执行。PostgreSQL 迁移在持咨询锁的专用连接上以 `statement_timeout=0` 运行，归还连接前 `RESET`；`migrate:false` 启动路径严格只读，只做基线探针和标签自检，不修库。启动时 `verifyTagSchema` 核对版本账本、表列、主键约束、运行角色权限、当前 schema 内旧触发器/函数已移除，以及当前修订的绑定一致性；不通过则拒绝就绪并输出逐项原因。运行中可用 `GET /readyz` 获取同样的 JSON 自检结果（`/healthz` 仅存活探针）。升级、备份、回退与隔离恢复步骤见 [IB-04/05 标签迁移升级与回退](../../docs/10-release-operations/12-IB04-05-标签可见性迁移015升级回退.md)。
- 生产候选路径：用独立迁移账号按 `src/db.ts` 的清单执行 `001`–`008`、`010`–`018`（或让非生产 `migrate:true` 启动自动迁移），再给非超级用户应用账号授予业务表最小读写权限（含 `tags`、`asset_revision_tags`、`assistant_requests`、`duplicate_pending` 的读写权限与 `tag_id_aliases` 的查询权限。读写权限包括 SELECT/INSERT/UPDATE/DELETE）。`NODE_ENV=production` 不自动执行迁移，要求 `DATABASE_URL` 和 HTTPS `APP_ORIGIN`。应用只监听回环，HTTPS 由反向代理终止；如启用 `ADS_TRUST_LOCAL_PROXY=1`，代理必须覆盖来路转发头。生产安装可 `npm ci --omit=dev`，传入预构建 `dist/`、迁移文件、`apps/web/` 静态资源，以及 `outputs/aidatastory-product-prototype/` 的 `index.html`、`styles/` 和 `src/`。服务只公开渲染需要的静态白名单，不公开原型模拟应用，不安装 PGlite 或 TypeScript 编译器。
- 系统管理员不通过公开注册授予。由授权运维人员使用数据库管理账号核实账户后更新 `users.role`，并按上线流程记录操作者与目标；不要把提升角色的数据库权限暴露为公开网页路由。

## 当前边界

访客只读取当前公开版；附件读取复核当前权限。发现、互动治理与 [只读 CLI](../cli/README.md) 已接入。在专用本机数据库上加 `ADS_TEST_HTTP=1 ADS_TEST_PERF=1` 可跑真实 HTTP CLI 和 1,000 条资产负载用例。

编辑器单文件上限 100 MiB（104857600 字节），每资产最多 10 个。浏览器上传超过 5 MiB 的文件时分成 4 MiB 的片，顺序上传，按账户、资产和临时票据验证。两分钟未继续则释放缓冲区，重试从头开始。最后一片校验成功后（或旧客户端带 Prefer: respond-async），服务端返回 202 与临时 ticket，原账户 GET /workspace/upload/:ticket 查询进度，收到 200 后才能附加文件。等待期间可继续编辑，请勿关闭页面。任务状态仅保存在单实例内存中，完成后保留 30 分钟，服务重启或失败时请重试。较慢的公网存储链路可能需要十多分钟；大 JSON 的嵌套深度上限为 512。大文件与 Office 转换输入共用一个大传输名额；繁忙时请稍后重试。全文解析输入仍限 5 MiB，Office 转换结果仍限 25 MiB，无法预览的文件请下载原件。Nginx 在 HTTPS server 中引入 [上传专用 location](../../ops/aidatastory/upload-location.inc)，其他路径保持原限额。发布前备份原配置，执行 nginx -t 后再 reload；回退时同时移除新增 include。

私有 TOS 配置：`ADS_TOS_BUCKET`、`ADS_TOS_REGION`、`ADS_TOS_ENDPOINT`、`ADS_TOS_ACCESS_KEY`、`ADS_TOS_SECRET_KEY`，可选 `ADS_TOS_SESSION_TOKEN`。非开发环境不启用本地附件目录。2026-12-06 已完成 iceblueai 真实桶联调与服务器发布：五类资产共用附件字段，支持 PDF/MD/TXT/JSON/PNG/JPEG/WebP，Skill 另支持 ZIP；路径为 `assets/<topic>/<type>/<asset>/<attachment>/file.ext`。公开文件也通过应用授权下载；仅自己附件不随资产公开。详见[附件技术方案](../../docs/07-technical-architecture/03-五类资产字段与TOS附件方案.md)和[发布记录](../../docs/10-release-operations/11-TOS附件接入与品牌玩伴材料.md)。一次性恢复码在「个人设置 → 账号安全」生成。

备份使用同主版本的 `pg_dump`/`pg_restore`，在受限环境配置 `PGHOST`、`PGPORT`、`PGUSER`、`PGDATABASE` 和标准密码文件，另设置 `ADS_BACKUP_KEY_FILE` 指向 0600 权限的 64 位十六进制密钥文件。在 `apps/server` 下运行 `node scripts/backup.mjs dump /安全目录/备份.ads`；恢复前改设一个独立空的 `ads_restore_*` 数据库，再用相同密钥运行 `node scripts/backup.mjs restore /安全目录/备份.ads`。实际目标环境操作见 [候选交接](../../docs/10-release-operations/01-AIDataStory-MVP候选交接.md)。

Workbuddy 造数脚本仅供本地演示，不运行于生产、不迁移演示库到生产。

## 目录检索版本的验收与回退

此版本未新增数据库迁移。不批量更新资产。工作区按权限和查询取总数，默认每页 20 条，可选 50、100。常用筛选留在当前浏览器，按账号和页面区分。发现页只在管理员明确选择时列出已删除资产。星图可聚合超过 8 条的主题；二度关联展示最多 12 个可见目标，不经过隐藏或已删除的中间节点（可见性遵循当前查询范围）。

1. 在 PR 对应的提交运行 Node 24 服务端和首页测试；本地 Chromium 验收使用临时库，配置 `ADS_PLAYWRIGHT_MODULE` 和 `ADS_CHROME`，分别运行 `node apps/server/scripts/topic-check.mjs`、`node apps/server/scripts/constellation-check.mjs`、`node apps/server/scripts/discovery-refine-check.mjs`。
2. 发布需另行批准。构建前记录现网提交、静态资源与服务版本，确认备份可恢复。使用 `ADS_DISCOVER_URL=/discover ADS_REGISTER_URL=/register node apps/marketing/build.mjs` 构建首页；将服务、网页、首页、CLI 文件按同一提交打包。先在预发布验证已登录与匿名访问、分页、恢复稿上限、星图权限、CLI 下载及摘要；再切换线上版本，核对健康、两个列表、首页和 CLI 文档与脚本哈希。不要把测试库或本机配置带到线上。
3. 如出现 5xx、权限异常或页面资源不一致，立即切回记录的上一完整版本并重新检查。不要清空数据库或回放旧迁移。已在独立服务分支实施的 Video Remix CORS（#28）只做源码整合，不随网站自动重启。保留原独立服务回退点。历史星图待办分支和琥珀色实验均未纳入本次发布范围。
