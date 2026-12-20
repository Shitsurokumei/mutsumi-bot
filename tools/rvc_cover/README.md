# 睦子米翻唱流水线（tools/rvc_cover）

输入一首歌 → 全自动输出「渡濑结月模型」翻唱 mp3。

## 文件
| 文件 | 作用 |
|---|---|
| `rvc-cover.py` | 主流水线（必须用 RVC 的 runtime python 运行） |
| `run-cover.js` | Node 封装：曲库模糊匹配 + 启动 python，也支持命令行直接用 |
| `config.json` | 所有可调参数（模型/索引/MDX 模型/增益/定调阈值） |
| `models/UVR-MDX-NET-Inst_HQ_3.onnx` | MDX-Net 伴奏分离模型（63.7MB） |

QQ 插件在 `plugins/music-cover.js`（配置 `plugins/music-cover.json`）。

## 用法
```powershell
# 命令行（在 M:\睦子米 下）
node tools\rvc_cover\run-cover.js "壱雫空"
node tools\rvc_cover\run-cover.js "迷星叫" --key -3 --protect 0.6
node tools\rvc_cover\run-cover.js "詩超絆" --orig-intro 48     # 开头 48s 直接用原曲原声（旁白段）

# QQ 里
#翻唱 迷星叫       /  翻唱 迷星叫      （私聊直接说）
# 多候选时会列 1..6，回数字选
```
输出：`素材库\翻唱\<曲名>-睦子米翻唱.mp3`（同名 `.json` 记录参数），耗时约 2.5～3 分钟/首。

## 流水线步骤
1. 原曲统一转 44.1k 双声道 wav。
2. UVR5：`HP5_only_main_vocal`（主唱）+ `HP2_all_vocals`（全人声）。
3. MDX-Net `Inst_HQ_3`（onnxruntime GPU）分离干净伴奏。
4. 修补输入：HP5 相对 HP2 漏掉主唱的短窗口（<3s）用 HP2 补；≥3s 且 HP5≈0 的长段视为纯和声段（保留原声，伴唱增益 1.3）。
5. pyin 测主唱基频中位数 → 定调规则：
   - 中位数 ≤ 350Hz：原调（0 半音）；
   - > 350Hz：只降**最小**整数半音，让中位数落回 ≤350Hz（最接近原音色）；
   - > 380Hz（高音域歌）：`protect = 0.6`（咬字更清楚），否则 `0.33`。
   可用 `--key` / `--protect` 覆盖。
6. RVC 转换：`watase_yuzuki.pth` + `logs\added_IVF695_Flat_nprobe_1_watase_yuzuki_v2.index`，rmvpe，index_rate 0，rms_mix_rate 0.25。
7. 若降调：ffmpeg `rubberband` 把伴奏、伴唱同步降同样半音数（否则跑调）。
8. 混音：主唱 ×1.6、伴奏 ×0.55、伴唱动态（普通 0.4 / 仅和声段 1.3 / 弱主唱强和声 0.8）。
9. `loudnorm=I=-14:TP=-1.5:LRA=11` → 192k mp3。

## 依赖
- `D:\RVC\RVC20240604Nvidia50x0`（runtime python、assets 里的 watase_yuzuki.pth、uvr5 权重、rmvpe、hubert、配置）
- 包内 ffmpeg：`tools\ffmpeg\ffmpeg.exe`（需带 rubberband filter）
- **不要设置 PYTHONUTF8**（RVC runtime 的 site.py 读 GBK `.pth` 会报错），脚本会自动清掉该环境变量。

