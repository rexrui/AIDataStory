---
name: video-remix
description: 使用火山方舟 Seedance 2.6 Flash 编辑已授权原视频，替换人物、商品或公司画面，保留原片时长和原声。
---

# Video Remix 2.2

工作台：https://iceblueai.com/skills/RexHua/video-remix/ 。旧页面跳转，旧 API 前缀只转发，旧分镜参数不再支持。历史记录和素材属于整个实例，仅限同一信任域。不要分享令牌或在聊天、URL、日志中写入密钥。

仅使用有权编辑的素材。不含真人的商品或公司场景可直接使用上传原片。确认付费后，服务器仅将所选画面导出为无声 MP4，方舟通过 30 分钟的签名地址读取；不使用公共桶。原声在服务端合成。人物替换或原片含真人人脸时，请勾选授权选项，传入与选段对应的 reference（asset://… 或整片 cgt-…），模型改用该授权素材。asset:// 由操作者核实内容与授权，方舟最终审核；整片可用当前账号能下载且字节完全相同的 cgt- 任务。人物替换需授权图片 ID 或经确认的方舟可信原图。公司仅改画面，不改原口播。编辑区域需人工检查。

## 人物替换

1. 选本地视频和参考图，标记人物出现区间。需入库时可先导出无声选段：POST api/selection（multipart：source、start、end，返回 MP4，临时处理，不调用模型）。本地视频用于合成原声和保留其余镜头。
2. 对照[方舟人物录入流程](https://docs.volcengine.com/docs/ark/upload-real-person-portrait-assets?lang=zh)，原片与替换人物分别核对授权。未完成认证时停止，不要将普通图片标成可信原图。
3. 人物任务示例：`{"target":"person","reference":"asset://VIDEO","replacement":"asset://PERSON","brief":"替换中间的讲解员，保持动作和字幕","start":0,"end":5.208,"authorized":true}`。示例 ID 须替换。视频 ID 必须精确对应选段，图片 ID 存在时不要再附加图片文件。通过检查不等于方舟审核通过。
4. 经确认生成后检查面部连续性、手势、口型、字幕、转场和原声。未经核验不要把预览当作成片。

## 调用

从权限 0600 的单行 REMIX_TOKEN=值 文件读取独立令牌。创建不计费。以下 ID 为占位符。

```sh
base=https://iceblueai.com/skills/RexHua/video-remix
auth() { sed 's/^REMIX_TOKEN=/Authorization: Bearer /' ./remix.env; }
auth | curl -fsS -H @- "$base/api/jobs" -H "Idempotency-Key: create-001" \
  -F 'source=@sample.mp4' \
  -F 'spec={"reference":"asset://VIDEO","target":"person","replacement":"asset://IMAGE","brief":"仅替换主持人，保留动作","authorized":true}'
```

source：MP4/MOV ≤200 MiB。可设 start、end（秒），默认整段，编辑区间 4–30 秒。target 为 person、product、company。可用 image 文件代替 replacement，JPEG/PNG/WebP ≤12 MiB。可信原图须指定 trusted:true，不转码。普通无人物商品图可选 optimize:true。上传超时 180 秒。

**先向用户展示计划、素材与费用风险，得到本次付费确认后才调用 render。禁止自动重投。**

```sh
id=替换为创建返回的id
auth | curl -fsS -H @- -X POST -H 'Content-Length: 0' -H 'X-Confirm: generate' -H "Idempotency-Key: render-$id" "$base/api/jobs/$id/render"
auth | curl -fsS -H @- "$base/api/jobs/$id"
auth | curl -fsS -H @- "$base/api/jobs?page=1"
auth | curl -fsS -H @- "$base/api/jobs/$id/result.mp4" -o result.mp4
```

仅 succeeded 可下载。paused 可对原 ID 调用 render 恢复查询，无需确认头。uncertain 只查状态，无法唯一关联时到控制台核对。删除完成任务将清除本地结果与指纹。GET/POST api/materials 登记素材（kind、label、asset、可选 expires Unix 秒），DELETE api/materials/{id} 移除登记。登记不授予权限。

## 部署

Python 3.12，安装 requirements.txt 及含 libx264 的 FFmpeg、ffprobe。设置 REMIX_PUBLIC_BASE（工作台 HTTPS 根地址，必须允许方舟从公网读取 clips/ 路径，禁用访问日志和缓存）、REMIX_TOKEN（独立随机值 ≥24 字符）、ARK_API_KEY、REMIX_ROOT（私有持久目录），单进程 python -B scripts/server.py，监听回环 PORT 默认 8765。gateway.inc 仅适用于已核实归属的实例，要求现有鉴权映射。先备份数据库、任务、网关及版本；回退时恢复原服务和网关，保留已绑定账号 Code 和任务，切勿重放请求。
