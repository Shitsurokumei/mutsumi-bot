import sys, os, struct, json

sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
import UnityPy

DATA = r'M:/若叶睦桌宠/若叶睦桌宠/若叶睦本体/若叶睦桌宠_Data'
OUT = r'M:/睦子米/tools/live2d/extract'
os.makedirs(OUT, exist_ok=True)
os.makedirs(os.path.join(OUT, 'tex'), exist_ok=True)

env = UnityPy.load(DATA)

moc_report = []
tex_report = []

for obj in env.objects:
    t = obj.type.name
    if t == 'MonoBehaviour':
        try:
            raw = obj.get_raw_data()
        except Exception:
            continue
        if not raw or b'MOC3' not in raw:
            continue
        off = raw.find(b'MOC3')
        length = None
        if off >= 4:
            cand = struct.unpack('<I', raw[off - 4:off])[0]
            if 0 < cand <= len(raw) - off + 16:
                length = cand
        if length is None:
            length = len(raw) - off
        data = raw[off:off + length]
        fn = 'moc_%s_%d.moc3' % (obj.path_id, len(data))
        with open(os.path.join(OUT, fn), 'wb') as f:
            f.write(data)
        # moc3 头：MOC3 + 版本字节
        ver = data[4] if len(data) > 4 else -1
        moc_report.append((fn, len(data), ver))

    elif t == 'Texture2D':
        try:
            d = obj.read()
            w, h = d.m_Width, d.m_Height
            if w * h < 1024 * 1024:
                continue
            img = d.image
            if img is None:
                continue
            name = (getattr(d, 'm_Name', '') or ('tex' + str(obj.path_id)))
            safe = ''.join(c if c.isalnum() or c in '-_' else '_' for c in name)[:40]
            fn = '%s_%dx%d_%s.png' % (safe, w, h, obj.path_id)
            img.save(os.path.join(OUT, 'tex', fn))
            tex_report.append((fn, w, h, os.path.getsize(os.path.join(OUT, 'tex', fn)) // 1024))
        except Exception as e:
            pass

print('=== 导出的 moc3 ===')
for fn, size, ver in moc_report:
    print('  %-28s %8d B  version_byte=%d' % (fn, size, ver))
print('=== 导出的贴图（>=1024x1024）===')
for fn, w, h, kb in sorted(tex_report, key=lambda x: -x[3]):
    print('  %-46s %dx%d  %d KB' % (fn, w, h, kb))
print('贴图总数 %d' % len(tex_report))
