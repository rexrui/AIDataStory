# 体验托管的独立启用与关闭

默认不设置任何 ICE_APP_* 项。关闭版与启用版是同一构建、同一 026 台账。既有应用保留原虚拟主机、location 和授权，本包不迁移它们。普通发布只包含现有目录下的服务端构建文件、产品静态文件和 CLI 两件套。此目录只提供单独审核的样例，部署客户端不上传或执行这里的 SQL、证书或配置。

## V3.1 单域沙箱

默认关闭。新模式与下方 nginx-v1 互斥。保留原主站 HTTPS、证书、单进程及独立应用路由，无须新域名。主域 /APP/作者/应用-UUID/ 只给可信外壳。/_sandbox/ 与 /api/v1/manage/app-upload 进入现有服务，禁缓存、禁转发外来的代理标记、禁记录正文及授权信息，禁止公开映射私有目录。6 MiB 请求限制内使用 3 MiB 原始块，JSON 接口上限 5 MiB。保留 SocioSync、Video Remix 及原业务优先级。

1. 先验证同机可信代理。浏览器调用必须来自 https://iceblueai.com，Origin、Host 和两个 same-origin 元数据逐项检查。若上游改写 Host，仅复用既有 ADS_VISIT_UPSTREAM_HOST、ADS_VISIT_PROXY_ORIGINS、受信 127.0.0.1 对端，不信任转发头。主站 Cookie 只供外壳。框架仅 allow-scripts，独立 CSP、一次随机握手与 MessagePort，不向应用传递绑定或身份。壳认证有效期最长一小时，每次复查当前用户、预览权限、修订和开关。公开静态匿名，作者工作版需登录。外部连接、嵌套、表单、同源权限关闭。任意脚本仍可能自导航，不能保证已交付数据可收回或不被外发。
2. 专项批准发布树外独占私有卷，ICE_APP_ROOT 为运行账户所有的真实绝对路径，0700，umask 0077，同卷支持 fsync、硬链接及原子 rename。禁止链接替换、其它写入器和多实例。设置 ICE_APP_ISOLATION=sandbox-v1，移除 ICE_APP_DOMAIN。先静态验证，禁用 ICE_APP_DATA。包目录按资产 UUID、包摘要组织。暂存 .incoming 30 分钟失效，每分钟及重启清理。异常退出残留的 .pending-* 或无引用包经离线对账处理。
3. 数据服务须另审以下安装角色、install.sql、ACL 与备份恢复，不增运行角色权限。仅在完成后设置 ICE_APP_DATA=postgres-v1，ICE_APP_APPROVED 逐项列出逗号分隔的资产UUID:小写包SHA256。仅可信代码审查通过的摘要可获数据，每次换包重审。正式与预览按应用、用户、模式分区，文件 500 件、512 MiB，含缩略图。原件最大 128 MiB。新文件存 .files/文件UUID，原表 original 存 NUL 加 ASCII v31:长度:SHA256，缩略图及旧 bytea 保持可读。先持久化再提交引用。删除释放分区额度，磁盘孤儿保留待审。
4. 默认共享模式静态池含历史 1024 MiB，业务池含 .files、登记、记录和文件表及索引 1024 MiB。单进程串行预留，静态按总量加 6 MiB，业务文件加 1 MiB，记录写 128 KiB，声明另留 1 MiB。在途按三倍预留量加 4 MiB 估计暂存、落盘和一份备份增量，共享卷预计可用低于 4096 MiB 告警，低于 3072 MiB 或统计失败拒新增，读删保留。上线另验磁盘、inode 硬限与代理临时空间。PG、WAL、旧备份及完整恢复峰值需要独立硬界和监控，未证明容量前不开写入。
5. 停写、排空在途，配对备份主库、应用 schema 和私有卷。使用已批准只读连接及 ICE_APP_ROOT，执行 node apps/server/experience-ops/audit.mjs，存在应用库时追加 --postgres。仅写入私有受限文件，清单含用户与文件元数据。退出 1 表示异常，2 表示有未登记原件，先隔离并核查历史、备份和在途引用。还原到隔离环境，同命令重核并逐项比较，另核记录、ACL、原件下载与缩略图。停用先封入口，关闭 PG，再关闭隔离并重启。保留整个恢复点，写入新引用后不可切回旧写入器。
6. Node 24 构建后在 apps/server 运行 node --test --test-concurrency=1 --test-name-pattern='single domain' test/cli-http.test.mjs。隔离浏览器验收可加 ICE_TEST_BROWSER=1，须可导入 Playwright 并已有 Chromium。ICE_TEST_LARGE=1 另需 ffmpeg，使用合成 MP4 和 128 MiB 文本。测试拦截页面请求转入本机服务，不能替代边缘与现场代理复核。

