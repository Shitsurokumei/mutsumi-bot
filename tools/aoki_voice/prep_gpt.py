# -*- coding: utf-8 -*-
"""GPT-SoVITS v2Pro 数据预处理链：1-get-text / 2-get-hubert+wav32k / 2-get-sv / 3-get-semantic
支持 --parts N 并行分片（CPU 多核）。
"""
import os, sys, argparse, subprocess, time, shutil

TTS = r"M:\睦子米\tts"
PY = os.path.join(TTS, "runtime", "python.exe")
GSV = os.path.join(TTS, "GPT_SoVITS")


def log(msg):
    print("[prep %s] %s" % (time.strftime("%H:%M:%S"), msg), flush=True)


def run_parallel(label, script, base_env, parts, opt_dir, part_files):
    """按 i_part 并行跑 parts 个进程；part_files: 每个 i_part 需要合并的输出文件模板"""
    t0 = time.time()
    log(">>> %s (%d 分片)" % (label, parts))
    procs = []
    for i in range(parts):
        env = base_env.copy()
        env["i_part"] = str(i)
        env["all_parts"] = str(parts)
        procs.append(subprocess.Popen([PY, "-s", script], cwd=TTS, env=env))
    codes = [p.wait() for p in procs]
    log("<<< %s exit=%s %.1fs" % (label, codes, time.time() - t0))
    if any(c != 0 for c in codes):
        raise SystemExit("step failed: " + label)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exp", default="Hina")
    ap.add_argument("--list", default=r"M:\睦子米\tmp\aoki_voice\dataset\Hina.list")
    ap.add_argument("--wav-dir", default=r"M:\睦子米\tmp\aoki_voice\dataset\wavs")
    ap.add_argument("--cpu", action="store_true")
    ap.add_argument("--half", action="store_true")
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--parts", type=int, default=4)
    ap.add_argument("--skip-text", action="store_true")
    args = ap.parse_args()

    opt_dir = os.path.join(TTS, "logs", args.exp)
    if args.force and os.path.isdir(opt_dir):
        shutil.rmtree(opt_dir, ignore_errors=True)
    os.makedirs(opt_dir, exist_ok=True)
    base_env = os.environ.copy()
    base_env.pop("PYTHONUTF8", None)
    base_env["PYTHONIOENCODING"] = "utf-8"
    base_env["_CUDA_VISIBLE_DEVICES"] = "-1" if args.cpu else "0"
    base_env.update({
        "inp_text": args.list,
        "inp_wav_dir": args.wav_dir,
        "exp_name": args.exp,
        "opt_dir": opt_dir,
        "i_part": "0",
        "all_parts": "1",
        "is_half": "True" if (args.half and not args.cpu) else "False",
        "version": "v2Pro",
        "bert_pretrained_dir": "GPT_SoVITS/pretrained_models/chinese-roberta-wwm-ext-large",
        "cnhubert_base_dir": "GPT_SoVITS/pretrained_models/chinese-hubert-base",
        "sv_path": "GPT_SoVITS/pretrained_models/sv/pretrained_eres2netv2w24s4ep4.ckpt",
        "pretrained_s2G": "GPT_SoVITS/pretrained_models/v2Pro/s2Gv2Pro.pth",
        "s2config_path": "GPT_SoVITS/configs/s2v2Pro.json",
    })

    # 1A 文本/bert
    if not args.skip_text or not os.path.exists(os.path.join(opt_dir, "2-name2text.txt")):
        run_parallel("1-get-text", "GPT_SoVITS/prepare_datasets/1-get-text.py", base_env, args.parts, opt_dir, None)
        out = []
        for i in range(args.parts):
            p = os.path.join(opt_dir, "2-name2text-%d.txt" % i)
            if os.path.exists(p):
                with open(p, "r", encoding="utf8") as f:
                    s = f.read().strip("\n")
                if s:
                    out.append(s)
                os.remove(p)
        with open(os.path.join(opt_dir, "2-name2text.txt"), "w", encoding="utf8") as f:
            f.write("\n".join(out) + "\n")
        log("2-name2text.txt 行数: %d" % (sum(x.count("\n") + 1 for x in out),))

    # 1B hubert + wav32k；然后 sv（必须在 hubert 产出 5-wav32k 之后）
    run_parallel("2-get-hubert-wav32k", "GPT_SoVITS/prepare_datasets/2-get-hubert-wav32k.py", base_env, args.parts, opt_dir, None)
    run_parallel("2-get-sv", "GPT_SoVITS/prepare_datasets/2-get-sv.py", base_env, args.parts, opt_dir, None)

    # 1C semantic
    run_parallel("3-get-semantic", "GPT_SoVITS/prepare_datasets/3-get-semantic.py", base_env, args.parts, opt_dir, None)
    s_all = os.path.join(opt_dir, "6-name2semantic.tsv")
    lines = ["item_name\tsemantic_audio"]
    for i in range(args.parts):
        p = os.path.join(opt_dir, "6-name2semantic-%d.tsv" % i)
        if os.path.exists(p):
            with open(p, "r", encoding="utf8") as f:
                s = f.read().strip("\n")
            if s:
                lines.append(s)
            os.remove(p)
    with open(s_all, "w", encoding="utf8") as f:
        f.write("\n".join(lines) + "\n")
    log("6-name2semantic.tsv 行数: %d" % (len(lines) - 1,))
    log("ALL DONE -> " + opt_dir)


if __name__ == "__main__":
    main()
