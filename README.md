# 睦子米（Mutsumi）

> 《BanG Dream!》若叶睦（Ave Mujica · Mortis）人设的 **QQ 机器人**：本地大模型 + 云端 API 双模式，
> 带一个独立窗口控制台，能聊天、记事儿、发图、发歌、合成语音，也能被手机远程管理。

![状态](https://img.shields.io/badge/version-2.0.3-7c9cff) ![平台](https://img.shields.io/badge/platform-Windows%2010%2F11-4ade80) ![许可](https://img.shields.io/badge/license-MIT-blue)

---

## 功能

| 模块 | 说明 |
|---|---|
| **人设对话** | 若叶睦人格提示词 + 按需加载的知识库（邦邦世界 / 角色关系 / 各乐队），群聊与私聊不同模型 |
| **本地模型** | Ollama 驱动：私聊 `mutsumi-14b`、群聊 `mutsumi-9b`，切换模型时自动卸载腾显存 |
| **云端 API** | 9 家提供方（阿里云百炼 / DeepSeek / Moonshot / 智谱 / 硅基流动 / OpenRouter / OpenAI / Google Gemini / 本地），一键切换、可测连通、可手填模型名 |
| **记忆** | 每人一份「小本子」+ 语义检索（bge-m3），可查可改可删；另有主号私聊对话存档 |
| **语音** | GPT-SoVITS 合成日语语音，按句切分、silk 发送，文字与语音一起到 |
| **识图 / 搜索 / 天气** | minicpm-v 看图；联网搜索（必应优先，百度兜底）；天气直连 Open-Meteo |
| **插件** | 生图（ComfyUI）、发图（素材库 + 联网 3×3 九宫格、回数字选图、换一批）、发歌（曲库 + silk） |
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

1. 准备 `睦子米安装程序.exe` 与 `payload.zip`，放在同一目录
2. 双击安装程序 → 选安装目录 → 勾选要装的模型（会显示用途、磁盘与显存需求）→ 选世界观 → 安装
3. 安装器会写 `OLLAMA_MODELS` 指向安装目录下的 `models`，并创建桌面快捷方式
4. 启动 Ollama、双击桌面「睦子米」，在控制台「QQ 连接」里扫码登录 NapCat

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
plugins/                  插件：image-gen / image-send / music-send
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

- Windows 专用（依赖 PowerShell 脚本、WebView2）
- 本地模型需要 NVIDIA 显卡（14B 约 9.8 GB 显存）；没有显卡就用 API 模式
- 联网搜图依赖第三方接口，图源被反爬时会自动切换（百度 → 必应）
- 安装目录请用真实路径，**不要**做成符号链接/目录链接（Ollama 读不到）

## 版本

见 [更新记录.md](更新记录.md)。当前 **2.0.3**。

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