### 可选静态小卷

默认同时不设 ICE_APP_STORAGE 和 ICE_APP_HOST_ROOT，沿用共享卷两池各 1024 MiB 和全部并发峰值累计。只设其中一项、空值、未知模式、与 nginx-v1 或数据开关混用均拒绝启用小卷。private-static-v1 只适用于单实例、单进程、仅静态、无旧数据文件的独占卷。示例路径仅说明层级。

```sh
ICE_APP_ISOLATION=sandbox-v1
ICE_APP_STORAGE=private-static-v1
ICE_APP_HOST_ROOT=/srv/example
ICE_APP_ROOT=/srv/example/mnt/apps
```

运维须先独立核实宿主目录与锚点由管理员控制，宿主确实承载代理、主库和备份增量，挂载来源、卷 UUID、可写 Linux ext4、无子挂载、全预分配 1024 MiB、块及 inode 硬限、配对恢复空间。不允许稀疏超配或热切换。未挂载时锚点不可写且不含 apps。服务校验规范绝对路径、宿主与下一级挂载点不同设备、应用根与挂载点同设备、应用根 0700 且服务属主、文件系统 magic 和总量不超过 1024 MiB。设备号和 magic 不能证明卷来源或预分配。任一核验不成立即停用，重启前复核。无授权不得创建挂载。

静态单包 S ≤ 128 MiB。直传和分块共用一个写入名额，保留至完成、取消或过期清理。按 MiB 计，预留 B=S+6，峰值 P=3B+4。宿主每次扣 P 后低于 4096 告警、低于 3072 拒写。私卷独立扣 P 后须剩 128，空闲 inode 至少 8192。开始时私卷额外预留 S+B 和 5124 个 inode。逐块、复制前、双份落地后 rename 前复核，统计失败拒写。历史含孤儿及目录按逻辑与分配字节较大值计，预留后不得超 512。提交前重新计量含目录和清单的暂存树，超过 B 或整池超 512 拒绝切换。上传临时文件由实际可用量与在途峰值约束。

128 MiB 包的 P 为 406，开始时宿主至少 3478，4502 起无告警，私卷至少 796、空闲 inode 至少 13316、计费历史至多 378。每一笔重新核算，计入文件系统额外开销与外部增长。512 是上限，无固定版本数保证。失败后核对当前引用及未清理的暂存，不删旧包。停用先封写排空，再关隔离，保留完整目录和主库，禁止仅移除小卷变量来回落共享模式。

### 受限私卷与独立 PG 试点

此模式单独审批。下方共享库的登记写入与 provision 授权步骤不适用。沿用 sandbox-v1、可信 H、H/mnt/apps，移除 ICE_APP_DOMAIN。必须显式设置以下变量。实际连接串只由本机秘密配置注入，使用受控本机 PostgreSQL 16 直连，URL 无查询参数或片段。

```sh
ICE_APP_STORAGE=private-pg-v1
ICE_APP_DATA=postgres-v1
ICE_APP_DATA_URL=postgresql://ice_apps_runtime@127.0.0.1/approved_database
ICE_APP_APPROVED='<资产小写UUID>:<完整小写SHA256>'
ICE_APP_WRITE_LEASE=/run/aidatastory-html-guard/lease
```

