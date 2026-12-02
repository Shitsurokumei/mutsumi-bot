import sys
from collections import Counter
sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
from PIL import Image

img = Image.open(r'M:/睦子米/panel/pet/model/tex_00.png').convert('RGBA')
w, h = img.size
small = img.resize((512, 512))
cnt = Counter()
for px in small.getdata():
    r, g, b, a = px
    if a < 200:
        continue
    cnt[(r // 8 * 8, g // 8 * 8, b // 8 * 8)] += 1

total = sum(cnt.values())
print('sample opaque px:', total)
for (r, g, b), n in cnt.most_common(12):
    hexs = '#%02X%02X%02X' % (r, g, b)
    bluish = b > r + 6 and b > 180
    print('  %s  %5.1f%%  %s' % (hexs, n * 100.0 / total, 'BLUE-ish' if bluish else ''))
