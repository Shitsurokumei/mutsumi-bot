import sys, os

sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
import UnityPy

DATA = r'M:/若叶睦桌宠/若叶睦桌宠/若叶睦本体/若叶睦桌宠_Data'
env = UnityPy.load(DATA)

shown = 0
for obj in env.objects:
    if obj.type.name != 'Texture2D':
        continue
    d = obj.read()
    w, h = int(d.m_Width or 0), int(d.m_Height or 0)
    if w * h < 1024 * 1024:
        continue
    sd = d.m_StreamData
    print('name=%r %dx%d fmt=%s' % (getattr(d, 'm_Name', ''), w, h, d.m_TextureFormat))
    try:
        print('   image_data=%d  completeSize=%s' % (len(d.image_data or b''), d.m_CompleteImageSize))
    except Exception as e:
        print('   image_data err', e)
    for k in ('path', 'offset', 'size'):
        try:
            print('   stream.%-7s=%r' % (k, getattr(sd, k)))
        except Exception as e:
            print('   stream.%s -> %s' % (k, e))
    print('   exists resS:', os.path.exists(os.path.join(DATA, os.path.basename(str(getattr(sd, 'path', ''))))))
    shown += 1
    if shown >= 4:
        break
