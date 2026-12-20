# -*- coding: utf-8 -*-
"""
睦子米翻唱流水线（RVC）
=========================
输入一首歌（mp3/wav），全自动输出「渡濑结月模型」翻唱 mp3：

  1) UVR5 分离：HP5（仅主唱）+ HP2（全人声）
  2) MDX-Net Inst_HQ_3（ONNX）分离干净伴奏
  3) 用 HP2 修补 HP5 漏掉主唱的短窗口（v6 逻辑），生成 RVC 输入 + 伴唱轨
  4) pyin 测主唱基频中位数 → 按规则定调（只降最小整数半音，中位数落回 ≤350Hz）
     规则：原中位数 > 350Hz 才降调；>380Hz（高音域歌）protect 用 0.6，否则 0.33
  5) RVC 转换（watase_yuzuki 模型，f0up_key=定调，index_rate 0，rmvpe）
  6) 若降调：rubberband 把伴奏、伴唱同步降同样半音数（避免跑调）
  7) 混音：主唱×1.6 + 伴奏×0.55 + 伴唱×动态增益（默认 0.4 / 仅和声段 1.3 / 弱主唱 0.8）
  8) loudnorm -14 LUFS → 192k mp3

用法（必须用 RVC 的 runtime python，由 run-cover.js 调用）：
  runtime\\python.exe M:\\睦子米\\tools\\rvc_cover\\rvc-cover.py --song "xxx.mp3" [--title 曲名]
     [--key auto|<整数半音>] [--protect <0..1>] [--out-dir 目录] [--keep-work]
     [--orig-intro <秒>]   # 开头 N 秒直接用原曲原声（如 詩超絆 的旁白段）
"""
import os, sys, json, time, shutil, argparse, math, re, subprocess

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
DEFAULT_CFG = os.path.join(SCRIPT_DIR, "config.json")


def log(msg):
    print("[cover] %s" % msg, flush=True)


def load_cfg(path):
    with open(path, "r", encoding="utf-8") as f:
        cfg = json.load(f)

    def rp(p):
        return p if os.path.isabs(p) else os.path.abspath(os.path.join(ROOT, p))

    for k in ("mdx_onnx", "work_root", "out_dir"):
        if k in cfg:
            cfg[k] = rp(cfg[k])
    return cfg


def safe_name(s):
    s = re.sub(r'[\\/:*?"<>|]+', "_", str(s)).strip()
    return s[:60] or "song"


def load_stereo(path, sr=44100):
    import numpy as np, librosa
    y, _ = librosa.load(path, sr=sr, mono=False)
    y = np.asarray(y, dtype="float32")
    if y.ndim == 1:
        y = np.stack([y, y])
    return y


def write_wav(path, y, sr):
    import soundfile as sf
    sf.write(path, y.T, sr, subtype="FLOAT")


def run(cmd, **kw):
    log("run: %s" % (" ".join(str(c) for c in cmd[:6]) + (" ..." if len(cmd) > 6 else "")))
    return subprocess.run(cmd, check=True, **kw)


# ---------------------------------------------------------------- 显存保护（防与 Ollama/TTS 挤爆 12GB 显存导致蓝屏）
def free_vram_mb():
    try:
        out = subprocess.run(["nvidia-smi", "--query-gpu=memory.free", "--format=csv,noheader,nounits"],
                             capture_output=True, text=True, timeout=8).stdout.strip().splitlines()[0]
        return int(float(out))
    except Exception:
        return -1


def ollama_unload():
    """让本机 Ollama 卸载所有已加载模型（释放显存），没有 Ollama/没有模型就静默返回。"""
    import urllib.request
    try:
        with urllib.request.urlopen("http://127.0.0.1:11434/api/ps", timeout=3) as r:
            data = json.loads(r.read().decode("utf-8"))
        names = [(m.get("name") or m.get("model")) for m in (data.get("models") or [])]
        names = [n for n in names if n]
        for n in names:
            try:
                req = urllib.request.Request("http://127.0.0.1:11434/api/generate",
                                             data=json.dumps({"model": n, "keep_alive": 0}).encode("utf-8"),
                                             headers={"Content-Type": "application/json"})
                urllib.request.urlopen(req, timeout=6).read()
            except Exception:
                pass
        if names:
            log("已让 Ollama 卸载模型释放显存: " + ", ".join(names))
        return names
    except Exception:
        return []


