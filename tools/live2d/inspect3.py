import sys

sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
import UnityPy

DATA = r'M:/若叶睦桌宠/若叶睦桌宠/若叶睦本体/若叶睦桌宠_Data'
env = UnityPy.load(DATA)

hits = []
jsons = []
for obj in env.objects:
    try:
        raw = obj.get_raw_data()
    except Exception:
        continue
    if not raw:
        continue
    name = ''
    try:
        d = obj.read()
        name = getattr(d, 'm_Name', '') or ''
    except Exception:
        pass
    if b'MOC3' in raw:
        i = raw.find(b'MOC3')
        hits.append((obj.type.name, name, len(raw), i, obj.path_id))
    if b'"Version"' in raw and b'"FileReferences"' in raw:
        jsons.append((obj.type.name, name, len(raw), obj.path_id))

print('=== 含 MOC3 魔数的对象 ===')
for t, n, size, off, pid in hits:
    print('  type=%-16s name=%-24s size=%9d off=%d pathid=%s' % (t, n, size, off, pid))
print('  共 %d 个' % len(hits))

print('=== 像 model3.json 的对象 ===')
for t, n, size, pid in jsons:
    print('  type=%-16s name=%-24s size=%7d pathid=%s' % (t, n, size, pid))
print('  共 %d 个' % len(jsons))
