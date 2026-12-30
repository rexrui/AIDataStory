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
- `019-usage.sql` 新增 asset_usage，仅运行账号需 SELECT、INSERT、UPDATE。旧复制事件不回填。回退到 018 程序前停写并备份，隔离保存该表并移除 019 账本记录或恢复迁移前快照，避免旧程序拒绝未知迁移。重升前核对表与账本一致。
- `020-asset-stars.sql` 新增 asset_stars，运行账号需 SELECT、INSERT、DELETE。历史收藏和评分不回填。回退 019 前停写备份，隔离该表并移除 020 账本记录，或恢复迁移前快照。跳迁移启动也会检查 019 和 020 表、主键及运行权限。
- `021-user-admin.sql` 在 020 后执行并在同一事务内记账。运行角色新增权限为 user_admin_events 的 SELECT 和 INSERT、user_admin_suspensions 的 SELECT、INSERT 和 DELETE。既有账号、会话、机器凭据、助手草稿与授权权限保持不变。审计表只追加，不授予应用修改或删除权限。回退前停写并备份，保留两表及账本，使用兼容 021 并保留站主保护的版本；禁止仅按 disabled_at 恢复用户。
- 迁移账本与启动自检：首次运行新版时创建 `ads_schema_migrations(filename PK, applied_at)`。检测到 `8d32168` 完整基线（探针 SELECT 成功）的旧库会把 `001`–`008`、`010`–`014` 一次性戳记为已应用并**显式跳过整批重放（包括 `007` 的全局回填和触发器重建）**，随后按顺序执行 `015` 至 `021`；空库按顺序执行全部文件（`007` 仍会建触发器，`015` 随即删除）。此后重启只运行账本中缺失的文件，`015` 回填与停用名单不会重复执行。PostgreSQL 迁移在持咨询锁的专用连接上以 `statement_timeout=0` 运行，归还连接前 `RESET`；`migrate:false` 启动路径严格只读，只做基线探针和标签自检，不修库。启动时 `verifyTagSchema` 核对版本账本、表列、主键约束、运行角色权限、当前 schema 内旧触发器/函数已移除，以及当前修订的绑定一致性；不通过则拒绝就绪并输出逐项原因。运行中可用 `GET /readyz` 获取同样的 JSON 自检结果（`/healthz` 仅存活探针）。升级、备份、回退与隔离恢复步骤见 [IB-04/05 标签迁移升级与回退](../../docs/10-release-operations/12-IB04-05-标签可见性迁移015升级回退.md)。
- 生产候选路径：用独立迁移账号按 `src/db.ts` 的清单执行 `001`–`008`、`010`–`021`（或让非生产 `migrate:true` 启动自动迁移），再给非超级用户应用账号授予业务表最小读写权限（含 `tags`、`asset_revision_tags`、`assistant_requests`、`duplicate_pending` 的读写权限与 `tag_id_aliases` 的查询权限。读写权限包括 SELECT/INSERT/UPDATE/DELETE）。`NODE_ENV=production` 不自动执行迁移，要求 `DATABASE_URL` 和 HTTPS `APP_ORIGIN`。应用只监听回环，HTTPS 由反向代理终止；如启用 `ADS_TRUST_LOCAL_PROXY=1`，代理必须覆盖来路转发头。生产安装可 `npm ci --omit=dev`，传入预构建 `dist/`、迁移文件和 `apps/web/` 静态资源。发现页模板随服务端编译，列表、星图、工作台和登录页只加载正式静态白名单。旧版缓存入口所用的 `/prototype/styles/` 和 `/prototype/src/` 仅对已登记文件保留兼容映射，不需要原型目录或示例资产。回退时一起恢复同一提交的服务与静态文件，不安装 PGlite 或 TypeScript 编译器。
- 仅原站主拥有管理权限。身份由服务端会话与库内唯一管理员标记确定，多个标记时关闭管理能力。运行账号对 users 的 INSERT 仅需 id、email、nickname、password_hash、user_code，对 UPDATE 仅需 disabled_at、nickname、bio、interests、user_code、password_hash。不得授予整表写权限或 role 列写权限。