def ensure_vram(need_mb, what):
    free = free_vram_mb()
    if free < 0:
        return
    log("显存检查[%s]: 可用 %d MB，需要 ≥ %d MB" % (what, free, need_mb))
    if free < need_mb:
        log("显存不足，尝试卸载 Ollama 模型并等待释放...")
        ollama_unload()
        time.sleep(4)
        free = free_vram_mb()
        log("释放后可用 %d MB" % free)
    if free < need_mb:
        raise RuntimeError("显存不足（%s 可用 %d MB < 需要 %d MB），已中止以防系统崩溃" % (what, free, need_mb))


def release_gpu():
    try:
        import gc, torch
        gc.collect()
        if torch.cuda.is_available():
            torch.cuda.empty_cache()
    except Exception:
        pass


# ---------------------------------------------------------------- UVR5
def separate_uvr(model, in_dir, workdir, rvc_dir):
    a_dir = os.path.join(workdir, model, "A")
    b_dir = os.path.join(workdir, model, "B")
    os.makedirs(a_dir, exist_ok=True)
    os.makedirs(b_dir, exist_ok=True)
    from infer.modules.uvr5.modules import uvr
    for _msg in uvr(model, in_dir, a_dir, [], b_dir, 10, "wav"):
        pass

    def pick(d):
        fs = sorted(f for f in os.listdir(d) if f.lower().endswith(".wav"))
        if not fs:
            raise RuntimeError("UVR5 %s 没有输出文件：%s" % (model, d))
        return os.path.join(d, fs[0])

    release_gpu()
    return pick(a_dir), pick(b_dir)  # A = vocal stem, B = instrument/other


# ---------------------------------------------------------------- MDX 伴奏
def mdx_instrumental(src_audio, out_wav, onnx_path, log_fn=log):
    import numpy as np, torch
    import onnxruntime as ort
    from infer.modules.uvr5.mdxnet import ConvTDFNetTrim

    DIM_F, DIM_T, N_FFT, HOP = 3072, 8, 7680, 1024
    CHUNKS, MARGIN, COMP = 15, 44100, 1.035
    cpu = torch.device("cpu")

    model = ConvTDFNetTrim(device=cpu, model_name="Conv-TDF", target_name="vocals", L=11,
                           dim_f=DIM_F, dim_t=DIM_T, n_fft=N_FFT)
    sess = ort.InferenceSession(onnx_path, providers=["CUDAExecutionProvider", "CPUExecutionProvider"])
    log_fn("MDX provider: %s" % (sess.get_providers()[0],))

    mix = load_stereo(src_audio, 44100)
    samples = mix.shape[-1]
    chunk_size = CHUNKS * 44100
    if CHUNKS == 0 or samples < chunk_size:
        chunk_size = samples
    segs = {}
    counter = -1
    for skip in range(0, samples, chunk_size):
        counter += 1
        s_margin = 0 if counter == 0 else MARGIN
        end = min(skip + chunk_size + MARGIN, samples)
        start = skip - s_margin
        segs[skip] = mix[:, start:end].copy()
        if end == samples:
            break

    trim = model.n_fft // 2
    gen_size = model.chunk_size - 2 * trim
    keys = list(segs.keys())
    chunked = []
    for ki, k in enumerate(keys):
        if ki % 4 == 3:
            fm = free_vram_mb()
            if 0 <= fm < 1200:
                raise RuntimeError("MDX 运行中显存被抢占（可用 %d MB），已中止以免崩溃" % fm)
        cmix = segs[k]
        n_sample = cmix.shape[1]
        pad = gen_size - n_sample % gen_size
        mix_p = np.concatenate((np.zeros((2, trim)), cmix, np.zeros((2, pad)), np.zeros((2, trim))), 1)
        waves_l = []
        i = 0
        while i < n_sample + pad:
            waves_l.append(np.array(mix_p[:, i:i + model.chunk_size]))
            i += gen_size
        waves = torch.tensor(np.array(waves_l), dtype=torch.float32)
        with torch.no_grad():
            spek = model.stft(waves)
            pred = sess.run(None, {"input": spek.cpu().numpy()})[0]
            tar_waves = model.istft(torch.tensor(pred))
            tar_signal = tar_waves[:, :, trim:-trim].transpose(0, 1).reshape(2, -1).numpy()[:, :-pad]
        start = 0 if ki == 0 else MARGIN
        end = None if ki == len(keys) - 1 else -MARGIN
        chunked.append(tar_signal[:, start:end])
    inst = np.concatenate(chunked, axis=-1)[:, :samples] * COMP
    peak = float(np.abs(inst).max())
    if peak > 1.0:
        inst = inst / peak * 0.99
    write_wav(out_wav, inst, 44100)
    log_fn("MDX 伴奏完成 (%d 段)" % len(keys))
    # 立即释放 ONNX CUDA 会话显存，避免和后续 RVC 同时占用
    try:
        del sess
        del model
    except Exception:
        pass
    release_gpu()


