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
