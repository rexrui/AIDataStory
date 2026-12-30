# 体验托管的独立启用与关闭

默认不设置任何 ICE_APP_* 项。关闭版与启用版是同一构建、同一 026 台账。既有应用保留原虚拟主机、location 和授权，本包不迁移它们。普通发布只包含现有目录下的服务端构建文件、产品静态文件和 CLI 两件套。此目录只提供单独审核的样例，部署客户端不上传或执行这里的 SQL、证书或配置。

## 静态托管

1. 使用独立注册域的单层通配 DNS 和证书。主站和应用站不能共享注册域或会话。不得把应用站加入主站额外来源白名单。主站对 /_ice/ 和 /_ice_static/ 返回 404，清除外来的 X-Ice-Proxy。主站保留 /APP/RexHua/SocioSync/、/skills/RexHua/video-remix/ 等专属规则和原始 API。其余 /APP/作者/应用名-UUID/ 仅反代给本地服务。对 CLI create、update、check 独立允许 24 MiB JSON，配置请求速率、并发、超时和磁盘额度。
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

完成受限角色验证与备份验真后才设置 ICE_APP_DATA=postgres-v1 并重启。先验两用户两应用、草稿和公开版、会话撤销、兼容升级、回退后保留数据与文件、上传容量和监控，再放量。实际数据库权限或函数缺失不得启用。生产用户文件和历史需独立保留策略及容量告警。

## 关闭与恢复

先在代理阻断新托管请求并停写。仅暂停数据应用时去掉 ICE_APP_DATA，全部暂停时同时去掉 ICE_APP_ISOLATION 并重启同一版本。核验 026 台账、主站资产、原两应用、未绑定资产和 CLI，确认新入口不可用。保留外部 schema、登记表、历史修订与包，不删表不清库。普通资产仍可编辑，含包资产可保留工作稿或显式移除后再发布。禁止直接切回不识别包引用的旧写入器。独立恢复时将主库、应用 schema 和包目录恢复到同一一致点，在关闭状态下验摘要、权限和版本，再按两阶段重新批准。真正的代码回退或清理另行审批。
