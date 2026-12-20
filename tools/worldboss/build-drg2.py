# 古龍 v2（八方向）的動作圖：PixelLab 角色 0774e7f1（素材包/世界BOSS/drg/Idle）→ assets/v2/wb/drg2_<動作>.png
#   每張：列＝方向（下、右下、右、右上、上；左邊三個方向在遊戲裡水平翻轉），欄＝幀。所有動作同一個圖格大小，左右對稱裁切（翻轉後錨點不變）。
#   python -I tools/worldboss/build-drg2.py 素材包/世界BOSS/drg/Idle assets/v2/wb
import sys, os, json
from PIL import Image
src, out = sys.argv[1], sys.argv[2]
DIRS = ['south', 'south-east', 'east', 'north-east', 'north']
ACTS = ['idle', 'walk', 'claw', 'tail', 'breath', 'roar', 'wing', 'pounce', 'hurt', 'death']
# v2.1（2026-12-20）：吐息動作原本把火焰畫在 256 圖格裡，噴出去就被圖格切掉。現在把火焰從身體拿掉（只留張嘴、蓄力發光的身體），
#   火焰改由用戶端從「嘴」的位置另外畫（fx_jet，任何長度、任何角度都不會被切）。MOUTH＝噴火那幾幀火焰出口在 256 圖格裡的位置（人工量的）
MOUTH = {'south': (106, 174), 'south-east': (196, 197), 'east': (228, 173), 'north-east': (228, 136), 'north': (150, 76)}
FIRE = {'south': (0, 0, 112, 256, 176), 'south-east': (196, 185, 256, 256, 0), 'east': (226, 150, 256, 200, 0), 'north-east': (226, 115, 256, 165, 0), 'north': (60, 0, 190, 80, 0)}
from PIL import ImageFilter
def unfire(d, ims):
    """火焰所在的方框裡：橘／黃／白的像素一律拿掉，紅的只拿掉身體輪廓（蓄力最後一幀＋收招幀）以外的；再清掉身體外面零散的火星"""
    ref = Image.new('L', (256, 256))
    for k in ((0, 1, 7) if d == 'north' else (3, 7)): ref.paste(255, mask=ims[k].split()[3].point(lambda v: 255 if v else 0))
    ref = ref.filter(ImageFilter.MaxFilter(5)); rp = ref.load()
    x0, y0, x1, y1, ys = FIRE[d]; y0 = max(y0, ys)
    out = []
    for k, im in enumerate(ims):
        if k < (2 if d == 'north' else 4): out.append(im); continue
        im = im.copy(); px = im.load()
        for y in range(y0, y1):
            for x in range(x0, x1):
                r, g, b, a = px[x, y]
                if not a: continue
                if (r > 180 and g > 100) or (r > 110 and r > g + 40 and not rp[x, y]): px[x, y] = (0, 0, 0, 0)
        # 身體外面、不到 40 點的碎塊（火星、滴下來的火）
        A = im.split()[3]; ap = A.load(); seen = set()
        for y in range(256):
            for x in range(256):
                if not ap[x, y] or rp[x, y] or (x, y) in seen: continue
                st = [(x, y)]; seen.add((x, y)); comp = []; touch = False
                while st:
                    q = st.pop(); comp.append(q)
                    for dx in (-1, 0, 1):
                        for dy in (-1, 0, 1):
                            w = (q[0] + dx, q[1] + dy)
                            if 0 <= w[0] < 256 and 0 <= w[1] < 256 and ap[w] and w not in seen:
                                if rp[w]: touch = True; continue
                                seen.add(w); st.append(w)
                if len(comp) < 40 and not touch:
                    for q in comp: px[q] = (0, 0, 0, 0)
        out.append(im)
    return out
fr = {}
L = T = 999; R = B = 0
for a in ACTS:
    rows = []
    for d in DIRS:
        p = os.path.join(src, 'animations', a, d)
        if not os.path.isdir(p): continue
        ims = [Image.open(os.path.join(p, f)).convert('RGBA') for f in sorted(os.listdir(p))]
        if a == 'breath': ims = unfire(d, ims)
        for im in ims:
            assert im.size == (256, 256), im.size
            bb = im.getbbox()
            if bb: L, T, R, B = min(L, bb[0]), min(T, bb[1]), max(R, bb[2]), max(B, bb[3])
        rows.append(ims)
    fr[a] = rows
# 每一幀各自裁掉透明邊（省下載與記憶體），記下在 256 圖格裡的位置；同一個方向排一列。顏色減到 160 色以內（像素圖本來就不多色，沒有混色）
meta = {'cell': 256, 'ax': 128, 'ay': 0, 'f': {}}
bots = [im.getbbox()[3] for im in fr['idle'][0]]
meta['ay'] = sorted(bots)[len(bots) // 2] - 10   # 腳底：待機朝下那一列最低不透明處的中位數，往上 10
tot = 0
for a, rows in fr.items():
    cells = []; W = 0; H = 0; y = 0
    for r in rows:
        x = 0; rh = 0; line = []
        for im in r:
            bb = im.getbbox(); c = im.crop(bb); line.append([x, y, c.width, c.height, bb[0], bb[1], c]); x += c.width; rh = max(rh, c.height)
        W = max(W, x); y += rh; cells.append(line)
    H = y
    sh = Image.new('RGBA', (W, H))
    for line in cells:
        for q in line: sh.alpha_composite(q[6], (q[0], q[1]))
    q8 = sh.quantize(colors=160, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    q8.save(os.path.join(out, 'drg2_' + a + '.png'), optimize=True)
    meta['f'][a] = [[q[:6] for q in line] for line in cells]; tot += W * H
meta['mouth'] = [[MOUTH[d][0] - meta['ax'], MOUTH[d][1] - meta['ay']] for d in DIRS] # 嘴（火焰出口）相對腳底錨點，依列（下、右下、右、右上、上）
open(os.path.join(out, 'drg2.json'), 'w').write(json.dumps(meta, separators=(',', ':')))
print('解碼後約', round(tot * 4 / 1048576, 1), 'MB')
