# -*- coding: utf-8 -*-
import os, sys, time, numpy as np, librosa, torch
TTS = r"M:\睦子米\tts"
os.chdir(TTS); sys.path.insert(0, TTS); sys.path.insert(0, os.path.join(TTS, "GPT_SoVITS"))
from GPT_SoVITS.sv import SV
from GPT_SoVITS.eres2net import kaldi as Kaldi
from sklearn.cluster import KMeans
from sklearn.preprocessing import normalize

sv = SV("cpu", False)
model = sv.embedding_model

def load16k(path, offset=0.0, duration=None):
    return librosa.load(path, sr=16000, mono=True, offset=offset, duration=duration)[0]

def embed_batch(segs):
    feats = [Kaldi.fbank(torch.from_numpy(s.astype(np.float32)).unsqueeze(0), num_mel_bins=80, sample_frequency=16000, dither=0) for s in segs]
    x = torch.stack(feats)
    with torch.no_grad():
        e = model.forward(x).cpu().numpy()
    return normalize(e)

def windows(y, win=2.0, hop=1.0, min_rms=0.008):
    n = int(16000 * win); h = int(16000 * hop)
    segs = []; times = []
    for i in range(0, max(0, len(y) - n + 1), h):
        seg = y[i:i + n]
        if np.sqrt(np.mean(seg ** 2)) < min_rms: continue
        segs.append(seg); times.append(i / 16000.0)
    return segs, times

def ref_centroid(files):
    allE = []
    for f in files:
        y = load16k(f)
        segs, t = windows(y)
        for k in range(0, len(segs), 32):
            allE.append(embed_batch(segs[k:k + 32]))
    return normalize(np.concatenate(allE, 0)).mean(0)

def cos(a, b): return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9))

raw = r"M:\睦子米\tmp\aoki_voice\raw"
t0 = time.time()
hc = ref_centroid([os.path.join(raw, x) for x in ["ref_hina_bili_hello.m4a", "ref_hina_greeting.m4a", "ref_hina_cold_day.m4a"]])
rc = ref_centroid([os.path.join(raw, "ref_rin_kanji.m4a")])
print("refs done %.1fs  cos(hina,rin)=%.3f" % (time.time() - t0, cos(hc, rc)))
y = load16k(os.path.join(raw, "hinarin_radio_23_p01.m4a"), 0, 150)
segs, T = windows(y)
E = np.concatenate([embed_batch(segs[k:k + 32]) for k in range(0, len(segs), 32)], 0)
print("windows", len(E), "emb dim", E.shape[1])
km = KMeans(n_clusters=2, n_init=10, random_state=0).fit(E)
c0 = normalize(E[km.labels_ == 0]).mean(0); c1 = normalize(E[km.labels_ == 1]).mean(0)
s0, s1 = cos(c0, hc), cos(c1, hc)
print("cluster0 n=%d cos_hina=%.3f | cluster1 n=%d cos_hina=%.3f" % ((km.labels_ == 0).sum(), s0, (km.labels_ == 1).sum(), s1))
hina_lab = 0 if s0 >= s1 else 1
line = []
for i in range(0, len(T), 2):
    labs = km.labels_[i:i + 2]
    h = int(np.sum(labs == hina_lab)); r = len(labs) - h
    line.append("H" if h >= 1 and r == 0 else ("R" if r >= 1 and h == 0 else "~"))
print("timeline(2s):")
print("".join(line))
sh = E @ hc; sr = E @ rc
for lab in (0, 1):
    m = km.labels_ == lab
    print("cluster %d: sim_hina %.3f±%.3f  sim_rin %.3f±%.3f  n=%d" % (lab, sh[m].mean(), sh[m].std(), sr[m].mean(), sr[m].std(), m.sum()))
print("total %.1fs" % (time.time() - t0))
