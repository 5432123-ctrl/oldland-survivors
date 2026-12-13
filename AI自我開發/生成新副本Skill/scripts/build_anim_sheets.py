"""從 PixelLab 角色 ZIP 解壓後的狀態資料夾（例如 x/Idle）產生：
  - 預覽-<動作>.png：8 方向 × 全部格（縮 75%）
  - <怪名>-遊戲格式-<格>格.png：列 = 動作×8 方向（idle, walk, attack, hurt, death；
    方向 下、左下、左、左上、上、右上、右、右下），欄 = 格
用法: python -I build_anim_sheets.py <state資料夾> <輸出資料夾> <怪名> [--trim] [--mirror]

每一幀都以「畫布中心」對齊放進格子（PixelLab 的 pivot 是 cell-center；
同一隻角色不同方向的畫布可能是 124 / 128 / 132，不能左上對齊）。
--trim：把格子裁成「所有幀實際用到範圍」的最小正方形，且對中心對稱裁切，
        所以中心錨點不變、只是格子變小（大型王怪很有用：256 → 約 228）。
--mirror：缺少的西側方向（左下、左、左上）用東側（右下、右、右上）水平翻轉補上
        （2026-12-13 失落的王城：一般怪只生成 5 個方向，省下 3/8 的動作額度與時間）。"""
import sys
import os
import glob
from PIL import Image

args = [a for a in sys.argv[1:] if not a.startswith('--')]
trim = '--trim' in sys.argv
mirror = '--mirror' in sys.argv
MIR = {'south-west': 'south-east', 'west': 'east', 'north-west': 'north-east'}
state, out, name = args[0], args[1], args[2]
DIRS = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']
ANIMS = ['idle', 'walk', 'attack', 'hurt', 'death']
os.makedirs(out, exist_ok=True)

_cache = {}


def frames(a, d):
    if (a, d) not in _cache:
        _cache[a, d] = [Image.open(f).convert('RGBA') for f in sorted(glob.glob(os.path.join(state, 'animations', a, d, '*.png')))]
        if not _cache[a, d] and mirror and d in MIR:
            _cache[a, d] = [f.transpose(Image.Transpose.FLIP_LEFT_RIGHT) for f in frames(a, MIR[d])]
    return _cache[a, d]


have = [a for a in ANIMS if os.path.isdir(os.path.join(state, 'animations', a))]
missing = [(a, d) for a in have for d in DIRS if not frames(a, d)]
if missing:
    print('MISSING directions:', missing)
allf = [f for a in have for d in DIRS for f in frames(a, d)]

C0 = max(max(f.size) for f in allf)  # 原始格子：最大的畫布
sizes = sorted({f.size for f in allf})
if len(sizes) > 1:
    print('mixed frame sizes', sizes, '-> centred in', C0, 'cells (PixelLab pivot = cell centre)')

C = C0
if trim:
    half = 0  # 所有幀的內容離格子中心最遠多少
    for f in allf:
        b = f.getbbox()
        if not b:
            continue
        ox, oy = (C0 - f.width) // 2, (C0 - f.height) // 2
        c = C0 / 2
        half = max(half, c - (b[0] + ox), (b[2] + ox) - c, c - (b[1] + oy), (b[3] + oy) - c)
    C = min(C0, int(half * 2 + 0.999) + 2)
    C += (C0 - C) % 2  # 保持跟 C0 同奇偶，中心才會剛好落在整數位移上
    print('trim: cell', C0, '->', C)
off = (C0 - C) // 2  # 從 C0 格子裁成 C 格子時，左上要往內縮的量


def paste(sheet, im, cx, cy):
    # 在 C0 大小的暫存格裡置中，再裁成 C，避免超出格子的像素蓋到鄰格
    cell = Image.new('RGBA', (C0, C0), (0, 0, 0, 0))
    cell.alpha_composite(im, ((C0 - im.width) // 2, (C0 - im.height) // 2))
    sheet.alpha_composite(cell.crop((off, off, off + C, off + C)), (cx, cy))


ncol = max(len(frames(a, d)) for a in have for d in DIRS)
for a in have:
    rows = [frames(a, d) for d in DIRS]
    n = max(len(r) for r in rows)
    sh = Image.new('RGBA', (C * n, C * 8), (40, 38, 48, 255))
    for y, r in enumerate(rows):
        for x, im in enumerate(r):
            paste(sh, im, x * C, y * C)
    sh = sh.resize((sh.width * 3 // 4, sh.height * 3 // 4), Image.Resampling.NEAREST)
    sh.save(os.path.join(out, f'預覽-{a}.png'))
    print(a, 'frames per dir:', [len(r) for r in rows])

game = Image.new('RGBA', (C * ncol, C * 8 * len(have)), (0, 0, 0, 0))
for ai, a in enumerate(have):
    for di, d in enumerate(DIRS):
        for fi, im in enumerate(frames(a, d)):
            paste(game, im, fi * C, (ai * 8 + di) * C)
p = os.path.join(out, f'{name}-遊戲格式-{C}格.png')
game.save(p)
print('saved', p, game.size, 'rows:', ', '.join(f'{a}={i * 8}' for i, a in enumerate(have)))
