# 檢查用：把每張建築圖放大兩倍、畫上格線與碰撞外框（FP），輸出到 tools/ruins/preview/_fp*.jpg。用法：python -I tools/ruins/fpview.py
import os, sys
sys.argv.append('--lib')
sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import build as B
from PIL import Image, ImageDraw
Z = 2
def tile(n):
    im = B.IM[n]; w, h = im.size; s = B.FPS.get(n, 1)
    t = Image.new('RGBA', (w * Z + 30, h * Z + 30), (70, 90, 70, 255)); t.alpha_composite(im.resize((w * Z, h * Z), Image.NEAREST), (30, 0)); d = ImageDraw.Draw(t)
    for x in range(0, w, 20):
        d.line([(30 + x * Z, 0), (30 + x * Z, h * Z)], fill=(255, 255, 255, 60 if x % 100 else 150))
        if x % 40 == 0: d.text((30 + x * Z + 1, h * Z + 2), str(x), fill=(255, 255, 0))
    for y in range(0, h, 20):
        d.line([(30, y * Z), (30 + w * Z, y * Z)], fill=(255, 255, 255, 60 if y % 100 else 150))
        if y % 40 == 0: d.text((2, y * Z), str(y), fill=(255, 255, 0))
    for pol in B.FP.get(n, []): d.line([(30 + x * s * Z, y * s * Z) for x, y in pol + pol[:1]], fill=(255, 40, 40), width=3)
    for pol in B.CUT.get(n, []): d.line([(30 + x * s * Z, y * s * Z) for x, y in pol + pol[:1]], fill=(60, 255, 90), width=3)
    m = B.META[n]; d.line([(30, m['ay'] * Z), (30 + w * Z, m['ay'] * Z)], fill=(80, 160, 255), width=1)
    for i, v in enumerate(m.get('sl', [])): d.line([(30 + i * B.SLW * Z, (v + m['ay']) * Z), (30 + (i + 1) * B.SLW * Z, (v + m['ay']) * Z)], fill=(255, 230, 0), width=2)
    d.text((34, 4), n, fill=(255, 120, 120)); return t
names = [k for k, m in B.META.items() if m['kind'] == 'site' and not k.startswith('bridge') and (len(sys.argv) < 3 or k.endswith(sys.argv[1]))] + ['scaffold']   # python -I fpview.py _d ＝只看完工版
gi = 0; row = []; wsum = 0
def flush():
    global gi, row, wsum
    if not row: return
    sh = Image.new('RGB', (wsum, max(t.height for t in row)), (40, 40, 40)); x = 0
    for t in row: sh.paste(t.convert('RGB'), (x, 0)); x += t.width + 10
    sh.save(os.path.join(B.PRE, '_fp%d.jpg' % gi), quality=80); gi += 1; row = []; wsum = 0
for n in names:
    t = tile(n)
    if wsum + t.width > 2300: flush()
    row.append(t); wsum += t.width + 10
flush(); print('sheets', gi)
