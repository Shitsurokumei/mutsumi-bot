import sys, os

sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
import UnityPy
import texture2ddecoder
from PIL import Image

DATA = r'M:/若叶睦桌宠/若叶睦桌宠/若叶睦本体/若叶睦桌宠_Data'
OUT = r'M:/睦子米/tools/live2d/extract/tex'
os.makedirs(OUT, exist_ok=True)

print('decoders:', [n for n in dir(texture2ddecoder) if n.startswith('decode')])

env = UnityPy.load(DATA)
saved, skipped = [], []

def raw_bytes(d):
    b = d.image_data
    if b and len(b) > 0:
        return bytes(b)
    sd = d.m_StreamData
    p = os.path.join(DATA, os.path.basename(str(sd.path or '')))
    if not os.path.exists(p):
        return None
    with open(p, 'rb') as f:
        f.seek(int(sd.offset))
        return f.read(int(sd.size))

for obj in env.objects:
    if obj.type.name != 'Texture2D':
        continue
    d = obj.read()
    w, h = int(d.m_Width or 0), int(d.m_Height or 0)
    if w * h < 1024 * 1024:
        continue
    fmt = int(d.m_TextureFormat)
    name = (getattr(d, 'm_Name', '') or ('tex%d' % obj.path_id))
    data = raw_bytes(d)
    if not data:
        skipped.append((name, w, h, fmt, 'no data'))
        continue
    try:
        if fmt == 25:
            dec = texture2ddecoder.decode_bc7(data, w, h)
        elif fmt == 12:
            dec = texture2ddecoder.decode_bc3(data, w, h)
        elif fmt == 10:
            dec = texture2ddecoder.decode_bc1(data, w, h)
        elif fmt == 4:
            dec = data
        else:
            skipped.append((name, w, h, fmt, 'unsupported'))
            continue
        img = Image.frombytes('RGBA', (w, h), dec).transpose(Image.FLIP_TOP_BOTTOM)
        safe = ''.join(c if c.isalnum() or c in '-_' else '_' for c in name)[:24]
        fn = '%s_%dx%d_%s.png' % (safe, w, h, obj.path_id)
        p = os.path.join(OUT, fn)
        img.save(p, optimize=False)
        saved.append((fn, os.path.getsize(p) // 1024))
        print('OK  %-44s %d KB' % (fn, os.path.getsize(p) // 1024))
    except Exception as e:
        skipped.append((name, w, h, fmt, repr(e)[:60]))

print('=== 成功 %d，跳过 %d ===' % (len(saved), len(skipped)))
for s in skipped[:10]:
    print('  skip', s)
