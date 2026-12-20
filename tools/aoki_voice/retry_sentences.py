# -*- coding: utf-8 -*-
"""逐句质检并自动重试：对 sim<阈值 的句子换 seed 重合成，选 ASR 相似度最高的替换原 wav。"""
import os, re, json, difflib, subprocess, shutil, time
from faster_whisper import WhisperModel

ROOT = r"M:\睦子米"
PY = os.path.join(ROOT, "tts", "runtime", "python.exe")
TS = os.path.join(ROOT, "tools", "aoki_voice", "tts_hina.py")
D = os.environ.get("SENT_DIR", os.path.join(ROOT, "tmp", "aoki_voice", "final_samples", "long_sentences"))
TMPD = os.path.join(ROOT, "tmp", "aoki_voice", "final_samples", "_retry")


def norm(s):
    return re.sub(r"[\s、。！？!?…「」『』（）()・ー〜~]", "", s)


def asr(wm, path):
    segs, _ = wm.transcribe(path, language="ja", beam_size=3)
    return "".join(s.text for s in segs).strip()


def gen(text, seed, outdir):
    if os.path.isdir(outdir):
        shutil.rmtree(outdir, ignore_errors=True)
    os.makedirs(outdir, exist_ok=True)
    env = os.environ.copy(); env.pop("PYTHONUTF8", None); env["PYTHONIOENCODING"] = "utf-8"
    subprocess.run([PY, "-u", TS, "--text", text, "--sentence-dir", outdir, "--temp", "0.8", "--seed", str(seed)],
                   env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL, timeout=120)
    wav = os.path.join(outdir, "01.wav")
    return wav if os.path.isfile(wav) else None


def main():
    wm = WhisperModel(os.path.join(ROOT, "tts", "models", "faster-whisper-large-v3-turbo"), device="cpu", compute_type="int8", cpu_threads=16)
    qc_path = os.path.join(D, "qc.json")
    rows = json.load(open(qc_path, encoding="utf-8"))
    seeds = [7, 3, 11, 21, 5, 9, 13]
    for row in rows:
        fn = row["file"]
        if row["sim"] >= 0.95:
            continue
        text = row["text"]
        best_wav, best_sim, best_asr, best_seed = None, row["sim"], row["asr"], 42
        print("RETRY %s sim=%.2f: %s" % (fn, row["sim"], text), flush=True)
        for sd in seeds:
            wav = gen(text, sd, TMPD)
            if not wav:
                continue
            a = asr(wm, wav)
            sim = difflib.SequenceMatcher(None, norm(text), norm(a)).ratio()
            print("   seed %d -> sim=%.2f | %s" % (sd, sim, a), flush=True)
            if sim > best_sim + 0.02:
                best_sim, best_asr, best_wav, best_seed = sim, a, wav, sd
            if sim >= 0.96:
                break
        if best_wav and best_sim >= max(0.92, row["sim"] + 0.03):
            shutil.copy2(best_wav, os.path.join(D, fn))
            row["asr"] = best_asr; row["sim"] = round(best_sim, 3); row["seed"] = best_seed
            print("   -> REPLACED %s with seed %d sim=%.2f" % (fn, best_seed, best_sim), flush=True)
        else:
            print("   -> keep original (best %.2f)" % best_sim, flush=True)
    json.dump(rows, open(os.path.join(D, "qc.json"), "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print("AVG", round(sum(r["sim"] for r in rows) / len(rows), 3), flush=True)


if __name__ == "__main__":
    main()