# ---------------------------------------------------------------- 输入修补 + 伴唱轨
def build_vocal_input(hp2_path, hp5_path, out_input, out_back):
    """返回 (patch数, harmony段数)：HP5 为默认输入；HP5 相对 HP2 漏掉主唱的短窗口用 HP2 补；
    超过 3 秒且 HP5 几乎为 0 的长段视为「纯和声段」保留原样（对应伴唱增益 1.3）。"""
    import numpy as np

    a = load_stereo(hp2_path); b = load_stereo(hp5_path)
    N = min(a.shape[1], b.shape[1]); a = a[:, :N]; b = b[:, :N]; sr = 44100
    step = sr // 4; nw = N // step
    Ea = np.array([np.sqrt(np.mean(a[:, i * step:(i + 1) * step] ** 2)) for i in range(nw)])
    Eb = np.array([np.sqrt(np.mean(b[:, i * step:(i + 1) * step] ** 2)) for i in range(nw)])
    weak = (Ea > 0.04) & (Eb < 0.5 * Ea)
    segs = []; i = 0
    while i < nw:
        if weak[i]:
            j = i; k = i
            while k < nw:
                if weak[k]:
                    j = k
                elif k - j > 2:
                    break
                k += 1
            segs.append((i * 0.25, (j + 1) * 0.25)); i = j + 1
        else:
            i += 1
    patch, harmony = [], []
    for s, e in segs:
        if e - s >= 3.0 and float(np.max(Eb[int(s * 4):min(nw, int(e * 4))])) < 0.006:
            harmony.append((s, e))
        else:
            patch.append((max(0.0, s - 0.15), min(N / sr, e + 0.15)))
    vocal_in = b.copy(); back = a - b
    k = int(0.12 * sr)
    for s, e in patch:
        # 梯形权重：0.12s 线性淡入 → 平台 → 0.12s 淡出（切片赋值，O(N) 很快）
        i0 = int(s * sr); i1 = int(e * sr)
        w2 = np.zeros(N, dtype=np.float32)
        a0 = max(0, i0 - k)
        if i0 > a0:
            w2[a0:i0] = np.linspace(0.0, 1.0, i0 - a0, dtype=np.float32)
        w2[i0:i1] = 1.0
        b1 = min(N, i1 + k)
        if b1 > i1:
            w2[i1:b1] = np.linspace(1.0, 0.0, b1 - i1, dtype=np.float32)
        vocal_in = vocal_in * (1 - w2)[None, :] + a * w2[None, :]
        back = back * (1 - w2)[None, :]
    write_wav(out_input, vocal_in, sr)
    write_wav(out_back, back, sr)
    log("vocal_input: 补短缺口 %d 处，长和声段 %d 段" % (len(patch), len(harmony)))
    return len(patch), len(harmony)