## 显存保护（2026-12-17 加）
机器人服务（Ollama 模型最高 9.5GB + TTS + 翻唱流程 CUDA 步骤）共用 12GB 显存，曾因叠加占满导致蓝屏重启（HYPERVISOR_ERROR 0x20001）。
rvc-cover.py 现在会：
- 开始前 / MDX 前 / RVC 前调用 `ollama_unload()`（`/api/ps` → `/api/generate keep_alive:0`）释放显存；
- 每个 GPU 步骤前 `ensure_vram()` 检查 `nvidia-smi` 可用显存（UVR5≥2500MB、MDX≥3500MB、RVC≥3500MB），不足先卸载 Ollama 再复检，仍不足则**中止并回报**；
- MDX 运行中每 4 段复检一次，可用显存 <1200MB 立即中止；
- MDX/UVR5 结束显式释放 CUDA 会话 + empty_cache。
回归测试：先加载 mutsumi-9b（显存占用 6.8GB）再跑《壱雫空》，自动卸载后 220s 完成，无崩溃。

## 翻唱白名单（2026-12-17 加）
只允许翻唱以下 14 个乐队的**原创曲**：Poppin'Party / Afterglow / Roselia / Pastel*Palettes / Hello, Happy World! / Morfonica / RAISE A SUILEN / MyGO!!!!! / Ave Mujica / Millsage / 梦限大 / 一家Dumb Rock / CRYCHIC / sumimi。
- 配置在 `config.json`：`allowed_bands`（乐队名，比较时忽略大小写/空格/标点符号）、`cover_title_blacklist`（额外排除的翻唱曲：堕天、暗黒天国）。
- 另外曲名或文件名带 `(Cover)` / `（Cover）` 的一律排除（如 MyGO 的 swim、ノンブレス・オブリージュ、君の神様になりたい。、猛独が襲う）。
- `findSongs()` 默认只返回白名单原创曲；被拦截时插件会回“……《X》是翻唱曲，我只翻原创曲。”或列出允许的乐队。

## 原创曲审核目录（tools\rvc_cover\whitelist\）
- `原创曲目录.json` / `原创曲目录.txt`：14 个允许乐队共 **494 条原创曲**（标=乐队，值=曲名/别名）。数据源：Bestdori API songs/all.8（tag=normal）+ BanG Dream! Wiki (bandori.miraheze.org) + 官方 discography（millsage / 一家Dumb Rock!）。
- `run-cover.js` 的 judgeItem 现在按目录审核：乐队在 allowed_bands 且曲名在目录内才放行；不在目录 → 插件回复“……《X》不在原创曲审核目录里，不翻唱。”
- 目录文件是热加载的（按 mtime 缓存），以后新增歌直接改 `原创曲目录.json` 即可；重建可运行 `node tools\rvc_cover\whitelist\build_catalog.js`（需 `_bestdori_originals.json`，原始抓取数据在 `_raw/`）。

## 首尾非歌曲内容检测（2026-12-18 加）
网络来源（B 站/Meting 等）的音频经常在开头或结尾带口白、片头片尾以及静音，进 UVR5 前会自动检测并裁掉：
- 模型：YAMNet（AudioSet 521 类，ONNX，`models\yamnet.onnx` 16MB + `yamnet_class_map.csv`），CPU 运行约 4~7 秒/首，无需 GPU。
- 判据：逐帧（0.48s/帧）取 Speech 类与 Music 类（Music/Musical instrument/Singing/Pop/Rock…）最大分；
  - 先找「连续 3 帧 Music≥0.20」的歌曲锚点；
  - 锚点之前/之后**明确有口白**（Speech≥0.25 累计 ≥0.8s）才裁掉该边缘段（两侧各最多 120s）；
  - 软前奏/纯器乐前奏（无口白）不动（避免误裁如 Amore 摇篮曲前奏、BLACK SHOUT 合成器前奏、钢琴总谱）；
  - 再裁掉首尾 RMS < -50 dBFS 的纯静音（保留 0.15s 余量）；
  - 安全约束：裁完剩余 <60s 或 <原长一半时放弃裁剪。
