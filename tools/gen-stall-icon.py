# 產生城鎮「擺攤」按鈕圖示 assets/ui/btn-stall.png（24×24）。
# 外框沿用使用者 UI 素材包的按鈕底板（素材包/UI/buttons/setting.png，和郵件按鈕同一個），中間畫一個紅白條紋布棚的小攤位。
#   python tools/gen-stall-icon.py
from PIL import Image
import os
root = os.path.join(os.path.dirname(__file__), '..')
src = Image.open(os.path.join(root, '素材包/UI/buttons/setting.png')).convert('RGBA')
im = src.crop(src.getbbox())
A = (10, 7, 13, 255); F = (128, 84, 65, 255); G = (110, 71, 59, 255)
R1 = (206, 52, 44, 255); R2 = (140, 24, 26, 255); W1 = (246, 232, 200, 255); W2 = (200, 180, 140, 255)
T1 = (222, 167, 111, 255); T2 = (160, 110, 79, 255); T3 = (83, 52, 50, 255); Y = (255, 215, 102, 255); B = (120, 190, 230, 255)
px = im.load()
for y in range(4, 20):
    for x in range(4, 20):
        px[x, y] = F if y < 6 else G
# 布棚：y 6..10，x 5..18，紅白直條紋，下緣波浪
for x in range(5, 19):
    stripe = ((x - 5) // 2) % 2 == 0
    for y in range(6, 10):
        px[x, y] = (R1 if y < 9 else R2) if stripe else (W1 if y < 9 else W2)
    px[x, 5] = A
    px[x, 10] = (R2 if stripe else W2) if (x - 5) % 2 == 0 else A
for y in range(6, 10): px[4, y] = A; px[19, y] = A
# 柱子
for y in range(10, 18): px[6, y] = T3; px[17, y] = T3
# 桌面與桌身
for x in range(5, 19): px[x, 13] = T1; px[x, 14] = T2
for x in range(7, 17):
    for y in range(15, 18): px[x, y] = T3 if (x + y) % 4 == 0 else T2
for x in range(5, 19): px[x, 18] = A
# 桌上的商品：金幣與藥水
px[9, 12] = Y; px[10, 12] = Y; px[9, 11] = Y
px[13, 12] = B; px[13, 11] = W1; px[15, 12] = R1
im.save(os.path.join(root, 'assets/ui/btn-stall.png'), optimize=True)
print(im.size, os.path.getsize(os.path.join(root, 'assets/ui/btn-stall.png')))
