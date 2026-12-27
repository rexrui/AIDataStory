# AIDataStory 受限发布

在已配置的 Mac 上从仓库根目录执行，使用 Node 24。主机取自本地 Git 配置 `aidatastory.deployHost`，密钥位于当前用户 .ssh 目录的 aidatastory_deploy。私钥和生产配置不入库，不复用管理员连接。不要将私钥交给他人或在不可信分支上运行本工具。更换设备时另配新密钥，核实主机指纹，不跳过校验。

## 正常流程

1. 先确认用户明确要求发布，并按 AGENTS.md 核验 GitHub、提交、测试、回退点与差异。运行 `node ops/aidatastory/deploy/client.mjs status` 查看 current、previous 和 healthy。
2. 只发布已审核提交对应的运行文件。服务端先在干净工作区运行 `npm --prefix apps/server test`，逐项核对源码与构建产物。首页正式构建使用 `ADS_DISCOVER_URL=/discover ADS_REGISTER_URL=/register node apps/marketing/build.mjs`，参数中用 marketing/index.html、marketing/galaxy.js 和 marketing/iceblue-wechat.jpg，客户端从 apps/marketing/dist 读取。CLI 有变更时同步 README 和哈希。
3. 用实际 current 替换 BASE，显式列出全部变更文件，例如仅样式变更时：

   ```sh
   node ops/aidatastory/deploy/client.mjs check BASE apps/web/atlas.css
   node ops/aidatastory/deploy/client.mjs deploy BASE apps/web/atlas.css
   ```

   check 只验证路径、摘要、基线和未占用的目标版本，不写入发布目录；不是构建或审批证明。deploy 复制当前版本到独立目录、应用列出的文件、原子切换链接并重启主站，启动检查失败尝试切回。目标为 ads-加完整提交 SHA，不能覆盖同名版本。中断或超时时先查 status，不盲重试。
4. 核对进程和公网关键页面、主域名及 www 的资源哈希。需撤回本次发布时确认 previous 是预期版本，再执行 `node ops/aidatastory/deploy/client.mjs rollback`，该操作会交换两个版本。restart 仅重启主站，需要单独授权。

## 边界和吊销

仅支持现有目录中的应用文件；最多 512 个文件，JSON 请求不超过 24 MiB。不支持删除、依赖升级、建目录、迁移、系统配置、其他服务或修改发布工具。此类操作另行确认，不能放宽限制绕过。发布权限仍可改变应用代码并间接访问该服务可用的数据，应按生产凭证保护。

服务器管理员维护 root 所有的发布程序 release.py、登录网关 gate.sh 和经 visudo 验证的 sudoers 规则。专用账号密码锁定，登录 shell 和公钥强制命令均为该网关，公钥使用 restrict；授权目录仅管理员可写。撤销时管理员移除该设备对应的公钥授权并检查已有会话，确认新连接失败，必要时轮换；本地删除密钥或锁定账号密码不能代替服务端撤销。不要把线上授权文件提交仓库。

隔离测试：`python3 -B -m unittest discover -s ops/aidatastory/deploy -v`。只模拟服务重启，不连接生产。

## 专用密钥与版本核对

SRE 在已配置的受信设备上使用既有专用密钥。客户端禁用交互、代理、转发及 SSH 连接复用，仅用公钥认证，强制核对已登记的主机指纹。密钥不可用或指纹不匹配即停止。网关只接受五个固定动作，使用 sudo -n。无需保存密码，也不得给发布账号增加通用登录、命令、数据库或管理员权限。

先由获授权的维护方在发布目录之外核对并安装新版处理器，再使用新版客户端。原处理器缺少摘要回执，新客户端会在预检时停止。回退工具时由维护方恢复此前审核过的处理器及对应客户端，应用回滚仍用 rollback。发布账号无权安装或替换处理器。