多项批准用英文逗号分隔，不接受通配符或空项。配置不完整时拒绝相应托管或写入，无共享连接回落。主站原身份、接口权限和 026 账本不变。只允许经审批、外部单写锁保护的一台服务，禁止多进程并发。启动器须固定挂载命名空间，核 UUID、来源、无子挂载、未挂载时不可写且无 apps、ext4 非稀疏预分配与禁热切换。服务复核路径、设备、inode 和实际容量，无法自行确认底层镜像来源。换卷前封写、排空和停服务，失挂时停止清理。重启清理有效上传名的残留，其他孤儿继续计费。关闭数据时须封写排空后关整套托管并保留卷，禁止仅删小卷变量或将带附件的卷切为旧静态池。

**写入保护** 生产两种私卷都必须设置上述租约。旧 private-static-v1 未设置时保持兼容。受信外部守护每 2 秒向 root 0755 目录原子更新 root 0644 单链接普通文件，格式为 Linux boot_id、一个空格、CLOCK_BOOTTIME 到期毫秒、一个换行。有效期 12 秒，读取 /proc/uptime 容许 10 ms 取整误差。缺失、过期、过远、文件身份或格式异常拒绝新写、分块、提交、发布与恢复以及 PG 增改删。已开始的系统调用不能被租约撤销。读、取消与过期清理不依赖续租。外部须监测实际宿主、挂载、代理、日志、PG 和 WAL 增量，预留采样与在途安全距离，异常停止续租和封入口，不能证明边界不得启用。

**容量** 两个 640 MiB 密封槽和在线 1024 MiB 卷均先完整预分配，槽位不得因更新截断或换成稀疏文件。每代上限包含最多 512 MiB 私有内容与 128 MiB 主库、应用库、其他关联数据和封装，按实际归档计，超额停写。排空后覆写较旧槽，验封完成才提交新标记，失败保留上一有效代。禁止同盘第三代或明文副本。停写隔离恢复 1024+384 MiB，与单笔在线 P 不并行。宿主实际剩余须至少 3072+256+max(1408,P)=4736 MiB 且空闲 inode 至少 65536，不重复扣已分配卷和两槽。256 含 PG/WAL 128、代理 32 和其他增量 96，不能代替外部硬界。无其他占用时初始至少 7040 MiB 加分配开销。恢复期间停止续租。

静态与附件共用一个在途名额和 512 MiB，含历史、目录、清单、孤儿，暂存另扣预留。两类 128 MiB 单件均按 B=S+6、P=3B+4，开始私卷至少 796 MiB 和 13316 inode，提交仍须余 P+128 和 8192 inode。目录开销过大拒绝。按 2% 保留率新卷实测空闲至少 944 MiB 再试点。备份、空间与审批均满足才可写。关系另计 registry、所有登记的 records/files 及索引、TOAST，按 pg_total_relation_size 合计。超过 31 MiB 停新增和更新，事务提交前超过 32 MiB 回滚，读删仍受身份和可用性约束。回滚和删除不保证回收物理块，关系门限不能约束 WAL、目录表、未登记对象或共享盘其他写入。DBA 变更和维护也须在停写围栏中先核预算。

**审批与一致性** 先建无包资产。按 CLI README 用 UUID、--performance 和可选 --against 离线生成声明差异。逐项审核代码、完整摘要和累计字段，禁止改型或删除旧列，每层累计最多 64 项。首次无既有路径时登记 /APP/用户代码或用户UUID/app-资产UUID/，否则沿用首次路径。DBA 独审 install.sql 和单独预建操作。专属 ice_apps_owner NOLOGIN 仅目标库 CREATE，持有 ice_apps、registry 和应用 schema、表。预建时旧函数会向 session_user 授权，须核实际登录身份并在同事务撤销临时授权。旧 schema 不会自动补授权，逐一核属主、权限和默认 ACL。独立 ice_apps_runtime LOGIN 无角色成员、无库 CREATE/TEMP、无 DDL，仅 CONNECT、所需 schema USAGE、registry SELECT 及获批表 SELECT/INSERT/UPDATE/DELETE，禁 provision 和登记写。备份角色另审现有及未来 USAGE/SELECT。不得向主站、迁移身份加权。运行连接最多四条，所有登记对象都须可计量。

