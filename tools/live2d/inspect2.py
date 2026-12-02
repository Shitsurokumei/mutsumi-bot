import sys, os

sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
import UnityPy

DATA = r'M:/若叶睦桌宠/若叶睦桌宠/若叶睦本体/若叶睦桌宠_Data'
env = UnityPy.load(DATA)

found = []
mb_scripts = {}
texts = []

for obj in env.objects:
    t = obj.type.name
    if t == 'TextAsset':
        try:
            d = obj.read()
            texts.append((getattr(d, 'm_Name', ''), len(getattr(d, 'm_Script', b'') or b'')))
        except Exception:
            pass
        continue
    if t == 'MonoBehaviour':
        try:
            d = obj.read()
            name = getattr(d, 'm_Name', '') or ''
            scipt = ''
            try:
                ms = d.m_Script
                if ms and getattr(ms, 'm_PathID', 0):
                    scipt = ms.read().m_ClassName
            except Exception:
                scipt = ''
            mb_scripts[scipt] = mb_scripts.get(scipt, 0) + 1
            if 'Cubism' in str(scipt):
                found.append((scipt, name, obj.path_id))
        except Exception:
            pass

print('=== TextAsset 列表 ===')
for n, s in texts:
    print('  %s  %d B' % (n, s))

print('=== MonoBehaviour 里出现过的脚本类（前 20）===')
for k, v in sorted(mb_scripts.items(), key=lambda x: -x[1])[:20]:
    print('  %-46s %d' % (k, v))

print('=== 名字/脚本里带 Cubism 的 MonoBehaviour ===')
for s, n, pid in found[:40]:
    print('  %-30s %-30s pathid=%s' % (s, n, pid))
print('  共 %d 个' % len(found))
