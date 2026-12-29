# 访问事件保留任务

这是单独审核、安装和监控的 PostgreSQL 16 维护工具。禁止放进网站发布包、迁移目录、运行时或 CLI。网站账号仍仅对访问表 SELECT、INSERT。未通过隔离演练、时钟同步、备份保留审批和权限核对时保持采集关闭。

## 维护方安装前提

* 先验 023 账本、五列及三索引、表属主、无其他写源。仅在专用数据库由独立维护方一次性用 psql -X -v ON_ERROR_STOP=1 -f install.sql 安装。执行方须能按脚本授予目标权限和改变函数属主。失败回滚，禁止替换已有同名对象。schema 由受控安装方所有，禁止应用或任务创建对象。核默认 ACL 不授予第三方任何权限。
* 预置两个无成员关系、无继承、无特权、不拥有业务对象的角色。ads_visit_pruner 禁登录，仅需 public 的 USAGE、目标表 SELECT(id,created_at) 和 DELETE，拥有固定函数。ads_visit_gc 仅在指定数据库以同名专用非特权系统账号通过本机 peer 登录，只授 CONNECT、维护 schema USAGE 与无参函数 EXECUTE。拒绝其他库、网络、复制及其他账号映射，不提供口令或通用交互入口。核查 PUBLIC、其他 schema、可提权例程和默认权限，无隐式业务数据访问。应用不能执行函数或扮演两角色。角色隔离不足即停。
* 保护程序、任务配置和系统时钟，禁止网站与定时账号更改。运行目录 /run/aidatastory-retention 须在启动时创建，属主为该专用账号，0755，父目录由系统管理，不允许替换。不得在每次调度结束时自动清除目录。调度每五分钟一次，专用账号用 python3 -I 运行 prune.py，无参数。仅提供 ADS_VISIT_GC_DATABASE 单个库名，固定本机套接字和 5432。禁止网络，文件系统仅该状态目录可写。单次外部硬超时 110 秒。监控进程失败、未调度和心跳超时，通知值班方。
* 每批独立提交至多 1000 行，最多 50 批，严格早于数据库语句时刻减 720 小时。时间缺失、异常、权限漂移、锁超时或积压时退出失败。已提交批次保留。仅返回积压标记或成功秒数，无明细。核定时钟可信后才允许运行，时钟跳变时先停任务。常规删除存在调度延迟，不能保证备份、WAL 或磁盘即时抹除。

## 启停和验收

仅清空到期积压后以原子替换写入 ok，0644，ASCII 内容为 visit-retention-v1、一个空格、十位 Unix 秒和 LF。持锁失败路径尽力移除 ok。无法取得锁、崩溃或状态目录不可用时靠独立监控和读方失效兜底。采集前逐次检查真实目录和常规文件、模式、单硬链、非应用非零固定 ADS_VISIT_GC_UID、内容与修改时间相差至多两秒，未来或已满 600 秒、未在核准的 ADS_VISIT_START 至 ADS_VISIT_UNTIL 左闭右开时间内均停采。开关缺省关。清理独立于采集窗口，停采后继续。

用隔离合成库覆盖空库、跨批、时间边界、无效时间、锁冲突、越权、撤许可、积压和进程中断。验证账号无法查明细或直接删除，应用不能清理，其他表不变，失败停采且网站可用。恢复前断开采集、移除心跳并隔离恢复库，复核角色、属主、ACL、函数定义和任务目标，先清完历史到期行再开放。不要信任备份携带的授权或旧心跳。回切至同账本停采版仍需维持清理。

## systemd 安装与核验

仅由受信维护方在获批窗口执行。下列命令从已核摘要的独立运维目录运行，适用于 Linux 系统管理器、Python 3.9+、PostgreSQL 16。先核本机 python3、psql、sh、rm 的绝对路径与 Unix 套接字。若数据库单元名不同，在本机受控 drop-in 补充实际 After 依赖。禁止随应用启停、拉起数据库或关闭安全策略。时间同步目标仅提供顺序，确认可信授时与本机开机清空 /run 后才能启用。

1. 按上节预置角色与同名专用系统用户、组，禁 shell、附加组与可写程序目录。按既有规则顺序验证目标库 peer 精确命中，其他库、网络与复制拒绝，原业务身份仍可用。完成 023 后独立执行安装事务，复核函数与 ACL。仅首次安装，已有文件或同名任务先停审。配置目录由系统管理，0700，database.env 为 0600 普通文件，只写一行 ADS_VISIT_GC_DATABASE=目标库名，值替换为小写字母起始的本机库名，不含连接串或密码。应用和任务用户均不能读取此文件，系统管理器在进入沙箱前读取。
2. 验证单元文件，无未知指令或路径错误后安装。示例只列文件和调度步骤，不创建授权。

~~~sh
set -eu
install -d -m 0755 /usr/local/libexec/aidatastory-retention
install -m 0644 prune.py /usr/local/libexec/aidatastory-retention/prune.py
systemd-analyze verify ./aidatastory-retention.service ./aidatastory-retention.timer
install -m 0644 aidatastory-retention.service aidatastory-retention.timer /etc/systemd/system/
systemctl daemon-reload
systemctl start aidatastory-retention.service
systemctl show aidatastory-retention.service -p Result -p ExecMainStatus -p ActiveState
stat -c '%u %a %h %Y %n' /run/aidatastory-retention /run/aidatastory-retention/ok
~~~

3. 预期 success、0、inactive。核目录与文件 UID 等于专用 UID，模式 755、644，文件单硬链、心跳格式与新鲜度达标，确认应用身份可读不可写及无其他可达业务套接字。失败先停采告警。核准后执行 systemctl enable --now aidatastory-retention.timer，再用 systemctl list-timers --all aidatastory-retention.timer 核下次触发。已过开机 30 秒可能立即再跑一次，清理幂等。至少复核后续两周期时间戳递增及服务结果，外部独立监控同时检查 timer 和心跳。仅启用 timer。
4. RuntimeDirectoryPreserve=yes 让单次服务成功退出后保留目录，重启由易失的 /run 清空。开机首次失败由下次定时触发恢复，非成功退出由 ExecStopPost 尝试撤销心跳。配置缺失、启动前异常或系统故障可能阻止清除，仍须由读方拒绝陈旧状态。停采、窗口到期或切回 023 桥均保留定时器。仅在受审维护、恢复或时钟异常时先停采、停 timer，确认 service 退出并撤销 ok，再按上节先清理后重新启用。切勿直接卸载仍负有清理义务的任务。

CLI 无需调整。此任务不增加应用命令、参数、接口或账号权限。
