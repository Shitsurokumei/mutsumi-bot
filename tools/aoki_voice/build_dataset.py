# -*- coding: utf-8 -*-
"""
青木阳菜 语音数据集构建（GPT-SoVITS 用）
流程：B站音频(m4a) → 声纹聚类分离说话人(只保留阳菜) → large-v3-turbo 日文转写(词级时间戳)
      → 按标点/停顿切 3~10s 句子 → 过滤低置信/混合说话人 → 输出 32k 单声道 wav + Hina.list
用法:
  python build_dataset.py --audio <m4a> --name <id> --mode solo|two|multi [--speakers 2]
       [--limit-sec N] [--reset] [--dataset-dir ...] [--work-dir ...] [--keep-temp]
环境变量/常量见文件顶部。
"""
import os, sys, json, re, time, argparse, subprocess, shutil, math
import numpy as np

ROOT = r"M:\睦子米"
TTS = os.path.join(ROOT, "tts")
FFMPEG = os.path.join(ROOT, "tools", "ffmpeg", "ffmpeg.exe")
RAW_DIR = os.path.join(ROOT, "tmp", "aoki_voice", "raw")
DATASET_DIR = os.path.join(ROOT, "tmp", "aoki_voice", "dataset")
WAV_DIR = os.path.join(DATASET_DIR, "wavs")
LIST_PATH = os.path.join(DATASET_DIR, "Hina.list")
MANIFEST_PATH = os.path.join(DATASET_DIR, "manifest.jsonl")
WORK_DIR = os.path.join(ROOT, "tmp", "aoki_voice", "work")
ASR_MODEL = os.path.join(TTS, "models", "faster-whisper-large-v3-turbo")
SPK_DIR = os.path.join(TTS, "models", "spk")
MODEL_EN = os.path.join(SPK_DIR, "wespeaker_en_voxceleb_resnet34_LM.onnx")
MODEL_ZH = os.path.join(SPK_DIR, "wespeaker_zh_cnceleb_resnet34_LM.onnx")
HINA_REFS = [
    ("ref_hina_bili_hello.m4a", 0, 45),
    ("ref_hina_cold_day.m4a", 0, 60),
    ("ref_hina_greeting.m4a", 0, 27),
    ("solo_minikyun_intro.m4a", 0, 60),
]
RIN_REFS = [("ref_rin_intro.m4a", 15, 45)]

SPK_WIN = 1.5
SPK_HOP = 0.5
SPK_MIN_RMS = 0.006
MIN_SEC = 2.6
MAX_SEC = 10.5
TARGET_SEC = 8.5
MIN_TEXT_CHARS = 5
MIN_AVG_LOGPROB = -1.0
MIN_SPK_FRAC = 0.90
SAMPLE_RATE_OUT = 32000


def log(msg):
    print("[ds %s] %s" % (time.strftime("%H:%M:%S"), msg), flush=True)


# ---------------- 频谱特征 / 声纹 ----------------
def fbank_cmvn(segs):
    import torch
    import torchaudio.compliance.kaldi as kaldi
    feats = []
    for s in segs:
        fb = kaldi.fbank(torch.from_numpy(np.asarray(s, dtype=np.float32)).unsqueeze(0),
                         num_mel_bins=80, sample_frequency=16000, dither=0.0)
        feats.append(fb)
    if not feats:
        return np.zeros((0, 0, 80), dtype=np.float32)
    F = torch.stack(feats)
    F = F - F.mean(1, keepdim=True)
    return F.numpy().astype(np.float32)


class SpeakerEncoder:
    def __init__(self):
        import onnxruntime as ort
        so = ort.SessionOptions()
        so.intra_op_num_threads = 8
        so.inter_op_num_threads = 1
        self.sess = []
        for p in (MODEL_EN, MODEL_ZH):
            s = ort.InferenceSession(p, sess_options=so, providers=["CPUExecutionProvider"])
            self.sess.append((s, s.get_inputs()[0].name))

    def embed(self, segs, bs=16):
        if not segs:
            return np.zeros((0, 512), dtype=np.float32)
        F = fbank_cmvn(segs)
        outs = []
        for s, inp in self.sess:
            parts = []
            for k in range(0, len(F), bs):
                parts.append(s.run(None, {inp: F[k:k + bs]})[0])
            e = np.concatenate(parts, 0).astype(np.float32)
            e = e / (np.linalg.norm(e, axis=1, keepdims=True) + 1e-9)
            outs.append(e)
        return np.concatenate(outs, 1)