## 当前边界

访客只读取当前公开版；附件读取复核当前权限。发现、互动治理与 [只读 CLI](../cli/README.md) 已接入。在专用本机数据库上加 `ADS_TEST_HTTP=1 ADS_TEST_PERF=1` 可跑真实 HTTP CLI 和 1,000 条资产负载用例。

编辑器单文件上限 100 MiB（104857600 字节），每资产最多 10 个。浏览器上传超过 5 MiB 的文件时分成 4 MiB 的片，顺序上传，按账户、资产和临时票据验证。两分钟未继续则释放缓冲区，重试从头开始。最后一片校验成功后（或旧客户端带 Prefer: respond-async），服务端返回 202 与临时 ticket，原账户 GET /workspace/upload/:ticket 查询进度，收到 200 后才能附加文件。等待期间可继续编辑，请勿关闭页面。任务状态仅保存在单实例内存中，完成后保留 30 分钟，服务重启或失败时请重试。较慢的公网存储链路可能需要十多分钟；大 JSON 的嵌套深度上限为 512。大文件与 Office 转换输入共用一个大传输名额；繁忙时请稍后重试。全文解析输入仍限 5 MiB，Office 转换结果仍限 25 MiB，无法预览的文件请下载原件。Nginx 在 HTTPS server 中引入 [上传专用 location](../../ops/aidatastory/upload-location.inc)，其他路径保持原限额。发布前备份原配置，执行 nginx -t 后再 reload；回退时同时移除新增 include。

私有 TOS 配置：`ADS_TOS_BUCKET`、`ADS_TOS_REGION`、`ADS_TOS_ENDPOINT`、`ADS_TOS_ACCESS_KEY`、`ADS_TOS_SECRET_KEY`，可选 `ADS_TOS_SESSION_TOKEN`。非开发环境不启用本地附件目录。2026-12-06 已完成 iceblueai 真实桶联调与服务器发布：五类资产共用附件字段，支持 PDF/MD/TXT/JSON/PNG/JPEG/WebP，Skill 另支持 ZIP；路径为 `assets/<topic>/<type>/<asset>/<attachment>/file.ext`。公开文件也通过应用授权下载；仅自己附件不随资产公开。详见[附件技术方案](../../docs/07-technical-architecture/03-五类资产字段与TOS附件方案.md)和[发布记录](../../docs/10-release-operations/11-TOS附件接入与品牌玩伴材料.md)。一次性恢复码在「个人设置 → 账号安全」生成。

备份使用同主版本的 `pg_dump`/`pg_restore`，在受限环境配置 `PGHOST`、`PGPORT`、`PGUSER`、`PGDATABASE` 和标准密码文件，另设置 `ADS_BACKUP_KEY_FILE` 指向 0600 权限的 64 位十六进制密钥文件。在 `apps/server` 下运行 `node scripts/backup.mjs dump /安全目录/备份.ads`；恢复前改设一个独立空的 `ads_restore_*` 数据库，再用相同密钥运行 `node scripts/backup.mjs restore /安全目录/备份.ads`。实际目标环境操作见 [候选交接](../../docs/10-release-operations/01-AIDataStory-MVP候选交接.md)。

Workbuddy 造数脚本仅供本地演示，不运行于生产、不迁移演示库到生产。

## 目录检索版本的验收与回退

此版本未新增数据库迁移。不批量更新资产。工作区按权限和查询取总数，默认每页 20 条，可选 50、100。发现和我的资产默认混合检索，直接使用关键字与本地语义匹配。筛选随当前地址生效，网页不再保存筛选或要求选择检索模式。发现页只在管理员明确选择时列出已删除资产。星图可聚合超过 8 条的主题；二度关联展示最多 12 个可见目标，不经过隐藏或已删除的中间节点（可见性遵循当前查询范围）。