- 服务端 dist 只允许原有 .js 规则和唯一例外 `apps/server/dist/assets/discovery-client.mjs`。assets 必须已存在且不是符号链接。使用 Node 24 做干净构建，核对完整差异和待发布文件，包括发现页打包产物。
- check 返回 base、target、validated 和按路径列出的 sha256。对照已审核提交及独立构建的清单，确认没有遗漏。回执仅覆盖列出的文件，无法证明源码与产物对应。
- deploy 在内存中固定请求，先自动 check 并逐项比对回执，再把相同请求交给服务端重新校验。服务端回读落盘字节后才切换，重启后检查健康响应与当前链接。成功响应应为 ads- 加完整提交 SHA。若连接中断或响应异常，先 status 核对 current、previous、healthy，再核验实际资源，避免重复切换。
- 隔离测试需要 Git、Python 3 和 Node 24。测试仅在临时目录调用 SSH 替身及模拟重启，不读取实际发布凭证。专用账号授权与主机指纹由 SRE 在获准环境另行验证。

普通 rollback 在发布锁内静态读取两版 dist/db.js 中的 migrationFiles 字面量，并核对登记顺序和 migrations 目录全部 SQL 文件名及字节摘要。清单格式无法识别、缺少登记文件、符号链接、额外文件或摘要不同均拒绝切换。未登记的历史文件也参与目录比对，不会执行。普通 check/deploy 若包含 db.js 也拒绝登记变化。这项保护只比较版本文件，不查询数据库台账。S10 与 S9 之间不得用普通 rollback，须另行审核数据库兼容与恢复方案。

## 独立增表审批

仅限已有完整 ads-加 40 位小写提交号的环境。只接受从当前登记版本连续增加一个独立表及其普通索引。不能用来升级 S9 到 S10、执行客户端 SQL、运行发布包内程序、覆盖历史迁移或授予登录权限。普通发布仍用原流程。此处的签名覆盖本次提交的全部文件及迁移全集，未列出的运行文件从基线继承，必须独立核对差异是否完整。服务器不会访问 GitHub 或替代 Owner 审核。

### 一次性配置与隔离验收

维护方另获授权后才可安装。先实测 Python 3.9.19、使用临时密钥验证固定 /usr/bin/ssh-keygen 的 -Y verify、正确命名空间放行及错误命名空间拒绝与 PostgreSQL 15 或 16 的服务端与全部工具大版本一致性、路径及可信属主，任何不符即停。保持 gate.sh、sudoers、原发布身份及原有全局锁。固定安装 schema.py 到 /usr/local/lib/aidatastory/schema.py，审批公钥清单到 /etc/aidatastory/release-signers，文件和父目录须由 root 持有且不可由组或其他人写入。发布根目录及版本树同样须受保护，服务以非特权身份启动。处理器只加载固定模块，服务代码不在管理进程内执行。另按 [数据库模块说明](SCHEMA.md)配置本地 peer 身份、固定备份工具和隔离恢复集群。未具备条件不启用增表发布。

由受信 SRE 在本机独立审批身份下用 OpenSSH 生成专用 Ed25519 签名密钥，和 SSH 发布密钥分离。只向服务器提供公钥。授权文件每行格式如下，替换公钥占位符。禁止放入发布公钥、通配主体或 CA。撤销公钥只保证后续请求被拒绝。对已验签尚未落库的操作，须立即停发并核对账本与审计。

```text
release-review namespaces="aidatastory-production-add-v1" ssh-ed25519 PUBLIC_KEY_BASE64
```

在隔离副本先验证版本目录及应用服务身份、密钥分离、时间同步和公钥撤销，运行本目录测试。用合成数据库演练备份失败、恢复失败、迁移失败、健康失败和同账本修复。验收须核对备份可读、演练集群无生产连接、当前链接、台账和审计记录。先安装处理器再启用客户端，不用真实环境试错。

### 准备和签名

仅在获得明确发布授权后，由受信 SRE 独立核对 Owner 已审核提交、基线、干净构建和变更清单。示例为版本 021 后的计划。仓库中目标迁移文件必须与预置模板逐字节相同，编译登记只在末尾追加该文件。不得向发布命令传 SQL 文件路径。

```json
{"version":22,"table":"ads_ext_notes","columns":[{"name":"label","type":"text"}],"indexes":[["label"]]}
```

