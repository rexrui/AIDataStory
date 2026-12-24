# Video Remix · 私有 Skill 试点

用于已人工审查的 Video Remix 1.0。上传附件只存档，不触发执行。工作台页面可打开，任务需要独立令牌；持有者能操作本实例的全部任务，不能分发给不互信的用户。私有资产权限和运行令牌彼此独立，删除资产不会停服或撤销令牌。

## 外部调用

工作台：<https://iceblueai.com/skills/video-remix/>。下例从受保护的本地文件（仅一行 REMIX_TOKEN=值）读取令牌。不要将其放入 URL、资产正文或前端代码。仅使用已获授权的视频。

```sh
base=https://iceblueai.com/skills/video-remix
auth() { sed 's/^REMIX_TOKEN=/Authorization: Bearer /' "$1"; }
auth ./remix.env | curl -fsS -H @- "$base/api/jobs" \
  -F 'source=@sample.mp4' \
  -F 'spec={"source":"source","mode":"same","length":4,"company":"示例商家","shots":"固定镜头展示产品","audio":false}'
```

返回 201，记录 JSON 中的 id、phase 和 plan。选段 4–30 秒；提供公司说明或参考素材。使用有 Content-Length 的 multipart 请求。服务限制原片 200 MiB、请求 250 MiB，公网还受上游限制。仅做本机分析和方案整理，不等于生成了成片。

- GET /healthz：无需令牌，仅确认进程存活。
- GET /api/jobs/{id}：状态与方案；后缀 /before.jpg、/plan.json 为镜头表和方案。
- DELETE /api/jobs/{id}：删除已结束或 ready 的任务及文件，下载后及时清理。
- 默认手写分镜。可选自动读镜：将 spec.understand 设为 true，另传表单字段 share_sheet=yes，向方舟发送 12 帧采样表并单独计费。
- POST /api/jobs/{id}/render：核对方案并获得费用授权后，首次生成须带 X-Confirm: generate 和空请求体。将按方案提交所选素材与文本，产生费用。不要自动重试计费请求。查询原任务，succeeded 后下载 GET /api/jobs/{id}/result.mp4。
- 401 核对令牌；422 检查 spec 和视频；429 稍后重试。网络超时不代表任务失败。

## 部署和回退

1. 在 /opt/ice-video-remix 下放置审核后的私有 video-remix 目录、Python 3.12 venv 及依赖。将经校验的 ffmpeg 和 ffprobe 放入 venv/bin。代码只读，系统用户 ice-remix 不可登录。
2. 仅在运行副本将 web/studio.html 的 /studio.js 和 web/studio.js 的 /api/jobs 改为 ./ 开头的相对路径，scripts/server.py 的分析槽位、渲染线程各设为 1。原始附件不变。
3. 自动读镜、音轨默认不选。单独生成随机 32 字节十六进制 REMIX_TOKEN 写入 /etc/ice-video-remix.env，ARK_API_KEY 仅存于独立的 /etc/ice-video-remix-ark.env（均 root 0600），不要将方舟密钥填入工作台。从非公开的 ops/video-remix 安装 service 至 /etc/systemd/system 后重载并启用。检查 DNS、方舟 HTTPS 出站、字体路径、回环端口 8765、状态目录 /var/lib/ice-video-remix 和剩余磁盘。密钥轮换后重启。
4. 将 inc 安装到 /etc/nginx，在已有 Bearer 映射的 HTTPS 源站 server 内 include。备份原配置，nginx -t 通过才重载。验证公网鉴权、创建、查询、下载和删除。禁止 CDN 缓存任务。
5. 回退：移除该 include，检查并重载 Nginx，disable --now ice-video-remix，撤销令牌。保留任务目录和资产待所有者处理。主站无需回退。

CLI：无需调整。现有 CLI 管理资产及附件；独立任务 API 不接受主站凭证，不更改主站命令、校验、字段、权限或返回值。
