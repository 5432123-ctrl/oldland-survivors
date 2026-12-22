# 聖誕節活動的素材整理（一次性；之後要換某張圖時照同樣的規則重跑）。聖誕素材是獨立的一套，檔名都是 xmas-*／santa，不覆蓋任何原本的素材。
#   python tools/xmas_assets.py <主工程師備好的素材資料夾> <PixelLab 下載資料夾> <第二批下載資料夾>
#   輸出：assets/props/xmas-*.png（建築、樹、聖誕樹 5 階段、裝飾小物）、assets/items/xmas-*.png（圖示、寵物圖）、assets/town/ground-xmas.jpg（另用 tools/xmas_ground.py）
#   之後用 python tools/pack_assets.py --file <上面那些 png> 轉成 WebP（要先建 .packlock）。
# 規則：聖誕版的建築與樹必須和原圖同尺寸（錨點、碰撞、煙囪、窗戶燈光都沿用原圖的座標）；風車左上角要留原本的扇葉樣板（scnMill 用它畫轉動的扇葉）。
import os, sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
P = os.path.join(ROOT, 'assets', 'props'); IT = os.path.join(ROOT, 'assets', 'items')
ART, DL, DL3 = sys.argv[1:4]
# 聖誕版 → 原圖（檢查尺寸用）
SAME = {
    'hall': (ART + '/x_hall.png', 'oldland-central-hall-274x274.png'), 'shop': (ART + '/x_shop.png', 'oldland-central-shop-210x210-m.png'),
    'house1': (ART + '/x_house1.png', 'oldland-central-house-187x187-m.png'), 'house2': (ART + '/x_house2.png', 'oldland-central-house-210x210-m.png'), 'house3': (ART + '/x_house3.png', 'oldland-central-house-210x210.png'),
    'windmill': (ART + '/x_windmill.png', 'oldland-central-windmill-body-274x274.png'), 'stall': (ART + '/x_stall.png', 'oldland-central-stall-156x156.png'), 'well': (ART + '/x_well.png', 'oldland-central-well-140x140.png'),
    'board': (ART + '/x_board.png', 'oldland-central-board-154x154.png'), 'shrine': (ART + '/x_shrine.png', 'oldland-soul-shrine-216x216.png'), 'pine': (ART + '/x_pine.png', 'oldland-central-pine-224x224.png'),
    'arch': (DL + '/arch.png', 'oldland-central-arch-235x235.png'), 'oak1': (DL + '/oak1.png', 'oldland-central-oak-168x168.png'), 'oak2': (DL + '/oak2.png', 'oldland-central-oak-185x185.png'),
    'pinegrove': (DL + '/pinegrove.png', 'oldland-central-pinegrove-224x224.png'), 'grove1': (DL + '/grove1.png', 'oldland-central-mixedgrove-224x224.png'), 'grove2': (DL + '/grove2.png', 'oldland-central-mixedgrove-281x281.png'),
    'blossom': (DL + '/blossom.png', 'oldland-central-blossomoak-224x224.png')
}
out = []
for k, (src, org) in SAME.items():
    im = Image.open(src).convert('RGBA'); o = Image.open(os.path.join(P, org)).convert('RGBA')
    assert im.size == o.size, (k, im.size, o.size)
    if k == 'windmill': # 左上角的扇葉樣板：清掉聖誕版自己的，貼回原圖的（scnMill 的 sail 樣板 2,2,26,64）
        im.paste((0, 0, 0, 0), (0, 0, 40, 76)); im.paste(o.crop((0, 0, 40, 76)), (0, 0))
    im.save(os.path.join(P, f'xmas-{k}.png'), optimize=True); out.append(f'props/xmas-{k}.png')
for i, src in enumerate([ART + '/tree1.png', ART + '/tree2.png', ART + '/tree3.png', DL + '/tree4.png', ART + '/tree5.png']):
    Image.open(src).convert('RGBA').save(os.path.join(P, f'xmas-tree-{i + 1}.png'), optimize=True); out.append(f'props/xmas-tree-{i + 1}.png')
for k, src in {'snowman': DL + '/d_snowman.png', 'gifts': DL + '/d_gifts.png', 'cane': DL + '/d_cane.png', 'sleigh': DL + '/d_sleigh.png', 'wreath': DL3 + '/d_wreath.png'}.items():
    Image.open(src).convert('RGBA').save(os.path.join(P, f'xmas-{k}.png'), optimize=True); out.append(f'props/xmas-{k}.png')
for k, src in {'orn': DL + '/i_orn.png', 'pts': DL + '/i_pts.png', 'petbox': DL + '/i_petbox.png', 'redbox': DL3 + '/i_red2.png', 'pickbox': DL + '/i_pick.png'}.items():
    Image.open(src).convert('RGBA').save(os.path.join(IT, f'xmas-{k}.png'), optimize=True); out.append(f'items/xmas-{k}.png')
# 寵物：4 隻 × 8 方向（下、左下、左、左上、上、右上、右、右下，同 dirOf），每格 48×48，一列排開
DIRS = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']
sheet = Image.new('RGBA', (48 * 32, 48), (0, 0, 0, 0))
for pi, name in enumerate(['ginger', 'snow', 'deer', 'star']):
    for di, d in enumerate(DIRS):
        im = Image.open(f'{DL}/{name}/Idle/rotations/{d}.png').convert('RGBA'); assert im.size == (48, 48), im.size
        bb = im.getbbox(); print(name, d, bb) if di == 0 else None
        sheet.paste(im, ((pi * 8 + di) * 48, 0))
sheet.save(os.path.join(IT, 'xmas-pets.png'), optimize=True); out.append('items/xmas-pets.png')
print(' '.join(out))
