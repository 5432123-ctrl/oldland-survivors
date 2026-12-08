# 玩家攤位圖：PixelLab 原圖（藍色布棚）→ 6 款條紋布棚橫排成一張（所有攤位共用這一張，款式 = 來源矩形）
#   python tools/stall_sheet.py  →  assets/props/player-stall2-6x112x108.png
# 第二版（2026-12-08）：參考中央村道具商人莉娜旁的橘白條紋攤販——
#   布棚：原本的純色改成「主色＋米白」的直條紋（條紋沿著布棚往前垂的方向），保留原圖的明暗當布料陰影，降低飽和度
#   木架：原圖偏紅的深木改成和莉娜攤販一致的暖木色（6 款相同，不隨布棚變色）；商品、木箱、石板、草地不動
from PIL import Image
import colorsys, os
root = os.path.join(os.path.dirname(__file__), '..')
src = Image.open(os.path.join(root, '素材包', '擺攤', 'stall-b.png')).convert('RGBA')
box = src.getbbox(); CW, CH = 112, 108
im = src.crop(box)
CREAM = (232, 218, 188)
# 主色、米白（或亞麻）：橘白、磚紅米白、暖棕米白、暗綠米白、灰藍米白、黃褐亞麻
STYLES = [((206, 110, 52), CREAM), ((160, 70, 52), CREAM), ((128, 88, 60), CREAM), ((84, 106, 68), CREAM), ((88, 106, 126), CREAM), ((170, 128, 66), (220, 204, 168))]
STRIPE = 5          # 條紋寬（像素）
SHEAR = 15 / 35     # 布棚往前垂的方向 ≈ (15, 35)：t = x − y × 15/35 相同的點在同一條紋上
AWN_Y = 52          # 布棚只在圖的上半（避免把桌上的藍色商品當成布棚）
def awning(h, s, y, x=0): return 0.53 <= h <= 0.72 and s > 0.25 and (y < AWN_Y or (y < AWN_Y + 5 and x < 60))
def wood(h, s, v): return (h >= 0.95 or h <= 0.075) and s > 0.28 and v > 0.12
# 布棚的基準亮度（原圖布棚的中位數）
vs = sorted(colorsys.rgb_to_hsv(*(c / 255 for c in im.getpixel((x, y))[:3]))[2] for y in range(im.size[1]) for x in range(im.size[0])
            if im.getpixel((x, y))[3] and awning(*colorsys.rgb_to_hsv(*(c / 255 for c in im.getpixel((x, y))[:3]))[:2], y))
VREF = vs[len(vs) // 2]
out = Image.new('RGBA', (CW * len(STYLES), CH), (0, 0, 0, 0))
ox, oy = (CW - im.size[0]) // 2, CH - im.size[1]
for i, (ca, cb) in enumerate(STYLES):
    t = im.copy(); px = t.load()
    for y in range(t.size[1]):
        for x in range(t.size[0]):
            r, g, b, a = px[x, y]
            if a == 0: continue
            h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
            if awning(h, s, y, x):
                f = 0.42 + 0.58 * (v / VREF)  # 原圖的明暗壓縮一點，當布料的皺褶與陰影
                c = ca if int((x - y * SHEAR) // STRIPE) % 2 == 0 else cb
                px[x, y] = tuple(max(0, min(255, round(k * f))) for k in c) + (a,)
            elif wood(h, s, v):
                r2, g2, b2 = colorsys.hsv_to_rgb(((h + 0.5) % 1 - 0.5) + 0.06, s * 0.82, min(1, v * 1.2))
                px[x, y] = (round(r2 * 255), round(g2 * 255), round(b2 * 255), a)
    out.paste(t, (i * CW + ox, oy))
dst = os.path.join(root, 'assets', 'props', 'player-stall2-6x112x108.png')
out.save(dst, optimize=True)
print(dst, out.size, os.path.getsize(dst), 'bytes; cell', CW, CH, 'content', im.size, 'offset', ox, oy)