1. 在 PR 对应的提交运行 Node 24 服务端和首页测试；本地 Chromium 验收使用临时库，配置 `ADS_PLAYWRIGHT_MODULE` 和 `ADS_CHROME`，分别运行 `node apps/server/scripts/topic-check.mjs`、`node apps/server/scripts/constellation-check.mjs`、`node apps/server/scripts/discovery-refine-check.mjs`。
2. 发布需另行批准。构建前记录现网提交、静态资源与服务版本，确认备份可恢复。使用 `ADS_DISCOVER_URL=/discover ADS_REGISTER_URL=/register node apps/marketing/build.mjs` 构建首页；将服务、网页、首页、CLI 文件按同一提交打包。先在预发布验证已登录与匿名访问、分页、恢复稿上限、星图权限、CLI 下载及摘要；再切换线上版本，核对健康、两个列表、首页和 CLI 文档与脚本哈希。不要把测试库或本机配置带到线上。
3. 如出现 5xx、权限异常或页面资源不一致，立即切回记录的上一完整版本并重新检查。不要清空数据库或回放旧迁移。已在独立服务分支实施的 Video Remix CORS（#28）只做源码整合，不随网站自动重启。保留原独立服务回退点。历史星图待办分支和琥珀色实验均未纳入本次发布范围。

### 工作台对话助手

沿用登录会话、Origin、CSRF 和 `protocol: 2`，不需要迁移。以下路径相对 `/workspace/chats`。机器令牌没有会话权限。

- 发送消息用 `POST /turn`，传 `{csrf, protocol:2, action:"chat", text, requestId, account?, revision?, id?, seq?}`。新会话省略 id、seq。站内查找、比较、指定工作版改动无需模型。普通对话未获授权返回 403 `CONSENT_REQUIRED`，不落消息。
- 用 `GET /consent` 读取 `{account,state,revision}`。首次使用远程 AI 时展示范围，用户明确选择后用 `POST /consent` 传 `{csrf,protocol:2,scope:"account-ai",account,revision,enabled:true}`，返回更新后的账号、状态和版本。后续远程请求带上最新 account、revision。原先仅允许普通聊天的账号须重新选择，已拒绝的账号保持关闭。使用旧范围无法扩大授权。
- 授权覆盖普通聊天、整理、材料提炼与关系建议。公开资产自动分析仍需单独开启。个人设置可用同一路径传 `enabled:false` 关闭远程 AI，并停用自动分析、取消待处理的关系分析。版本冲突时重新读取状态，禁止自动重发。
- 模型使用服务端原有的火山方舟配置。普通聊天只发本轮输入和同次授权下同一分支最近最多六轮纯问答，合计上限 8,000 字符，跳过卡片、查询、来源和敏感内容。不会自动发送资产、附件或其他会话。撤回后已发请求无法追回，迟到回复因版本变更丢弃，重新授权不会补发。请勿输入秘密或个人信息。未配置、限流和模型失败分别返回 503、429 和 502，客户端保留输入并等待手动重试。
- 例如先讨论书店雨天活动，再说「把刚才的方案整理为 Skill」。模型只建议内容，服务端限制字段。修改可说「把我的《夜间巡检》摘要改为闭店前复核」，重名时按已展示编号选择。只允许替换标题、摘要和纯文本正文，涉及富文本或引用的正文请在编辑器处理。
- 仅在用户核对后调用原 `POST /save-draft`，传 `{csrf, protocol:2, id, seq, proposalId, confirmed:true, requestId}`。提案 10 分钟有效，重复项须另带查重 confirmation。成功返回 asset_id，断线可用同一请求号重放或查询 `GET /requests/:requestId?protocol=2&op=save-draft`，回执保留 24 小时。文字确认没有写权限。新建固定为本人草稿，修改只推进本人工作修订，保留公开版、原状态、附件和标签。目标失权返回 404，版本变化或未提交编辑器快照返回 409，需重新核对。撤销预览调用原 /cancel。
- 回退先停新客户端和对话流量，再恢复配套前后端。修改提案使用单独的 patch 字段，旧服务不会将其解释为新建卡。重新启用前应失效旧授权并重新征得同意。