在仓库外的私有目录保存计划与审批件。以下 BASE、PLAN、TICKET 均为占位符，文件列表须换为完整变更列表。prepare 只在本机生成待审 JSON，无需连接服务器。核对时间、环境、动作、基线和目标完整提交、计划、全量摘要后，受信 SRE 在本机独立审批身份下用标准工具签原始字节。仅使用独立受信工具签发，应用和发布程序没有签发入口。同一 Mac 用户下双密钥只区分用途，同 UID 的进程仍可能读取文件或调用签名工具。应采用受保护的独立本机身份或硬件密钥。不设自动签发服务，无需用户登录或另找设备。不要在发布代码中读取私钥，不把私钥交给 CI 或部署账号。

```sh
umask 077
node ops/aidatastory/deploy/client.mjs prepare "$PLAN" "$BASE" apps/server/dist/db.js > "$TICKET"
ssh-keygen -Y sign -f "$APPROVER_KEY" -n aidatastory-production-add-v1 "$TICKET"
```

仅传回审批文件和同名 .sig。发布设备在相同版本和构建文件上执行下列操作。远端动作仍只有 check 和 deploy。签名有效期最多 900 秒，服务端在锁内独立验签，check 不消费编号。deploy 在停服前再次核验时效并永久占用编号，禁止重复使用。签名通过不代表版本已生效。

```sh
node ops/aidatastory/deploy/client.mjs check --approval "$TICKET" "$BASE" apps/server/dist/db.js
node ops/aidatastory/deploy/client.mjs deploy --approval "$TICKET" "$BASE" apps/server/dist/db.js
node ops/aidatastory/deploy/client.mjs status
```

### 故障与回退

- 发布前预留停服时间。候选写入后才停服务，必须全程隔离其他写入。备份及隔离恢复成功后，写库前和拿锁后再次校验有效期。失败若证明账本仍为原版，重启原服务，仍保留阻断和审计。候选目录和编号可能已占用，不覆盖、不盲重试。
- status 若显示 blocked 为 true，说明存在未完成迁移。此时其他动作全部拒绝。维护方须核对 .migration-pending、对应 .used-编号、审计、备份、数据库账本与两个版本，另经授权恢复一致状态后才能解除阻断。不要直接删除标记。
- 已提交新账本后只启动新版本。健康检查和 /readyz 均须成功，后者要求 ready 为 true、issues 为空且 version 等于新增迁移文件名。失败时停止新服务并保留新链接及数据，保持阻断，只有另获授权的维护方可在发布锁内用同账本已审核版本恢复，验证当前和回退链接、账本、健康及就绪结果后再解除阻断并同步目录。普通 rollback 拒绝跨账本操作。如必须恢复数据库，先隔离写入、核对新增数据与损失风险，另经审批由恢复人员在隔离环境演练后恢复匹配的数据库和程序。发布通道不提供删表、任意恢复或解除阻断入口。

## 只读维护采样

运维客户端新增 `node ops/aidatastory/deploy/client.mjs observe`。无需参数，沿用现有强制命令、锁与专钥。旧网关会拒绝该命令，原 status 契约不变。仅供安装了增表模块的主机使用。

管理员先核对本机 PostgreSQL 的 data_directory，将该绝对路径单独写入 schema 配置目录的 monitor-pgdata（root 所有、0600），确认 pg_wal 及归档挂载。对照原安装文件留存备份，按 release.py、sudoers（先用 visudo -cf 校验）、gate.sh 的顺序原子替换，保持路径、属主、模式与安全标签。复核 status 和 observe，异常按逆序还原。禁止从应用发布包安装或为此开放 shell。卸载时同时清理新增路径配置。

输出为一次采样，含秒级 Unix 时间、当前版本、卷分组及可用字节与文件数、固定服务停止策略、数据库大小、其他客户端与预备事务数、近一小时触及的上传暂存行数。同组空间不可重复相加，须另计配额、恢复及日志峰值。暂存行可能已完成或被重用，不能代表对象传输。transfersInFlight、writesFenced、objectsProtected 返回 null 表示未知。停收后须结合实际对象任务与写源隔离核实，不能仅凭采样放行。缺配置、数据库查询失败、系统属性不完整均报错。