def windows_of(y, win=SPK_WIN, hop=SPK_HOP, min_rms=SPK_MIN_RMS):
    n = int(16000 * win); h = int(16000 * hop)
    segs, starts = [], []
    for i in range(0, max(0, len(y) - n + 1), h):
        s = y[i:i + n]
        if float(np.sqrt(np.mean(s ** 2))) < min_rms:
            continue
        segs.append(s); starts.append(i / 16000.0)
    return segs, np.array(starts, dtype=np.float32)


def ref_centroid(enc, refs):
    import librosa
    allE = []
    for f, a, b in refs:
        p = os.path.join(RAW_DIR, f)
        if not os.path.isfile(p):
            log("参考音频缺失，跳过: " + p)
            continue
        y = librosa.load(p, sr=16000, mono=True, offset=a, duration=b - a)[0]
        segs, _ = windows_of(y, min_rms=0.004)
        if segs:
            allE.append(enc.embed(segs))
    if not allE:
        return None
    E = np.concatenate(allE, 0)
    E = E / (np.linalg.norm(E, axis=1, keepdims=True) + 1e-9)
    return E.mean(0)


def diarize(y, enc, speakers, hc, rc):
    """返回 (starts, labels, margins, centroids) labels: 1=Hina 0=other"""
    from sklearn.cluster import KMeans
    import librosa
    # 先降采样到 16k（y 已经是 16k）
    segs, starts = windows_of(y)
    if len(segs) < 8:
        return starts, np.ones(len(segs), dtype=np.int8), np.zeros(len(segs)), None
    embs = enc.embed(segs)
    if speakers <= 1:
        m = embs @ hc
        return starts, np.ones(len(segs), dtype=np.int8), m.astype(np.float32), None
    k = min(speakers, max(2, len(segs) // 10))
    km = KMeans(n_clusters=k, n_init=10, random_state=0).fit(embs)
    labels0 = km.labels_
    cents = []
    for c in range(k):
        m = labels0 == c
        cent = embs[m].mean(0) if m.any() else np.zeros(embs.shape[1], dtype=np.float32)
        cent = cent / (np.linalg.norm(cent) + 1e-9)
        cents.append(cent)
    cents = np.stack(cents)
    sh = cents @ hc
    sr = cents @ rc if rc is not None else np.zeros(k)
    # 选阳菜簇：与阳菜质心最相似；若差值很小用 (hina - rin) 差值
    score = sh - (0.5 * sr if rc is not None else 0)
    hina_cluster = int(np.argmax(score))
    log("  聚类 k=%d 各簇大小=%s cos_hina=%s cos_rin=%s → 阳菜簇=%d" % (
        k, [int((labels0 == c).sum()) for c in range(k)],
        ["%.3f" % v for v in sh], ["%.3f" % v for v in sr], hina_cluster))
    labels = (labels0 == hina_cluster).astype(np.int8)
    # margin：到阳菜簇质心 vs 最近的其他簇
    sims = embs @ cents.T
    other = np.max(np.delete(sims, hina_cluster, axis=1), axis=1) if k > 1 else np.zeros(len(embs))
    margins = sims[:, hina_cluster] - other
    return starts, labels, margins.astype(np.float32), cents


def word_spk_label(ws, we, starts, labels, margins, win=SPK_WIN):
    """按与词区间重叠的窗口投票，返回 (阳菜比例, 平均 margin, 窗口数)"""
    if len(starts) == 0:
        return 1.0, 0.0, 0
    ends = starts + win
    # 窗口与词区间有重叠（交集 >= 0.25s 或中心在词内）
    center = starts + win / 2
    ov = np.minimum(ends, we) - np.maximum(starts, ws)
    mask = (ov >= 0.25) | ((center >= ws) & (center <= we))
    n = int(mask.sum())
    if n == 0:
        i = int(np.argmin(np.abs(center - (ws + we) / 2)))
        return float(labels[i] == 1), float(margins[i]), 1
    return float((labels[mask] == 1).mean()), float(margins[mask].mean()), n


def group_words_by_speaker(words, starts, labels, margins, min_margin=-0.02):
    """把词分成连续同说话人段（Hina=True）"""
    runs = []
    cur = []; cur_lab = None
    for w in words:
        frac, mg, nw = word_spk_label(w["start"], w["end"], starts, labels, margins)
        w = dict(w); w["spk_frac"] = frac; w["spk_margin"] = mg
        lab = (frac >= 0.5) and (mg > min_margin)
        if cur and (lab != cur_lab or w["start"] - cur[-1]["end"] > 1.5):
            runs.append((cur_lab, cur)); cur = []
        cur.append(w); cur_lab = lab
    if cur:
        runs.append((cur_lab, cur))
    return runs


def spk_check(s, e, starts, labels, margins, win=SPK_WIN):
    """统计 [s,e] 内窗口的阳菜比例与平均 margin"""
    if len(starts) == 0:
        return 0.0, 0.0, 0
    i0 = s + 0.15; i1 = e - 0.15
    if i1 <= i0:
        i0, i1 = s, e
    ends = starts + win
    # 窗口与内区间重叠 >= 50% 窗口长度才计入
    ov = np.minimum(ends, i1) - np.maximum(starts, i0)
    mask = ov >= 0.5 * win
    n = int(mask.sum())
    if n == 0:
        # 退化为中心点落入
        c = (starts + win / 2)
        mask = (c >= s) & (c <= e)
        n = int(mask.sum())
    if n == 0:
        return 0.0, 0.0, 0
    return float((labels[mask] == 1).mean()), float(margins[mask].mean()), n


# ---------------- 文本与切句 ----------------
SENT_END = re.compile(r"[。！？!?…]+$")
TRIM_CHARS = " \t\r\n\u3000"
BAD_TEXT_RE = re.compile(r"[♪♫←→■□◆◇※]|（.*?音楽.*?）|\[.*?\]|\(.*?音楽.*?\)")


def clean_text(t):
    t = BAD_TEXT_RE.sub("", t)
    t = re.sub(r"\s+", "", t)
    t = t.strip(TRIM_CHARS + "、,，。.")
    return t


def jp_ratio(t):
    if not t:
        return 0.0
    good = 0; tot = 0
    for ch in t:
        if ch in "、。！？!?…「」『』（）()～〜・ー 　":
            continue
        tot += 1
        if "\u3040" <= ch <= "\u30ff" or "\u4e00" <= ch <= "\u9fff" or ch in "々〆ヶ":
            good += 1
    return good / max(1, tot)


def split_into_clauses(words):
    """按标点与 >=0.8s 停顿切分小句"""
    clauses = []
    cur = []
    for w in words:
        if cur and (w["start"] - cur[-1]["end"] > 0.8):
            clauses.append(cur); cur = []
        cur.append(w)
        if SENT_END.search(w["text"]):
            clauses.append(cur); cur = []
    if cur:
        clauses.append(cur)
    return clauses


def merge_clauses(clauses):
    """把小句拼成 2.6~10.5s 的片段"""
    chunks = []
    cur = []
    for cl in clauses:
        if not cur:
            cur = list(cl); continue
        dur = cl[-1]["end"] - cur[0]["start"]
        gap = cl[0]["start"] - cur[-1]["end"]
        cur_dur = cur[-1]["end"] - cur[0]["start"]
        if dur <= MAX_SEC and gap < 1.2 and (cur_dur < MIN_SEC or dur <= TARGET_SEC):
            cur.extend(cl)
        else:
            chunks.append(cur); cur = list(cl)
    if cur:
        chunks.append(cur)
    # 对过长的片段按词再切
    out = []
    for ch in chunks:
        dur = ch[-1]["end"] - ch[0]["start"]
        if dur <= MAX_SEC:
            out.append(ch); continue
        buf = []
        for w in ch:
            if buf and (w["end"] - buf[0]["start"] > TARGET_SEC):
                out.append(buf); buf = []
            buf.append(w)
        if buf:
            out.append(buf)
    return out


# ---------------- 主流程 ----------------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--audio", required=True)
    ap.add_argument("--name", required=True, help="输出文件名前缀/来源标识")
    ap.add_argument("--mode", default="two", choices=["solo", "two", "multi"])
    ap.add_argument("--speakers", type=int, default=0, help="0=按 mode 自动(2/5)")
    ap.add_argument("--limit-sec", type=float, default=0.0)
    ap.add_argument("--dataset-dir", default=DATASET_DIR)
    ap.add_argument("--work-dir", default=WORK_DIR)
    ap.add_argument("--reset", action="store_true")
    ap.add_argument("--keep-temp", action="store_true")
    ap.add_argument("--beam", type=int, default=1)
    ap.add_argument("--threads", type=int, default=16)
    ap.add_argument("--min-frac", type=float, default=MIN_SPK_FRAC)
    args = ap.parse_args()

    import librosa, soundfile as sf
    t_all = time.time()
    audio = os.path.abspath(args.audio)
    name = args.name
    out_wav_dir = os.path.join(args.dataset_dir, "wavs")
    os.makedirs(out_wav_dir, exist_ok=True)
    os.makedirs(args.work_dir, exist_ok=True)
    list_path = os.path.join(args.dataset_dir, "Hina.list")
    manifest_path = os.path.join(args.dataset_dir, "manifest.jsonl")
    if args.reset:
        for p in (list_path, manifest_path):
            if os.path.exists(p):
                os.remove(p)

    # 1) 解码 32k wav 供切片；16k 供声纹
    tmp32 = os.path.join(args.work_dir, name + "_32k.wav")
    cmd = [FFMPEG, "-y", "-v", "error", "-i", audio, "-vn", "-ac", "1", "-ar", "32000", "-c:a", "pcm_s16le", tmp32]
    subprocess.run(cmd, check=True)
    dur_total = len(sf.SoundFile(tmp32)) / 32000.0
    dur = min(dur_total, args.limit_sec) if args.limit_sec > 0 else dur_total
    log("音频 %s 时长 %.1fs（处理 %.1fs）" % (os.path.basename(audio), dur_total, dur))

    # 2) 声纹分离
    enc = SpeakerEncoder()
    starts = np.array([], dtype=np.float32); labels = np.zeros(0, dtype=np.int8); margins = np.zeros(0, dtype=np.float32)
    if args.mode != "solo":
        speakers = args.speakers or (2 if args.mode == "two" else 5)
        y16 = librosa.load(audio, sr=16000, mono=True, duration=(dur if args.limit_sec > 0 else None))[0]
        t0 = time.time()
        hc = ref_centroid(enc, HINA_REFS)
        rc = ref_centroid(enc, RIN_REFS)
        if hc is None:
            raise SystemExit("无法构建阳菜参考质心")
        hc = hc / (np.linalg.norm(hc) + 1e-9)
        rc = rc / (np.linalg.norm(rc) + 1e-9)
        starts, labels, margins, _ = diarize(y16, enc, speakers, hc, rc)
        log("声纹聚类完成: 窗口 %d (阳菜 %d)，耗时 %.1fs" % (len(starts), int((labels == 1).sum()), time.time() - t0))
        del y16

    # 3) ASR
    from faster_whisper import WhisperModel
    t0 = time.time()
    asr = WhisperModel(ASR_MODEL, device="cpu", compute_type="int8", cpu_threads=args.threads)
    log("ASR 模型加载 %.1fs" % (time.time() - t0))
    prompt = "青木陽菜と立石凛の「ひなりんオンラジオ」。青木陽菜、立石凛、MyGO!!!!!、バンドル、バンドリ。"
    t0 = time.time()
    seg_iter, info = asr.transcribe(audio, language="ja", vad_filter=True, beam_size=args.beam,
                                   condition_on_previous_text=False, word_timestamps=True,
                                   initial_prompt=prompt)
    words_all = []
    nseg = 0
    for seg in seg_iter:
        if dur_total and seg.start > dur:
            break
        nseg += 1
        wlist = seg.words or []
        if not wlist:
            continue
        for w in wlist:
            txt = (w.word or "").strip()
            if not txt:
                continue
            if w.end > dur + 0.5:
                continue
            words_all.append({"start": float(max(0.0, w.start)), "end": float(w.end), "text": txt,
                              "prob": float(getattr(w, "probability", 1.0)), "lp": float(seg.avg_logprob)})
    log("ASR 完成: 段=%d 词=%d 耗时 %.1fs" % (nseg, len(words_all), time.time() - t0))

    # 4) 按说话人分段切句 + 过滤 + 切片
    if args.mode != "solo":
        runs = group_words_by_speaker(words_all, starts, labels, margins)
        hina_runs = [ws for lab, ws in runs if lab]
        log("说话人词段运行: 共 %d 段，其中阳菜 %d 段 (%d 词)" % (len(runs), len(hina_runs), sum(len(x) for x in hina_runs)))
        clauses = []
        for ws in hina_runs:
            clauses.extend(split_into_clauses(ws))
    else:
        clauses = split_into_clauses(words_all)
    chunks = merge_clauses(clauses)
    log("候选片段 %d（来自小句 %d）" % (len(chunks), len(clauses)))
    sf32 = sf.SoundFile(tmp32)
    accepted = []
    rejects = {"short": 0, "long": 0, "text": 0, "mixed": 0, "lowconf": 0, "other": 0}
    seq = 0
    # 已有同名前缀文件计数（避免覆盖已生成的其他片段）
    existing = [f for f in os.listdir(out_wav_dir) if f.startswith(name + "_")]
    seq = len(existing)
    for ch in chunks:
        s = ch[0]["start"]; e = ch[-1]["end"]
        d = e - s
        if d < MIN_SEC and len(ch) > 0:
            # 短句若后面紧接另一小句已在 merge 处理；这里直接丢弃过短
            if d < MIN_SEC:
                rejects["short"] += 1; continue
        if d > MAX_SEC:
            rejects["long"] += 1; continue
        text = clean_text("".join(w["text"] for w in ch))
        if len(text) < MIN_TEXT_CHARS or jp_ratio(text) < 0.55:
            rejects["text"] += 1; continue
        lps = [w["lp"] for w in ch]
        if np.mean(lps) < MIN_AVG_LOGPROB:
            rejects["lowconf"] += 1; continue
        if args.mode != "solo":
            frac, margin, nwin = spk_check(s, e, starts, labels, margins)
            if nwin < 2 or frac < args.min_frac:
                rejects["mixed"] += 1; continue
        else:
            frac, margin, nwin = 1.0, 0.0, 0
        # 切音频（留 40ms 余量），并裁掉首尾静音
        a = max(0.0, s - 0.04); b = min(dur_total, e + 0.06)
        i0 = int(a * 32000); i1 = int(b * 32000)
        sf32.seek(i0)
        seg_audio = sf32.read(i1 - i0, dtype="float32")
        if seg_audio.ndim > 1:
            seg_audio = seg_audio.mean(1)
        if len(seg_audio) < 0.5 * 32000:
            rejects["short"] += 1; continue
        # 裁首尾静音
        blk = int(0.02 * 32000)
        nb = len(seg_audio) // blk
        if nb > 2:
            rms = np.sqrt(np.mean(seg_audio[:nb * blk].reshape(nb, blk) ** 2, axis=1))
            thr = max(0.002, float(rms.max()) * 0.04)
            idx = np.flatnonzero(rms > thr)
            if idx.size:
                p0 = max(0, idx[0] * blk - int(0.03 * 32000))
                p1 = min(len(seg_audio), (idx[-1] + 1) * blk + int(0.05 * 32000))
                seg_audio = seg_audio[p0:p1]
        # 淡入淡出 10ms
        k = int(0.01 * 32000)
        if len(seg_audio) > 2 * k:
            seg_audio[:k] *= np.linspace(0, 1, k, dtype=np.float32)
            seg_audio[-k:] *= np.linspace(1, 0, k, dtype=np.float32)
        final_d = len(seg_audio) / 32000.0
        if final_d < MIN_SEC - 0.3 or final_d > MAX_SEC:
            rejects["long" if final_d > MAX_SEC else "short"] += 1; continue
        seq += 1
        fn = "%s_%04d.wav" % (name, seq)
        out_path = os.path.join(out_wav_dir, fn)
        sf.write(out_path, seg_audio, 32000, subtype="PCM_16")
        rec = {"file": fn, "text": text, "source": name, "start": round(s, 2), "end": round(e, 2),
               "dur": round(final_d, 2), "spk_frac": round(frac, 3), "spk_margin": round(margin, 3),
               "nwin": nwin, "avg_lp": round(float(np.mean(lps)), 2)}
        accepted.append(rec)
    sf32.close()
    # 5) 追加写 list + manifest
    with open(list_path, "a", encoding="utf-8") as f:
        for r in accepted:
            f.write("%s.wav|Hina|ja|%s\n" % (r["file"][:-4], r["text"]))
    with open(manifest_path, "a", encoding="utf-8") as f:
        for r in accepted:
            f.write(json.dumps(r, ensure_ascii=False) + "\n")
    tot_dur = sum(r["dur"] for r in accepted)
    rep = {"name": name, "mode": args.mode, "speakers": args.speakers, "audio_dur": round(dur_total, 1),
           "accepted": len(accepted), "accepted_dur": round(tot_dur, 1), "rejects": rejects,
           "elapsed_sec": round(time.time() - t_all, 1)}
    with open(os.path.join(args.dataset_dir, "report_%s.json" % name), "w", encoding="utf-8") as f:
        json.dump(rep, f, ensure_ascii=False, indent=1)
    log("完成 %s: 接收 %d 条 / %.1f 分钟音频；拒绝 %s；耗时 %.1fs" % (
        name, len(accepted), tot_dur / 60.0, rejects, time.time() - t_all))
    if not args.keep_temp:
        try:
            os.remove(tmp32)
        except OSError:
            pass


if __name__ == "__main__":
    main()
