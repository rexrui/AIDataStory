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
