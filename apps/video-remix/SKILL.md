---
name: video-remix
description: 使用火山方舟 Seedance 2.6 Flash 编辑已授权原视频，替换人物、商品或公司画面，保留原片时长，人物支持自动匹配声线。
---

# Video Remix 2.6

工作台：https://iceblueai.com/skills/RexHua/video-remix/ 。旧页面跳转，旧 API 前缀只转发，旧分镜参数不再支持。个人和团队的历史记录、文件、重复提交检查相互隔离。团队令牌成员共享团队历史，可上传本地素材、生成、预览及下载，不可删除或登记外部素材 ID。费用共用同一方舟账户。不要分享令牌或在聊天、URL、日志中写入密钥。

上传 source 原片和 image 图片，选择 person、product、company。brief 可留空，按类型生成默认说明。仅使用有权编辑和发送的素材，方舟审核仍然适用。原声不发送，模型只处理所选区间，成片请核对口型、商品、字幕和转场。制作时可指定 start、end（秒）保护其他镜头。

任务包含 created、submitted、finished（Unix 秒，未发生时为空或缺省），task 是方舟任务号。网页自动跟踪，重新连接默认新建，历史记录按需查看。旧 API 字段仅为兼容保留。

## 人物声线

网页默认自动匹配。API 的 spec.voice 可选 auto（人物本地参考图）、lower（偏男声）、higher（偏女声）、original（保留原声，旧接口缺省值）。其他类型只允许 original。只在确认费用后进行自动分析：方舟视觉模型 REMIX_VLM 获取选段三帧与参考图，额外计费一次；未能连接时停止，不提交视频。自动按画面角色风格选择，非身份认定，可能误判。相近或不确定保留原声。voice_result 为 lower、higher、original 或 unsure。无音轨不补音。

变声只调整所选区间第一音轨的音高，重新编码后输出单音轨；不生成新台词，不克隆声音。混录背景音乐、环境声和其他说话者也会变调。多人或多音轨请用 original。优先使用 FFmpeg rubberband。

## 调用

从权限 0600 的单行 REMIX_TOKEN=值 文件读取独立令牌。创建不计费。以下 ID 为占位符。

```sh
base=https://iceblueai.com/skills/RexHua/video-remix
auth() { sed 's/^REMIX_TOKEN=/Authorization: Bearer /' ./remix.env; }
auth | curl -fsS -H @- "$base/api/jobs" -H "Idempotency-Key: create-001" \
  -F 'source=@sample.mp4' \
  -F 'image=@portrait.png' \
  -F 'spec={"target":"person","voice":"auto","brief":"仅替换主持人，保留动作"}'
```

source：MP4/MOV ≤200 MiB。可设 start、end（秒），默认整段，编辑区间 4–30 秒。target 为 person、product、company。image 为JPEG/PNG/WebP ≤12 MiB。人物图保留原始字节，兼容旧字段 trusted，该字段不授予任何权限。普通无人物商品图可选 optimize:true。上传超时 180 秒。

**先向用户展示计划、素材与费用风险，得到本次付费确认后才调用 render。禁止自动重投。**

```sh
id=替换为创建返回的id
auth | curl -fsS -H @- -X POST -H 'Content-Length: 0' -H 'X-Confirm: generate' -H "Idempotency-Key: render-$id" "$base/api/jobs/$id/render"
auth | curl -fsS -H @- "$base/api/jobs/$id"
auth | curl -fsS -H @- "$base/api/jobs?page=1"
auth | curl -fsS -H @- "$base/api/jobs/$id/result.mp4" -o result.mp4
```

网页连接后默认新建，点击历史记录选择任务。完成后原片和成片分别播放，下载使用浏览器下载列表。GET api/session 校验连接；GET api/jobs/{id}/media 为已完成任务签发 30 分钟的 source、result 和 download 相对链接（以工作台首页为基准，文件缺失时省略对应字段）。链接支持 Range，请勿分享、记录或缓存链接，过期请重新加载。仅 succeeded 可下载。paused 可对原 ID 调用 render 恢复查询，无需确认头。uncertain 只查状态，无法唯一关联时到控制台核对。删除完成任务将清除本地结果与指纹。GET/POST api/materials 登记素材（kind、label、asset、可选 expires Unix 秒），DELETE api/materials/{id} 移除登记。登记不授予权限。

## 本地 HTML 调用（CORS）

更新：本地网页可直接校验令牌、上传、查询和下载。使用 examples/local.html 测试连接，不会提交生成。建议从 localhost、127.0.0.1 或 [::1] 的 HTTP(S) 服务打开，端口不限。也支持双击 file:// 页面（Origin: null，其他不透明来源也可使用，不能据此鉴权）。只在自己信任的页面输入服务令牌，不要写死、缓存、记录或传入 URL。

```js
async function checkSession(token) {
  const base = 'https://iceblueai.com/skills/RexHua/video-remix/';
  const res = await fetch(base + 'api/session', {
    headers: {Authorization: 'Bearer ' + token},
    credentials: 'omit', redirect: 'error'
  });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}
```

仅 api/ 支持跨域。浏览器自动预检，实际 GET、POST、DELETE 仍需服务令牌并受原权限限制。允许 Authorization、Content-Type、Idempotency-Key、X-Confirm、Range。上传 FormData 时由浏览器生成 Content-Type。下载使用带令牌的 api/jobs/{id}/result.mp4，不向临时播放链接转发令牌。不要在跨域失败后自动重投计费请求。

## 部署

可选 REMIX_TEAM_SHA256 为 hand 前缀的强随机团队令牌的 SHA-256 小写十六进制摘要。服务环境只配置摘要，移除摘要并重启可单独停用团队访问，轮换后仍为同一团队。GET api/session 的 workspace 为 personal 或 hand。临时播放链接持有者在有效期内可读取，切勿转发。

Python 3.12，安装 requirements.txt 及含 libx264 的 FFmpeg、ffprobe。设置 REMIX_PUBLIC_BASE（工作台 HTTPS 根地址，必须允许方舟从公网读取 clips/ 路径，禁用访问日志和缓存）、REMIX_TOKEN（独立随机值 ≥24 字符）、ARK_API_KEY、REMIX_ROOT（私有持久目录），单进程 python -B scripts/server.py，监听回环 PORT 默认 8765。gateway.inc 仅适用于已核实归属的实例，要求现有鉴权映射。先备份数据库、任务、网关及版本；回退时恢复原服务和网关，保留已绑定账号 Code 和任务，切勿重放请求。

线上设置 REMIX_RELAY=1，使用 remix-relay.service 独立读取仅含 ADS_TOS_* 的环境文件。临时无声选段使用私有对象和 30 分钟签名链接，核验匿名拒绝及签名分段读取；终态清理，逾期补清理。未启用时沿用站内临时链接。
