# AIDataStory

个人 AI 资产管理与分享平台。支持 Prompt、Skill、Tool、Agent 和 AI App，通过星图或列表探索可见资产。

## 本地开发

使用 Node.js 24、npm 和 Bash。在仓库根目录运行：

```sh
npm --prefix apps/server ci
npm --prefix apps/server run build
bash apps/server/start-dev.sh
```

打开 http://127.0.0.1:60937/ 。本地默认使用 PGlite，无需生产数据库。请勿在本地测试时配置生产连接或生产密钥。云端附件、AI 记录及 Office 转换需要单独配置。

## 目录和测试

- `apps/server`：TypeScript + Fastify、迁移和测试。运行 `npm --prefix apps/server test`。
- `apps/web`：应用样式和交互。编辑器与附件查看器由构建步骤生成。
- `apps/marketing`：宣传首页构建；`apps/cli`：命令行客户端。
- `contracts`：接口与资产清单规范。
- `outputs/aidatastory-*`：首页和发现页仍依赖的源文件，不能直接清理。
- `ops/aidatastory`：Office 预览服务模板。生产运维记录、真实业务数据及私密配置不入库。
