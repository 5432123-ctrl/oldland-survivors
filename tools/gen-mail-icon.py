# 產生城鎮「郵件」按鈕圖示 assets/ui/btn-mail.png（24×24）。
# 外框沿用使用者 UI 素材包的按鈕底板（素材包/UI/buttons/setting.png），中間的齒輪換成用同一組調色盤畫的信封＋紅色封蠟。
#   python tools/gen-mail-icon.py
from PIL import Image
import os
root = os.path.join(os.path.dirname(__file__), '..')
src = Image.open(os.path.join(root, '素材包/UI/buttons/setting.png')).convert('RGBA')
im = src.crop(src.getbbox())
A = (10, 7, 13, 255); C = (183, 128, 87, 255); D = (160, 110, 79, 255); F = (128, 84, 65, 255); G = (110, 71, 59, 255)
H = (83, 52, 50, 255); I = (184, 163, 115, 255); J = (222, 167, 111, 255); P = (246, 214, 160, 255)
R1 = (196, 40, 38, 255); R2 = (130, 18, 22, 255); R3 = (255, 120, 96, 255)
px = im.load()
# 底板內側清空（保留外框），上半稍亮、下半稍暗，和原本的凹槽一樣
for y in range(4, 20):
    for x in range(4, 20):
        px[x, y] = F if y < 6 else G
# 信封：x 4..19, y 7..17
x0, x1, y0, y1 = 5, 18, 7, 16
for y in range(y0, y1 + 1):
    for x in range(x0, x1 + 1):
        edge = x in (x0, x1) or y in (y0, y1)
        px[x, y] = A if edge else (P if y == y0 + 1 else J)
# 下方左右兩條摺線（淺陰影）
for i in range(4):
    px[x0 + 1 + i, y1 - 1 - i] = I
    px[x1 - 1 - i, y1 - 1 - i] = I
# 封口三角（上蓋）：深色輪廓＋中間色
cx = (x0 + x1) / 2
for y in range(y0 + 1, y0 + 7):
    d = y - y0
    l, r = x0 + d, x1 - d
    for x in range(x0 + 1, x1):
        if l < x < r: px[x, y] = C if y > y0 + 1 else P
    if l <= x1: px[l, y] = A
    if r >= x0: px[r, y] = A
# 封蠟（3×3＋高光）
sx, sy = 11, 12
for (dx, dy) in [(0, 0), (1, 0), (-1, 0), (0, 1), (0, -1)]:
    px[sx + dx, sy + dy] = R1
for (dx, dy) in [(1, 1), (-1, 1), (1, -1)]:
    px[sx + dx, sy + dy] = R2
px[sx + 1 - 1, sy - 1] = R3
px[sx - 1, sy - 1] = R1
# 信封下緣陰影
for x in range(x0 + 1, x1 + 1):
    px[x, y1 + 1] = H
im.save(os.path.join(root, 'assets/ui/btn-mail.png'))
big = im.resize((240, 240), Image.NEAREST)
big.save(os.path.join(os.environ.get('PREVIEW_DIR', root), 'btn-mail-preview.png')) if os.environ.get('PREVIEW_DIR') else None
print('ok', im.size)
