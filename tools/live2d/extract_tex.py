import sys, os, traceback

sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
import UnityPy

DATA = r'M:/若叶睦桌宠/若叶睦桌宠/若叶睦本体/若叶睦桌宠_Data'
OUT = r'M:/睦子米/tools/live2d/extract/tex'
os.makedirs(OUT, exist_ok=True)

env = UnityPy.load(DATA)
ok = 0
errs = []
for obj in env.objects:
    if obj.type.name != 'Texture2D':
        continue
    try:
        d = obj.read()
        w, h = int(d.m_Width or 0), int(d.m_Height or 0)
        if w < 512 or h < 512:
            continue
        img = d.image
        if img is None:
            errs.append((obj.path_id, w, h, 'image is None'))
            continue
        name = (getattr(d, 'm_Name', '') or ('tex' + str(obj.path_id)))
        safe = ''.join(c if c.isalnum() or c in '-_' else '_' for c in name)[:36]
        fn = '%s_%dx%d_%s.png' % (safe, w, h, obj.path_id)
        p = os.path.join(OUT, fn)
        img.convert('RGBA').save(p)
        ok += 1
        print('OK   %-52s %dx%d %dKB' % (fn, w, h, os.path.getsize(p) // 1024))
    except Exception as e:
        errs.append((obj.path_id, 0, 0, repr(e)[:120]))

print('成功 %d 张；失败 %d 张' % (ok, len(errs)))
for e in errs[:8]:
    print('  FAIL', e)
