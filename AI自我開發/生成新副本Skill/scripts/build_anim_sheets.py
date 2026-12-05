"""從 PixelLab 角色 ZIP 解壓後的狀態資料夾（例如 x/Idle）產生：
  - 預覽-<動作>.png：8 方向 × 全部格（縮 75%）
  - <怪名>-遊戲格式-<格>格.png：列 = 動作×8 方向（idle, walk, attack, hurt, death；
    方向 下、左下、左、左上、上、右上、右、右下），欄 = 格
用法: python -I build_anim_sheets.py <state資料夾> <輸出資料夾> <怪名>"""
import sys
import os
import glob
from PIL import Image

state, out, name = sys.argv[1], sys.argv[2], sys.argv[3]
DIRS = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']
ANIMS = ['idle', 'walk', 'attack', 'hurt', 'death']
os.makedirs(out, exist_ok=True)


def frames(a, d):
    return [Image.open(f).convert('RGBA') for f in sorted(glob.glob(os.path.join(state, 'animations', a, d, '*.png')))]


have = [a for a in ANIMS if os.path.isdir(os.path.join(state, 'animations', a))]
missing = [(a, d) for a in have for d in DIRS if not frames(a, d)]
if missing:
    print('MISSING directions:', missing)

C = max(f.width for a in have for d in DIRS for f in frames(a, d)[:1])
ncol = max(len(frames(a, d)) for a in have for d in DIRS)

for a in have:
    rows = [frames(a, d) for d in DIRS]
    n = max(len(r) for r in rows)
    sh = Image.new('RGBA', (C * n, C * 8), (40, 38, 48, 255))
    for y, r in enumerate(rows):
        for x, im in enumerate(r):
            sh.alpha_composite(im, (x * C, y * C))
    sh = sh.resize((sh.width * 3 // 4, sh.height * 3 // 4), Image.Resampling.NEAREST)
    sh.save(os.path.join(out, f'預覽-{a}.png'))
    print(a, 'frames per dir:', [len(r) for r in rows])

game = Image.new('RGBA', (C * ncol, C * 8 * len(have)), (0, 0, 0, 0))
for ai, a in enumerate(have):
    for di, d in enumerate(DIRS):
        for fi, im in enumerate(frames(a, d)):
            game.alpha_composite(im, (fi * C, (ai * 8 + di) * C))
p = os.path.join(out, f'{name}-遊戲格式-{C}格.png')
game.save(p)
print('saved', p, game.size, 'rows:', ', '.join(f'{a}={i * 8}' for i, a in enumerate(have)))
