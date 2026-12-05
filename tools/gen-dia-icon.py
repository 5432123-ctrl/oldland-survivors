# 產生鑽石圖示 assets/items/dia.png（32×32 像素風，和道具圖示同尺寸）：郵件附件、背包金額列用。
#   python tools/gen-dia-icon.py
from PIL import Image
import os
root = os.path.join(os.path.dirname(__file__), '..')
O = (12, 16, 40, 255)        # 外框
T = (232, 252, 255, 255)     # 頂面高光
L1 = (150, 230, 255, 255)    # 亮面
L2 = (88, 190, 245, 255)     # 中間
L3 = (46, 128, 214, 255)     # 暗面
L4 = (30, 80, 170, 255)      # 最暗
W = (255, 255, 255, 255)
im = Image.new('RGBA', (32, 32), (0, 0, 0, 0)); px = im.load()
# 形狀：上方梯形冠部 y 7..12，下方倒三角亭部 y 13..27
top_y, girdle, bot = 7, 12, 27
def span(y):
    if y < top_y or y > bot: return None
    if y <= girdle:  # 冠部：從寬 14 到寬 26
        h = 7 + (y - top_y) * 6 // (girdle - top_y)
        return 16 - h, 15 + h
    h = 13 - (y - girdle) * 13 // (bot - girdle)
    return 16 - h, 15 + h
for y in range(32):
    s = span(y)
    if not s: continue
    l, r = s
    for x in range(l, r + 1):
        if y <= girdle:
            # 冠部切面：左亮、中高光、右暗
            rel = (x - l) / max(1, r - l)
            c = L1 if rel < 0.33 else (T if rel < 0.55 else L2)
            if y == top_y + 1 and 0.3 < rel < 0.6: c = W
        else:
            rel = (x - 16) / max(1, (r - l) / 2)
            c = L2 if rel < -0.35 else (L3 if rel < 0.2 else L4)
            if abs(x - 15.5) < 1.2: c = L1
        px[x, y] = c
# 外框
mask = [[im.getpixel((x, y))[3] > 0 for x in range(32)] for y in range(32)]
for y in range(32):
    for x in range(32):
        if mask[y][x]: continue
        if any(0 <= x + dx < 32 and 0 <= y + dy < 32 and mask[y + dy][x + dx] for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))):
            px[x, y] = O
# 腰線
gl = span(girdle)
for x in range(gl[0], gl[1] + 1): px[x, girdle + 1] = L4 if x > 16 else L3
# 閃光
for (x, y) in ((24, 5), (25, 4), (25, 6), (26, 5), (25, 5)): px[x, y] = W
im.save(os.path.join(root, 'assets/items/dia.png'))
if os.environ.get('PREVIEW_DIR'): im.resize((256, 256), Image.NEAREST).save(os.path.join(os.environ['PREVIEW_DIR'], 'dia-preview.png'))
print('ok')
