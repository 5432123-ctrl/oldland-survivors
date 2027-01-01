# 會飛的寵物圖集（古龍寶寶「小血月」，2027-01）。素材由創辦人提供（素材包/寵物/古龍寶寶.zip：只有一組拍翅動作，8 方向各 9 幀）。只重新排版，不修改畫面。
#   python tools/pet_sheet_fly.py <解壓後的資料夾> [--preview 預覽圖.png]
#   輸出：assets/items/pet-drake.png（和 tools/pet_sheet.py 同樣的版面：每格 64×48、8 欄 × 16 列；待機與移動用同一組拍翅）、assets/items/pet-drake-ico.png（48×48 圖示）
#   9 幀取前 8 幀（第 9 幀是回到第 1 幀的過渡）。同一個方向的 8 幀用同一個位移（不抖動）；最高的一幀超出 48 列時，只把那一幀往下貼齊；單幀本身高過 48 的（斜後方兩個方向拍翅最高的幾幀）裁掉最上面 1～2 列翼尖，執行時列出。
import os, sys
from PIL import Image
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
CW, CH, BASE, N = 64, 48, 47, 8
DIRS = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']
def rel(im):
    b = im.getchannel('A').getbbox(); return b[0] - im.width // 2, b[1] - im.height // 2, b[2] - im.width // 2, b[3] - im.height // 2
def main(src, pv):
    an = os.path.join(src, 'Idle', 'animations'); an = os.path.join(an, sorted(os.listdir(an))[0])
    sheet = Image.new('RGBA', (CW * N, CH * 16), (0, 0, 0, 0)); moved = 0; lost = []
    for di, d in enumerate(DIRS):
        p = os.path.join(an, d); fs = sorted(f for f in os.listdir(p) if f.endswith('.png')); assert len(fs) == 9, (p, len(fs))
        ims = [Image.open(os.path.join(p, f)).convert('RGBA') for f in fs[:N]]
        dx = CW // 2 - round(sum((rel(i)[0] + rel(i)[2]) / 2 for i in ims) / N); dy = min(range(-40, 41), key=lambda v: (sum(1 for i in ims if rel(i)[1] + v < 0 or rel(i)[3] + v > CH), abs(BASE - max(rel(i)[3] for i in ims) - v))) # 上下位移：讓最多幀完整落在格子裡
        for i, im in enumerate(ims):
            l, t, r, b = rel(im); x0, y0 = l + dx, t + dy
            if y0 < 0 or b + dy > CH: moved += 1; y0 = max(0, min(y0, CH - (b - t)))
            c = im.crop(im.getchannel('A').getbbox())
            if c.height > CH: # 單幀比圖格高（只有斜後方拍翅最高的幾幀，高 49～50）：裁掉最上面的翼尖，記下裁掉幾個像素
                top = c.crop((0, 0, c.width, c.height - CH)); lost.append((d, i, c.height - CH, sum(1 for v in top.getchannel('A').tobytes() if v)))
                c = c.crop((0, c.height - CH, c.width, c.height))
            assert x0 >= 0 and r + dx <= CW and y0 + c.height <= CH, (d, i, x0, y0, r + dx, b - t)
            for row in (di, 8 + di): sheet.paste(c, (i * CW + x0, row * CH + y0))
    out = os.path.join(ROOT, 'assets', 'items', 'pet-drake.png'); sheet.save(out, optimize=True)
    c = sheet.crop((0, 0, CW, CH)); b = c.getchannel('A').getbbox(); c = c.crop(b); ico = Image.new('RGBA', (48, 48), (0, 0, 0, 0))
    if c.width > 46: c = c.crop(((c.width - 46) // 2, 0, (c.width - 46) // 2 + 46, c.height))
    ico.alpha_composite(c, ((48 - c.width) // 2, (48 - c.height) // 2)); ico.save(os.path.join(ROOT, 'assets', 'items', 'pet-drake-ico.png'), optimize=True)
    print('pet-drake.png', sheet.size, os.path.getsize(out), 'bytes；往下貼齊的幀數', moved, '；裁掉翼尖的幀（方向, 幀, 列數, 像素數）', lost)
    if pv:
        im = Image.new('RGBA', sheet.size, (74, 118, 62, 255)); im.alpha_composite(sheet); im = im.resize((sheet.width * 2, sheet.height * 2), Image.NEAREST); im.save(pv)
if __name__ == '__main__':
    a = sys.argv[1:]; main(a[0], a[a.index('--preview') + 1] if '--preview' in a else '')
