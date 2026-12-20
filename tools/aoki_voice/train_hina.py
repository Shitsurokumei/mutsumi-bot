# -*- coding: utf-8 -*-
"""GPT-SoVITS v2Pro 训练编排：先 SoVITS(s2_train.py)，再 GPT(s1_train.py)"""
import os, sys, json, argparse, subprocess, time, shutil

ROOT = r"M:\睦子米"
TTS = os.path.join(ROOT, "tts")
PY = os.path.join(TTS, "runtime", "python.exe")
GSV = os.path.join(TTS, "GPT_SoVITS")
CFG_DIR = os.path.join(ROOT, "tmp", "aoki_voice", "configs")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--exp", default="Hina")
    ap.add_argument("--save-name", default="Hina")
    ap.add_argument("--s2-epochs", type=int, default=10)
    ap.add_argument("--s1-epochs", type=int, default=15)
    ap.add_argument("--s2-batch", type=int, default=4)
    ap.add_argument("--s1-batch", type=int, default=4)
    ap.add_argument("--s2-save-dir", default=os.path.join(TTS, "SoVITS_weights_v2Pro"))
    ap.add_argument("--s1-save-dir", default=os.path.join(TTS, "GPT_weights_v2Pro"))
    ap.add_argument("--s2-every", type=int, default=1)
    ap.add_argument("--s1-every", type=int, default=1)
    ap.add_argument("--fp16", action="store_true")
    ap.add_argument("--skip-s2", action="store_true")
    ap.add_argument("--skip-s1", action="store_true")
    ap.add_argument("--cpu", action="store_true")
    ap.add_argument("--s2-only-test", action="store_true")
    args = ap.parse_args()

    os.makedirs(CFG_DIR, exist_ok=True)
    os.makedirs(args.s2_save_dir, exist_ok=True)
    os.makedirs(args.s1_save_dir, exist_ok=True)
    exp_dir = os.path.join(TTS, "logs", args.exp)
    if not os.path.isdir(exp_dir):
        raise SystemExit("找不到实验目录: " + exp_dir)
    for f in ("2-name2text.txt", "6-name2semantic.tsv"):
        if not os.path.isfile(os.path.join(exp_dir, f)):
            raise SystemExit("缺少预处理文件: " + f)
    os.makedirs(os.path.join(exp_dir, "logs_s2_v2Pro"), exist_ok=True)

    env = os.environ.copy()
    env.pop("PYTHONUTF8", None)
    env["PYTHONIOENCODING"] = "utf-8"
    env["_CUDA_VISIBLE_DEVICES"] = "-1" if args.cpu else "0"
    env["TORCH_FORCE_NO_WEIGHTS_ONLY_LOAD"] = "1"

    # ---------- SoVITS (s2) ----------
    with open(os.path.join(GSV, "configs", "s2v2Pro.json"), "r", encoding="utf-8") as f:
        s2 = json.load(f)
    s2["train"]["batch_size"] = args.s2_batch
    s2["train"]["epochs"] = args.s2_epochs
    s2["train"]["fp16_run"] = bool(args.fp16 and not args.cpu)
    s2["train"]["pretrained_s2G"] = os.path.join(GSV, "pretrained_models", "v2Pro", "s2Gv2Pro.pth")
    s2["train"]["pretrained_s2D"] = os.path.join(GSV, "pretrained_models", "v2Pro", "s2Dv2Pro.pth")
    s2["train"]["if_save_latest"] = False
    s2["train"]["if_save_every_weights"] = True
    s2["train"]["save_every_epoch"] = args.s2_every
    s2["train"]["gpu_numbers"] = "0"
    s2["train"]["grad_ckpt"] = False
    s2["model"]["version"] = "v2Pro"
    s2["data"]["exp_dir"] = exp_dir
    s2["s2_ckpt_dir"] = exp_dir
    s2["save_weight_dir"] = args.s2_save_dir
    s2["name"] = args.save_name
    s2["version"] = "v2Pro"
    s2_cfg = os.path.join(CFG_DIR, args.exp + "_s2.json")
    with open(s2_cfg, "w", encoding="utf-8") as f:
        json.dump(s2, f, ensure_ascii=True, indent=1)

    if not args.skip_s2:
        # 清理旧检查点？仅当从 epoch 1 重新训练时（s2_train 会从 G_*.pth 续训）
        t0 = time.time()
        print("[train] SoVITS 开始 epochs=%d batch=%d fp16=%s" % (args.s2_epochs, args.s2_batch, s2["train"]["fp16_run"]), flush=True)
        r = subprocess.run([PY, "-s", "GPT_SoVITS/s2_train.py", "--config", s2_cfg], cwd=TTS, env=env)
        print("[train] SoVITS exit=%d %.1fs" % (r.returncode, time.time() - t0), flush=True)
        if r.returncode != 0:
            raise SystemExit("SoVITS 训练失败")

    # ---------- GPT (s1) ----------
    if args.skip_s1 or args.s2_only_test:
        print("[train] 跳过 GPT 训练", flush=True)
        return
    import yaml
    with open(os.path.join(GSV, "configs", "s1longer-v2.yaml"), "r", encoding="utf-8") as f:
        s1 = yaml.load(f, Loader=yaml.FullLoader)
    s1["train"]["batch_size"] = args.s1_batch
    s1["train"]["epochs"] = args.s1_epochs
    s1["train"]["precision"] = "32" if args.cpu else "16-mixed"
    s1["train"]["save_every_n_epoch"] = args.s1_every
    s1["train"]["if_save_every_weights"] = True
    s1["train"]["if_save_latest"] = False
    s1["train"]["if_dpo"] = False
    s1["train"]["half_weights_save_dir"] = args.s1_save_dir
    s1["train"]["exp_name"] = args.save_name
    s1["pretrained_s1"] = os.path.join(GSV, "pretrained_models", "s1v3.ckpt")
    s1["train_semantic_path"] = os.path.join(exp_dir, "6-name2semantic.tsv")
    s1["train_phoneme_path"] = os.path.join(exp_dir, "2-name2text.txt")
    s1["output_dir"] = os.path.join(exp_dir, "logs_s1_v2Pro")
    os.makedirs(s1["output_dir"], exist_ok=True)
    s1_cfg = os.path.join(CFG_DIR, args.exp + "_s1.yaml")
    with open(s1_cfg, "w", encoding="utf-8") as f:
        yaml.safe_dump(s1, f, allow_unicode=False, sort_keys=False)
    t0 = time.time()
    print("[train] GPT 开始 epochs=%d batch=%d precision=%s" % (args.s1_epochs, args.s1_batch, s1["train"]["precision"]), flush=True)
    env2 = env.copy(); env2["hz"] = "25hz"
    r = subprocess.run([PY, "-s", "GPT_SoVITS/s1_train.py", "--config_file", s1_cfg], cwd=TTS, env=env2)
    print("[train] GPT exit=%d %.1fs" % (r.returncode, time.time() - t0), flush=True)
    if r.returncode != 0:
        raise SystemExit("GPT 训练失败")
    print("[train] ALL DONE", flush=True)


if __name__ == "__main__":
    main()
