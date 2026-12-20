# -*- coding: utf-8 -*-
import os, sys, time, numpy as np, librosa, torch
from transformers import WavLMForXVector, AutoFeatureExtractor
from sklearn.preprocessing import normalize
from sklearn.cluster import KMeans

MODEL_DIR = r"M:\睦子米\tts\models\wavlm-base-plus-sv"
dev = "cpu"
fe = AutoFeatureExtractor.from_pretrained(MODEL_DIR)
model = WavLMForXVector.from_pretrained(MODEL_DIR).to(dev).eval()

def embed_segs(segs, bs=8):
    out = []
    for i in range(0, len(segs), bs):
        batch = segs[i:i + bs]
        inp = fe(batch, sampling_rate=16000, return_tensors="pt", padding=True)
        inp = {k: v.to(dev) for k, v in inp.items()}
        with torch.no_grad():
            e = model(**inp).embeddings.cpu().numpy()
        out.append(e)
    return normalize(np.concatenate(out, 0)) if out else np.zeros((0, 512), dtype=np.float32)

def windows(y, win=2.0, hop=1.0, min_rms=0.008):
    n = int(16000 * win); h = int(16000 * hop)
    segs = []; times = []
    for i in range(0, max(0, len(y) - n + 1), h):
        s = y[i:i + n]
        if np.sqrt(np.mean(s ** 2)) < min_rms: continue
        segs.append(s); times.append(i / 16000.0)
    return segs, times

def cos(a, b): return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9))

if __name__ == "__main__":
    raw = r"M:\睦子米\tmp\aoki_voice\raw"
    names = ["ref_hina_bili_hello.m4a", "ref_hina_greeting.m4a", "ref_hina_cold_day.m4a", "ref_rin_kanji.m4a"]
    E = {}
    for f in names:
        y = librosa.load(os.path.join(raw, f), sr=16000, mono=True)[0]
        t = time.time(); segs, _ = windows(y)
        E[f] = embed_segs(segs)
        print("%-28s %.1fs windows=%d" % (f, time.time() - t, len(segs)))
    print("mean cross cosine:")
    for i in range(4):
        for j in range(i, 4):
            a, b = names[i], names[j]
            S = E[a] @ E[b].T
            if i == j: S = S[~np.eye(len(S), dtype=bool)]
            print("%-26s x %-26s mean=%.3f p90=%.3f" % (a[:24], b[:24], S.mean(), np.percentile(S, 90)))
    # 聚类试点
    y = librosa.load(os.path.join(raw, "hinarin_radio_23_p01.m4a"), sr=16000, mono=True, offset=0, duration=180)[0]
    segs, T = windows(y, win=2.0, hop=1.0)
    t = time.time(); R = embed_segs(segs); print("radio windows %d in %.1fs" % (len(R), time.time() - t))
    hc = normalize(np.concatenate([E[names[0]], E[names[1]], E[names[2]]], 0)).mean(0)
    rc = normalize(E[names[3]]).mean(0)
    print("ref cos(hina,rin)=%.3f" % cos(hc, rc))
    km = KMeans(n_clusters=2, n_init=10, random_state=0).fit(R)
    c0 = normalize(R[km.labels_ == 0]).mean(0); c1 = normalize(R[km.labels_ == 1]).mean(0)
    s0, s1 = cos(c0, hc), cos(c1, hc)
    print("cluster0 n=%d cos_hina=%.3f | cluster1 n=%d cos_hina=%.3f" % ((km.labels_ == 0).sum(), s0, (km.labels_ == 1).sum(), s1))
    hina_lab = 0 if s0 >= s1 else 1
    line = []
    for i in range(len(T)):
        line.append("H" if km.labels_[i] == hina_lab else "R")
    print("timeline(1s):\n" + "".join(line))
    sh = R @ hc; sr = R @ rc
    for lab in (0, 1):
        m = km.labels_ == lab
        print("cluster %d: sim_hina %.3f±%.3f  sim_rin %.3f±%.3f n=%d" % (lab, sh[m].mean(), sh[m].std(), sr[m].mean(), sr[m].std(), m.sum()))
