# 插件说明（全部）

适用版本 **1.4.0**。插件放在 `plugins\`，网关（`knowledge-gateway.js`）启动时自动加载，
每个插件导出一个 `handle()`，先命中的接管这一轮。

| 插件 | 文件 | 主要触发 | 一句话 |
|---|---|---|---|
| 发图 | `image-send.js` | `/img`、`发张图`、`发图，<角色>` | 本地图库优先，没有才联网找；指定角色/关键字先列 10 张候选 |
| 生图 | `image-gen.js` | `画一张…`、`/draw …` | 云端 API 或本地 ComfyUI |
| 发歌 | `music-send.js` | `音乐`、`来首歌`、`音乐 <曲名>` | 曲库 → 联网下载夹 → B 站 |
| 语音 | `..\knowledge\voice.js`（网关内置） | `（语音）内容` | 日语语音条（整段念完，长回复拆成多条） |

---

## 0. 什么话会被接住（群聊门槛）

- **群里**：@ 机器人、或以 `#` 开头、或命中关键词表（`config.yaml` 的 `group_keywords`，95 个别名）
- **例外**：`（语音）…` 带括号的指令不需要 @ / #
- **私聊**：直接说就行
- 关键词触发有冷却（`group_keyword_cooldown_seconds`，当前 40 秒），窗口内只回一条

---

## 1. 发图 · image-send.js

### 能这么说

```
/img                    图库随便一张
/img 表情包              指定分类随机
/img 白金燐子            按角色抽（文件名以「角色名_」开头）
/img 睦.jpg              指定文件名
发张图 / 来张表情包       自然语言
发张白金燐子的图          自然语言 + 角色
```

### 找图顺序

1. **本地图库**：`plugins\gallery\<分类>\` + `image-send.json` 里 `extraRoots` 追加的目录
   （现在接着 `..\素材库\个人`、`..\素材库\合影`，一共 3024 张）
2. **联网下载夹**：`睦子米\联网下载\图片\`（之前从网上存下来的）
3. **才上网**：百度图片搜「<名字> 动漫」，取第一张能用的（必须 image/*、8 KB~8 MB）

命中 2/3 时会在回复里说明来源：`……库里没有，这张是从网上找的。（X）` /
`……库里没有，用之前从网上存下来的。（X）`

### 配置 `image-send.json`

| 项 | 作用 |
|---|---|
| `enable` | 总开关 |
| `cooldownSeconds` | 冷却，默认 5 秒 |
| `maxBytes` | 单张上限（默认 8 MB，太大 base64 发不出去） |
| `extraRoots` | 额外图库 `[{ "category": "个人", "path": "../素材库/个人" }]` |
| `excludePatterns` | 文件名黑名单，支持 `*` 通配 |
| `charExcludeCategories` | 不参与「/img 角色名」的分类（默认 `["表情包"]`） |
| `webSearch` | 本地没有时是否联网（默认 true） |

---

## 2. 生图 · image-gen.js

### 触发

```
/draw 夕陽下的海邊，動畫風格
画一张雨天的咖啡馆
帮我画一个白发的吉他少女
生成一张赛博朋克风格的东京夜景的图
```

命中后先回一句「……画好了」，再发图。中文提示词会先自动翻成英文标签。

### 后端选择（`image-gen.json` 的 `provider`）

| provider | 说明 | 需要 |
|---|---|---|
| `none` | 关闭 | — |
| `siliconflow` | 硅基流动，Kwai-Kolors 等，国内可直连 | apiKey |
| `zhipu` | 智谱 cogview-3-flash，有免费额度 | apiKey |
| `openai` | DALL·E / gpt-image | apiKey（国内需代理） |
| `comfyui` | 本地 ComfyUI | 本机跑着 ComfyUI（默认 127.0.0.1:8188） |

改完重启机器人（`停止` → `启动`）。

### 本地 ComfyUI（本机已装好）

位置 `M:\ComfyUI_windows_portable`（4.4 GB，含内嵌 Python 与 torch）
模型 `ComfyUI\models\checkpoints\v1-5-pruned-emaonly.safetensors`（4.1 GB，SD 1.5）

```json
"provider": "comfyui",
"comfyui": { "baseUrl": "http://127.0.0.1:8188", "root": "M:\\ComfyUI_windows_portable" }
```

**显存怎么分配（关键）**：12 GB 装不下「10 GB 对话模型 + ComfyUI」，所以插件按需启停：

```
收到画图请求
  → 8188 没监听就启动 ComfyUI（约 20 秒）
  → 让 Ollama 卸载对话模型（POST /api/generate keep_alive:0）
  → 提交工作流、等待出图
  → /free 释放 ComfyUI 模型 → taskkill 关掉 ComfyUI
  → 交还显存，下一条聊天能正常加载模型
