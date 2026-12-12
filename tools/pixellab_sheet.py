# PixelLab 角色匯出（ZIP 解開後的資料夾：<角色>/animations/<動作>/<方向>/frame_NNN.png）→ 遊戲的角色圖（assets/sprites/*.png）。
#   python tools/pixellab_sheet.py <匯出資料夾> <輸出.png> <圖格> 遊戲動作=匯出動作 ...
#   例（武士，v1.4.3 Beta）：
#   python tools/pixellab_sheet.py 素材包/角色/swordsman/Idle assets/sprites/swordsman.png 192 \
#       idle=idle walk=Running attack=attack hurt= death=death roll=roll runatk=Swing_the_katana_forward_in_a_sweeping_horizontal
# 排法和 game.js 的 ROW 一致：列 = 動作序號 × 8 + 方向（下、左下、左、左上、上、右上、右、右下），幀由左到右；
# 「hurt=」這種沒有素材的動作留空白列（遊戲不會用到，圖集打包時空白格不佔空間）。
# PixelLab 各方向、各動作的畫布大小不一定相同（116～188 px），但都是以畫布中心為準：每一幀貼在圖格正中央，錨點就一致。
# 圖格要大於最大的一幀；圖格大小不影響遊戲的記憶體（tools/pack_assets.py 會裁掉透明邊再打包）。
import os, sys
from PIL import Image

DIRS = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']

def main():
    src, out, cell = sys.argv[1], sys.argv[2], int(sys.argv[3])
    acts = [a.split('=', 1) for a in sys.argv[4:]]
    # 「attack=動作|runatk」：這個動作缺少某個方向時，改用另一個遊戲動作（runatk）同方向的使用者素材（原圖照用、不翻轉不修改；缺的方向要回報使用者補）
    alt = {}
    for a in acts:
        if '|' in a[1]: a[1], alt[a[0]] = a[1].split('|', 1)
    named = dict(acts)
    def frames(k, name, d):
        if not name: return []
        p = os.path.join(src, 'animations', name, d)
        if not os.path.isdir(p) and k in alt:
            print(f'  ！{k} 缺少 {d} 方向 → 沿用 {alt[k]} 的 {d}（{named[alt[k]]}）')
            p = os.path.join(src, 'animations', named[alt[k]], d)
        return [Image.open(os.path.join(p, f)).convert('RGBA') for f in sorted(os.listdir(p)) if f.endswith('.png')]
    rows = [frames(k, name, d) for k, name in acts for d in DIRS]
    cols = max(len(r) for r in rows)
    sheet = Image.new('RGBA', (cols * cell, len(rows) * cell), (0, 0, 0, 0))
    for ri, r in enumerate(rows):
        for fi, im in enumerate(r):
            if im.width > cell or im.height > cell: sys.exit(f'圖格 {cell} 太小：{im.size}')
            sheet.paste(im, (fi * cell + (cell - im.width) // 2, ri * cell + (cell - im.height) // 2))
    sheet.save(out, optimize=True)
    for gi, (k, name) in enumerate(acts):
        n = {len(rows[gi * 8 + i]) for i in range(8)}
        print(f'{k:8s} 列 {gi * 8:2d}～{gi * 8 + 7:2d}  {"、".join(map(str, sorted(n)))} 幀  ← {name or "（空白）"}')
    print(f'{out}: {sheet.width}×{sheet.height}，{cols} 欄 × {len(rows)} 列，圖格 {cell}')

if __name__ == '__main__':
    main()
