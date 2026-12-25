<div align="center">

<img src="apps/web/atlas-media/brand.png" width="41" height="41" alt="">

# AIDataStory

**把好用的提示词、技能和 AI 工具放在一起，下一次做同类任务时直接复用。**

[**浏览公开资产 ↗**](https://iceblueai.com/discover)　·　[我的资产](https://iceblueai.com/workspace)　·　[命令行入门](#命令行入门)　·　[本地开发](#本地开发)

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

## 命令行入门

想把资产带到本地项目或自动化流程里，可以用仓库里的**只读 CLI**。只需 [Node.js 24](https://nodejs.org/en/download)，无需安装 npm 依赖或启动本地服务。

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
> **需要读取个人资产？** 另开终端，按 [CLI 授权指南](apps/cli/README.md) 配置凭证。仓库版的 `--mine` 只读取本人已授权的私有工作稿，不含草稿。请勿把凭证放进命令参数、聊天或代码仓库。

<details>
<summary><strong>连接失败、找不到资产或导出失败？</strong></summary>

- **无法连接**　新终端需要重新设置 `AIDATASTORY_URL`。未设置时，CLI 默认访问本机 60939 端口。
- **HTTP 401**　公开搜索请重新执行第 2 步。读取私有资产时，请检查凭证是否过期或已被撤销。
- **HTTP 404**　重新搜索并复制 `asset_id`，不要使用 `revision_id`。资产也可能已经撤回。
- **无法写入目录**　确认父目录可写，并将 `--out` 改为一个新目录名。

</details>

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
| [ops/aidatastory](ops/aidatastory) | Office 预览服务模板 |

```bash
npm --prefix apps/server test
node --test apps/marketing/marketing.test.mjs
```

</details>

## 许可

项目代码使用 [Apache License 2.0](LICENSE)。使用或分享具体资产时，请查看该资产的来源和许可说明。
