import sys

sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
import UnityPy

DATA = r'M:/若叶睦桌宠/若叶睦桌宠/若叶睦本体/若叶睦桌宠_Data'
env = UnityPy.load(DATA)

for obj in env.objects:
    if obj.type.name != 'Texture2D':
        continue
    d = obj.read()
    print('type:', type(d).__name__)
    attrs = [a for a in dir(d) if not a.startswith('__')]
    print('attrs:', ', '.join(attrs[:40]))
    for k in ('m_Name', 'm_Width', 'm_Height', 'm_TextureFormat', 'image_data', 'm_TextureImageData'):
        try:
            v = getattr(d, k)
            if isinstance(v, (bytes, bytearray)):
                print('  %s = <%d bytes>' % (k, len(v)))
            else:
                print('  %s = %r' % (k, v))
        except Exception as e:
            print('  %s -> %s' % (k, repr(e)[:80]))
    print('--- full dump keys ---')
    try:
        dd = d.read_typetree()
        print(list(dd.keys())[:30])
    except Exception as e:
        print('typetree fail', repr(e)[:80])
    break
