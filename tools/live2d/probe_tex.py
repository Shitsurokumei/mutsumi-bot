import sys

sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
import UnityPy

DATA = r'M:/若叶睦桌宠/若叶睦桌宠/若叶睦本体/若叶睦桌宠_Data'
env = UnityPy.load(DATA)

rows = []
for obj in env.objects:
    if obj.type.name != 'Texture2D':
        continue
    try:
        d = obj.read()
        w, h = int(d.m_Width or 0), int(d.m_Height or 0)
        if w < 1024 or h < 1024:
            continue
        raw = d.m_TextureImageData
        fmt = d.m_TextureFormat
        size = len(raw) if raw is not None else 0
        rows.append((getattr(d, 'm_Name', '') or '', w, h, str(fmt), size, obj.path_id))
    except Exception as e:
        rows.append(('ERR ' + repr(e)[:60], 0, 0, '', 0, obj.path_id))

for name, w, h, fmt, size, pid in sorted(rows, key=lambda x: -x[4])[:20]:
    print('%-30s %5dx%-5d fmt=%-14s data=%9d  raw_expected=%9d  pid=%s' % (
        name[:30], w, h, fmt, size, w * h * 4, pid))
print('总计 %d 张（>=1024）' % len(rows))
