---
name: video-remix
description: 使用火山方舟 Seedance 2.6 Flash 编辑已授权原视频，替换人物、商品或公司画面，保留原片时长和原声。
---

# Video Remix 2.3

工作台：https://iceblueai.com/skills/RexHua/video-remix/ 。旧页面跳转，旧 API 前缀只转发，旧分镜参数不再支持。历史记录和素材属于整个实例，仅限同一信任域。不要分享令牌或在聊天、URL、日志中写入密钥。

核实素材使用权和真人授权后再提交。默认上传本地原片和图片，无须预填 ID。确认计费后，方舟通过 30 分钟签名地址读取无声选段，不使用公共桶。原声只在服务端合成。公司仅改画面，不改原口播。

工作台创建成功不代表方舟受理。[方舟肖像规则](https://docs.volcengine.com/docs/ark/seedance-portrait-asset-guide?lang=zh)限制含真人脸的普通文件。已有授权素材时，展开「使用方舟素材」：reference 可填写对应选段的视频 asset:// ID 或同账号整片任务号 cgt-（校验原片字节）；replacement 可填写图片 asset:// ID，此时不再上传图片。隐私审核失败时请核对具体素材，按官方流程授权后再新建，勿自动重试。

## 人物替换

1. 选本地视频和参考图，标记人物出现区间。需入库时可先导出无声选段：POST api/selection（multipart：source、start、end，返回 MP4，临时处理，不调用模型）。本地视频用于合成原声和保留其余镜头。
2. 对照[方舟人物录入流程](https://docs.volcengine.com/docs/ark/upload-real-person-portrait-assets?lang=zh)，原片与替换人物分别核对授权。不要将普通图片标成可信原图。
3. 人物任务示例：`{"target":"person","reference":"asset://VIDEO","replacement":"asset://PERSON","brief":"替换中间的讲解员，保持动作和字幕","start":0,"end":5.208,"authorized":true}`。示例 ID 须替换。视频 ID 必须精确对应选段，图片 ID 存在时不要再附加图片文件。通过检查不等于方舟审核通过。
4. 经确认生成后检查面部连续性、手势、口型、字幕、转场和原声。未经核验不要把预览当作成片。

## 调用

从权限 0600 的单行 REMIX_TOKEN=值 文件读取独立令牌。创建不计费。以下 ID 为占位符。

```sh
base=https://iceblueai.com/skills/RexHua/video-remix
auth() { sed 's/^REMIX_TOKEN=/Authorization: Bearer /' ./remix.env; }
auth | curl -fsS -H @- "$base/api/jobs" -H "Idempotency-Key: create-001" \
  -F 'source=@sample.mp4' \
  -F 'image=@portrait.png' \
  -F 'spec={"target":"person","brief":"仅替换主持人，保留动作","authorized":true}'
```

source：MP4/MOV ≤200 MiB。可设 start、end（秒），默认整段，编辑区间 4–30 秒。target 为 person、product、company。可用 image 文件代替 replacement，JPEG/PNG/WebP ≤12 MiB。人物图保留原始字节，兼容旧字段 trusted，该字段不授予任何权限。普通无人物商品图可选 optimize:true。上传超时 180 秒。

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
