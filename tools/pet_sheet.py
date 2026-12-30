# 會動的寵物圖集（封測限定寵物：旺財、黑喵，2026-12-30）。素材由創辦人提供（素材包/寵物 的兩個 zip，解壓後各有 metadata.json 與 Idle/），只重新排版，不改任何像素。可重複執行。
#   python tools/pet_sheet.py <解壓後的旺財資料夾> <解壓後的黑喵資料夾> [--preview 預覽圖.png]
#   輸出：assets/items/pet-dog.png、assets/items/pet-cat.png（各一張，帶著或看得到那一隻時才下載）、assets/items/pet-pack.png（禮包圖示：兩隻並排的正面站姿，48×48）
#   之後：mkdir .packlock && python tools/pack_assets.py --file items/pet-dog.png items/pet-cat.png items/pet-pack.png && rmdir .packlock
# 圖集：每格 64×48，8 欄（幀）× 16 列。第 0～7 列待機、第 8～15 列奔跑；每組的 8 列是方向（下、左下、左、左上、上、右上、右、右下，同 dirOf）。
# 對齊：原圖每個動作、方向的畫布大小不同（48／56／60／68），像素比例相同，都以畫布中心為基準。
#   同一個動作＋方向的 8 幀一律用「同一個位移」，所以動畫不會抖動：左右＝這一組的身體平均中心放到格子中央（待機換奔跑不會往前跳）；
#   上下＝那個方向待機時的腳底放到第 44 列（奔跑沿用待機的位移，保留原本的騰空與落地）。超出格子就停下來，不裁切。
import os, sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CW, CH, BASE, N = 64, 48, 44, 8
DIRS = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']
ACTS = ['Idle', 'Running']

def frames(src, act, d):
    p = os.path.join(src, 'Idle', 'animations', act, d); fs = sorted(f for f in os.listdir(p) if f.endswith('.png')); assert len(fs) == N, (p, len(fs))
    ims = [Image.open(os.path.join(p, f)).convert('RGBA') for f in fs]; assert len({i.size for i in ims}) == 1, p
    return ims

def rel(im): # 以畫布中心為原點的外框
    b = im.getchannel('A').getbbox(); return b[0] - im.width // 2, b[1] - im.height // 2, b[2] - im.width // 2, b[3] - im.height // 2

def center(ims): # 8 幀外框中心的平均
    return sum((rel(i)[0] + rel(i)[2]) / 2 for i in ims) / len(ims)

def build(src, out):
    sheet = Image.new('RGBA', (CW * N, CH * len(DIRS) * len(ACTS)), (0, 0, 0, 0)); lo = [99, 99, 0, 0]
    for di, d in enumerate(DIRS):
        dy = BASE - max(rel(i)[3] for i in frames(src, 'Idle', d))
        for ai, act in enumerate(ACTS):
            ims = frames(src, act, d); dx = CW // 2 - round(center(ims))
            for i, im in enumerate(ims):
                l, t, r, b = rel(im); x0, y0, x1, y1 = l + dx, t + dy, r + dx, b + dy
                assert x0 >= 0 and y0 >= 0 and x1 <= CW and y1 <= CH, (src, act, d, i, (x0, y0, x1, y1))
                lo = [min(lo[0], x0), min(lo[1], y0), max(lo[2], x1), max(lo[3], y1)]
                c = im.crop(im.getchannel('A').getbbox()); sheet.paste(c, (i * CW + x0, (ai * 8 + di) * CH + y0))
    p = os.path.join(ROOT, 'assets', 'items', out); sheet.save(p, optimize=True)
    print(out, sheet.size, os.path.getsize(p), 'bytes；所有幀的範圍', lo); return sheet

if __name__ == '__main__':
    a = sys.argv[1:]; pv = a[a.index('--preview') + 1] if '--preview' in a else ''
    S = [build(a[0], 'pet-dog.png'), build(a[1], 'pet-cat.png')]
    ico = Image.new('RGBA', (48, 48), (0, 0, 0, 0)) # 兩隻的正面待機第 1 格，左右並排
    for i, s in enumerate(S): c = s.crop((0, 0, CW, CH)); b = c.getchannel('A').getbbox(); ico.alpha_composite(c.crop(b), (15 + i * 19 - (b[2] - b[0]) // 2, 43 - (b[3] - b[1])))
    ico.save(os.path.join(ROOT, 'assets', 'items', 'pet-pack.png'), optimize=True)
    if pv:
        im = Image.new('RGBA', (S[0].width * 2, S[0].height), (74, 118, 62, 255))
        for i, s in enumerate(S): im.alpha_composite(s, (i * s.width, 0))
        im.save(pv)
