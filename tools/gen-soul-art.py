# 招魂系統的素材（2026-12-09）。
#   python tools/gen-soul-art.py [PixelLab 原圖資料夾]
# 產生：
#   assets/items/souls.png   魂魄待機小圖集：既有怪物圖的「左下方向待機」取 4 幀、縮到 80px 圖格（不修改原始怪物美術，只擷取與縮放）。
#                            一列一隻（11 列；守衛長共用守衛、霸王共用哥布林王），附身靈體、魂魄圖鑑、招魂祭壇的結果都用這一張，
#                            不必為了顯示魂魄載入整隻怪物的走路、攻擊、受擊、死亡動畫。朝右時由程式水平翻轉。
#   assets/items/tfcards.png 魂魄與招魂幡的道具圖示（32×32，7 欄 × 5 列；格序 = src/loot.js 的 TFQ，第 13 格 = 招魂幡，之後的魂魄往後挪一格）。
#   （給了原圖資料夾時）assets/ui/altar.png 招魂祭壇、招魂幡圖示來源 banner.png → tfcards 第 13 格。
import os, sys
from PIL import Image, ImageDraw
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = os.path.join(ROOT, 'assets')
SRC = sys.argv[1] if len(sys.argv) > 1 else None
QC = [(214, 214, 214), (110, 214, 110), (96, 160, 255), (190, 110, 255), (255, 96, 80)]
CELL, FIT, NFR = 80, 76, 4
# 列序（src/game.js 的 SOUL_ROW 必須相同）：(原檔, 圖格, 每列幀數, 待機幀數)
ROWS = [('slime.png', 96, 6, 4), ('scar-rabbit.png', 96, 6, 4), ('crypt-skeleton.png', 124, 8, 8), ('goblin.png', 96, 6, 4), ('goblin-archer.png', 96, 6, 4), ('crypt-ghoul.png', 126, 8, 8),
        ('goblin-warrior.png', 96, 6, 4), ('crypt-necromancer.png', 132, 8, 8), ('crypt-guardian.png', 132, 8, 8), ('goblin-king.png', 192, 6, 4), ('crypt-lich-idle.png', 228, 8, 8),
        # 2026-12-13：各副本專屬小王＋第三章〈失落的王城〉（圖格 = 圖寬 ÷ 8 幀）
        ('goblin-mage.png', 0, 8, 8), ('crypt-knell.png', 0, 8, 8), ('castle-footman.png', 0, 8, 8), ('castle-crossbow.png', 0, 8, 8), ('castle-lancer.png', 0, 8, 8),
        ('castle-shield.png', 0, 8, 8), ('castle-banner.png', 0, 8, 8), ('castle-executioner.png', 0, 8, 8), ('castle-king-idle.png', 0, 8, 8),
        # 2026-12-22：第四章〈凜冬熔爐〉（Beta）
        ('forge-fraid.png', 0, 8, 8), ('forge-fwolf.png', 0, 8, 8), ('forge-fbomb.png', 0, 8, 8), ('forge-fsham.png', 0, 8, 8), ('forge-ftroll.png', 0, 8, 8),
        ('forge-fhunt.png', 0, 8, 8), ('forge-fgiant-idle.png', 0, 8, 8)]
# 圖示格序 = TFQ：(列, 品質)
FORMS = [(0, 0), (1, 0), (2, 0), (3, 1), (4, 1), (5, 1), (6, 2), (7, 2), (8, 2), (9, 3), (8, 3), (9, 4), (10, 4),
         (11, 3), (12, 3), (13, 0), (14, 1), (15, 1), (16, 2), (17, 2), (18, 3), (19, 4),
         (20, 0), (21, 1), (22, 1), (23, 2), (24, 2), (25, 3), (26, 4)]  # 第 13 個以後的圖示往後挪一格（第 13 格是招魂幡）
