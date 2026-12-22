# 聖誕村莊地面：把草地調成積雪、保留道路（原圖不動，輸出另一張）。只用 PIL（沒有 numpy）
import sys
from PIL import Image, ImageFilter
src, dst = sys.argv[1], sys.argv[2]
im = Image.open(src).convert('RGB'); W, H = im.size
px = list(im.getdata())
mask = Image.new('L', (W, H)); mask.putdata([255 if (g > r * 1.02 and g > b * 1.15) else 0 for r, g, b in px])
mask = mask.filter(ImageFilter.MedianFilter(5)).filter(ImageFilter.GaussianBlur(2.2))
edge = mask.filter(ImageFilter.GaussianBlur(7))
md, ed = list(mask.getdata()), list(edge.getdata())
Ls = [0.3 * r + 0.59 * g + 0.11 * b for r, g, b in px]
gl = sorted(L for L, m in zip(Ls, md) if m > 128)
lo, hi = gl[int(len(gl) * 0.04)], gl[int(len(gl) * 0.97)]
SH, MID, WH = (172, 192, 220), (212, 225, 240), (238, 245, 252)
out = []
for (r, g, b), L, m, e in zip(px, Ls, md, ed):
    m /= 255.0
    t = min(1.0, max(0.0, (L - lo) / (hi - lo))) ** 0.62
    if t < 0.5: k = t / 0.5; s = [SH[i] + (MID[i] - SH[i]) * k for i in range(3)]
    else: k = (t - 0.5) / 0.5; s = [MID[i] + (WH[i] - MID[i]) * k for i in range(3)]
    # 道路：稍微降飽和、偏冷、壓暗一點，亮的石頭上有一層薄霜
    rd = [(r * 0.6 + L * 0.4) * 0.90 * 0.93, (g * 0.6 + L * 0.4) * 0.92 * 0.93, (b * 0.6 + L * 0.4) * 0.93]
    f = min(1.0, max(0.0, (L / 255 - 0.62) / 0.25)) * 0.30
    rd = [rd[0] + (235 - rd[0]) * f, rd[1] + (242 - rd[1]) * f, rd[2] + (252 - rd[2]) * f]
    o = [rd[i] * (1 - m) + s[i] * m for i in range(3)]
    k = min(0.55, max(0.0, e / 255.0 - m) * 1.5) # 路邊的積雪
    out.append(tuple(int(min(255, max(0, o[i] + (MID[i] - o[i]) * k))) for i in range(3)))
res = Image.new('RGB', (W, H)); res.putdata(out); res.save(dst, quality=92)
print('ok', dst)
