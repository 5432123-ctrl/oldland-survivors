# 城鎮風車的「會轉的扇葉」素材（場景生命感，Beta）：
#   python -I tools/windmill_body.py <修補後的本體裁切圖 156x196> [--clean]
# 實際做法（2026-12-07）：第 1 次 inpaint 只遮扇葉 → 殘留木框線、屋頂破碎（不用）；第 2 次遮「扇葉（外擴 9px）∩ 本體」＋整個屋頂錐 → 屋頂完整，
#   用 --clean 清掉小殘點後，把仍有木框殘影的兩小塊再 inpaint 一次（第 3 次），輸出的裁切圖不用 --clean 直接組成最終圖。共 18 generations。
# 1. 原圖 assets/props/oldland-central-windmill-274x274.png 的四片扇葉拿掉；扇葉蓋住屋頂的地方用 PixelLab inpaint（pro flash）補畫，
#    補好的裁切圖（從原圖 (60, 48) 起、156×196）貼回 274×274 的畫布。
# 2. 從原圖左上那片扇葉（離軸心 26～90px）轉成直立、裁出來，放在同一張圖的左上角空白處當「扇葉樣板」：
#    遊戲用 drawImage 的來源矩形分開畫本體與扇葉（扇葉轉 4 次畫），所以不多一張圖、不多解碼記憶體。
# 輸出 assets/props/oldland-central-windmill-body-274x274.png，並印出 src/game.js 的 SCN.mill 要用的數值。
import math, sys
from PIL import Image, ImageDraw, ImageChops

SRC = 'assets/props/oldland-central-windmill-274x274.png'
OUT = 'assets/props/oldland-central-windmill-body-274x274.png'
HX, HY = 129, 104                 # 軸心
TIP = (78.5, 34.5)                # 左上扇葉的末端中點
R0, R1, HALF = 26, 90, 13         # 樣板：離軸心 R0～R1、寬 ±HALF

orig = Image.open(SRC).convert('RGBA')
patch = Image.open(sys.argv[1]).convert('RGBA')
body = Image.new('RGBA', orig.size, (0, 0, 0, 0))
body.alpha_composite(patch, (60, 48))
# 裁切範圍外只有扇葉（本體、桶子、麻袋都在範圍內），所以不補回任何原圖
# 修補後的小殘留：屋頂外飄著的碎點直接清掉；扇葉木框留下的紅色斜線、左側的褐色碎塊用同一列旁邊的像素蓋掉
px = body.load()
CLEAN = '--clean' in sys.argv
for x0, y0, x1, y1 in [(104, 94, 113, 105), (156, 96, 167, 107), (139, 75, 147, 83), (178, 126, 192, 148)]:
    for y in range(y0, y1):
        for x in range(x0, x1):
            if CLEAN: px[x, y] = (0, 0, 0, 0)
def redish(c): return c[3] > 0 and c[0] > 120 and c[1] < 95 and c[0] - c[2] > 60
for y in (range(148, 186) if CLEAN else ()):           # 紅色斜線：大約從 (147,152) 到 (168,183)
    cx = 147 + (y - 150) * 0.68
    for x in range(int(cx) - 4, int(cx) + 5):
        if redish(px[x, y]):
            for dx in (6, -6, 9, -9):
                if not redish(px[x + dx, y]) and px[x + dx, y][3] > 200: px[x, y] = px[x + dx, y]; break
for y in (range(142, 153) if CLEAN else ()):           # 左側的褐色碎塊：用右邊 14px 的白牆／石環蓋掉
    for x in range(92, 106):
        c = px[x, y]
        if c[3] > 0 and c[0] < 200 and c[0] > c[2] + 25: px[x, y] = px[x + 14, y]
if CLEAN: px[127, 85] = px[127, 87]
# 第 3 次 inpaint 在遮罩邊緣補出的白底（不透明的近白色、旁邊就是透明）：清成透明
for _ in range(3):
    for x0, y0, x1, y1 in [(120, 78, 136, 92), (86, 136, 112, 156)]:
        for y in range(y0, y1):
            for x in range(x0, x1):
                c = px[x, y]
                if c[3] and min(c[:3]) > 225 and any(px[x + dx, y + dy][3] == 0 for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1))): px[x, y] = (0, 0, 0, 0)

# 扇葉樣板：以軸心為中心旋轉，讓左上扇葉朝正上方
ang = math.degrees(math.atan2(TIP[0] - HX, -(TIP[1] - HY)))  # 扇葉相對「正上方」的角度（順時針為正）
rot = orig.rotate(ang, resample=Image.BICUBIC, center=(HX, HY))
arm = rot.crop((HX - HALF, HY - R1, HX + HALF, HY - R0))
# 只留扇葉本身：去掉旋轉後落進樣板的其他東西（屋頂尖端）——樣板範圍內原本只有扇葉與透明背景
W, H = arm.size
assert W + 2 < 56 and H + 2 < 274
area = body.crop((0, 0, W + 4, H + 4))
assert not area.getbbox() or max(area.getchannel('A').getdata()) == 0, '左上角不是空的'
body.alpha_composite(arm, (2, 2))
body.save(OUT)
bb = body.crop((40, 0, 274, 274)).getbbox()
print(f"sail: [2, 2, {W}, {H}]  gap: {R0}  body bbox (x>=40): {(bb[0] + 40, bb[1], bb[2] + 40, bb[3])}  angle {ang:.1f}")