```

| 步骤 | 耗时 |
|---|---|
| 出图（含启动 ComfyUI） | 约 41 秒 |
| 出图后第一条聊天 | 约 23 秒（要重新加载模型） |
| 之后的聊天 | 恢复 6~8 秒 |

调试时手动开 `run_nvidia_gpu.bat` 即可，**调试完记得关掉**，否则聊天会因显存不足失败。

### 其他

- 冷却默认 20 秒；失败只回一句人设内的话，不影响正常聊天
- 只在 `backend.txt = gateway` 时生效
- 换更好的模型可上 SDXL / SDXL-Turbo（约 6.5 GB，本机 12 GB 偏紧）

---

## 3. 发歌 · music-send.js

### 能这么说

```
音乐                    随机一首（默认发语音条）
音乐 春日影              按曲名找
音乐 mygo               按乐队随机
音乐 春日影 文件         要原文件 mp3
发文件 春日影            同上
来首歌 / 放首歌 堕天      自然语言
```

群里记得加 `#` 或 @：`#音乐 春日影`。

### 找歌：先给列表，再挑

写了曲名（`音乐 春日影`）就进**检索模式**：

1. **本地曲库** `M:\MYGO！！！！！`（49 首，`_index.json` 索引）按相似度取前 6
2. **联网下载夹** `睦子米\联网下载\音乐\` 取前 4
3. 不够 10 个就去 **B 站搜索**补齐（取 45 秒 ~ 10 分钟的视频，去掉【】标签）

回复长这样：

```
……找到这些，回数字挑：
1. 春日影｜CRYCHIC｜4:19
2. 春日影(MyGO!!!!! ver.) …｜B站｜4:20
要原 mp3 加「文件」，如「2 文件」；群里记得带 #（如 #2）。
```

- 回数字（`2` / `第2个` / `#2`）发那一首，默认转 silk 语音条；`2 文件` 发原 mp3
- 列表 180 秒内有效；这时又发了新的 `音乐 xxx` 会作废旧列表
- 只有**一个**匹配时直接发，不列列表；`音乐` 不带曲名＝曲库随机

### 候选列表（发歌 / 发图）

`音乐 春日影`：本地曲库 → 下载夹 → B 站（自动翻页），**列满 10 条**；回 `3` / `第3个` / `3 文件`。

`发图，丰川祥子`：抽 9 张拼成 3×3 九宫格预览图发过来，回 `3` 发第 3 张；`1 3` 多选；`换一批` 重新抽样/翻页。
下载夹里命中但不足 9 张会自动联网补齐（md5 去重）。随机「发张图」仍是一张直接发。

群里回数字要带 `#`（如 `#3`）；列表 180 秒内有效。

### 语音条 vs 文件

