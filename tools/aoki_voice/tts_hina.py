# -*- coding: utf-8 -*-
"""青木阳菜 GPT-SoVITS v2Pro 日语推理（命令行试听）
用法：
  python tts_hina.py --text "みんな、こんにちは。青木陽菜だよ。" --out out.wav
可选：--device cuda|cpu(默认cpu) --ref-wav 参考音频 --ref-text 参考文本 --speed 1.0 --seed 42
"""
import os, sys, argparse, time, json
ROOT = r"M:\睦子米"
TTS = os.path.join(ROOT, "tts")
os.chdir(TTS)
sys.path.insert(0, TTS)
sys.path.insert(0, os.path.join(TTS, "GPT_SoVITS"))
import numpy as np
import soundfile as sf

DEFAULT_REF = os.path.join(ROOT, "tmp", "aoki_voice", "dataset", "wavs", "solo_hello_0002.wav")
DEFAULT_REF_TEXT = "前から皆さんにビリビリのアカウントを作ってくださいって言われていたので、今回やっと作ることができて嬉しいです"


def find_ref_text(wav_path):
    base = os.path.basename(wav_path)
    lst = os.path.join(ROOT, "tmp", "aoki_voice", "dataset", "Hina.list")
    try:
        for line in open(lst, "r", encoding="utf-8"):
            p = line.strip().split("|")
            if len(p) >= 4 and p[0] == base:
                return p[3]
    except Exception:
        pass
    return None


