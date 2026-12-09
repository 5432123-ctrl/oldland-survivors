# 招魂祭壇（村莊場景）：PixelLab 生成的原圖（map object 34414728…）把烤進圖裡的橘色火焰與骷髏眼睛改成冷色冥火，
# 再把右側兩個火盆的火焰鏡像到左側兩個空火盆，最後縮成 216×216（遊戲裡 1:1 畫）。原圖存在 AI自我開發/招魂系統/soul-shrine-pixellab-34414728.png用法：python tools/gen-soul-shrine.py <原圖> <輸出>
import sys, colorsys
from PIL import Image
src, out = sys.argv[1], sys.argv[2]
im = Image.open(src).convert('RGBA'); px = im.load(); W, H = im.size
def fire(p):
    r, g, b, a = p
    if a < 10: return False
    h, s, v = colorsys.rgb_to_hsv(r / 255, g / 255, b / 255)
    return s > 0.45 and v > 0.45 and (h < 0.17 or h > 0.95)
RAMP = [(16, 70, 84), (30, 128, 136), (70, 196, 190), (150, 238, 220), (226, 255, 246)]
def cold(p):
    r, g, b, a = p; l = (0.3 * r + 0.59 * g + 0.11 * b) / 255
    f = min(0.999, max(0, (l - 0.25) / 0.7)) * (len(RAMP) - 1); i = int(f); t = f - i
    c = [round(RAMP[i][k] + (RAMP[i + 1][k] - RAMP[i][k]) * t) for k in range(3)]
    return (c[0], c[1], c[2], a)
pts = [(x, y) for y in range(H) for x in range(W) if fire(px[x, y])]
for x, y in pts: px[x, y] = cold(px[x, y])
# 右側火盆的火焰（x > 165）鏡像到左側
for x, y in pts:
    if x > 165:
        mx = W - 1 - x
        px[mx, y] = px[x, y]
im = im.resize((216, 216), Image.LANCZOS) # 0.84 倍：祭壇台座寬約 190 px，和原教堂的占地相當
im.save(out)
print(len(pts), 'pixels recoloured')