- 开关：`--trim auto|on|off`（默认 `auto`）：`auto` 只对非 `素材库\音乐` 的联网来源启用；指定了 `--orig-intro`（如詩超絆旁白段）或本地曲库文件会自动跳过；`on` 强制、`off` 关闭。
- 日志会打印「边缘检测：删去开头 Xs（口白 Ys）、结尾 Zs（口白 Ws）→ 保留 …」，成品同名 `.json` 里记录 `trim_head_sec` / `trim_tail_sec`。
- 实测：「Morfonica - 寄る辺のSunny, Sunny.mp3」尾部 22.2s（含 9.6s 口白）被正确裁掉；《星降之海》4K 版片头 8.5s + 片尾 22.3s 口白被裁；BLACK SHOUT / Amore / 钢琴总谱等无误裁。

## 联网原曲来源（tools\rvc_cover\fetch-source.js，2026-12-17 加）
曲库/本地没有的曲子，插件按以下顺序找可靠原曲：
1. 审核目录匹配（catalogMatch）→ 确定 乐队 + 正式曲名；不在目录的曲子直接拒绝。
2. `联网下载\音乐` 里已有同名文件 → 直接用。
3. Meting 多源（网易云/QQ/酷狗/酷我）：标题+歌手(乐队)双校验，拒绝翻唱/伴奏/纯音乐/现场/试听/教学等标题，ffprobe 校验时长 75~480s。
4. B 站官方投稿兜底：标题须含 曲名+乐队，严格过滤；下载 128k mp3 后同样校验时长。
成功后的文件放在 `联网下载\音乐\`（也可被发歌插件复用），随后走正常翻唱流水线。
测试：`node tools\rvc_cover\fetch-source.js "BLACK SHOUT"` → catalogMatch Roselia → B站 BV1iYhizsENi → 246s mp3。
QQ 指令：`翻唱 BLACK SHOUT`（曲库没有时自动联网找原曲再翻唱，约 3 分钟）。

## 歌词表 / 专属评价 / 提示语（2026-12-18）
- 歌词表：`tools\rvc_cover\lyrics\`（`<乐队>.json` + `_index.json` + `歌词表.txt`），`build_lyrics.js` 抓取（QQ音乐主源 + 酷狗备源，源不可用/未收录则标 none，可增量重跑）。当前覆盖 426/494（Poppin'Party 74/74、RAS 43/43；梦限大/新队与部分新曲缺）。
- 翻唱前先查歌词（本地 lyrics → 缺则联网补抓并回写）；翻唱完成后用本地 ollama mutsumi-14b（带 think，num_predict 420，剥掉思考段）按睦口吻生成 15~45 字专属评价，再发一条文字消息。`plugins/music-cover.json` 的 evalEnable/evalModel 可调。
- 提示语带乐队：`……我去准备 Roselia 的《BLACK SHOUT》，等我一下。` / `……准备好了。Roselia 的《BLACK SHOUT》（降2半音）` / 已有定版：`……准备好了。CRYCHIC 的《春日影》`。
- 拒绝理由（B 套）：翻唱曲→「……翻唱曲。不唱。换一首原创的吧。」；不在目录→「……没听过这首。不唱。」；不允许乐队→「……不认识的乐队。不唱。」；都找不到→「……没有这首歌。别乱点。」；找不到原曲→「……只找到些奇怪的版本，都不像原曲。算了。」；忙→「……等一下。上一首还没好。」

## 歌词表数据（2026-12-18 更新）
- 抓取源顺序：QQ音乐 → 酷狗音乐 → utaten.com（日文歌词站，正则解析 `<div class="hiragana">`，去 ruby 注音）→ 失败标 none。
- `build_lyrics.js` 增量补抓；`fill_aliases.js` 把罗马音别名（如 Mayoiuta→迷星叫、Namonaki→名無声、Haruhikage→春日影、Ningen ni naritai uta→人間になりたいうた、Egakumirai→エガクミライ…）复制歌词并重建 `_index.json`/`歌词表.txt`。
- 覆盖：**451/494**（Poppin'Party 74/74、RAS 43/43、Ave Mujica 32/32、CRYCHIC 5/5、sumimi 1/1、MyGO 58/60、Roselia 62/63、Morfonica 36/37）。仍缺：Afterglow 5、Pastel*Palettes 4、Hello Happy World 2、Millsage 5、梦限大 18、一家Dumb Rock 5、MyGO 2(Shoushinshoumei/Shoumeisanka)、Roselia 1、Morfonica 1。

## 歌词表 2026-12-18 二次补齐
- 新增 `fetch_forum.js`：B站专栏搜索（带 cookie 的 search/type?search_type=article）+ 专栏正文 API（/x/article/view?id=）或视频简介，提取含假名的日文歌词行（要求文章含「歌词/Lyric」+ 曲名）。找到 1 首（梦限大 Empty Puppet）。
- utaten 艺人页搜索（artist_name=夢限大みゅーたいぷ 等）按日文曲名批量拿到 梦限大 11 首；对罗马音曲目用「日文官方曲名」再查 QQ/酷狗（ジャイアント・キラー・チューン、ホーミーズ・タイ!!、白夜葬曲、夢はTrue End!、無我夢中、証明讃歌、証明歌 等）命中若干。
- 最终覆盖 **475/494 (96%)**：Poppin'Party 74/74、MyGO!!!!! 60/60、RAISE A SUILEN 43/43、Ave Mujica 32/32、一家Dumb Rock 9/9、CRYCHIC 5/5、sumimi 1/1；仍缺 19：Afterglow 5(Against the Light / Choco Typhooooon!! / 証は赫く / 夕影と歌う この先も / フレーム・バイ・フレーム)、Roselia 1(Resound the Way)、Pastel*Palettes 4、HHW 2、Morfonica 1(Wings of the Lights)、Millsage 2(Kishi Kaisen / Hanshou wa Hairi)、梦限大 4(Genkai Genjitsu Survival Tenshi / Ichiban no Hikari / It's our choice / Progress Sign)。

## 双模型：乐奈（青木阳菜） (2026-12-18)
- 指令：`翻唱 歌名`（默认，渡濑结月 watase_yuzuki 模型，输出 `<曲名>-睦子米翻唱.mp3`）；`翻唱 歌名（乐奈）` / `(乐奈)` / `翻唱 乐奈 歌名`（青木阳菜 aoki_hina 模型，输出 `<曲名>-乐奈翻唱.mp3`，不会覆盖默认版）；仍支持 `重做`。
- 实现：`tools\rvc_cover\config_aoki.json`（model_name=aoki_hina.pth，index=logs\aoki_hina\added_IVF10924_...index）；`run-cover.js` 的 startCover 支持 `variant:'aoki'`（自动加 `--config config_aoki.json --suffix 乐奈翻唱`）；`rvc-cover.py` 新增 `--suffix` 参数。
- 提示语（aoki 版）：开始「好的，我去找一下乐奈。让她唱 <乐队> 的《歌名》。」；完成「乐奈来了。<乐队> 的《歌名》（降X半音），她唱好了。」；失败「我还没有找到乐奈……《歌名》先算了。」；联网找原曲「曲库里没有《歌名》，我先去找一下乐奈。」；找不到原曲「我还没有找到乐奈……只找到些奇怪的版本，先算了。」；评价提示词改为「你让乐奈用她的声音（青木阳菜的声音）翻唱了…」。

## 乐奈模型调整（2026-12-18 晚·二）
- 降调阈值：`config_aoki.json` 的 `f0_target` 改为 470Hz（训练分布中位 398 / p90 530）——中位 ≤470Hz 的歌直接**原调**（f0up 0）；>470 才降最小半音。想完全原调可把 f0_target 设 99999。春日影(363Hz)/寄る辺(391Hz)/迷星叫(422)/KiLLKiSS(432) 都会走原调；protect 阈值仍 380（>380 用 0.6）。
- 乐奈版专属评价改乐奈口吻（猫系、简短直白、孩子气），提示词含示例句并要求 15~45 字纯中文；实测输出如「这首歌挺难的。弹完之后觉得心情还不错。」
