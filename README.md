# AIDataStory

个人 AI 资产管理与分享平台。支持 Prompt、Skill、Tool、Agent 和 AI App。每项资产既能独立使用，也能关联其他资产，不需要另建知识库。

## 如何组织资产

- **正文**：在富文本或 Markdown 中输入 `[[`，选择一项资产或在线文档。保存后目标自动出现反向链接，无需两边维护。
- **资料**：可以新建在线文档、上传文件、引用已有资产或添加外部链接。新资料默认仅自己可见；选择跟随资产后，嵌套文档仍受每一级父文档限制。附件可由作者手动解析供站内检索，不会自动复制为文档。
- **关联**：同一对端只计一次，可查看引用出处和方向。移除一个出处不会解除其余出处或手动关系。手动关系默认仅自己可见，两端均公开时才可共享。悬停、聚焦或点按「?」查看七种关系的含义，按 Esc 收起。
- **历史**：作者可查看以前的版本。未提交的恢复稿不影响正在公开的内容。
- **发现**：星图负责探索，列表负责查找。选中星点即可聚焦可见的直接关联，沿邻居继续探索，「上一步」回到之前的中心，「全景」或 Esc 退出。相似资产只是线索，不计入关联。旧关系图谱链接兼容进入星图。

### AI 关系建议

在自己的已保存资产中打开「关联」。自动分析默认关闭，与 AI 快速记录分开授权。开启后，只对今后有实质内容变化的公开保存进行分析，不扫描历史。也可单独选择已保存的正文、在线文档或已解析附件，预览节选及公开候选后授权本次发送；不发送文件原件。没有可核实线索就不调用模型。

只有作者能看到建议和依据，可修改关系类型、确认或忽略。确认只新增私有关系，不改变现有关系的共享状态。依据变化时由作者复核，不自动删改已确认的关系。参见[设计与验收路径](docs/superpowers/specs/2026-12-16-asset-discovery-p7-p10-design.md)和[实施与回退计划](docs/superpowers/plans/2026-12-16-asset-discovery-p7-p10.md)。

生产环境不会自动迁移。升级前请备份，在 010 基础上执行 [011 迁移](apps/server/migrations/011-relationship-ai.sql)，确认应用账号可读写四张新增表。服务端复用 `ARK_API_KEY`，未配置时仍可保存、发布和维护关系。设置 `ADS_RELATIONSHIP_AI=0` 并重启应用可单独关闭关系分析。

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
- `apps/marketing`：宣传首页构建；[apps/cli](apps/cli/README.md)：面向 AI 工具的资产管理 CLI（[线上使用说明](https://iceblueai.com/cli/README.md)）。
- `contracts`：接口与资产清单规范。
- `outputs/aidatastory-*`：首页和发现页仍依赖的源文件，不能直接清理。
- `ops/aidatastory`：Office 预览服务模板。生产运维记录、真实业务数据及私密配置不入库。
