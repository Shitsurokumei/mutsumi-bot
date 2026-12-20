# -*- coding: utf-8 -*-
import os, sys, numpy as np, librosa, torch, onnxruntime as ort
import torchaudio.compliance.kaldi as kaldi
from sklearn.preprocessing import normalize
from sklearn.cluster import KMeans

MODEL = r"M:\睦子米\tts\models\spk\wespeaker_en_voxceleb_resnet34_LM.onnx"
sess = ort.InferenceSession(MODEL, providers=["CPUExecutionProvider"])
INP = sess.get_inputs()[0].name

def feats_for(segs):
    out = []
    for s in segs:
        fb = kaldi.fbank(torch.from_numpy(s.astype(np.float32)).unsqueeze(0), num_mel_bins=80, sample_frequency=16000, dither=0.0)
        out.append(fb)
    if not out: return np.zeros((0, 0, 80), dtype=np.float32)
    F = torch.stack(out)
    F = F - F.mean(1, keepdim=True)
    return F.numpy().astype(np.float32)

def embed_segs(segs):
    F = feats_for(segs)
    if len(F) == 0: return np.zeros((0, 256), dtype=np.float32)
    out = []
    for k in range(0, len(F), 16):
        out.append(sess.run(None, {INP: F[k:k + 16]})[0])
    return normalize(np.concatenate(out, 0))

def windows(y, win=2.0, hop=1.0, min_rms=0.008):
    n = int(16000 * win); h = int(16000 * hop)
    segs = []; times = []
    for i in range(0, max(0, len(y) - n + 1), h):
        s = y[i:i + n]
        if np.sqrt(np.mean(s ** 2)) < min_rms: continue
        segs.append(s); times.append(i / 16000.0)
    return segs, times

def cos(a, b): return float(np.dot(a, b) / (np.linalg.norm(a) * np.linalg.norm(b) + 1e-9))

raw = r"M:\睦子米\tmp\aoki_voice\raw"
def ref_centroid(files):
    allE = []
    for f in files:
        y = librosa.load(f, sr=16000, mono=True, duration=45)[0]
        segs, _ = windows(y, 2.0, 1.0, 0.005)
        allE.append(embed_segs(segs))
    return normalize(np.concatenate(allE, 0)).mean(0)

hc = ref_centroid([os.path.join(raw, x) for x in ["ref_hina_bili_hello.m4a", "ref_hina_greeting.m4a", "ref_hina_cold_day.m4a"]])
rc = ref_centroid([os.path.join(raw, x) for x in ["ref_rin_intro.m4a", "ref_rin_derby.m4a"]])
print("ref centroids: cos(hina,rin)=%.3f" % cos(hc, rc))

for (off, dur) in [(0, 180), (1800, 180)]:
    y = librosa.load(os.path.join(raw, "hinarin_radio_23_p01.m4a"), sr=16000, mono=True, offset=off, duration=dur)[0]
    segs, T = windows(y, 2.0, 1.0)
    R = embed_segs(segs)
    # 先用参考质心做二分类（余弦最近质心），看是否比 kmeans 稳
    sh = R @ hc; sr = R @ rc
    ref_labels = (sh >= sr).astype(int)  # 1=Hina
    # kmeans
    km = KMeans(n_clusters=2, n_init=10, random_state=0).fit(R)
    c0 = normalize(R[km.labels_ == 0]).mean(0); c1 = normalize(R[km.labels_ == 1]).mean(0)
    hina_cluster = 0 if cos(c0, hc) >= cos(c1, hc) else 1
    km_hina = (km.labels_ == hina_cluster).astype(int)
    agree = float((ref_labels == km_hina).mean())
    print("\n[%d-%ds] windows=%d  ref: H=%d R=%d   kmeans-agree=%.2f  mean_margin(hina_sim-rin_sim)=%.3f  frac_margin>0.05=%.2f" % (
        off, off + dur, len(R), ref_labels.sum(), len(R) - ref_labels.sum(), agree,
        (sh - sr).mean(), float(((sh - sr) > 0.05).mean())))
    print("ref timeline(1s): " + "".join("H" if v else "R" for v in ref_labels))
    print("km  timeline(1s): " + "".join("H" if v else "R" for v in km_hina))
