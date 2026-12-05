"""總覽圖。
物件: python -I contact_sheet.py out.png a.png b.png ...        （自動排兩列）
怪物: python -I contact_sheet.py --chars out.png dirA dirB ...    （每個資料夾內需有 8 張 <方向>.png，每隻一列）"""
import sys
import os
from PIL import Image

BG = (48, 42, 48, 255)
DIRS = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']
args = sys.argv[1:]

if args[0] == '--chars':
    out, folders = args[1], args[2:]
    rows = [[Image.open(os.path.join(f, d + '.png')).convert('RGBA') for d in DIRS] for f in folders]
    cw = max(r[0].width for r in rows)
    sh = Image.new('RGBA', (cw * 8, sum(r[0].height for r in rows)), BG)
    y = 0
    for r in rows:
        for i, im in enumerate(r):
            sh.alpha_composite(im, (i * cw + (cw - im.width) // 2, y))
        y += r[0].height
else:
    out, files = args[0], args[1:]
    ims = [Image.open(f).convert('RGBA') for f in files]
    half = (len(ims) + 1) // 2
    rows = [ims[:half], ims[half:]]
    gap = 10
    W = max(sum(i.width for i in r) + gap * (len(r) + 1) for r in rows if r)
    H = sum(max((i.height for i in r), default=0) for r in rows) + gap * 3
    sh = Image.new('RGBA', (W, H), BG)
    y = gap
    for r in rows:
        x = gap
        rh = max((i.height for i in r), default=0)
        for im in r:
            sh.alpha_composite(im, (x, y + rh - im.height))  # 底部對齊
            x += im.width + gap
        y += rh + gap
sh.save(out)
print('saved', out, sh.size)
