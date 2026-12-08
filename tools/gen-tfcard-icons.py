# 變身卡與變身卷軸的道具圖示：assets/items/tfcards.png（32×32 一格，7 欄 × 2 列；格序 = src/loot.js 的 TFQ 順序，第 13 格是變身卷軸）。
#   python tools/gen-tfcard-icons.py
# 卡片 = 程式畫的卡框（顏色照品質）＋既有怪物圖集的正面待機第一幀縮圖（共用現有怪物美術，不另外生成角色圖）。
# 卷軸 = 既有的 items/scroll.png 換成紫色調。新增變身時在 FORMS 加一筆再重跑。
import os
from PIL import Image, ImageDraw, ImageEnhance
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
A = os.path.join(ROOT, 'assets')
QC = [(214, 214, 214), (110, 214, 110), (96, 160, 255), (190, 110, 255), (255, 96, 80)]
# 順序必須和 src/loot.js 的 TFQ 相同：(原檔, 圖格, 品質)
FORMS = [('slime.png', 96, 0), ('scar-rabbit.png', 96, 0), ('crypt-skeleton.png', 124, 0), ('goblin.png', 96, 1), ('goblin-archer.png', 96, 1), ('crypt-ghoul.png', 126, 1),
         ('goblin-warrior.png', 96, 2), ('crypt-necromancer.png', 132, 2), ('crypt-guardian.png', 132, 2), ('goblin-king.png', 192, 3), ('crypt-guardian.png', 132, 3),
         ('goblin-king.png', 192, 4), ('crypt-lich-idle.png', 228, 4)]
out = Image.new('RGBA', (224, 64), (0, 0, 0, 0))
for i, (f, cell, q) in enumerate(FORMS):
    c = Image.new('RGBA', (32, 32), (0, 0, 0, 0)); d = ImageDraw.Draw(c); col = QC[q]
    d.rounded_rectangle((4, 1, 27, 30), 3, fill=(20, 16, 14, 255))
    d.rounded_rectangle((5, 2, 26, 29), 2, fill=tuple(int(v * 0.42) for v in col) + (255,))
    d.rounded_rectangle((7, 4, 24, 27), 1, fill=(38, 30, 26, 255))
    d.rectangle((7, 4, 24, 5), fill=tuple(int(v * 0.75) for v in col) + (255,))
    src = Image.open(os.path.join(A, 'sprites', f)).convert('RGBA').crop((0, 0, cell, cell))
    bb = src.getchannel('A').getbbox(); m = src.crop(bb)
    k = min(18 / m.width, 20 / m.height); w, h = max(1, round(m.width * k)), max(1, round(m.height * k))
    m = m.resize((w, h), Image.LANCZOS)
    c.alpha_composite(m, (16 - w // 2, 27 - h))
    d.rounded_rectangle((5, 2, 26, 29), 2, outline=col + (255,))
    out.alpha_composite(c, ((i % 7) * 32, (i // 7) * 32))
s = Image.open(os.path.join(A, 'items', 'scroll.png')).convert('RGBA')
bb = s.getchannel('A').getbbox(); s = s.crop(bb); k = min(26 / s.width, 26 / s.height); s = s.resize((round(s.width * k), round(s.height * k)), Image.LANCZOS)
r, g, b, a = s.split(); gray = Image.merge('RGB', (r, g, b)).convert('L')
tint = Image.merge('RGBA', (gray.point(lambda v: min(255, int(v * 0.95 + 20))), gray.point(lambda v: int(v * 0.62)), gray.point(lambda v: min(255, int(v * 1.1 + 30))), a))
out.alpha_composite(tint, (13 % 7 * 32 + 16 - tint.width // 2, 32 + 16 - tint.height // 2))
out.save(os.path.join(A, 'items', 'tfcards.png'), optimize=True)
print('assets/items/tfcards.png', out.size, os.path.getsize(os.path.join(A, 'items', 'tfcards.png')), 'bytes')