包保存只读核验预建登记，资产事务决定可见修订，失败只可能留下不可见目录，重试同摘要复核复用。应用调用逐次核当前修订、用户、批准摘要与字段，独立事务写业务数据，附件先同步文件再提交引用。失败孤儿不自动回收，须同点对账。撤批封入口排空后更新名单重启，禁止跨连接热改权限。回退先关托管、保留全部历史和配对快照，切勿单侧回灌。

Node 24 构建后可在授权本机运行 `ICE_TEST_PRIVATE_PG=1 ICE_TEST_LARGE=1 node --test --test-name-pattern='private PG|independent PG16' apps/server/test/cli-http.test.mjs`。使用本地 postgres:16.15-alpine 临时容器和随机回环端口，主库为内存合成库。设备和租约为模拟，不能代替实机验收。

### 原共享库模式的数据审批

先创建无包草稿或选已有静态资产。用 CLI 的 asset check --app ./dist --performance --json 离线取得 sha256，按资产 UUID 和完整小写摘要逐项审核，设置 ICE_APP_APPROVED 后重启，再按最新版本预检、更新。新版发布前补齐既有数据包审批，包括需恢复的历史包。未批准时拒绝绑定、发布、恢复和数据访问。预检不写登记表。服务继续在现有资产事务中登记字段和调用 provision，该共享模式未提供独立数据身份或跨连接原子提交，未解决该条件前不得扩大运行身份权限或启用生产 PG。


## 旧版独立域


1. 使用独立注册域的单层通配 DNS 和证书。主站和应用站不能共享注册域或会话。不得把应用站加入主站额外来源白名单。主站对 /_ice/ 和 /_ice_static/ 返回 404，清除外来的 X-Ice-Proxy。主站保留 /APP/RexHua/SocioSync/api/、/skills/RexHua/video-remix/ 等专属规则和原始 API。其余 /APP/作者/应用名-UUID/ 仅反代给本地服务。对 CLI create、update、check 独立允许 24 MiB JSON，配置请求速率、并发、超时和磁盘额度。
2. 在发布树外提供本地私有目录。ICE_APP_ROOT 使用无符号链接的绝对真实路径，运行账户所有、专用代理组只读，目录 0750 文件 0640，进程 umask 0027。关闭目录列表和其它读取入口。核对可用空间、配额、备份、跨进程一致性。上传先暂存再同卷 rename，校验清单及文件后随修订事务切换，失败后可能留下无引用目录。清理前停写，检查所有历史引用与备份，不按当前版本直接删除。
3. nginx.conf.example 为本地验证样例，生产须独立审核实际域名、TLS、端口、上游和 alias。仅合入限速区和隔离虚拟主机。保持 internal、禁链接、禁 Service Worker、no-store、逐次代理、保留 Host 及服务端 X-Accel-Redirect，不缓存授权结果或重定向，不记录临时票据和查询串。不要用 try_files 绕开鉴权。仅本机上游可达。现实现要求单个服务进程，重启后重新从主站进入。服务以随机一次性票据换取短期 HttpOnly、Secure、Host 专属 Cookie，票据有效 30 秒，隔离会话最长一小时，逐请求复核原会话。每应用、摘要、预览模式使用独立主机名。
4. 在隔离环境验完以上条件后，设置 ICE_APP_DOMAIN 为独立域后缀（不含通配符），设置 ICE_APP_ISOLATION=nginx-v1 作为运维确认，再重启。该值是人工验收开关，服务不会自行探测公网 DNS、证书或代理。静态托管仅依赖既有资产修订和私有目录。不要同时启用应用数据开关。
5. 在仓库根目录用 Node 24 执行 npm --prefix apps/server run build，进入 apps/server 后执行 ICE_TEST_NGINX=1 node --test --test-name-pattern='experience V3' test/cli-http.test.mjs。需要本地 nginx、openssl 和 curl。测试仅在回环随机端口使用临时证书与合成目录，先 nginx -t 再核实实际交付、内部路径拒绝和主站路径不可用。上线另验真实证书、身份隔离、代理与全部授权边界。