def squeeze_and_join(chunks, sr, max_pause=0.12, sentence_gap=0.22, thr_db=-45.0, crossfade=0.0):
    """裁掉每个片段首尾静音；把片段内低于 -45dB 的停顿压缩到 max_pause 以内；片段间加 sentence_gap 静音。"""
    blk = int(0.01 * sr)

    def process(c):
        nb = len(c) // blk
        if nb < 3:
            return c
        cf = c.astype(np.float32) / 32768.0
        rms = np.sqrt(np.mean(cf[:nb * blk].reshape(nb, blk) ** 2, axis=1))
        db = 20 * np.log10(np.maximum(rms, 1e-6))
        sil = db < thr_db
        # 找静音 run
        runs = []
        st = None
        for i, v in enumerate(sil):
            if v and st is None:
                st = i
            elif (not v) and st is not None:
                runs.append((st, i)); st = None
        if st is not None:
            runs.append((st, nb))
        if not runs:
            return c
        # 首尾：保留 10ms（1 块）
        head_trim = 0
        if runs[0][0] == 0:
            head_trim = max(0, runs[0][1] - 1)
        tail_trim = nb
        if runs[-1][1] == nb:
            tail_trim = min(nb, runs[-1][0] + 1)
        max_b = max(1, int(round(max_pause * 100)))
        keep = np.ones(nb, dtype=bool)
        if head_trim > 0:
            keep[:head_trim] = False
        if tail_trim < nb:
            keep[tail_trim:] = False
        for a, b in runs:
            if a == 0 or b == nb:
                continue
            if (b - a) > max_b:
                # 保留前半 max_b 块（自然衰减），删掉后面的停顿
                keep[a + max_b:b] = False
        parts = [c[i * blk:(i + 1) * blk] for i in range(nb) if keep[i]]
        if len(c) > nb * blk:
            parts.append(c[nb * blk:])
        if not parts:
            return c
        return np.concatenate(parts)

    gap_len = int(round(sentence_gap * sr))
    cf_len = int(round(crossfade * sr)) if crossfade and crossfade > 0 else 0
    outs = []
    for i, c in enumerate(chunks):
        c2 = process(c.astype(np.int16))
        if len(c2) < int(0.05 * sr):
            continue
        if outs:
            if cf_len > 0:
                prev = outs[-1]
                L = min(cf_len, len(prev) // 4, len(c2) // 4)
                if L > 10:
                    # 等功率交叉淡化：prev 尾部淡出 + c2 头部淡入 重叠 L 采样
                    t = np.linspace(0.0, np.pi / 2, L, dtype=np.float32)
                    fo = np.cos(t); fi = np.sin(t)
                    a = prev[-L:].astype(np.float32) / 32768.0 * fo
                    b = c2[:L].astype(np.float32) / 32768.0 * fi
                    mix = ((a + b) * 32768.0).astype(np.int16)
                    outs[-1] = np.concatenate([prev[:-L], mix])
                    c2 = c2[L:]
                elif gap_len > 0:
                    outs.append(np.zeros(gap_len, dtype=np.int16))
            elif gap_len > 0:
                outs.append(np.zeros(gap_len, dtype=np.int16))
        outs.append(c2)
    if not outs:
        return np.concatenate(chunks)
    return np.concatenate(outs)


def run_chain(tts, sr_out, arg, initial_ref_text):
    """链式参考：按句切分，每句用“前几句（3~9s）的合成音频+对应文本”作为参考音频与 prompt_text。"""
    import re, tempfile
    parts = [s.strip() for s in re.split(r"(?<=[。！？!?])", arg.text) if s.strip()]
    if not parts:
        parts = [arg.text]
    tmpdir = os.path.join(os.path.dirname(os.path.abspath(arg.out)), "_chain_tmp")
    os.makedirs(tmpdir, exist_ok=True)
    hist = []  # [(text, int16 audio)]
    prompt_wav = arg.ref_wav
    prompt_text = initial_ref_text
    outs = []
    gap = np.zeros(int(round(arg.chain_gap * sr_out)), dtype=np.int16)
    for i, sent in enumerate(parts):
        if sent[-1] not in "。！？!?…":
            sent = sent + "。"
        req = {
            "text": sent, "text_lang": arg.lang,
            "ref_audio_path": prompt_wav, "prompt_text": prompt_text, "prompt_lang": arg.lang,
            "text_split_method": "cut0", "batch_size": 1, "batch_threshold": 1.0,
            "split_bucket": False, "speed_factor": arg.speed, "fragment_interval": 0.01,
            "seed": arg.seed + i * 17, "media_type": "wav", "streaming_mode": False, "return_fragment": False,
            "parallel_infer": (not arg.no_parallel), "repetition_penalty": arg.rep,
            "top_k": arg.top_k, "top_p": arg.top_p, "temperature": arg.temp,
        }
        a = None
        for _sr, data in tts.run(req):
            if isinstance(data, np.ndarray) and data.size:
                a = data.astype(np.int16)
        if a is None or a.size < int(0.05 * sr_out):
            print("[tts][chain] 第 %d 句生成失败，跳过: %s" % (i + 1, sent[:20]), flush=True)
            continue
        # 轻度裁首尾静音（保留 50ms），仅为了下一句做参考时更干净；不改语内容
        f = a.astype(np.float32) / 32768.0
        blk = int(0.01 * sr_out); nb = len(f) // blk
        if nb > 3:
            rms = np.sqrt(np.mean(f[:nb * blk].reshape(nb, blk) ** 2, axis=1))
            db = 20 * np.log10(np.maximum(rms, 1e-6))
            idx = np.flatnonzero(db > -45.0)
            if idx.size:
                p0 = max(0, int(idx[0]) - 5); p1 = min(nb, int(idx[-1]) + 6)
                a = a[p0 * blk:p1 * blk]
        # 5ms 边缘淡化
        k = int(0.005 * sr_out)
        if len(a) > 2 * k:
            a = a.copy(); a[:k] = (a[:k] * np.linspace(0, 1, k)).astype(np.int16); a[-k:] = (a[-k:] * np.linspace(1, 0, k)).astype(np.int16)
        print("[tts][chain] 第 %d/%d 句 %.2fs: %s" % (i + 1, len(parts), len(a) / sr_out, sent[:18]), flush=True)
        hist.append((sent, a))
        if outs:
            outs.append(gap)
        # 输出用：句首尾只留 10ms 静音，消除句间停顿
        a_out = a
        ff = a.astype(np.float32) / 32768.0
        nb2 = len(ff) // blk
        if nb2 > 2:
            r2 = np.sqrt(np.mean(ff[:nb2 * blk].reshape(nb2, blk) ** 2, axis=1))
            d2 = 20 * np.log10(np.maximum(r2, 1e-6))
            ix = np.flatnonzero(d2 > -45.0)
            if ix.size:
                q0 = max(0, int(ix[0]) - 1); q1 = min(nb2, int(ix[-1]) + 2)
                a_out = a[q0 * blk:q1 * blk]
        outs.append(a_out)
        # 为下一句构造 3~9s 的参考音频（末尾若干句拼接）
        sel = []; total = 0.0
        for (t, aud) in reversed(hist):
            d = len(aud) / sr_out
            if total + d > 9.0 and sel:
                break
            sel.insert(0, (t, aud)); total += d
            if total >= 3.5:
                break
        if total >= 3.0:
            aw = np.concatenate([x[1] for x in sel])
            pw = os.path.join(tmpdir, "prompt_%02d.wav" % i)
            sf.write(pw, aw, sr_out, subtype="PCM_16")
            prompt_wav = pw; prompt_text = "".join(x[0] for x in sel)
        else:
            prompt_wav = arg.ref_wav; prompt_text = initial_ref_text
    if not outs:
        raise SystemExit("链式生成失败")
    return np.concatenate(outs)


def trim_silence_edges(a, sr, thr_db=-45.0, keep_ms=30, fade_ms=5):
    """只裁首尾静音（保留 keep_ms），不改语音内容；边缘 5ms 淡化。"""
    f = a.astype(np.float32) / 32768.0
    blk = int(0.01 * sr); nb = len(f) // blk
    if nb <= 2:
        return a
    rms = np.sqrt(np.mean(f[:nb * blk].reshape(nb, blk) ** 2, axis=1))
    db = 20 * np.log10(np.maximum(rms, 1e-6))
    idx = np.flatnonzero(db > thr_db)
    if idx.size == 0:
        return a
    keep = max(1, int(round(keep_ms / 10)))
    p0 = max(0, int(idx[0]) - keep); p1 = min(nb, int(idx[-1]) + 1 + keep)
    out = a[p0 * blk:p1 * blk].copy()
    k = int(fade_ms / 1000.0 * sr)
    if len(out) > 2 * k:
        out[:k] = (out[:k].astype(np.float32) * np.linspace(0, 1, k)).astype(np.int16)
        out[-k:] = (out[-k:].astype(np.float32) * np.linspace(1, 0, k)).astype(np.int16)
    return out


def split_sentences(text, min_chars=18, max_chars=60):
    """按句号拆句，再把过短的句子向后合并（合并后至少 min_chars 字，不超过 max_chars 字）；过长的句子在逗号处再拆。"""
    import re
    parts = [s.strip() for s in re.split(r"(?<=[。！？!?])", text) if s.strip()]
    units = []
    for s in parts:
        if len(s) <= max_chars:
            units.append(s)
        else:
            buf = ""
            for seg in re.split(r"(?<=[、，,])", s):
                if len(buf) + len(seg) > 45 and buf:
                    units.append(buf); buf = seg
                else:
                    buf += seg
            if buf:
                units.append(buf)
    out = []; cur = ""
    for u in units:
        if not cur:
            cur = u
        elif len(cur) < min_chars and len(cur) + len(u) <= max_chars:
            cur += u
        else:
            out.append(cur); cur = u
    if cur:
        out.append(cur)
    # 最后一句过短时并到前一句（不超 max_chars）
    if len(out) >= 2 and len(out[-1]) < 10 and len(out[-2]) + len(out[-1]) <= max_chars:
        out[-2] += out[-1]; out.pop()
    return out


def run_sentences(tts, sr_out, arg, initial_ref_text):
    """逐句模式：每句单独合成、单独保存 wav（无拼接、无抖动）；可选额外写 manifest.txt。"""
    parts = split_sentences(arg.text)
    outdir = os.path.abspath(arg.sentence_dir)
    os.makedirs(outdir, exist_ok=True)
    lines = []
    for i, sent in enumerate(parts):
        if sent[-1] not in "。！？!?…":
            sent = sent + "。"
        req = {
            "text": sent, "text_lang": arg.lang,
            "ref_audio_path": arg.ref_wav, "prompt_text": initial_ref_text, "prompt_lang": arg.lang,
            "text_split_method": "cut0", "batch_size": 1, "batch_threshold": 1.0,
            "split_bucket": False, "speed_factor": arg.speed, "fragment_interval": 0.01,
            "seed": arg.seed + i * 17, "media_type": "wav", "streaming_mode": False, "return_fragment": False,
            "parallel_infer": (not arg.no_parallel), "repetition_penalty": arg.rep,
            "top_k": arg.top_k, "top_p": arg.top_p, "temperature": arg.temp,
        }
        a = None
        for _sr, data in tts.run(req):
            if isinstance(data, np.ndarray) and data.size:
                a = data.astype(np.int16)
        if a is None or a.size < int(0.05 * sr_out):
            print("[tts][sent] 第 %d 句失败跳过: %s" % (i + 1, sent[:20]), flush=True)
            continue
        a = trim_silence_edges(a, sr_out)
        fn = "%02d.wav" % (i + 1)
        sf.write(os.path.join(outdir, fn), a, sr_out, subtype="PCM_16")
        dur = len(a) / sr_out
        lines.append("%s\t%.2f\t%s" % (fn, dur, sent))
        print("[tts][sent] %d/%d %s %.2fs: %s" % (i + 1, len(parts), fn, dur, sent[:24]), flush=True)
    with open(os.path.join(outdir, "manifest.txt"), "w", encoding="utf-8") as f:
        f.write("\n".join(lines) + "\n")
    print("[tts][sent] 完成：%d 句 -> %s" % (len(lines), outdir), flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--text", required=True)
    ap.add_argument("--out", default="", help="输出 wav 路径；使用 --sentence-dir 时可留空")
    ap.add_argument("--sentence-dir", default="", help="逐句模式：按句号切分，每句单独合成并保存到该目录（01.wav, 02.wav... + manifest.txt）")
    ap.add_argument("--ref-wav", default=DEFAULT_REF)
    ap.add_argument("--ref-text", default="")
    ap.add_argument("--gpt", default=os.path.join(TTS, "GPT_weights_v2Pro", "Hina.ckpt"))
    ap.add_argument("--sovits", default=os.path.join(TTS, "SoVITS_weights_v2Pro", "Hina.pth"))
    ap.add_argument("--device", default="cpu")
    ap.add_argument("--half", action="store_true")
    ap.add_argument("--speed", type=float, default=1.0)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--top-k", type=int, default=15)
    ap.add_argument("--top-p", type=float, default=1.0)
    ap.add_argument("--temp", type=float, default=1.0)
    ap.add_argument("--rep", type=float, default=1.35)
    ap.add_argument("--split", default="cut2", help="长文切分：cut2=约50字/段（默认，拼接点少且连贯）；cut3=每句一段（拼接点多，听感断续）；cut5=每个标点都切（勿用）")
    ap.add_argument("--interval", type=float, default=0.15, help="TTS 片段间静音秒数（默认 0.15，自然句间停顿）")
    ap.add_argument("--max-sec", type=float, default=0, help=">0 时覆盖模型 max_sec（单次生成上限），用于 cut0 整段长文")
    ap.add_argument("--max-pause", type=float, default=0.05, help="句内静音停顿上限（秒），默认 0.05；超出的压缩掉，减少卡顿/断点")
    ap.add_argument("--sentence-gap", type=float, default=0.03, help="句（片段）间停顿秒数，默认 0.03（连续播报）；想要自然句间停顿可用 0.2")
    ap.add_argument("--squeeze", action="store_true", help="开启停顿压缩/交叉淡化后处理（默认关：不裁剪、不重叠，避免吞字）")
    ap.add_argument("--no-squeeze", action="store_true", help="（兼容旧参数）关闭停顿压缩处理")
    ap.add_argument("--crossfade", type=float, default=0.0, help="仅在 --squeeze 时生效：片段间交叉淡化重叠秒数")
    ap.add_argument("--no-parallel", action="store_true", help="关闭并行推理（parallel_infer=False），长文单次生成时可试")
    ap.add_argument("--chain", action="store_true", help="链式参考模式：每句用上一句合成音频做参考音频，实现跨句语调连续（长文推荐）")
    ap.add_argument("--chain-gap", type=float, default=0.02, help="链式模式下句间静音秒数（默认 0.02）")
    ap.add_argument("--lang", default="all_ja", help="all_ja=强制纯日语（默认）；ja=日英混合自动分段")
    arg = ap.parse_args()

    from GPT_SoVITS.TTS_infer_pack.TTS import TTS as TTS_Pipeline
    gpt = os.path.abspath(arg.gpt)
    sov = os.path.abspath(arg.sovits)
    if not os.path.isfile(gpt):
        raise SystemExit("GPT 权重不存在: " + gpt)
    if not os.path.isfile(sov):
        raise SystemExit("SoVITS 权重不存在: " + sov)
    ref_text = arg.ref_text or find_ref_text(arg.ref_wav) or DEFAULT_REF_TEXT
    cfg = {"custom": {
        "device": arg.device,
        "is_half": bool(arg.half and arg.device.startswith("cuda")),
        "version": "v2Pro",
        "t2s_weights_path": gpt,
        "vits_weights_path": sov,
        "bert_base_path": "GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large",
        "cnhuhbert_base_path": "GPT_SoVITS/pretrained_models/chinese-hubert-base",
    }}
    t0 = time.time()
    tts = TTS_Pipeline(cfg)
    if arg.max_sec and arg.max_sec > 0:
        tts.configs.max_sec = float(arg.max_sec)
        print("[tts] max_sec override -> %.0fs" % arg.max_sec, flush=True)
    print("[tts] model loaded %.1fs" % (time.time() - t0), flush=True)
    t0 = time.time()
    sr_out = 32000
    if arg.sentence_dir:
        run_sentences(tts, sr_out, arg, ref_text)
        return
    if not arg.out:
        raise SystemExit("请提供 --out 或 --sentence-dir")
    if arg.chain:
        audio = run_chain(tts, sr_out, arg, ref_text)
        os.makedirs(os.path.dirname(os.path.abspath(arg.out)), exist_ok=True)
        sf.write(arg.out, audio, sr_out, subtype="PCM_16")
        dur = len(audio) / sr_out
        print("[tts] 生成 %.2fs (采样率 %d, 链式) 耗时 %.1fs -> %s" % (dur, sr_out, time.time() - t0, arg.out), flush=True)
        return
    req = {
        "text": arg.text, "text_lang": arg.lang,
        "ref_audio_path": arg.ref_wav, "prompt_text": ref_text, "prompt_lang": arg.lang,
        "text_split_method": arg.split, "batch_size": 1, "batch_threshold": 1.0,
        "split_bucket": False, "speed_factor": arg.speed, "fragment_interval": arg.interval,
        "seed": arg.seed, "media_type": "wav", "streaming_mode": False, "return_fragment": True,
        "parallel_infer": (not arg.no_parallel), "repetition_penalty": arg.rep, "top_k": arg.top_k, "top_p": arg.top_p, "temperature": arg.temp,
    }
    t0 = time.time()
    chunks = []
    sr_out = 32000
    for sr, data in tts.run(req):
        sr_out = sr
        if isinstance(data, np.ndarray) and data.size:
            chunks.append(data.astype(np.int16))
    if not chunks:
        raise SystemExit("没有生成音频")
    if (not arg.squeeze) or arg.no_squeeze:
        audio = np.concatenate(chunks)
    else:
        audio = squeeze_and_join(chunks, sr_out, arg.max_pause, arg.sentence_gap, crossfade=arg.crossfade)
    os.makedirs(os.path.dirname(os.path.abspath(arg.out)), exist_ok=True)
    sf.write(arg.out, audio, sr_out, subtype="PCM_16")
    dur = len(audio) / sr_out
    print("[tts] 生成 %.2fs (采样率 %d), 耗时 %.1fs -> %s" % (dur, sr_out, time.time() - t0, arg.out), flush=True)


if __name__ == "__main__":
    main()
