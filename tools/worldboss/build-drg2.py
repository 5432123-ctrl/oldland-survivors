# 古龍 v2（八方向）的動作圖：PixelLab 角色 0774e7f1（素材包/世界BOSS/drg/Idle）→ assets/v2/wb/drg2_<動作>.png
#   每張：列＝方向（下、右下、右、右上、上；左邊三個方向在遊戲裡水平翻轉），欄＝幀。所有動作同一個圖格大小，左右對稱裁切（翻轉後錨點不變）。
#   python -I tools/worldboss/build-drg2.py 素材包/世界BOSS/drg/Idle assets/v2/wb
import sys, os, json
from PIL import Image
src, out = sys.argv[1], sys.argv[2]
DIRS = ['south', 'south-east', 'east', 'north-east', 'north']
ACTS = ['idle', 'walk', 'claw', 'tail', 'breath', 'roar', 'wing', 'pounce', 'hurt', 'death']
fr = {}
L = T = 999; R = B = 0
for a in ACTS:
    rows = []
    for d in DIRS:
        p = os.path.join(src, 'animations', a, d)
        if not os.path.isdir(p): continue
        ims = [Image.open(os.path.join(p, f)).convert('RGBA') for f in sorted(os.listdir(p))]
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
open(os.path.join(out, 'drg2.json'), 'w').write(json.dumps(meta, separators=(',', ':')))
print('解碼後約', round(tot * 4 / 1048576, 1), 'MB')
