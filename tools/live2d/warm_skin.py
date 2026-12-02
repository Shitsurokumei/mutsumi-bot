import sys
sys.path.insert(0, r'M:/睦子米/tools/live2d/pylib')
from PIL import Image

SRC = r'M:/睦子米/panel/pet/model/tex_00.png'
DST = r'M:/睦子米/panel/pet/model/tex_00_warm.png'

img = Image.open(SRC).convert('RGBA')
px = img.load()
w, h = img.size
changed = 0
for y in range(h):
    for x in range(w):
        r, g, b, a = px[x, y]
        if a == 0:
            continue
        d = b - r
        # 只处理“偏蓝的浅色”：蓝比红高 12 以上、亮度足够、不是强色
        if d >= 12 and b >= 185 and (b - g) <= 45 and r >= 150:
            r2 = min(255, int(r + d * 1.15))
            g2 = min(255, int(g + d * 0.25))
            b2 = max(0, int(b - d * 1.30))
            px[x, y] = (r2, g2, b2, a)
            changed += 1

img.save(DST, 'PNG')
print('changed pixels:', changed, 'of', w * h)
print('out:', DST)