# ---------------------------------------------------------------- 音高分析 / 定调
def analyze_pitch(vocal_path, cfg):
    import numpy as np, librosa, warnings
    warnings.filterwarnings("ignore")
    y, sr = librosa.load(vocal_path, sr=16000, mono=True)
    dur = len(y) / sr
    f0s = []
    for frac in (0.20, 0.55, 0.80):
        t0 = dur * frac
        seg = y[int(t0 * sr):int(min(dur, t0 + 18) * sr)]
        if len(seg) < sr * 3:
            continue
        f0, v, _ = librosa.pyin(seg, fmin=70, fmax=1100, sr=sr, frame_length=1024, hop_length=512)
        vv = f0[v & (f0 > 0)]
        if len(vv):
            f0s.append(vv)
    if not f0s:
        return 0.0, 0.0, 0.0
    allv = np.concatenate(f0s)
    med = float(np.median(allv))
    return med, float(np.percentile(allv, 10)), float(np.percentile(allv, 90))


def choose_key_and_protect(median, cfg, key_arg="auto", protect_arg=None):
    target = float(cfg.get("f0_target", 350.0))
    if key_arg not in (None, "auto"):
        key = int(key_arg)
    elif median > target:
        key = -int(math.ceil(12.0 * math.log2(median / target)))
    else:
        key = 0
    if protect_arg is not None:
        protect = float(protect_arg)
    else:
        thr = float(cfg.get("protect_high_threshold", 380.0))
        protect = float(cfg.get("protect_high", 0.6)) if median > thr else float(cfg.get("protect_low", 0.33))
    return key, protect


# ---------------------------------------------------------------- 混音
def mix_tracks(voc_path, inst_path, back_path, out_wav, cfg):
    import numpy as np
    from scipy.ndimage import uniform_filter1d

    voc = load_stereo(voc_path); inst = load_stereo(inst_path); back = load_stereo(back_path)
    N = min(voc.shape[1], inst.shape[1], back.shape[1])
    voc, inst, back = voc[:, :N], inst[:, :N], back[:, :N]
    sr = 44100
    t = np.arange(N) / sr
    hop = int(sr * 0.25); nwin = N // hop + 1
    rv = np.zeros(nwin); rb = np.zeros(nwin)
    for i in range(nwin):
        a = i * hop; b = min(N, a + hop)
        if b <= a:
            continue
        rv[i] = np.sqrt(np.mean(voc[:, a:b] ** 2))
        rb[i] = np.sqrt(np.mean(back[:, a:b] ** 2))
    g_def = float(cfg.get("back_gain_default", 0.40))
    g_harm = float(cfg.get("back_gain_harmony", 1.30))
    g_soft = float(cfg.get("back_gain_soft", 0.80))
    others_only = (rv < 0.025) & (rb > 0.02)
    soft = (~others_only) & (rv < 0.07) & (rb > 0.08)
    target = np.full(nwin, g_def, dtype=np.float32)
    target[soft] = g_soft
    target[others_only] = g_harm
    gain = np.interp(t, (np.arange(nwin) + 0.5) * hop,
                     uniform_filter1d(target, size=5, mode="nearest")).astype(np.float32)
    mix = voc * float(cfg.get("vocal_gain", 1.6)) + inst * float(cfg.get("inst_gain", 0.55)) + back * gain[None, :]
    write_wav(out_wav, mix, sr)
    log("混音完成：伴唱动态(默认%.2f/和声段%.2f/弱主唱%.2f)，和声段 %.1fs" % (g_def, g_harm, g_soft, float(others_only.sum() * 0.25)))
    return mix