CLI：无需调整（仅扩展网页登录会话，机器命令、字段、权限、校验、错误和版本契约不变）。真实子进程测试通过 asset get 对照本人工作版，通过 show 对照原公开版。

### 在助手里快速记录材料

登录后把 PDF、PPTX、TXT 拖到 AI 资产助手，直接发送或附上提炼方向。也可以发「提炼 Skill：」加正文。系统解析文字层并自动分段，单文件上限 20 MiB、500 页、24 万字。扫描页需要先识别文字。首次使用时选择是否允许远程 AI，之后可在个人设置更改。关闭或模型不可用时按原文整理，支持改名和精简步骤。

候选附原页依据，可以问「第 2 条怎么用？」或说「把第 2 条改名为门店诊断」。说「只保存第 2 条」或点「保存私稿」才创建本人未发布的 Skill。解析文字与候选仅在服务内存暂存 30 分钟，刷新可能丢失未保存内容，原文件不作为附件入库。

直接发送 Markdown 可预览导入，附上「提炼 Skill」则按材料处理。粘贴公开 GitHub 仓库、目录或 Markdown 链接会固定到具体提交，默认查找 SKILL.md，缺失时尝试 README.md。确认使用权后保存私稿，许可不明时只记来源和自己的笔记。

CLI：无需调整（助手和账号偏好使用网页登录会话，CLI 的分段、固定提交导入与显式检索参数继续兼容，机器凭据不增加权限）。

### 本地语义检索

显式 mode=semantic 在当前可见修订上计算二值概念向量，不持久化资产文本或向量，无网络请求和额外依赖。模型与预处理固定在 discovery/concepts.ts，修改时更新 modelVersion 使旧游标失效。英文小写、最长词优先，未知词保留为原词。查询的每个概念须在标题或正文中出现，按标题命中的概念数给扩展结果排序，默认原词结果始终优先。仅覆盖内置领域词汇，无法做开放域推理。

设置 ADS_SEMANTIC=off 后重新启动服务可模拟不可用，语义请求自动回退全文。已有语义游标先验权限范围及筛选，再从全文首页开始；降级游标在恢复后仍固定全文，去掉游标可重试。原搜索与显式全文不依赖语义模型。


### IB-33 用户管理

站主登录网页后进入「用户管理」(`/admin/users`)，按昵称、用户名或状态筛选普通用户。点击「停用」或「恢复」后核对身份与影响。原因必填，最多 80 字，勿填写凭据或个人隐私。取消不提交。「查看记录」仅供站主查阅。

只有本模块生成、停用时间及最新事件均匹配的临时停用可以恢复。主动注销、历史停用均不可恢复。操作与自注销共用数据库事务锁，站主不能注销或停用自己。停用使现有会话、机器凭据及助手授权失效。恢复后请重新登录、按需重新授权。

CLI：无需调整。管理接口只接受站主网页会话，写操作要求同源和 CSRF。CLI/MCP 不增加账号管理权限，原有凭据撤销及错误语义不变。可用 Node.js 24 执行 `npm run build && node --test test/user-admin.test.mjs`，默认隔离 PGlite，可通过 ADS_TEST_DATABASE_URL 指向本机一次性 ads_test 数据库。

## 访问监控与日结

访问监控只接受本站管理员浏览器会话。配置的 APP_ORIGIN 与 ADS_ADDITIONAL_ORIGINS 必须是精确来源。直连时浏览器 Origin 的主机及端口必须与 Host 相同。浏览器按 same-origin 模式请求，管理请求另验 CSRF。代理保留 Host 时无需额外设置。

