# 玩家攤位圖：PixelLab 原圖（藍色布棚）→ 6 種布棚顏色橫排成一張（所有攤位共用這一張，顏色 = 來源矩形）
#   python tools/stall_sheet.py  →  assets/props/player-stall-6x112x108.png
# 只改布棚（藍色系、飽和度夠的像素）的色相與明度；木頭、商品、地面不動。
from PIL import Image
import colorsys, os
root = os.path.join(os.path.dirname(__file__), '..')
src = Image.open(os.path.join(root, '素材包', '擺攤', 'stall-b.png')).convert('RGBA')
box = src.getbbox(); CW, CH = 112, 108
im = src.crop(box)
# (色相位移, 飽和度倍率, 明度倍率)：藍、紅、綠、紫、金、青
TINTS = [(0, 1, 1), (0.415, 1.05, 1.0), (-0.27, 0.9, 0.92), (0.14, 0.9, 1.0), (-0.49, 1.0, 1.18), (-0.11, 0.85, 1.02)]
out = Image.new('RGBA', (CW * len(TINTS), CH), (0, 0, 0, 0))
ox, oy = (CW - im.size[0]) // 2, CH - im.size[1]
for i, (dh, ks, kv) in enumerate(TINTS):
    t = im.copy(); px = t.load()
    for y in range(t.size[1]):
        for x in range(t.size[0]):
            r, g, b, a = px[x, y]
            if a == 0: continue
            h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            if 0.53 <= h <= 0.72 and s > 0.25:
                r2, g2, b2 = colorsys.hsv_to_rgb((h + dh) % 1, min(1, s * ks), min(1, v * kv))
                px[x, y] = (round(r2 * 255), round(g2 * 255), round(b2 * 255), a)
    out.paste(t, (i * CW + ox, oy))
dst = os.path.join(root, 'assets', 'props', 'player-stall-6x112x108.png')
out.save(dst, optimize=True)
print(dst, out.size, os.path.getsize(dst), 'bytes; cell', CW, CH, 'content', im.size, 'offset', ox, oy)
