# 古龍動作預覽：python -I drg-preview.py <解壓後的 state 資料夾> <動作> <輸出.png>（5 方向 × 幀）
import sys, os
from PIL import Image
src, act, out = sys.argv[1], sys.argv[2], sys.argv[3]
dirs = ['south', 'south-east', 'east', 'north-east', 'north']
rows = []
for d in dirs:
    p = os.path.join(src, 'animations', act, d)
    if not os.path.isdir(p): continue
    fs = sorted(os.listdir(p)); rows.append([Image.open(os.path.join(p, f)).convert('RGBA') for f in fs])
w = max(len(r) for r in rows); cw = max(i.width for r in rows for i in r); ch = max(i.height for r in rows for i in r)
s = 0.5
sheet = Image.new('RGBA', (int(w * cw * s), int(len(rows) * ch * s)), (40, 30, 34, 255))
for y, r in enumerate(rows):
    for x, im in enumerate(r):
        im2 = im.resize((int(im.width * s), int(im.height * s)), Image.NEAREST)
        sheet.alpha_composite(im2, (int(x * cw * s), int(y * ch * s)))
sheet.save(out); print(out, sheet.size, [len(r) for r in rows])
