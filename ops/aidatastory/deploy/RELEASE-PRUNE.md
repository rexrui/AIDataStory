# 应用发布目录保留

独立的 Linux 本机维护工具，兼容 Python 3.9、systemd 250。仅管理员安装和运行，不接入发布网关、sudoers、业务接口或应用 CLI。独立单元名为 `aidatastory-release-prune`，不得覆盖其他保留任务。

## 策略与边界

- 固定检查 `/opt/aidatastory/releases` 的直接子目录，名称必须完整匹配 `ads-[0-9a-f]{40}`。历史命名、临时目录及其他文件不参与计数或清理。禁止在发布树内存放用户数据、配置、密钥或备份。
- 两个不同的直接符号链接 `current` 和 `previous` 必须指向标准版本，可用绝对路径或 `releases/版本名`。它们占用两个名额，其他版本按根目录 ctime 纳秒值从新到旧保留三个。不足五个全留，边界同刻则拒绝。复制会继承 mtime，既有发布器最终重命名会更新 ctime。该顺序依赖版本根目录不可变，修改属主或权限等会影响顺序，启用前须人工核对。
- 复用既有 `.release.lock` 的非阻塞排他 flock，不创建锁。忙时记录 busy 并成功退出，下一周期重试。缺锁、迁移标记 `.migration-pending`（含断链）、路径异常、指针异常、阶段残留或检查失败均阻断。无超额时只检查锁、目录和指针。
- 超额时检查标准目录布局，逐棵审核候选的设备、属主、权限、特殊文件、硬链接、数据标识和产物类型。仅允许指定 npm 可执行链接和两项依赖测试包。变更发布布局或依赖时需一并复核白名单。所有候选先通过预检，再逐个复核挂载、进程引用、锁、指针和目录身份。只在同一文件系统的私有 `.prune-*` 下隔离并删除已选版本，使用抗符号链接替换的 rmtree。单个删除成功即生效，整批不具备事务性。
- 需在宿主机以 root 运行，能查看完整 /proc，包括挂载、cwd、root、exe、fd、cmdline 和 maps。只输出事件和版本标识等审计信息，不记录进程内容。服务未启用会隐藏宿主进程或改变挂载视图的沙箱选项。必须保证所有发布、回退、手工维护和旧版本使用者都遵守同一把锁，服务仅通过受保护的入口运行。进程快照无法排除检查后新打开文件，工具也不能识别伪装成代码的业务数据或未来才会读取的外部引用。启用前核查定时任务、配置、挂载及数据存放位置。
- 不重启业务，不操作数据库。启动后约三分钟首次运行，此后每次结束约两分钟再检查，允许十秒定时偏差。首次大量积压会延长持锁时间，期间发布可能返回锁忙，应避开发布窗口。

## 安装与核验

在已审核的本目录执行。先核对文件摘要和目标路径，确认管理员独占写入安装目录和发布树，现有同名单元若存在先核实来源并另存。预览也需 root。预览计划的 keep 前两项分别为 current、previous，确认最终出现 preview 或 unchanged，busy 和 blocked 均不能视作核验通过。

```sh
test -d /usr/local/lib/aidatastory || install -d -o root -g root -m 0755 /usr/local/lib/aidatastory
install -o root -g root -m 0755 aidatastory-release-prune.py /usr/local/lib/aidatastory/
/usr/bin/python3 -I /usr/local/lib/aidatastory/aidatastory-release-prune.py
systemd-analyze verify ./aidatastory-release-prune.service ./aidatastory-release-prune.timer
install -o root -g root -m 0644 aidatastory-release-prune.service aidatastory-release-prune.timer /etc/systemd/system/
systemctl daemon-reload
```

仅在确认可恢复所需旧版本、有清理授权且预览符合预期后启用。开机时间已超过三分钟时可能立即执行。手工单次执行可在定时器停用时使用同一脚本加完整参数 `--apply`。

```sh
systemctl enable --now aidatastory-release-prune.timer
systemctl list-timers --all aidatastory-release-prune.timer
journalctl -u aidatastory-release-prune.service -n 50 --no-pager
/usr/bin/python3 -I /usr/local/lib/aidatastory/aidatastory-release-prune.py
```

检查业务健康、两条链接、剩余版本、下次触发时间及日志。JSON 事件 retiring、removed、complete 可逐项对账。按本机审计策略保留 journal。异常退出码为 1，需排查持续失败。若出现 unfinished-prune，先停定时器，核对日志、目录身份和指针，经授权人工处置残留，禁止直接批量删除或将不完整版本指回线上。

## 停用与测试

运行 `systemctl disable --now aidatastory-release-prune.timer` 后等待正在运行的服务自然完成。确认服务空闲，再撤下本次安装的两个单元和独立脚本或恢复备份，执行 `systemctl daemon-reload`。停用不会恢复已删版本，需从受信归档另行恢复。应用回退仍走原发布器。

在隔离 Linux 容器内以 root 从本目录运行 `python3 -IB test_release_prune.py -v`。集成用例使用 /opt 下的临时目录，不接触实际应用。其他环境仅运行规划与模拟挂载测试。
