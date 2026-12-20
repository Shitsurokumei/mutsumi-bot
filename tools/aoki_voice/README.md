# 青木阳菜 语音模型（GPT-SoVITS v2Pro 说话 + RVC 唱歌）

目标：把仅有的大概 1 小时「歌声素材」扩展成能按日文文本独立发声的 TTS 音色。
方案：**GPT-SoVITS v2Pro 负责日语说话**；原有 RVC 模型 `aoki_hina.pth` 继续负责翻唱唱歌（`tools\rvc_cover\config_aoki.json`）。

## 目录与模型
- 说话模型权重：`tts\GPT_weights_v2Pro\Hina.ckpt`（GPT）+ `tts\SoVITS_weights_v2Pro\Hina.pth`（SoVITS v2Pro），训练实验目录 `tts\logs\Hina\`。
- 训练数据：`tmp\aoki_voice\dataset\`（`wavs\` 32k 单声道 wav + `Hina.list`（GPT-SoVITS 列表 `wav|Hina|ja|text`）+ `manifest.jsonl` + 各来源 report）。
  - 当前数据（v2 扩充后）：**1736 条 / 180.8 分钟（约 3.0 小时）**，来源：ひなりんオンラジオ #16/#17/#18/#19/#20/#21/#22/#23（8 期全篇）+ 3 段单人官方素材。
  - `raw\` 里还剩 2025 春特别篇、万圣节生放送、生日会及若干单人视频（多人/含观众互动，K=2 分人不稳，未用）。
- 原始素材：`tmp\aoki_voice\raw\`（B 站音频 .m4a，`_downloads.json` 有来源记录）。
- 参考音频（推理时用，3~10s）：`dataset\wavs\solo_hello_0002.wav`，文本见 `Hina.list`。

## 素材来源（B 站）
- **双人对谈**（青木阳菜 × 立石凛）：「ひなりんオンラジオ」#16–#23、2025 春特别篇、万圣节生放送、生日会（约 13 小时）。
- **单人**：青木阳菜 B 站官方账号视频（问候/开号）、寒风中采访、Minikyun 介绍、TBS/THE FIRST TAKE 等采访、vlog。
- 获取脚本：`tools\aoki_voice\fetch_bili.js`（支持多 P，保存原始音频流 .m4a）、`dl_speech.js`（批量清单）。

## 数据处理流程（build_dataset.py）
1. `ffmpeg` 解码为 32k 单声道 wav（切片用）与 16k（声纹/ASR）。
2. **说话人分离**：WeSpeaker ResNet34-LM（en + zh 两个 ONNX 集成，`tts\models\spk\`）按 1.5s 窗口（0.5s hop）提取嵌入 → KMeans（双人 k=2 / 多人 k=N）→ 用阳菜参考质心（官方单人视频）选出阳菜簇。
3. **词级说话人切分**：每个词按重叠窗口投票，只保留连续阳菜词段，避免对谈换人混入。
4. **日文 ASR**：faster-whisper `large-v3-turbo`（`tts\models\faster-whisper-large-v3-turbo`，需 ctranslate2 4.5）带词级时间戳、`language=ja`。
5. 按标点/停顿合并为 2.6~10.5s 片段，过滤过短/低置信/非日文，裁首尾静音，输出 32k 16bit 单声道 wav 与 `Hina.list`。
   - 单人素材用 `--mode solo`，双人对谈用 `--mode two --speakers 2`。
   - 批量：`node tools\aoki_voice\run_batch.js <a|b|c|d|e>`（每个 tag 写各自 `dataset_<tag>/`，再用 `merge_datasets.py` 合并进主 `dataset/`）。

## GPT-SoVITS 预处理与训练
- 基座权重（hf-mirror 下载到 `tts\GPT_SoVITS\pretrained_models\`）：`v2Pro\s2Gv2Pro.pth`、`v2Pro\s2Dv2Pro.pth`、`s1v3.ckpt`。
- 环境修复（本机必读）：
  - `tts\runtime` 是嵌入式 Python，忽略 PYTHONPATH；已在 `runtime\Lib\site-packages\gsv_relpath.pth` 加入相对路径（tts 根目录 + GPT_SoVITS）。
  - 原 torch 2.0+cu118 不支持 RTX 5070 Ti（sm_120），已升级为 **torch 2.8.0+cu128 / torchaudio 2.8.0+cu128**；ctranslate2 升级为 4.5.0。
  - torch 2.8 Windows gloo 不可用：已给 `GPT_SoVITS\s2_train.py` 加单卡直跑分支（n_gpus=1 不做 DDP/init_process_group）；`s1_train.py` 单卡时 strategy 用 `"auto"`；`AR\data\bucket_sampler.py` 在未初始化分布式时回退为 world_size=1/rank=0。
- 预处理：`python tools\aoki_voice\prep_gpt.py --exp Hina --cpu --parts 8`（CPU 多分片；**不要用 --half**，旧 torch 半精度/新卡不兼容；输出 `tts\logs\Hina\2~7*` 文件）。
- 训练：`python tools\aoki_voice\train_hina.py --exp Hina --save-name Hina --s2-epochs 10 --s1-epochs 30 --s2-batch 8 --s1-batch 6 --fp16`（v2 参数，1736 条数据；占时约 SoVITS 17min + GPT 16min）
  - v1 参数：`--s2-epochs 12 --s1-epochs 30 --s2-batch 8 --s1-batch 4 --fp16`（1089 条数据）。
  - 最终权重：默认 `Hina.ckpt` = v1（e30），`Hina.pth` = v1（e12_s1644）；v2（1736 条/3.0h，SoVITS 10e + GPT 30e）存为 `Hina_v2.ckpt` / `Hina_v2.pth`，v1 备份 `Hina_v1.ckpt/.pth`。
  - 双 seed 对比评测（8 句测试集，`eval_model.py`）：v1 avg_sim 0.831/0.785，v2 0.788/0.687 → **实测 v1 略优，默认保留 v1**；v2 更稳定的是 #1/#6/#7 等句式，但 #2（ギター）/#4/#8 略差。
  - 注意 s2_train 需要预先创建 `tts\logs\Hina\logs_s2_v2Pro\`（train_hina.py 已自动创建）。
  - 续训/恢复：torch 2.8 需 `TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD=1`（train_hina.py 已设）；s2 会从 `logs\Hina\logs_s2_v2Pro\G_*.pth` 自动续训，重训前必须清空该目录。
  - 配置 JSON/YAML 必须以 ASCII 转义中文路径写（脚本已 `ensure_ascii=True` / `allow_unicode=False`），否则训练脚本用 GBK 读配置会乱码。

## 推理 / 试听
```powershell
M:\睦子米\tts\runtime\python.exe M:\睦子米\tools\aoki_voice\tts_hina.py --text "みんな、こんにちは。青木陽菜だよ。" --out M:\睦子米\tmp\aoki_voice\test_hina.wav
```
默认：CPU、`--lang all_ja`（强制纯日语转音；**不要用 `ja`**，日英混合分段会把部分词读歪）、`--top-k 15 --temp 1.0 --rep 1.35 --split cut2 --interval 0.15 --seed 42`；可加 `--device cuda --half` 用 GPU（更快）。参考音频默认 `solo_hello_0002.wav`（7.24s）。
- 长文推荐（当前最佳）：**链式参考 `--chain`**（按句切分，每句用前几句的合成音频+文本做参考音频，语调自然连续；句首尾只留 10ms、句间 20ms，不裁剪语内容、不重叠）。实测 449 字 `--chain --temp 0.8 --seed 7`：时长 67.8s、静音 0.49s、无句间停顿、无吞字；代价是极个别词会被上句语调带偏（回读 0.874）。
- 其他方案：`cut2` 自然拼接（回读 0.919，但 5 个句号边界有 0.15~0.2s 停顿）；`--squeeze` 压缩/交叉淡化会吞字（默认已关闭）；`cut0` 整段一次生成不稳定会吐乱码。

## 当前效果（1089 条 / 1.9h 训练后实测，ASR 回读）
- ✅ 「今日もいい天気だね。ギターを弾きたくなっちゃうな。」→ 逐字正确
- ✅ 「猫はかわいいよね。うちの猫ちゃんも元気にしてるかな。」→ 逐字正确
- ✅ 「私は青木陽菜です。声優として、アーティストとして、これからも頑張っていきます。」→ 逐字正确（青木ひな）
- ✅ 长句「皆さん、こんにちは。青木陽菜です。今日は、私の新しい曲についてお話ししたいと思います。ぜひ最後まで聴いてくださいね。」→ 逐字正确
- ⚠️ 仍会偶尔不稳定：极短句、训练里没出现过的生僻词/外来语（如「抹茶ババロア」「楽奈」可能读偏）。生僻专有名词建议先用假名写（如 らな / まっちゃばばろあ）；若需要更稳可继续扩数据重训。
- 声纹对比：合成音与阳菜参考质心余弦 0.35~0.53（跨通道），明显高于与立石凛参考的 0.08~0.26。

## 已知局限 / 后续可做
- 目前数据已覆盖 8 期双人广播（3.0h / 1736 条）；继续扩的空间：未用的特别篇/生日会（多人对话需 K>2 或更细分人）与单人含 BGM 视频。
- v2 数据更多但评测略低于 v1，若想继续调优可试：多 seed 评测选定后、调 s2/gpt epochs、清洗新增批次中的低置信片段。
- 训练文本来自 ASR（large-v3-turbo），同音字/专有名词偶有错误（多数不影响读音）；片段边界偶尔从句中开始。
- 推理时极短句/生僻词偶发不稳；不建议用 `top_k=5`（实测更差），保持默认 `top_k=15`。
- 与 `tts` 现有的睦（Mutsumi/Mortis）模型互不影响，`configs\tts_infer.yaml` 仍指向睦（已实测升级后睦 TTS 正常）。
