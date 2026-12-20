# -*- coding: utf-8 -*-
"""把多个 dataset_* 目录合并进主 dataset 目录（wavs + Hina.list + manifest.jsonl）"""
import os, sys, shutil, glob, json

ROOT = r"M:\睦子米\tmp\aoki_voice"
MAIN = os.path.join(ROOT, "dataset")
WAV = os.path.join(MAIN, "wavs")
os.makedirs(WAV, exist_ok=True)


def merge_dir(d):
    lst = os.path.join(d, "Hina.list")
    if not os.path.isfile(lst):
        print("skip (no list):", d)
        return 0
    n = 0
    with open(lst, "r", encoding="utf-8") as f:
        lines = [l.strip() for l in f if l.strip()]
    # 覆盖式：复制 wav
    for fn in os.listdir(os.path.join(d, "wavs")):
        src = os.path.join(d, "wavs", fn)
        dst = os.path.join(WAV, fn)
        if os.path.isfile(src):
            shutil.copy2(src, dst)
    # 追加到主 list（去重，按文件名）
    main_lines = []
    if os.path.isfile(os.path.join(MAIN, "Hina.list")):
        with open(os.path.join(MAIN, "Hina.list"), "r", encoding="utf-8") as f:
            main_lines = [l.rstrip("\n") for l in f if l.strip()]
    seen = set(l.split("|")[0] for l in main_lines)
    out = list(main_lines)
    for l in lines:
        fn = l.split("|")[0]
        if fn not in seen:
            seen.add(fn); out.append(l); n += 1
    with open(os.path.join(MAIN, "Hina.list"), "w", encoding="utf-8") as f:
        f.write("\n".join(out) + "\n")
    # manifest 合并
    mf = os.path.join(d, "manifest.jsonl")
    if os.path.isfile(mf):
        with open(mf, "r", encoding="utf-8") as f:
            data = f.read()
        with open(os.path.join(MAIN, "manifest.jsonl"), "a", encoding="utf-8") as f:
            f.write(data)
    return n


if __name__ == "__main__":
    dirs = sys.argv[1:] or sorted(glob.glob(os.path.join(ROOT, "dataset_*")))
    tot = 0
    for d in dirs:
        n = merge_dir(d)
        print("merged", os.path.basename(d), "+%d" % n)
        tot += n
    total_lines = sum(1 for _ in open(os.path.join(MAIN, "Hina.list"), encoding="utf-8"))
    print("TOTAL list lines:", total_lines, "(+%d)" % tot)
