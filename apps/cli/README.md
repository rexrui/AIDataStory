# AIDataStory CLI（MVP，只读）

使用 Node.js 24；从仓库根目录执行 `node apps/cli/aidatastory.mjs`。当前没有发布 npm 包。

```sh
node apps/cli/aidatastory.mjs search "知识库" --type skill --limit 20 --json
node apps/cli/aidatastory.mjs show <资产UUID> --json
node apps/cli/aidatastory.mjs pull <资产UUID> --out ./asset
node apps/cli/aidatastory.mjs export <资产UUID> --out ./another-asset
```

- `--url` 或 `AIDATASTORY_URL` 设置服务来源；默认本地 60939，非本地必须使用 HTTPS。
- 公开资产无需凭证。在网站的「我的资产 → CLI 授权」生成凭证；仅显示一次，7 天到期，可在网站立即撤销。加 `--mine` 显式读取本人私有工作稿，要求对应授权；不包含草稿。
- `login` 从 stdin 或 `AIDATASTORY_TOKEN` 接收，不接受命令行凭证参数。支持 macOS Keychain、已配置 Secret Service 的 Linux；没有凭证库时由调用方通过进程环境注入。`logout` 只移除本机凭证，要使凭证失效请在网站撤销。
- `pull` 下载 Manifest 和授权附件；`export` 另写出可用正文。可用 `--revision` 指定仍可见的修订。不会覆盖现有目录，不会执行下载内容。撤回阻止后续请求，不删除已下载的副本。
- 退出码：0 成功；2 参数；3 授权；4 不存在或不可见；5 网络／服务；6 写出失败。参见 [HTTP 契约](../../contracts/assets-api.v1.openapi.yaml)。

## 自动测试与复跑（IB-03）

Node.js 24，在仓库根目录用一条命令跑 CLI 契约回归：

```sh
node --test apps/cli/cli.test.mjs
```

这是**模拟契约回归**：测试只在本机回环启动合成只读服务（假 UUID、假附件字节；无数据库、无外部数据，也不连接默认的 60939 开发服务），覆盖：`--help` 帮助与退出 0；缺命令、未知参数、非法 UUID 退出 2；搜索、详情、导出（manifest、正文与附件落盘）；默认只见公开；`--mine` 凭 Bearer 仅返回本人私有非草稿（草稿与他人私有不泄漏）；未知资产与不可见修订返回 HTTP 404、退出 4。

另有一层**真实服务 CLI 回归**，位于 `apps/server/test/mvp.test.mjs`：在临时 PGlite 数据与随机回环端口上启动真实 Fastify 服务并 spawn 本 CLI，覆盖发布后搜索、`show --mine`、`export` 正文落盘、重复导出退出 6、旧修订退出 4 及失败后暂存目录清理。该段仅在环境变量 `ADS_TEST_HTTP=1` 时执行；未设置时自动跳过，其余服务端测试不受影响。它与上面的合成套件互补，不在 `apps/cli/cli.test.mjs` 重复维护。

GitHub Actions 的 `CI` 工作流（`.github/workflows/ci.yml`）在发往 `main` 的 PR 与 `main` 推送时运行三项相互独立的检查：**Server · Node 24**（仅其测试步骤设置 `ADS_TEST_HTTP=1`，因此同时包含真实服务 CLI 回归）、**Homepage · Node 24**、**Read-only CLI · Node 24**（上面的合成隔离套件）。任一检查失败只标红对应 Job，另外两项的日志与结果仍可单独查看；在 PR 检查页对失败 Job 使用 “Re-run jobs” 即可复跑，合并到 `main` 后也可在 Actions 页面通过 `workflow_dispatch` 手动触发。

干净环境本地完整复现（Node.js 24，仓库根目录；与 CI 一致）：

```sh
npm --prefix apps/server ci
ADS_TEST_HTTP=1 npm --prefix apps/server test
node --test apps/marketing/marketing.test.mjs
node --test apps/cli/cli.test.mjs
```

如需快速复跑服务端而不启用真实 CLI 段，可直接运行 `npm --prefix apps/server test`；此时 `mvp.test.mjs` 中的 HTTP CLI 断言整段不执行（测试报告里的 2 个 skip 来自另外两个用例），退出码仍为 0。
