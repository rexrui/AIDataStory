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
- 生产候选路径：用独立迁移账号按编号执行 `001` 至 `006`，再给非超级用户应用账号授予业务表最小读写权限。`NODE_ENV=production` 不自动执行迁移，要求 `DATABASE_URL` 和 HTTPS `APP_ORIGIN`。应用只监听回环，HTTPS 由反向代理终止；如启用 `ADS_TRUST_LOCAL_PROXY=1`，代理必须覆盖来路转发头。生产安装可 `npm ci --omit=dev`，传入预构建 `dist/`、迁移文件、`apps/web/` 静态资源，以及 `outputs/aidatastory-product-prototype/` 的 `index.html`、`styles/` 和 `src/`。服务只公开渲染需要的静态白名单，不公开原型模拟应用，不安装 PGlite 或 TypeScript 编译器。
- 系统管理员不通过公开注册授予。由授权运维人员使用数据库管理账号核实账户后更新 `users.role`，并按上线流程记录操作者与目标；不要把提升角色的数据库权限暴露为公开网页路由。

## 当前边界

访客只读取当前公开版；附件读取复核当前权限。发现、互动治理与 [只读 CLI](../cli/README.md) 已接入。在专用本机数据库上加 `ADS_TEST_HTTP=1 ADS_TEST_PERF=1` 可跑真实 HTTP CLI 和 1,000 条资产负载用例。

编辑器单文件上限 100 MiB（104857600 字节），每资产最多 10 个。浏览器上传超过 5 MiB 的文件时分成 4 MiB 的片，顺序上传，按账户、资产和临时票据验证。两分钟未继续则释放缓冲区，重试从头开始。最后一片校验成功后（或旧客户端带 Prefer: respond-async），服务端返回 202 与临时 ticket，原账户 GET /workspace/upload/:ticket 查询进度，收到 200 后才能附加文件。等待期间可继续编辑，请勿关闭页面。任务状态仅保存在单实例内存中，完成后保留 30 分钟，服务重启或失败时请重试。较慢的公网存储链路可能需要十多分钟；大 JSON 的嵌套深度上限为 512。大文件与 Office 转换输入共用一个大传输名额；繁忙时请稍后重试。全文解析输入仍限 5 MiB，Office 转换结果仍限 25 MiB，无法预览的文件请下载原件。Nginx 在 HTTPS server 中引入 [上传专用 location](../../ops/aidatastory/upload-location.inc)，其他路径保持原限额。发布前备份原配置，执行 nginx -t 后再 reload；回退时同时移除新增 include。

私有 TOS 配置：`ADS_TOS_BUCKET`、`ADS_TOS_REGION`、`ADS_TOS_ENDPOINT`、`ADS_TOS_ACCESS_KEY`、`ADS_TOS_SECRET_KEY`，可选 `ADS_TOS_SESSION_TOKEN`。非开发环境不启用本地附件目录。2026-12-06 已完成 iceblueai 真实桶联调与服务器发布：五类资产共用附件字段，支持 PDF/MD/TXT/JSON/PNG/JPEG/WebP，Skill 另支持 ZIP；路径为 `assets/<topic>/<type>/<asset>/<attachment>/file.ext`。公开文件也通过应用授权下载；仅自己附件不随资产公开。详见[附件技术方案](../../docs/07-technical-architecture/03-五类资产字段与TOS附件方案.md)和[发布记录](../../docs/10-release-operations/11-TOS附件接入与品牌玩伴材料.md)。一次性恢复码在「个人设置 → 账号安全」生成。

备份使用同主版本的 `pg_dump`/`pg_restore`，在受限环境配置 `PGHOST`、`PGPORT`、`PGUSER`、`PGDATABASE` 和标准密码文件，另设置 `ADS_BACKUP_KEY_FILE` 指向 0600 权限的 64 位十六进制密钥文件。在 `apps/server` 下运行 `node scripts/backup.mjs dump /安全目录/备份.ads`；恢复前改设一个独立空的 `ads_restore_*` 数据库，再用相同密钥运行 `node scripts/backup.mjs restore /安全目录/备份.ads`。实际目标环境操作见 [候选交接](../../docs/10-release-operations/01-AIDataStory-MVP候选交接.md)。

Workbuddy 造数脚本仅供本地演示，不运行于生产、不迁移演示库到生产。
