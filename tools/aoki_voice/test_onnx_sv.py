# -*- coding: utf-8 -*-
import os, sys, numpy as np, librosa, torch, onnxruntime as ort
import torchaudio.compliance.kaldi as kaldi
from sklearn.preprocessing import normalize

MODELS = {
    "wespeaker_en": r"M:\睦子米\tts\models\spk\wespeaker_en_voxceleb_resnet34_LM.onnx",
    "wespeaker_zh": r"M:\睦子米\tts\models\spk\wespeaker_zh_cnceleb_resnet34_LM.onnx",
    "campplus": r"M:\睦子米\tts\models\spk\3dspeaker_speech_campplus_sv_zh-cn_16k-common.onnx",
}

def windows(y, win=3.0, hop=2.0, min_rms=0.01):
    n = int(16000 * win); h = int(16000 * hop)
    segs = []
    for i in range(0, max(0, len(y) - n + 1), h):
        s = y[i:i + n]
        if np.sqrt(np.mean(s ** 2)) < min_rms: continue
        segs.append(s)
    return segs

raw = r"M:\睦子米\tmp\aoki_voice\raw"
names = ["ref_hina_bili_hello.m4a", "ref_hina_greeting.m4a", "ref_hina_cold_day.m4a", "ref_rin_intro.m4a", "ref_rin_derby.m4a"]
RIN_IDX = {3, 4}
FEATS = {}
for f in names:
    y = librosa.load(os.path.join(raw, f), sr=16000, mono=True, duration=40)[0]
    segs = windows(y)
    feats = []
    for s in segs:
        fb = kaldi.fbank(torch.from_numpy(s.astype(np.float32)).unsqueeze(0), num_mel_bins=80, sample_frequency=16000, dither=0.0)
        feats.append(fb)
    FEATS[f] = torch.stack(feats)  # [W, T, 80]
    print(f, "windows", len(segs), flush=True)

for cmvn in (True, False):
    for mname, path in MODELS.items():
        sess = ort.InferenceSession(path, providers=["CPUExecutionProvider"])
        inp = sess.get_inputs()[0].name
        E = {}
        for f in names:
            F = FEATS[f]
            if cmvn:
                F = F - F.mean(1, keepdim=True)
            emb = []
            for k in range(0, len(F), 8):
                emb.append(sess.run(None, {inp: F[k:k + 8].numpy().astype(np.float32)})[0])
            E[f] = normalize(np.concatenate(emb, 0))
        hh = []; hr = []
        for i in range(len(names)):
            for j in range(i, len(names)):
                S = E[names[i]] @ E[names[j]].T
                if i == j: S = S[~np.eye(len(S), dtype=bool)]
                if j in RIN_IDX or i in RIN_IDX:
                    if i < 3 or j < 3: hr.append(S.mean())
                elif i != j: hh.append(S.mean())
        print("%-13s cmvn=%-5s Hina-Hina=%.3f  Hina-Rin=%.3f  %s" % (mname, cmvn, np.mean(hh), np.mean(hr), "OK" if np.mean(hh) > np.mean(hr) else "BAD"), flush=True)
