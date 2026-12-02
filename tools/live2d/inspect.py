import sys, os, json

sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
import UnityPy

DATA = r'M:/若叶睦桌宠/若叶睦桌宠/若叶睦本体/若叶睦桌宠_Data'

env = UnityPy.load(DATA)
counts, texts, tex = {}, [], []
for obj in env.objects:
    t = obj.type.name
    counts[t] = counts.get(t, 0) + 1
    if t == 'TextAsset':
        try:
            d = obj.read()
            name = getattr(d, 'm_Name', '') or ''
            raw = getattr(d, 'm_Script', None)
            if raw is None:
                raw = getattr(d, 'script', b'')
            n = len(raw) if hasattr(raw, '__len__') else 0
            texts.append((name, n))
        except Exception:
            pass
    elif t == 'Texture2D':
        try:
            d = obj.read()
            tex.append((d.m_Name, d.m_Width, d.m_Height))
        except Exception:
            pass

print('=== 对象类型统计 ===')
for k, v in sorted(counts.items(), key=lambda x: -x[1])[:12]:
    print('  %-24s %d' % (k, v))

keys = ('.moc3', '.model3.json', '.model.json', '.motion3.json', '.physics3.json',
        '.exp3.json', '.pose3.json', '.cdi3.json', '.userdata3.json')
print('=== TextAsset 总数 %d，其中 Live2D 相关 ===' % len(texts))
for name, n in texts:
    low = name.lower()
    if low.endswith(keys) or 'moc' in low or 'live2d' in low:
        print('  %-42s %8d B' % (name, n))

print('=== 贴图（按面积前 12）===')
for name, w, h in sorted(tex, key=lambda x: -(x[1] * x[2]))[:12]:
    print('  %-42s %dx%d' % (name, w, h))
print('=== 贴图总数 %d ===' % len(tex))
