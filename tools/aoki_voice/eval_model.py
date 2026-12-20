# -*- coding: utf-8 -*-
"""对比评测：对指定 GPT/SoVITS 权重合成固定测试句 → ASR 回读 → 字符相似度"""
import os, sys, glob, argparse, subprocess, json, time, re, difflib

ROOT = r"M:\睦子米"
PY = os.path.join(ROOT, "tts", "runtime", "python.exe")
TS = os.path.join(ROOT, "tools", "aoki_voice", "tts_hina.py")
OUT_BASE = os.path.join(ROOT, "tmp", "aoki_voice", "eval_runs")
TEXTS = [
    "みんな、こんにちは。青木陽菜だよ。",
    "今日もいい天気だね。ギターを弾きたくなっちゃうな。",
    "猫はかわいいよね。うちの猫ちゃんも元気にしてるかな。",
    "私は青木陽菜です。声優として、アーティストとして、これからも頑張っていきます。",
    "皆さん、こんにちは。青木陽菜です。今日は、私の新しい曲についてお話ししたいと思います。ぜひ最後まで聴いてくださいね。",
    "明日はライブだね。みんなと一緒に歌えて、とても嬉しいです。",
    "ラジオを聴いてくれてありがとう。これからもよろしくお願いします。",
    "抹茶ババロア、おいしい。楽奈は、それが好き。",
]

def norm(s):
    return re.sub(r"[\s、。！？!?…「」『』（）()・ー〜~]", "", s)

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--tag", required=True)
    ap.add_argument("--gpt", required=True)
    ap.add_argument("--sovits", required=True)
    ap.add_argument("--seed", type=int, default=42)
    ap.add_argument("--topk", type=int, default=15)
    ap.add_argument("--temp", type=float, default=1.0)
    ap.add_argument("--split", default="cut5")
    ap.add_argument("--lang", default="all_ja")
    args = ap.parse_args()
    outdir = os.path.join(OUT_BASE, args.tag)
    os.makedirs(outdir, exist_ok=True)
    env = os.environ.copy(); env.pop("PYTHONUTF8", None); env["PYTHONIOENCODING"] = "utf-8"
    results = []
    for i, text in enumerate(TEXTS):
        wav = os.path.join(outdir, "s%02d.wav" % (i + 1))
        t0 = time.time()
        r = subprocess.run([PY, "-u", TS, "--text", text, "--out", wav,
                            "--gpt", args.gpt, "--sovits", args.sovits,
                            "--seed", str(args.seed), "--top-k", str(args.topk),
                            "--temp", str(args.temp), "--split", args.split, "--lang", args.lang],
                           env=env, capture_output=True, text=True, encoding="utf-8", errors="ignore", timeout=150)
        gen_ok = os.path.isfile(wav) and os.path.getsize(wav) > 20000
        results.append({"idx": i + 1, "text": text, "wav": wav, "gen_ok": gen_ok, "gen_sec": round(time.time() - t0, 1)})
    # ASR 回读
    import faster_whisper
    from faster_whisper import WhisperModel
    wm = WhisperModel(os.path.join(ROOT, "tts", "models", "faster-whisper-large-v3-turbo"), device="cpu", compute_type="int8", cpu_threads=16)
    tot_sim = 0.0; ok_n = 0
    for r in results:
        if not r["gen_ok"]:
            r["asr"] = ""; r["sim"] = 0.0; continue
        segs, _ = wm.transcribe(r["wav"], language="ja", beam_size=3)
        asr = "".join(s.text for s in segs).strip()
        sim = difflib.SequenceMatcher(None, norm(r["text"]), norm(asr)).ratio()
        r["asr"] = asr; r["sim"] = round(sim, 3)
        tot_sim += sim; ok_n += 1
    summary = {"tag": args.tag, "gpt": args.gpt, "sovits": args.sovits, "seed": args.seed, "topk": args.topk,
               "temp": args.temp, "split": args.split, "avg_sim": round(tot_sim / max(1, len(results)), 3),
               "results": results}
    with open(os.path.join(outdir, "eval.json"), "w", encoding="utf-8") as f:
        json.dump(summary, f, ensure_ascii=False, indent=1)
    print("\n[%s] avg_sim=%.3f\n" % (args.tag, summary["avg_sim"]))
    for r in results:
        print("#%d sim=%.2f gen=%.1fs\n  T: %s\n  A: %s" % (r["idx"], r["sim"], r["gen_sec"], r["text"], r["asr"]))


if __name__ == "__main__":
    main()