| 来源 | 默认发什么 |
|---|---|
| 本地曲库 | 语音条（silk，默认整首；`recordSeconds` 填正数则只发前 N 秒） |
| 联网下载夹 / 刚下载的 | **同样转 silk 发语音条**（首次现转约 3~5 秒/首，缓存在 `联网下载\音乐\_silk\`） |
| 任何来源 + 「文件」 | 发原 mp3 |

语音条用 **silk**：`tools\make-silk-cache.js` 预转（49 首已转好，`_silk\`），缺了会按需现转。
发歌是纯音频语音条，不涉及「语音回复」的日文合成。

### 配置 `music-send.json`

| 项 | 作用 |
|---|---|
| `enable` | 总开关 |
| `libDir` | 曲库目录，可写相对路径（相对机器人根目录，安装包默认 `..\音乐`） |
| `indexFile` | 索引文件名，默认 `_index.json` |
| `silkDir` | 语音条缓存目录，默认 `_silk` |
| `recordSeconds` | 0 = 整首；正数 = 只发前 N 秒 |
| `cooldownSeconds` | 冷却，默认 8 秒 |
| `maxBytes` | 单首上限，默认 200 MB |
| `repliesVoice` / `repliesFile` | 随机回复语 |
| `webSearch` | 本地没有时是否联网（默认 true） |

### 工具

```
node tools\make-music-index.js "曲库目录"     # 生成 _index.json（曲名/乐队/时长）
node tools\make-silk-cache.js "曲库目录"      # 预转语音条（整首）
node tools\make-silk-cache.js "曲库目录" 60   # 只转前 60 秒
```

曲名匹配做了简繁/异体字归一：`夜隐染`↔`夜隠染`、`千本樱`↔`千本桜`。

---

## 4. 语音回复 · knowledge\voice.js（网关内置，不是独立插件文件）

### 触发

```
（语音）你和祥子的关系        ← 私聊、群聊都行，全角半角括号都认
#语音 你和祥子的关系          ← 群里被 # 或 @ 叫到时可省略括号
@睦 语音 你和祥子的关系
用语音回复，xxx               ← 同上（省略括号的写法）
```

**没括号又没 @/# 的「语音 xxx」不会触发**，按普通聊天处理。

### 做什么

1. 把「（语音）」后面的内容当作用户消息，走正常回复流程 → 先发文字
2. 把回复**整段**翻成日语（本地 9B 直译），再去掉动作括号
3. 按句切成若干块（每块 ≤80 字），逐块合成 **日语** 语音条，一条条发（不再合成中文语音）

### 配置 / 依赖

| 项 | 位置 | 说明 |
|---|---|---|
| `voice_enable` | `config.yaml` chat 段 | 总开关，改 false 关闭 |
| TTS 服务 | `tts\`（GPT-SoVITS，端口 9880） | `tools\tts-serve.ps1` 起停 |
| `recordSeconds` 类似项 | `knowledge\voice.js` 的 `maxChars` | 念多少字，默认 60 |

- 启动脚本 `start-bot.ps1` 会自动拉起 TTS（CPU 推理，约 12 秒就绪），`stop-bot.ps1` 会关掉
- **必须 CPU 推理**：本机 GPU 半精度会输出纯静音（已实测），`tts\GPT_SoVITS\configs\tts_infer.yaml` 里
  `device: cpu` + `is_half: false`
- 实测延迟：文字 3~20 秒（看模型），语音合成约 0.5 秒/字（CPU），端到端约 25 秒/条；150 字回复约 45 秒、拆 3 条

---

## 5. 配置速查

| 文件 | 关键项 | 作用 |
|---|---|---|
| `config.yaml` chat | `group_keywords*` | 群聊关键词触发与冷却 |
| `config.yaml` chat | `group_model` | 群聊用 9B，私聊用 14B |
| `config.yaml` chat | `voice_enable` | 语音回复开关 |
| `plugins\image-send.json` | `extraRoots` / `webSearch` | 图库目录、联网找图 |
| `plugins\image-gen.json` | `provider` / `comfyui` | 生图后端 |
| `plugins\music-send.json` | `libDir` / `recordSeconds` / `webSearch` | 曲库、语音条时长、联网找歌 |
| `plugins\gallery\` | 目录即分类 | 表情包等直接发图用 |
| `联网下载\` | `图片\` / `音乐\` | 联网下载的缓存，可随时清空 |

## 6. 常见问题

**发图没反应** —— 群里要 @ 或加 `#`；确认 `image-send.json` 的 `enable` 是 true。

**发歌说「没有这首」** —— 先看曲名写法（简繁/异体已归一），再确认 `webSearch` 没被关。

**语音条没声音 / 0:00** —— TTS 服务没起：`tools\tts-serve.ps1` 手动跑一次；或 `tts_infer.yaml` 被改回了 GPU。

**生图卡住** —— 看是否手动开着 ComfyUI（占显存），关掉再试；首次出图要 40 秒左右。

**联网下载的东西在哪** —— `M:\睦子米\联网下载\{图片,音乐}`，删文件不影响机器人。