仅当受控本机代理确实改写 Host 时，配置以下三项。示例仅用于说明格式。

- ADS_TRUST_LOCAL_PROXY=1
- ADS_VISIT_UPSTREAM_HOST=gateway.example.test:8080
- ADS_VISIT_PROXY_ORIGINS=https://one.example.test,https://two.example.test

回源 Host 须精确匹配代理实际使用的小写主机名或 IPv4 和可选端口，不写方案、路径、通配或列表。回源可以是本站允许的第三域。代理来源列表为 APP_ORIGIN 和 ADS_ADDITIONAL_ORIGINS 合并白名单的非空子集，按英文逗号分隔，不含空格、重复项、路径、尾斜线或与回源 Host 相同的项。仅列出确实经过该映射的浏览器来源，不自动授权其他站点。两项访问代理参数均未配置时仅按原域直连校验，缺一、非法或未开启本机代理信任时拒绝启动。即使已配置，也要求真实 TCP 对端为 127.0.0.1、来源与回源精确配对、Sec-Fetch-Site 和 Sec-Fetch-Mode 均为 same-origin。不得根据转发头授权。

网页在受控范围内默认计数，保留旧浏览器的明确拒绝。游客按首方随机标识、登录按账号分别去重。命令行和机器接口不参与统计，也不能读取大屏。运行前须配置专用维护账号 ADS_VISIT_GC_UID 和启用时刻 ADS_VISIT_START（10 位 Unix 秒），并且仅选一种模式。

- 有限期设置 ADS_VISIT_UNTIL 为晚于启用时刻的 10 位 Unix 秒，完全移除 ADS_VISIT_CONTINUOUS。到截止秒停采。
- 持续运行设置 ADS_VISIT_CONTINUOUS=1，完全移除 ADS_VISIT_UNTIL。缺省、混用或无效配置停采。持续运行不延长明细期限。

两种模式均依赖独立清理任务、真实心跳、超期残留和限额检查。明细满 720 小时后按五分钟任务清理，有调度延迟。上海自然日的近期查询最多 30 天。停采时移除两种模式参数并重启，确认大屏停采及无新增。回退到 024 桥前也必须先停采，桥仍有原自愿采集逻辑。保留独立清理任务与同一迁移账本。

原生服务启动后立即尝试补结，以后每分钟检查。与 023 写入使用同一事务锁，全站与各页共用一次 SQL 快照，不占用清理专锁，按最早仍可恢复的日期优先处理，失败下轮重试。每日总计和页面类别分别去重，不可相加推算跨日或跨页人数。长期表只保存日期、范围编号、计数、覆盖标记和按日期及范围生成的主键。当天不结转。完整日要求连续观察到采集可用，进程重启、观察间隔超 90 秒或观测到停采会中断覆盖。可恢复的非完整日只标部分，无可用数据时显示缺失。只有连续覆盖的空日显示零。超过明细期且尚未结转的历史无法重建，须监控日结失败日志和汇总缺口。

### 管理员操作与范围

从管理导航进入「访问监控」。近期明细可选今日、近 7 日或 30 日，点人数、浏览次数或页面排行查看名单，再选单人看轨迹。每日汇总从昨天向前翻，只展示逐日匿名计数和页面排行，不提供名单。投屏前切换为投屏模式以清空明细。登录过期须重新登录，来源或会话校验失败时请刷新原站页面，并核对受信代理配置。

游客标识只在同一浏览器配置、同一主机和当前签发进程的有效期内稳定，最长 30 天，不跨主机共享。清除 Cookie、登录切换、浏览器隔离或服务重启后可能重新计数。访客数不能视作现实中的独立自然人数。历史拒绝标记仍有效时不采集。CLI：无需调整。命令、参数、返回、校验、错误及版本不变，机器令牌不授予网页管理权限。
