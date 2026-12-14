# 產生城鎮「戰友」按鈕圖示 assets/ui/btn-friend.png（24×24）。
# 外框沿用使用者 UI 素材包的按鈕底板（素材包/UI/buttons/setting.png，和郵件、擺攤按鈕同一個），中間畫兩位並肩的勇者剪影（後面藍、前面金）。
#   python tools/gen-friend-icon.py
from PIL import Image
import os
root = os.path.join(os.path.dirname(__file__), '..')
src = Image.open(os.path.join(root, '素材包/UI/buttons/setting.png')).convert('RGBA')
im = src.crop(src.getbbox())
A = (10, 7, 13, 255); F = (128, 84, 65, 255); G = (110, 71, 59, 255)
B1 = (140, 196, 236, 255); B2 = (78, 128, 176, 255)
Y1 = (255, 220, 120, 255); Y2 = (214, 156, 64, 255)
px = im.load()
for y in range(4, 20):
    for x in range(4, 20):
        px[x, y] = F if y < 6 else G


def person(cx, top, c1, c2):
    # 頭：5×5 圓
    for y in range(5):
        for x in range(5):
            if (x - 2) ** 2 + (y - 2) ** 2 <= 5:
                px[cx - 2 + x, top + y] = c1 if x + y < 5 else c2
    # 身體：肩膀往下變寬
    for i, w in enumerate([2, 3, 4, 4, 4, 4]):
        y = top + 6 + i
        if y > 19: break
        for x in range(cx - w, cx + w + 1):
            px[x, y] = c1 if x <= cx - 1 else c2


def outline():
    # 剪影外圍描一圈深色（只描在底色上）
    body = {F, G}
    pts = [(x, y) for y in range(4, 20) for x in range(4, 20) if px[x, y] not in body and px[x, y] != A]
    for x, y in pts:
        for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
            nx, ny = x + dx, y + dy
            if 4 <= nx < 20 and 4 <= ny < 20 and px[nx, ny] in body:
                px[nx, ny] = A


person(9, 5, B1, B2)
outline()
person(14, 7, Y1, Y2)
outline()
im.save(os.path.join(root, 'assets/ui/btn-friend.png'), optimize=True)
print(im.size, os.path.getsize(os.path.join(root, 'assets/ui/btn-friend.png')))