# ---------------------------------------------------------------- 边缘非歌曲内容检测（YAMNet / AudioSet）
_YAMNET_SPEECH = [0, 1, 2, 3, 5, 65]  # Speech / Child speech / Conversation / Narration / Speech synth / Hubbub
_YAMNET_MUSIC = [132, 133, 24, 249, 211, 214, 234, 232, 241, 228, 225, 255, 242, 235, 240, 222, 248]  # 音乐/乐器/唱/各类音乐


def _yamnet_session(model_path):
    import onnxruntime as ort
    return ort.InferenceSession(model_path, providers=["CPUExecutionProvider"])


def _rms_silence_bounds(y, sr, dur, thr_db=-50.0):
    """返回首尾非静音区间 (start, end)：RMS < -50 dBFS 视为静音"""
    import numpy as np
    blk = int(0.05 * sr)
    nb = len(y) // blk
    if nb <= 0:
        return 0.0, dur
    e = np.sqrt(np.mean(y[:nb * blk].reshape(nb, blk) ** 2, axis=1))
    db = 20 * np.log10(np.maximum(e, 1e-8))
    idx = np.flatnonzero(db > thr_db)
    if idx.size == 0:
        return 0.0, dur
    s = max(0.0, idx[0] * 0.05 - 0.15)
    e2 = min(dur, (idx[-1] + 1) * 0.05 + 0.15)
    return s, e2


def detect_edge_nonsong(src_wav, log_fn=log):
    """检测并给出裁掉首尾非歌曲内容后的区间。
    1) YAMNet 逐帧（0.48s/帧）判 Music / Speech：只裁「歌曲锚点之前/之后明确有口白」的边缘段；
    2) 再裁掉首尾 RMS < -50 dBFS 的静音。
    保守策略：软前奏/纯器乐前奏（无口白）不动，返回 (start, end, dur, info)。"""
    import numpy as np, librosa
    y, sr = librosa.load(src_wav, sr=16000, mono=True)
    dur = len(y) / sr
    info = {"dur": dur, "head_speech": 0.0, "tail_speech": 0.0, "reason": "none"}
    start, end = 0.0, dur
    model_path = os.path.join(SCRIPT_DIR, "models", "yamnet.onnx")
    if not os.path.isfile(model_path):
        log_fn("边缘检测：未找到 YAMNet 模型，只做静音裁剪")
    else:
        sess = _yamnet_session(model_path)
        scores = sess.run(None, {"waveform": y.astype(np.float32)})[0]
        sp = scores[:, _YAMNET_SPEECH].max(1)
        mu = scores[:, _YAMNET_MUSIC].max(1)
        hop = 0.48
        n = len(scores)
        song = mu >= 0.20
        k = 3
        first = last = None
        run = 0
        for i in range(n):
            run = run + 1 if song[i] else 0
            if run >= k:
                first = i - k + 1
                break
        run = 0
        for i in range(n - 1, -1, -1):
            run = run + 1 if song[i] else 0
            if run >= k:
                last = i + k - 1
                break
        if first is None or last is None or last <= first:
            info["reason"] = "no-music-anchor"
        else:
            s_anchor = max(0.0, first * hop - 0.15)
            e_anchor = min(dur, last * hop + 0.96 + 0.15)
            h_sp = float((sp[:first] >= 0.25).sum()) * hop
            t_sp = float((sp[last + 1:] >= 0.25).sum()) * hop
            info["head_speech"] = round(h_sp, 1)
            info["tail_speech"] = round(t_sp, 1)
            max_trim = 120.0
            if h_sp >= 0.8 and 0.5 <= s_anchor <= max_trim:
                start = s_anchor
            if t_sp >= 0.8 and 0.5 <= (dur - e_anchor) <= max_trim:
                end = e_anchor
            info["reason"] = "speech-edge" if (start > 0 or end < dur) else "no-edge-speech"
    # 首尾静音
    s_sil, e_sil = _rms_silence_bounds(y, sr, dur)
    if s_sil > start:
        start = s_sil
    if e_sil < end:
        end = e_sil
    # 安全约束：保留段不能太短（至少 60s 且不少于原长一半）
    if (end - start) < max(60.0, 0.5 * dur):
        if start > 0.0 or end < dur:
            log_fn("边缘检测：命中内容过短（剩 %.1fs / 共 %.1fs），放弃裁剪" % (end - start, dur))
        start, end = 0.0, dur
        info["reason"] = "rejected-short"
    return start, end, dur, info


