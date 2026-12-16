# 城鎮側欄「裝備」「技能」按鈕圖示（24×24 像素，畫面上放大 2 倍）。
# 底板直接取自既有的 btn-mail.png（把中間的圖案塗掉再畫新的），所以邊框、色階、光影和背包／郵件／戰友／擺攤完全同一套。
#   python tools/gen_btn_icons.py            → assets/ui/btn-equip2.png、btn-gear2.png（同圖）、btn-skill2.png
# 用 2 結尾的新檔名：線上的舊版用戶端還在讀 btn-equip.png／btn-skill.png，兩邊不互相影響。
import os, sys
from PIL import Image
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
UI = os.path.join(ROOT, 'assets', 'ui')
PAL = {
    'O': (10, 7, 13), 'W': (246, 214, 160), 'F': (222, 167, 111), 'E': (183, 128, 87), 'T': (83, 52, 50),
    'S': (206, 218, 228), 's': (140, 158, 178), 'd': (84, 98, 124),          # 鋼
    'G': (255, 224, 120), 'g': (222, 164, 58), 'h': (150, 96, 36),            # 金
    'B': (126, 184, 236), 'b': (62, 112, 190), 'n': (34, 58, 122),            # 藍
    'P': (178, 132, 226), 'p': (112, 70, 168), 'q': (66, 38, 108),            # 紫
    'R': (206, 52, 44), 'r': (140, 24, 26), 'C': (250, 240, 214), 'c': (214, 196, 150),  # 紅、紙
}
EQUIP = [  # 24 欄 × 24 列；'.' = 底板。左：藍底金邊盾牌，右：直立長劍
    "........................",
    "........................",
    "........................",
    "................OO......",
    "...............OSdO.....",
    "...OOOOOOOOO...OSdO.....",
    "..OgGGGGGGGgO..OSdO.....",
    "..OGbbbbbbbnGO.OSdO.....",
    "..OGbBBbbbbnGO.OSdO.....",
    "..OGbBbbbbbnGO.OSdO.....",
    "..OGbbbbRRbnGO.OSdO.....",
    "..OGbbbbRRbnGO.OSdO.....",
    "..OgGbbbbbnGgO.OSdO.....",
    "...OgGbbbbnGgO.OSdO.....",
    "...OgGbbbnGgO.OGGGGO....",
    "....OgGbbnGgO.OOhgOO....",
    ".....OgGbnGO....OgO.....",
    "......OggGO.....OgO.....",
    ".......OOO.....OGgGO....",
    "................OOO.....",
    "........................",
    "........................",
    "........................",
    "........................",
]
def skill_rows():
    """紫色魔法書（正面）＋封面上的金色星芒＋上方兩顆小星光；用程式畫，避免逐格手打出錯"""
    g = [['.'] * 24 for _ in range(24)]
    def put(x, y, c): g[y][x] = c
    for y in range(5, 20):                       # 外框 x5..18、y5..19
        for x in range(5, 19):
            edge = x in (5, 18) or y in (5, 19)
            put(x, y, 'O' if edge else 'p')
    for y in range(6, 19):                       # 書背（左）深色，封面左上亮、右下暗
        put(6, y, 'q'); put(7, y, 'q' if y % 4 == 3 else 'p')
        put(17, y, 'q')
    for x in range(8, 17): put(x, 6, 'P')
    for y in range(7, 18): put(8, y, 'P')
    for y in range(16, 19):                      # 書頁邊（底）
        for x in range(8, 17): put(x, y, 'C' if y < 18 else 'c')
    put(7, 16, 'q'); put(7, 17, 'q'); put(7, 18, 'q')
    for (x, y) in ((9, 7), (16, 7), (9, 15), (16, 15)): put(x, y, 'g')   # 金色包角
    star = ["..G..", ".GWG.", "GWWWG", ".GWG.", "..G.."]                 # 封面星芒
    for dy, row in enumerate(star):
        for dx, ch in enumerate(row):
            if ch != '.': put(10 + dx, 8 + dy, ch)
    for (x, y, c) in ((18, 3, 'G'), (19, 2, 'W'), (17, 2, 'G'), (18, 1, 'G'), (3, 4, 'B'), (4, 3, 'B'), (4, 5, 'B'), (5, 4, 'b')):
        pass
    return [''.join(r) for r in g]
SKILL = skill_rows()

def tile():
    im = Image.open(os.path.join(UI, 'btn-mail.png')).convert('RGBA'); px = im.load()
    A, Bc, D = (110, 71, 59, 255), (128, 84, 65, 255), (83, 52, 50, 255)
    for y in range(6, 20):
        for x in range(3, 21): px[x, y] = A
    for y in range(3, 6):                                   # 上緣亮一點（和其他圖示一樣）
        for x in range(4, 20): px[x, y] = Bc if y > 3 else A
    for x in range(4, 20): px[x, 19] = D if x > 6 else A
    for y in range(6, 20):
        px[3, y] = Bc if y < 12 else A; px[20, y] = D if y > 9 else A
    return im

def draw(rows):
    im = tile(); px = im.load()
    for y, row in enumerate(rows):
        for x, ch in enumerate(row):
            if ch in PAL: px[x, y] = PAL[ch] + (255,)
    return im

if __name__ == '__main__':
    out = sys.argv[1] if len(sys.argv) > 1 else UI
    e = draw(EQUIP); e.save(os.path.join(out, 'btn-equip2.png')); e.save(os.path.join(out, 'btn-gear2.png'))
    draw(SKILL).save(os.path.join(out, 'btn-skill2.png'))
    print('ok')
