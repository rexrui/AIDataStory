# AIDataStory

个人 AI 资产管理与分享平台。支持 Prompt、Skill、Tool、Agent 和 AI App。每项资产既能独立使用，也能关联其他资产，不需要另建知识库。

## 如何组织资产

- 在富文本或 Markdown 正文中输入 `[[`，按名称选择一项资产或子文档。保存正文后，目标页会自动出现反向链接。删除正文中的引用并保存，该反链也会消失。
- 已保存的资产可以新建子文档，默认仅自己可见。选择「随资产和上级文档可见」时，只有资产和所有上级均允许访问，其他人才看得到。
- 在「子文档与关系」中选择目标和关系类型。手动关系默认仅自己可见，勾选共享时两端都须公开。悬停、聚焦或点按「?」查看七种关系及方向，按 Esc 收起。
- 「发现」提供星图、关系图谱和列表。登录后可切换「全部可见资产」「我的资产」「关注动态」。搜索会匹配资产正文、可见子文档和已解析的授权附件，返回所属资产。解析由作者手动触发。

参见[关系类型和权限设计](docs/superpowers/specs/2026-12-16-asset-knowledge-design.md)和[升级说明](docs/superpowers/plans/2026-12-16-asset-knowledge.md)。升级前请备份：如旧知识库中已有内容，迁移会停止，需先核对和迁移这些记录，请勿清空旧表绕过保护。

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
