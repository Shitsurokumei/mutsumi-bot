# -*- coding: utf-8 -*-
"""
长文日语语音：edge-tts（自然连续日语神经语音）→ RVC（青木阳菜 aoki_hina.pth 音色转换）
解决本地 GPT-SoVITS 模型长文必须分段拼接导致的断点/吞字问题。
用法：
  python tts_long_rvc.py --text "長い日本語テキスト..." --out out.wav [--voice ja-JP-NanamiNeural] [--pitch 1]
"""
import os, sys, argparse, asyncio, subprocess, time

ROOT = r"M:\睦子米"
PY = os.path.join(ROOT, "tts", "runtime", "python.exe")
FFMPEG = os.path.join(ROOT, "tools", "ffmpeg", "ffmpeg.exe")
RVC = r"D:\RVC\RVC20240604Nvidia50x0"
RVC_PY = os.path.join(RVC, "runtime", "python.exe")
WORK = os.path.join(ROOT, "tmp", "aoki_voice", "long_rvc")


def log(msg):
    print("[long-rvc %s] %s" % (time.strftime("%H:%M:%S"), msg), flush=True)


def edge_tts_save(text, voice, out_mp3):
    import edge_tts
    try:
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    except Exception:
        pass

    async def go():
        c = edge_tts.Communicate(text, voice)
        await c.save(out_mp3)
    asyncio.run(go())


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--text", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--voice", default="ja-JP-NanamiNeural")
    ap.add_argument("--pitch", type=int, default=1, help="RVC f0up_key 半音（默认 +1：Nanami→阳菜说话音高）")
    ap.add_argument("--protect", type=float, default=0.33)
    ap.add_argument("--index-rate", type=float, default=0.0)
    args = ap.parse_args()
    os.makedirs(WORK, exist_ok=True)
    base_mp3 = os.path.join(WORK, "base.mp3")
    base_wav = os.path.join(WORK, "base.wav")
    out_abs = os.path.abspath(args.out)
    os.makedirs(os.path.dirname(out_abs), exist_ok=True)

    t0 = time.time()
    log("edge-tts 合成中（%s）..." % args.voice)
    edge_tts_save(args.text, args.voice, base_mp3)
    log("edge-tts 完成 %.1fs, %d KB" % (time.time() - t0, os.path.getsize(base_mp3) // 1024))
    subprocess.run([FFMPEG, "-y", "-v", "error", "-i", base_mp3, "-ar", "44100", "-ac", "2", base_wav], check=True)

    env = os.environ.copy()
    env.pop("PYTHONUTF8", None)
    cmd = [RVC_PY, os.path.join(RVC, "tools", "infer_cli.py"),
           "--f0up_key", str(args.pitch), "--input_path", base_wav,
           "--index_path", r"logs\added_IVF10924_Flat_nprobe_1_aoki_hina_v2.index",
           "--f0method", "rmvpe", "--opt_path", out_abs, "--model_name", "aoki_hina.pth",
           "--index_rate", str(args.index_rate), "--device", "cuda:0", "--resample_sr", "0",
           "--rms_mix_rate", "0.25", "--protect", str(args.protect)]
    log("RVC 音色转换中...")
    t1 = time.time()
    r = subprocess.run(cmd, cwd=RVC, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if r.returncode != 0 or not os.path.isfile(out_abs):
        raise SystemExit("RVC 转换失败 exit=%d" % r.returncode)
    log("完成 %.1fs -> %s (%.1f MB)" % (time.time() - t1, out_abs, os.path.getsize(out_abs) / 1048576))


if __name__ == "__main__":
    main()
