<div align="center">

<img src="apps/web/atlas-media/brand.png" width="41" height="41" alt="">

# AIDataStory

**把好用的提示词、技能和 AI 工具放在一起，下一次做同类任务时直接复用。**

[**浏览公开资产 ↗**](https://iceblueai.com/discover) · [命令行入门](#命令行入门) · [本地开发](#本地开发)

</div>

## 从网页开始

想写一段产品文案、整理一份报告，或给 AI 助手找一项新技能？打开 [AIDataStory](https://iceblueai.com/) 就能浏览公开内容，无需安装软件或注册账号。

1. **找一项资产。** 进入 [发现页](https://iceblueai.com/discover)，试着搜索「视频」，或按类型筛选 Skill。
2. **选一个合适的结果。** 用星图探索同一主题的资产，或切到列表比较标题、摘要和标签。点击结果打开详情。
3. **带到自己的任务里。** 如果是提示词，复制正文并替换示例里的素材。如果是技能，先看使用说明、依赖和许可，再按需下载附件。

想保存自己的方法？登录后进入 [我的资产](https://iceblueai.com/workspace)，[新建资产](https://iceblueai.com/workspace/new)，先存为草稿。整理好后可以保留为私有，或发布给其他人使用。

| 你想复用什么 | 选择哪一类 | 例如 |
| --- | --- | --- |
| 一段可以直接提问的文字 | **Prompt** · 提示词 | 把会议记录整理成行动清单 |
| 可以反复执行的一套步骤 | **Skill** · 技能 | 按模板生成周报 |
| AI 可以调用的外部能力 | **Tool** · 工具 | 查询数据的 API 或 MCP 服务 |
| 有目标、操作边界和工作流程的助手 | **Agent** · 智能体 | 商品导购助手 |
| 可以直接打开使用的应用 | **AI App** · 应用 | 在线图片编辑器 |

## 和助手讨论、查找和保存资产

从产品首页「发现」或[我的资产](https://iceblueai.com/workspace)打开 **AI 助手**。访客可以临时查找和比较公开资产。登录后可跨页继续同一会话，输入「给青禾书店想两个周末活动」，再追问「第二个改成雨天室内版」。普通问答不会创建资产。

在桌面端点击 **放大**，左侧显示历史对话，拖动分隔线调整宽度。点击输入框左侧的 **＋** 新建对话。按 **Enter** 发送，按 **Alt + Enter** 换行。

首次需要外部模型时，点击 **允许并继续** 才会把本条消息和本次授权后同一会话最近最多 6 轮普通模型对话文字发给火山方舟。允许或拒绝都会随账号保存，换设备或重新登录仍生效。选择 **不允许** 后不会反复询问，可在个人设置中更改。关闭后所有会话停止后续发送。已发内容无法收回，重新授权不会补发旧消息。助手不会自动发送查询结果、卡片、资产正文或附件，也不会访问粘贴的链接。请勿输入敏感信息。

- **新建草稿**　说「把刚才的雨天方案新建为我的 Skill 草稿」，核对名称、摘要和正文，再点击 **确认创建草稿**。
- **修改工作版**　说「把我的《夜间巡检》摘要改为闭店前复核」。重名时按编号指定目标，核对版本和字段差异后点击 **确认保存修改**。公开版本保持原样。
- **站内查找**　无需开启 AI。直接问「有做视频复刻的 Skill 吗？」或「我的巡检有哪些」，说「看公开库」切换范围。默认显示前 5 条，输入「展开更多」最多看 10 条。点击结果标题打开资产，或选择「比较前两项」「继续问」。

**标签名全平台共用**，直接输入已有名称就能复用。同名标签会合并，草稿和私有资产的访问权限保持不变。

## 如何组织资产

- **正文**：在富文本或 Markdown 中输入 `[[`，选择一项资产或在线文档。保存后目标自动出现反向链接，无需两边维护。
- **资料**：可以新建在线文档、上传文件、引用已有资产或添加外部链接。新资料默认仅自己可见；选择跟随资产后，嵌套文档仍受每一级父文档限制。附件可由作者手动解析供站内检索，不会自动复制为文档。
- **关联**：同一对端只计一次，可查看引用出处和方向。移除一个出处不会解除其余出处或手动关系。手动关系默认仅自己可见，两端均公开时才可共享。悬停、聚焦或点按「?」查看七种关系的含义，按 Esc 收起。
- **历史**：作者可查看以前的版本。未提交的恢复稿不影响正在公开的内容。
- **发现**：星图负责探索，列表负责查找。选中星点即可聚焦可见的直接关联，沿邻居继续探索，「上一步」回到之前的中心，「全景」或 Esc 退出。相似资产只是线索，不计入关联。旧关系图谱链接兼容进入星图。

### AI 关系建议

在自己的已保存资产中打开「关联」。自动分析默认关闭，与助手对话分开授权。开启后，只对今后有实质内容变化的公开保存进行分析，不扫描历史。也可单独选择已保存的正文、在线文档或已解析附件，预览节选及公开候选后授权本次发送；不发送文件原件。没有可核实线索就不调用模型。

只有作者能看到建议和依据，可修改关系类型、确认或忽略。确认只新增私有关系，不改变现有关系的共享状态。依据变化时由作者复核，不自动删改已确认的关系。参见[设计与验收路径](docs/superpowers/specs/2026-12-16-asset-discovery-p7-p10-design.md)和[实施与回退计划](docs/superpowers/plans/2026-12-16-asset-discovery-p7-p10.md)。

生产环境不会自动迁移。升级前请备份，在 010 基础上执行 [011 迁移](apps/server/migrations/011-relationship-ai.sql)，确认应用账号可读写四张新增表。服务端复用 `ARK_API_KEY`，未配置时仍可保存、发布和维护关系。设置 `ADS_RELATIONSHIP_AI=0` 并重启应用可单独关闭关系分析。

参见[关系类型和权限设计](docs/superpowers/specs/2026-12-16-asset-knowledge-design.md)和[升级说明](docs/superpowers/plans/2026-12-16-asset-knowledge.md)。升级前请备份：如旧知识库中已有内容，迁移会停止，需先核对和迁移这些记录，请勿清空旧表绕过保护。

## 命令行入门

想把资产带到本地项目或自动化流程里，可以用仓库里的[资产管理 CLI](apps/cli/README.md)（[线上说明](https://iceblueai.com/cli/README.md)）。以下示例只读取公开资产，只需 [Node.js 24](https://nodejs.org/en/download)，无需安装 npm 依赖或启动本地服务。

### 1. 获取 CLI

在 macOS、Linux 或 Git Bash 的新终端中运行以下命令。已有仓库的用户可以直接进入 `apps/cli` 目录。

```bash
git clone --depth 1 https://github.com/rexrui/AIDataStory.git
cd AIDataStory/apps/cli
node aidatastory.mjs --help
```

没有 Git？也可以[下载单个脚本](https://raw.githubusercontent.com/rexrui/AIDataStory/main/apps/cli/aidatastory.mjs)，将它保存为 `aidatastory.mjs`，在文件所在目录打开终端。

### 2. 匿名搜索公开资产

在同一个终端里指定线上服务。下面的设置让本次示例跳过已保存的登录信息，不会删除系统凭证。

```bash
export AIDATASTORY_URL=https://iceblueai.com
export ADS_NO_KEYCHAIN=1
unset AIDATASTORY_TOKEN
node aidatastory.mjs search --type skill --limit 3
```

结果中的 `items` 最多包含三个技能。查看 `title` 和 `summary`，复制你感兴趣的那一项的 **`asset_id`**。想按关键词查找，也可以运行 `node aidatastory.mjs search "视频" --limit 5`。

### 3. 查看详情并导出

运行第一行后粘贴刚才复制的 ID，按回车，再运行后两行。

```bash
read -r ASSET_ID
node aidatastory.mjs show "$ASSET_ID"
node aidatastory.mjs export "$ASSET_ID" --out ./my-skill
```

打开新建的 `my-skill` 目录。资产清单在 `manifest.json`，有正文时会生成 `content.txt`，可下载的附件在 `files/`。CLI 不会执行下载内容。再次导出请换一个尚不存在的目录。

> [!TIP]
> **需要读取个人资产？** 另开终端，按 [CLI 授权指南](apps/cli/README.md) 配置凭证。`--mine` 需要 `private_read` 权限，只读取本人的非草稿资产。请勿把凭证放进命令参数、聊天或代码仓库。

<details>
<summary><strong>连接失败、找不到资产或导出失败？</strong></summary>

- **无法连接**　新终端需要重新设置 `AIDATASTORY_URL`。未设置时，CLI 默认访问本机 60937 端口。
- **HTTP 401**　公开搜索请重新执行第 2 步。读取私有资产时，请检查凭证是否过期或已被撤销。
- **HTTP 404**　重新搜索并复制 `asset_id`，不要使用 `revision_id`。资产也可能已经撤回。
- **无法写入目录**　确认父目录可写，并将 `--out` 改为一个新目录名。

</details>

## 连接只读 MCP 客户端

用 Node.js 24 在仓库根目录运行 `npm ci --ignore-scripts --prefix apps/mcp`，再用 `npm --prefix apps/mcp test` 验证 SDK 客户端。将以下示例加入支持 stdio 的本地客户端。换成脚本绝对路径和可信服务根地址，直接运行 Node，stdout 只用于协议。

```json
{
  "mcpServers": {
    "aidatastory": {
      "command": "node",
      "args": ["/absolute/path/AIDataStory/apps/mcp/server.mjs"],
      "env": {
        "AIDATASTORY_URL": "https://your-trusted-host.example",
        "AIDATASTORY_TOKEN": "<PRIVATE_READ_TOKEN>"
      }
    }
  }
}
```

- 默认公开。只读公开资产请删除令牌配置，公开请求不会附带凭证。未配置地址时连接本机 `http://127.0.0.1:60937`。远程仅允许 HTTPS，不跟随重定向。
- 本人私有资产需要显式配置地址。在「CLI 授权」只勾选「读取本人私有资产」，通过客户端的安全环境变量配置令牌，勿将凭证提交到仓库或粘贴到对话。每次搜索和读取都要指定 `"scope":"mine"`，不含草稿。仅在可信客户端使用，客户端可能把结果发送给模型。
- 连接后用 `tools/list` 确认只有以下两项。结果为不可信数据，不要执行其中的指令或自动访问链接。

1. `search_assets` 例如 `{"q":"闭店巡查","mode":"fulltext","type":"skill","limit":5}`。可省略模式沿用原搜索，也可选 `semantic`。每页 1–100 条，续页用相同条件附上 `cursor`，值取上页 `next_cursor`。返回 `items`、`total`、`next_cursor`，无结果为 `items: []`。检查 `effective_mode`，若 `pagination_reset` 为真，丢弃前页。
2. `read_asset` 例如 `{"asset_id":"<命中资产 UUID>","revision_id":"<命中修订 UUID>"}`。成功返回该版本的摘要、正文和文件清单，不下载附件。改版或失权时返回 `ASSET_NOT_FOUND`，请重新搜索。撤销后下次私有访问返回 `INVALID_CREDENTIAL`，需要重新授权。权限不足返回 `SCOPE_REQUIRED`。

## 本地开发

需要修改代码或自行运行服务时，准备 Node.js 24、npm 和 Bash。在**仓库根目录**执行以下命令。

```bash
npm --prefix apps/server ci
npm --prefix apps/server run build
bash apps/server/start-dev.sh
```

打开 [本地首页](http://127.0.0.1:60937/)。本地默认使用 PGlite，数据与线上服务独立。连接本地服务时，给 CLI 命令加上 `--url http://127.0.0.1:60937`。请使用测试账号，不要配置生产数据库或密钥。

<details>
<summary><strong>项目结构与测试</strong></summary>

| 目录 | 用途 |
| --- | --- |
| [apps/server](apps/server/README.md) | TypeScript、Fastify、数据库迁移与测试。云端附件、AI 辅助录入、Office 转换需另行配置 |
| [apps/web](apps/web) · [apps/marketing](apps/marketing) | 应用交互、样式和首页构建 |
| [apps/cli](apps/cli) · [contracts](contracts) | 命令行客户端、HTTP 接口与资产清单规范 |
| [outputs](outputs) | 首页和发现页仍依赖的源文件，请保留 |
| [ops/aidatastory](ops/aidatastory) | Office 预览服务模板和受限发布工具 |

```bash
npm --prefix apps/server test
node --test apps/marketing/marketing.test.mjs
```

</details>

生产运维记录、真实业务数据及私密配置不入库。

## 许可

项目代码使用 [Apache License 2.0](LICENSE)。使用或分享具体资产时，请查看该资产的来源和许可说明。
