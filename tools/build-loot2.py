# v1.13.0 裝備池擴充：組 assets/items/loot2.png（10 欄 × 17 列、每格 32px；第三章起 17 列）。
#   第 0–97 格原封不動複製 assets/items/loot.png（舊版用戶端繼續用 loot.png，兩張並存）；
#   第 98–138 格是新裝備：素材包裡沒用過的替代圖示（素材包/裝備圖示/*_alt_*.png、alt_*.png）＋ PixelLab pixflux 32px 新生成（素材包/裝備圖示/v113/）。
#   python tools/build-loot2.py
from PIL import Image
import os
R = os.path.join(os.path.dirname(__file__), '..')
P = os.path.join(R, '素材包', '裝備圖示')
CELLS = {
    98: 'alt:26_c_sword1_alt_0e91b2', 99: 'alt:alt_bladeA', 100: 'alt:09_g_body2k_alt_a5940d', 101: 'v113:g_legs1', 102: 'alt:12_g_neck2_alt_0c6938',
    103: 'alt:41_c_staff3_alt_054242', 104: 'alt:alt_bowB', 105: 'alt:28_c_belt1_alt_525fb4', 106: 'alt:47_c_belt4_alt_b31281', 107: 'v113:c_foot1',
    108: 'v113:g_body2a', 109: 'v113:g_body2s', 110: 'v113:g_hand2', 111: 'v113:g_foot2', 112: 'alt:17_g_belt3_alt_33738c', 113: 'v113:g_head2',
    114: 'alt:36_c_body2m_alt_99f830', 115: 'alt:09_g_body2k_alt_d0ef52', 116: 'v113:c_hand2', 117: 'v113:c_foot2', 118: 'alt:28_c_belt1_alt_255881', 119: 'v113:c_legs2',
    120: 'v113:g_body3k', 121: 'v113:g_body3m', 122: 'v113:g_legs3', 123: 'alt:22_g_hand5_alt_c38244', 124: 'v113:g_head3', 125: 'alt:12_g_neck2_alt_a84233',
    126: 'v113:c_body3k', 127: 'alt:36_c_body2m_alt_3f0386', 128: 'v113:c_legs3', 129: 'v113:c_hand3', 130: 'v113:c_foot3b', 131: 'alt:47_c_belt4_alt_e9599c', 132: 'alt:04_g_ring1_alt_9bb098',
    133: 'alt:22_g_hand5_alt_efbce2', 134: 'v113:g_foot4', 135: 'v113:g_ring4', 136: 'v113:c_body4', 137: 'v113:c_legs4', 138: 'v113:c_neck4',
}
# 第三章〈失落的王城〉（2026-12-13）：第 139–169 格是王城裝備（PixelLab 1-direction 32px，以既有圖示為風格參考：素材包/裝備圖示/v116k/k_<序>.png，序 = li − 139）
for i in range(31): CELLS[139 + i] = 'v116k:k_%d' % i
ROWS = 17
old = Image.open(os.path.join(R, 'assets', 'items', 'loot.png')).convert('RGBA')
out = Image.new('RGBA', (320, ROWS * 32), (0, 0, 0, 0))
out.paste(old.crop((0, 0, 320, 320)), (0, 0))
for i, src in CELLS.items():
    kind, name = src.split(':')
    f = os.path.join(P, name + '.png') if kind == 'alt' else os.path.join(P, kind, name + '.png')
    t = Image.open(f).convert('RGBA')
    if t.size != (32, 32): t = t.resize((32, 32), Image.NEAREST)
    out.paste(t, ((i % 10) * 32, (i // 10) * 32), t)
dst = os.path.join(R, 'assets', 'items', 'loot2.png')
out.save(dst, optimize=True)
print(dst, out.size, os.path.getsize(dst), 'bytes; decoded', out.size[0] * out.size[1] * 4, 'bytes')