DIR = 1  # 左下
sheet = Image.new('RGBA', (CELL * NFR, CELL * len(ROWS)), (0, 0, 0, 0)); meta = []
for r, (f, cell, cols, nf) in enumerate(ROWS):
    im = Image.open(os.path.join(A, 'sprites', f)).convert('RGBA'); cell = cell or im.width // cols
    fr = [im.crop((i * cell, DIR * cell, i * cell + cell, DIR * cell + cell)) for i in [round(j * nf / NFR) % nf for j in range(NFR)]]
    bbs = [x.getchannel('A').getbbox() for x in fr]
    x0, y0, x1, y1 = min(b[0] for b in bbs), min(b[1] for b in bbs), max(b[2] for b in bbs), max(b[3] for b in bbs)
    k = min(1, FIT / (x1 - x0), FIT / (y1 - y0)); w, h = max(1, round((x1 - x0) * k)), max(1, round((y1 - y0) * k))
    for i, x in enumerate(fr):
        m = x.crop((x0, y0, x1, y1))
        if k < 1: m = m.resize((w, h), Image.LANCZOS)
        sheet.alpha_composite(m, (i * CELL + (CELL - w) // 2, r * CELL + CELL - 2 - h))
    meta.append(h)
sheet.save(os.path.join(A, 'items', 'souls.png'), optimize=True)
print('assets/items/souls.png', sheet.size, os.path.getsize(os.path.join(A, 'items', 'souls.png')), 'bytes; 各列高度（SOUL_H）=', meta)
# 圖示：深色圓底＋品質色魂火光暈＋怪物縮圖（不是卡片）
TFC_ROWS = 5  # src/game.js 的 TFC_ROWS 必須相同（第四章起 5 列：29 個魂魄＋招魂幡）
out = Image.new('RGBA', (224, TFC_ROWS * 32), (0, 0, 0, 0))
for i, (r, q) in enumerate(FORMS):
    c = Image.new('RGBA', (32, 32), (0, 0, 0, 0)); d = ImageDraw.Draw(c); col = QC[q]
    d.ellipse((2, 3, 29, 30), fill=(14, 12, 18, 255))
    for j, a in enumerate((70, 110, 160)):
        d.ellipse((4 + j * 2, 5 + j * 2, 27 - j * 2, 28 - j * 2), fill=tuple(int(v * (0.18 + 0.1 * j)) for v in col) + (255,))
    d.polygon([(16, 0), (20, 6), (16, 5), (12, 6)], fill=col + (230,))  # 頂端的小魂火
    m = sheet.crop((0, r * CELL, CELL, r * CELL + CELL)); bb = m.getchannel('A').getbbox(); m = m.crop(bb)
    k = min(22 / m.width, 23 / m.height); w, h = max(1, round(m.width * k)), max(1, round(m.height * k)); m = m.resize((w, h), Image.LANCZOS)
    c.alpha_composite(m, (16 - w // 2, 29 - h))
    d.ellipse((2, 3, 29, 30), outline=col + (255,))
    s = i if i < 13 else i + 1
    out.alpha_composite(c, ((s % 7) * 32, (s // 7) * 32))
bp = os.path.join(SRC, 'banner.png') if SRC else os.path.join(A, 'ui', 'soul-banner.png')
if SRC:
    b = Image.open(bp).convert('RGBA'); b = b.crop(b.getchannel('A').getbbox()); b.save(os.path.join(A, 'ui', 'soul-banner.png'), optimize=True)
    a = Image.open(os.path.join(SRC, 'altar.png')).convert('RGBA'); a.save(os.path.join(A, 'ui', 'altar.png'), optimize=True)
    print('assets/ui/altar.png', a.size, os.path.getsize(os.path.join(A, 'ui', 'altar.png')), 'bytes')
b = Image.open(os.path.join(A, 'ui', 'soul-banner.png')).convert('RGBA'); k = min(30 / b.width, 30 / b.height)
b = b.resize((round(b.width * k), round(b.height * k)), Image.BOX)
out.alpha_composite(b, (13 % 7 * 32 + 16 - b.width // 2, 32 + 16 - b.height // 2))
out.save(os.path.join(A, 'items', 'tfcards.png'), optimize=True)
print('assets/items/tfcards.png', out.size, os.path.getsize(os.path.join(A, 'items', 'tfcards.png')), 'bytes')