# ---------------------------------------------------------------- 主流程
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--song", required=True)
    ap.add_argument("--title", default="")
    ap.add_argument("--out-dir", default="")
    ap.add_argument("--work-dir", default="")
    ap.add_argument("--key", default="auto", help="auto 或整数半音（如 -3 / 0）")
    ap.add_argument("--protect", type=float, default=None)
    ap.add_argument("--orig-intro", type=float, default=0.0, help="开头 N 秒直接用原曲原声（旁白段）")
    ap.add_argument("--keep-work", action="store_true")
    ap.add_argument("--config", default=DEFAULT_CFG)
    ap.add_argument("--suffix", default="睦子米翻唱", help="输出文件名后缀：<曲名>-<suffix>.mp3")
    ap.add_argument("--trim", default="auto", choices=["auto", "on", "off"],
                    help="首尾非歌曲内容检测：auto=联网来源自动启用（本地曲库/原声前奏跳过），on=强制，off=关闭")
    args = ap.parse_args()
    sys.argv = sys.argv[:1]  # RVC 的 configs/config.py 导入时会自己 parse_args，先清空避免冲突

    t_start = time.time()
    cfg = load_cfg(args.config)
    rvc_dir = cfg["rvc_dir"]
    if not os.path.isdir(rvc_dir):
        raise SystemExit("RVC 目录不存在: " + rvc_dir)
    song = os.path.abspath(args.song)
    if not os.path.isfile(song):
        raise SystemExit("歌曲文件不存在: " + song)

    title = args.title or os.path.splitext(os.path.basename(song))[0]
    sname = safe_name(title)
    out_dir = os.path.abspath(args.out_dir) if args.out_dir else cfg["out_dir"]
    os.makedirs(out_dir, exist_ok=True)
    workdir = os.path.abspath(args.work_dir) if args.work_dir else os.path.join(cfg["work_root"], sname)
    if os.path.isdir(workdir):
        shutil.rmtree(workdir, ignore_errors=True)
    in_dir = os.path.join(workdir, "in")
    os.makedirs(in_dir, exist_ok=True)

    # 进入 RVC 目录，加载其模块与 .env
    os.chdir(rvc_dir)
    if rvc_dir not in sys.path:
        sys.path.insert(0, rvc_dir)
    from dotenv import load_dotenv
    load_dotenv(os.path.join(rvc_dir, ".env"), override=True)
    import numpy as np  # noqa
    import librosa  # noqa

    # 0) 原曲统一转 44.1k 双声道 wav
    ffmpeg = os.path.join(ROOT, "tools", "ffmpeg", "ffmpeg.exe")
    if not os.path.isfile(ffmpeg):
        ffmpeg = shutil.which("ffmpeg") or "ffmpeg"
    src_wav = os.path.join(in_dir, sname + ".wav")
    log("歌曲: %s" % song)
    run([ffmpeg, "-y", "-v", "error", "-i", song, "-vn", "-acodec", "pcm_s16le", "-ac", "2", "-ar", "44100", src_wav])

    # 0.5) 首尾非歌曲内容检测（口白/静音）→ 裁掉
    trim_head = trim_tail = 0.0
    trim_on = False
    if args.trim == "on":
        trim_on = True
    elif args.trim == "auto":
        lib_dir = os.path.abspath(os.path.join(ROOT, "素材库", "音乐")).lower()
        if args.orig_intro and args.orig_intro > 0:
            log("边缘检测：指定了 --orig-intro，自动跳过")
        elif os.path.abspath(song).lower().startswith(lib_dir):
            log("边缘检测：本地曲库文件，自动跳过（--trim on 可强制）")
        else:
            trim_on = True
    if trim_on:
        try:
            t_st, t_en, t_dur, t_info = detect_edge_nonsong(src_wav, log)
            if t_en - t_st < t_dur - 0.2:
                tmp_trim = os.path.join(in_dir, sname + "_trim.wav")
                run([ffmpeg, "-y", "-v", "error", "-ss", "%.3f" % t_st, "-to", "%.3f" % t_en,
                     "-i", src_wav, "-c:a", "pcm_s16le", tmp_trim])
                os.replace(tmp_trim, src_wav)
                trim_head, trim_tail = t_st, t_dur - t_en
                log("边缘检测：删去开头 %.1fs（口白 %.1fs）、结尾 %.1fs（口白 %.1fs）→ 保留 %.1f-%.1fs / 共 %.1fs" % (
                    trim_head, t_info.get("head_speech", 0.0), trim_tail, t_info.get("tail_speech", 0.0), t_st, t_en, t_dur))
            else:
                log("边缘检测：未发现需删除的非歌曲内容（开头口白 %.1fs / 结尾口白 %.1fs）" % (
                    t_info.get("head_speech", 0.0), t_info.get("tail_speech", 0.0)))
        except Exception as e:
            log("边缘检测失败，使用原音频: %s" % e)

    # 1) 先释放显存风险：卸载 Ollama 已加载模型，UVR5 前查显存
    ollama_unload()
    ensure_vram(2500, "UVR5")
    log("UVR5 HP5 分离（主唱）...")
    hp5A, _hp5B = separate_uvr("HP5_only_main_vocal", in_dir, workdir, rvc_dir)
    ensure_vram(2500, "UVR5")
    log("UVR5 HP2 分离（全人声）...")
    hp2A, _hp2B = separate_uvr("HP2_all_vocals", in_dir, workdir, rvc_dir)

    # 2) MDX 伴奏
    inst_wav = os.path.join(workdir, "inst.wav")
    ollama_unload()
    ensure_vram(3500, "MDX")
    log("MDX-Net Inst_HQ_3 分离伴奏...")
    mdx_instrumental(src_wav, inst_wav, cfg["mdx_onnx"])

    # 3) 修补输入 + 伴唱
    vocal_in = os.path.join(workdir, "vocal_input.wav")
    back_wav = os.path.join(workdir, "backing.wav")
    build_vocal_input(hp2A, hp5A, vocal_in, back_wav)

    # 4) 音高分析 → 定调 / protect
    log("分析主唱基频...")
    med, p10, p90 = analyze_pitch(vocal_in, cfg)
    key, protect = choose_key_and_protect(med, cfg, args.key, args.protect)
    log("基频中位数 %.1fHz (p10 %.0f / p90 %.0f) → f0up_key=%d，protect=%.2f" % (med, p10, p90, key, protect))

    # 5) RVC 转换
    voc_path = os.path.join(workdir, "voc.wav")
    ollama_unload()
    ensure_vram(3500, "RVC")
    env = os.environ.copy()
    env.pop("PYTHONUTF8", None)
    env["PYTHONIOENCODING"] = "utf-8"
    py = os.path.join(rvc_dir, "runtime", "python.exe")
    cmd = [py, os.path.join(rvc_dir, "tools", "infer_cli.py"),
           "--f0up_key", str(key), "--input_path", vocal_in,
           "--index_path", cfg["index_path"], "--f0method", cfg.get("f0method", "rmvpe"),
           "--opt_path", voc_path, "--model_name", cfg["model_name"],
           "--index_rate", str(cfg.get("index_rate", 0.0)), "--device", "cuda:0",
           "--resample_sr", "0", "--rms_mix_rate", str(cfg.get("rms_mix_rate", 0.25)),
           "--protect", str(protect)]
    log("RVC 转换中...")
    run(cmd, cwd=rvc_dir, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not os.path.isfile(voc_path):
        raise RuntimeError("RVC 转换没有输出文件")

    # 6) 若降调，伴奏 + 伴唱同步降同一半音数
    if key != 0:
        factor = 2.0 ** (key / 12.0)
        inst_k = os.path.join(workdir, "inst_key.wav")
        back_k = os.path.join(workdir, "back_key.wav")
        log("rubberband 同步移调伴奏/伴唱 (x%.6f)..." % factor)
        for s, d in ((inst_wav, inst_k), (back_wav, back_k)):
            run([ffmpeg, "-y", "-v", "error", "-i", s, "-af", "rubberband=pitch=%.6f" % factor, "-c:a", "pcm_f32le", d])
        inst_wav, back_wav = inst_k, back_k

    # 7) 混音
    mix_wav = os.path.join(workdir, "mix.wav")
    mix_tracks(voc_path, inst_wav, back_wav, mix_wav, cfg)

    # 7.5) 可选：开头 N 秒直接用原曲原声（旁白段），交叉淡化 0.4s
    if args.orig_intro and args.orig_intro > 0:
        log("开头 %.1fs 使用原曲原声..." % args.orig_intro)
        mix = load_stereo(mix_wav); orig = load_stereo(src_wav)
        N = min(mix.shape[1], orig.shape[1]); mix = mix[:, :N]; orig = orig[:, :N]
        sr = 44100; t = np.arange(N) / sr
        c0 = float(args.orig_intro); c1 = c0 + 0.4
        a0, b0 = int(c1 * sr) + 10, int(min(c1 + 10.0, N / sr) * sr)
        scale = float(np.sqrt(np.mean(mix[:, a0:b0] ** 2)) / (np.sqrt(np.mean(orig[:, a0:b0] ** 2)) + 1e-9))
        alpha = np.clip((t - c0) / (c1 - c0), 0, 1).astype(np.float32)
        out = orig * scale * (1 - alpha)[None, :] + mix * alpha[None, :]
        write_wav(os.path.join(workdir, "mix_intro.wav"), out, sr)
        mix_wav = os.path.join(workdir, "mix_intro.wav")
        log("原声段响度系数 %.3f" % scale)

    # 8) loudnorm → mp3
    mp3 = os.path.join(out_dir, sname + "-" + args.suffix + ".mp3")
    run([ffmpeg, "-y", "-v", "error", "-i", mix_wav, "-af", cfg.get("loudnorm", "loudnorm=I=-14:TP=-1.5:LRA=11"),
         "-ac", "2", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", cfg.get("mp3_bitrate", "192k"), mp3])

    meta = {
        "title": title, "source": song, "output": mp3,
        "median_f0": round(med, 1), "p10_f0": round(p10, 1), "p90_f0": round(p90, 1),
        "key_semitones": key, "protect": protect,
        "orig_intro_seconds": args.orig_intro,
        "trim_head_sec": round(trim_head, 1), "trim_tail_sec": round(trim_tail, 1),
        "elapsed_sec": round(time.time() - t_start, 1),
        "created": time.strftime("%Y-%m-%d %H:%M:%S"),
    }
    try:
        with open(os.path.splitext(mp3)[0] + ".json", "w", encoding="utf-8") as f:
            json.dump(meta, f, ensure_ascii=False, indent=1)
    except Exception:
        pass
    log("完成: %s (%.1fs)" % (mp3, time.time() - t_start))

    if not args.keep_work:
        try:
            shutil.rmtree(workdir, ignore_errors=True)
        except Exception:
            pass

    print("RESULT_JSON:" + json.dumps(meta, ensure_ascii=False), flush=True)


if __name__ == "__main__":
    try:
        main()
    except SystemExit:
        raise
    except Exception as e:
        import traceback
        traceback.print_exc()
        print("[cover] 失败: %s" % e, flush=True)
        sys.exit(1)
