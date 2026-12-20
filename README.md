# 睦子米（Mutsumi）

> 《BanG Dream!》若叶睦（Ave Mujica · Mortis）人设的 **QQ 机器人**：本地大模型 + 云端 API 双模式，
> 带一个独立窗口控制台，能聊天、记事儿、发图、发歌、合成语音，也能被手机远程管理。

![状态](https://img.shields.io/badge/version-2.2.4-7c9cff) ![平台](https://img.shields.io/badge/platform-Windows%2010%2F11-4ade80) ![许可](https://img.shields.io/badge/license-MIT-blue)

---

## 下载

### 手机端 App（Android APK · 原生非网页）

[**下载 mutsumi-mobile-0.5.0.apk**](https://github.com/Shitsurokumei/mutsumi-bot/releases/download/mobile-v0.5.0/mutsumi-mobile-0.5.0.apk)（45 MB）· [源码 mobile-apk/](mobile-apk/) · [AAB](https://github.com/Shitsurokumei/mutsumi-bot/releases/download/mobile-v0.5.0/mutsumi-mobile-0.5.0.aab)

- MyGo 原生 UI（Go 绘制，不是 WebView 网页版），包名 `com.mutsumi.pocket`
- 状态 / 启停机器人 / QQ 二维码登录（存相册 + 跳 QQ 扫一扫）/ 设置（地址、口令、局域网开关、改口令、从相册选背景）
- 「更多」19 个入口覆盖控制台除桌宠外的全部功能（操作台、记忆、知识、提醒、插件、模型与 API、参数、日志、诊断、用量、存档、搜索、戳一戳、天气、协作、搜索源、抓图、音乐入库、TTS 试听）
- 用法：电脑控制台开启「允许局域网访问」→ App「设置」里填 `电脑IP:6702` 与面板口令（`panel-data\panel-password.txt`）

### 本地模型（Release：models-v1）

GitHub 单附件限制 2 GB，所以大文件分段存放：

| 文件 | 内容 |
|---|---|
| `mutsumi-14b.gguf.part001` … `part005` | 私聊模型 mutsumi-14b（GGUF，8.37 GB） |
| `mutsumi-9b.gguf.part001` … `part004` | 群聊模型 mutsumi-9b（GGUF，5.82 GB） |
| `mutsumi-voice-models.zip.part001` … `part002` | 语音模型：GPT / SoVITS 微调权重、GPT-SoVITS 预训练、faster-whisper small、参考音频 |
| `mutsumi-models-meta.zip` | Ollama manifest + 小 blob |
| `SHA256SUMS.txt` | 全部文件 SHA256 |
| `restore-models.ps1` + `还原模型.bat` | 一键拼接与安装 |

还原：把 Release 的**全部文件**下载到同一个文件夹 → 双击 `还原模型.bat` → 遇到提示输入睦子米安装目录（可直接回车跳过语音）→ 按提示重启 Ollama → `ollama list` 能看到 `mutsumi-14b` / `mutsumi-9b`。

---

| 模块 | 说明 |
|---|---|
| **人设对话** | 若叶睦人格提示词 + 按需加载的知识库（邦邦世界 / 角色关系 / 各乐队），群聊与私聊不同模型 |
| **本地模型** | Ollama 驱动：私聊 `mutsumi-14b`、群聊 `mutsumi-9b`，切换模型时自动卸载腾显存 |
| **云端 API** | 9 家提供方（阿里云百炼 / DeepSeek / Moonshot / 智谱 / 硅基流动 / OpenRouter / OpenAI / Google Gemini / 本地），一键切换、可测连通、可手填模型名 |
| **记忆** | 每人一份「小本子」+ 语义检索（bge-m3），可查可改可删；另有主号私聊对话存档 |
| **语音** | GPT-SoVITS 合成日语语音，按句切分、silk 发送，文字与语音一起到 |
| **识图 / 搜索 / 天气** | minicpm-v 看图；联网搜索（必应优先，百度兜底）；天气直连 Open-Meteo |
| **插件** | 发图（素材库 + 联网 3×3 九宫格、回数字选图、换一批）、发歌（曲库 + silk）。生图已在 2.1.0 移除 |
| **控制台** | 独立窗口程序（WebView2），侧边栏 15 个页面：概览 / QQ 连接 / 操作台 / API 服务 / 搜索记录 / 记忆库 / 对话存档 / 提醒 / 人格与知识 / 插件 / 抓图音乐 / 运行参数 / 日志 / 统计用量 / 诊断 |
| **安装器** | 六步向导：选目录 → 逐项选模型（显示用途 / 磁盘 / 显存）→ 选世界观 → 安装 |

## 架构

```
┌──────────────┐   OneBot v11    ┌──────────────────┐
│  NapCat/QQ   │◄──── WebSocket ─┤ knowledge-gateway │
│  (6099 面板) │                 │      (6700)       │
└──────────────┘                 └────────┬─────────┘
                                          │ 内部接口 6799
┌──────────────┐                 ┌────────▼─────────┐
│ Ollama 11434 │◄────────────────┤ panel-host (6702)│──► 浏览器 / 手机
│ TTS 9880     │                 │  控制台 + 面板    │
│ ASR 9881     │                 └──────────────────┘
└──────────────┘                 ┌──────────────────┐
                                 │ memory-logger    │
                                 │      (6701)      │
                                 └──────────────────┘
```

- 网关负责对话、插件、提醒调度；面板是**独立进程**，所以「停止机器人」不会把控制台自己关掉
- 面板只通过本机内部接口（6799，token 鉴权）读数据，不直接碰网关内存

## 快速开始

### 方式一：安装包（推荐）

- **在线小安装器**：下载 Release `installer-v2.3.0` 里的 `mutsumi-online-installer.exe`（约 240KB），双击后自动查最新安装包、镜像测速择优、分卷下载 + SHA256 校验，再拉起完整安装向导（可选同时下载本地模型包）。
- **完整向导 + 本地包**：把 `installer-full.exe`、`payload.zip`（或 `payload.zip.part001…` 全部拼接）、`installer-manifest.json`、`payload.sha256` 放同一目录，`models.zip`（可选）放同目录或旁边的「本地模型」。

向导流程：选安装目录 → 填称呼 → 选默认天气地区 → 选组件（核心 / 素材 / 音乐 / 语音 / 桌宠）→ 选模型 → 选世界观 → 安装。安装器会写 `OLLAMA_MODELS`，创建桌面快捷方式（指向原生桌面端），可选开机自启。

安装完成后双击桌面「睦子米」：**MyGo 原生桌面端**（`desktop-app\睦子米.exe`，Go + MyGo，无 WebView），可启停机器人、扫码登录、管理记忆/知识/插件/模型/设置、TTS 试听与模型切换，并内置自动更新（`desktop-v*` Release）。旧的 WebView2 控制台壳（`app\睦子米.exe`）保留作备用。

> 模型体积很大（14B 约 8.4 GB/个），安装包不含模型时可用「复用已有数据目录」链接到已有模型目录。

### 方式二：手动部署

```powershell
# 1. 依赖
#    Node.js 18+、Ollama；可选 GPT-SoVITS(9880) / faster-whisper(9881)
#    NapCat（QQ 协议端）已随安装包提供；仓库不含大模型与 QQ 客户端
# 2. 取代码
git clone <repo-url> mutsumi
cd mutsumi
npm install                                 # 装依赖 silk-wasm、ws（ws 不再从 NapCat 借）
# 3. 配置
Copy-Item config.example.yaml config.yaml   # 填 API Key / OneBot token
# 4. 拉起
ollama pull mutsumi-14b                     # 或用自己的模型并改 config
node knowledge-gateway.js                   # 终端 1
node memory-logger.js                       # 终端 2
node tools/panel-host.js                    # 终端 3（控制台）
```

NapCat 的 OneBot WebSocket 指向 `ws://127.0.0.1:6700/onebot`，token 与 `config.yaml` 里 `access_token` 一致。

## 配置要点（`config.yaml`）

| 段 | 关键项 |
|---|---|
| `defaults` | `model`（`provider/model` 形式）、`temperature`、`max_tokens` |
| `chat` | `group_model`、`max_reply_chars`、`cooldown_seconds`、`history_turns` |
| `providers` | 各家 `api_key` / `base_url`；本地 `ollama.base_url` |
| `server` | `port: 6700`、`path: /onebot`、`access_token`（与 NapCat 对应） |

控制台「API 服务」页填的 Key 存在 `panel-data/providers.json`，**不会改写 config.yaml**。

## 目录结构

```
knowledge-gateway.js      网关主程序（对话 / 插件 / 提醒 / 内部接口）
memory-logger.js          记忆记录器（主号私聊存档）
knowledge/                提示词与知识库（core.md、bands/、web.js、panel.js…）
plugins/                  插件：image-send / music-send / image-gen / music-cover（RVC 翻唱）
desktop-app/              MyGo 原生桌面端（Go + MyGo，独立窗口程序，内置自动更新）
mobile-apk/               手机端（MyGo Android App，内置自动更新）
panel/                    控制台前端（原生 JS，无框架）
tools/                    启动器、面板宿主、ASR、看门狗、抓图等脚本
app/_build/               控制台窗口程序与安装器的 C# 源码
config.example.yaml       配置模板（复制为 config.yaml）
使用说明.txt / 更新记录.md  用户文档与版本历史
```

## 安全与隐私

- 仓库**不含**模型权重、素材库、聊天记录、面板口令、API Key
- `config.yaml` 被 `.gitignore` 排除；对外只有 `config.example.yaml`
- 控制台口令、内部接口 token 都在 `panel-data/`（不入库）
- 手机远程访问建议走 Tailscale 等私有网络，不要把 6702 映射到公网

## 已知限制

- Windows 专用（依赖 PowerShell 脚本）；界面请用 MyGo 原生桌面端（旧 WebView2 壳仅作备用）
- 本地模型需要 NVIDIA 显卡（14B 约 9.8 GB 显存）；没有显卡就用 API 模式
- 联网搜图依赖第三方接口，图源被反爬时会自动切换（百度 → 必应）
- 安装目录请用真实路径，**不要**做成符号链接/目录链接（Ollama 读不到）

## 版本

见 [更新记录.md](更新记录.md)。当前 **2.3.0**。

## 许可

代码以 [MIT](LICENSE) 许可发布。
角色与作品设定（若叶睦、《BanG Dream!》、Ave Mujica 等）版权归原作者与 Bushiroad 所有，
本项目仅为个人学习与非商业用途，相关文本不构成再分发授权。

### 第三方组件

| 组件 | 说明 |
|---|---|
| [NapCat](https://github.com/NapNeko/NapCatQQ) | QQ 协议端，遵循其仓库自身许可；安装包中随附，仓库不含 |
| QQ NT 客户端 | 腾讯专有软件，安装包中随附仅为开箱即用，请勿单独提取或再分发 |
| `ws` / `silk-wasm` | npm 依赖，MIT |

安装目录里的 `config.yaml`、`panel-data/`、`memory/`、`NapCat/napcat/config/`
含 API Key、控制台口令与聊天记录，转交或分发前请先清空。