## PostgreSQL 单独签审

静态和持久化分别放行。install.sql 不属于常规迁移，不改 migrationFiles，不能套用单张 public 表模板。单独核对 SHA-256、备份与恢复演练、对象所有权、审计和停写窗口。安装以专用 NOLOGIN、非超级用户角色执行，该角色仅在目标数据库拥有创建 schema 所需的 CREATE。禁止运行角色继承该角色、拥有 CREATE、修改函数或担任对象所有者。检查默认权限不向 PUBLIC 或无关角色授权。

新库或从仅支持图片的 b9944eb 候选升级均使用本版 install.sql。升级前停写、关闭数据开关、备份并核对原安装角色与表结构。脚本在同一事务内更新 provision 和已登记应用的 files 表，允许 thumb 为空，追加 filename、mime 两个可空列。旧图原件及缩略图原样保留，不回填。仅登记而未开通数据的应用跳过，后续按新结构创建。升级需取得表锁，禁止与旧实例同时写入。失败时回滚事务并保持关闭，不降级旧写入器。独立核对恢复库中的文件名、类型、原件、图片缩略图和分区权限。

每应用每用户的预览与公开文件分别限 100 件、20 MiB（含缩略图），上传在服务端事务锁内计量。单件与类型规则见 apps/cli/README.md。此限额不含表索引、历史、备份和集合记录，仍须独立配置总容量及告警。应用数据开关开启前确认所有旧表已升级，运行角色无 DDL 权限。

固定安装完成后，按单独签审的角色映射给服务直连登录角色授予以下权限，示例角色名 ice_runtime 需按现场替换。

```sql
GRANT USAGE ON SCHEMA ice_apps TO ice_runtime;
GRANT SELECT, INSERT ON ice_apps.registry TO ice_runtime;
GRANT UPDATE(fields) ON ice_apps.registry TO ice_runtime;
GRANT EXECUTE ON FUNCTION ice_apps.provision(uuid) TO ice_runtime;
```

函数固定 search_path，只接受已登记资产 UUID，创建 ice_ 加无连字符 UUID 的专属 schema、两张固定表及索引。仅将 USAGE 和表 DML 赋给 session_user，不使用 SET ROLE 混入共享登录身份。业务键为参数，字段声明保存在登记表中，字段类型只增不变。每次请求按当前可见包的声明过滤字段，按应用、预览模式、登录用户和集合隔离。无浏览器数据库端口、密码、SQL 或任意迁移能力。运行角色轮换时须核查所有旧 schema 的授权及撤权。

完成受限角色验证与备份验真后才设置 ICE_APP_DATA=postgres-v1 和逐包 ICE_APP_APPROVED 并重启。先验两用户两应用、草稿和公开版、会话撤销、兼容升级、回退后保留数据与文件、上传容量和监控，再放量。实际数据库权限或函数缺失不得启用。生产用户文件和历史需独立保留策略及容量告警。

## 关闭与恢复

先在代理阻断新托管请求并停写。仅原共享模式暂停数据应用时去掉 ICE_APP_DATA，全部暂停时同时去掉 ICE_APP_ISOLATION 并重启同一版本。核验 026 台账、主站资产、原两应用、未绑定资产和 CLI，确认新入口不可用。保留外部 schema、登记表、历史修订与包，不删表不清库。普通资产仍可编辑，含包资产可保留工作稿或显式移除后再发布。禁止直接切回不识别包引用的旧写入器。独立恢复时将主库、应用 schema 和包目录恢复到同一一致点，在关闭状态下验摘要、权限和版本，再按两阶段重新批准。真正的代码回退或清理另行审批。
