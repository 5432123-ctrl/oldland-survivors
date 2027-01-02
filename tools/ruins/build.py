# 晨曦城遺跡（廢墟城鎮）＋中央村東側斷橋：地圖資料的唯一來源。
#   python -I tools/ruins/build.py            全部重做（素材、地面、src/ruinmap.js、全景圖）
#   python -I tools/ruins/build.py --fast     只重做 src/ruinmap.js 與全景圖（地面沿用上次的）
# 產出：
#   assets/ruins/ground.jpg            廢墟城鎮的地面（世界 3600×2600，烘成 2400×1734，遊戲裡放大 1.5 倍畫）
#   assets/ruins/site-<圖>.png          每一棟「工程點」建築各自一張（之後的「建設中／完工」是另一張圖，不必重做地圖）
#   assets/ruins/decor.png             碎石、枯樹、雜草、路燈…共用的一張小圖集
#   assets/town/ground-east.jpg        中央村東側延伸（斷橋與河），接在原本的地面右邊
#   assets/town/east.png               中央村東側用到的物件（斷橋、先遣營地、告示牌、路標、營火、小船）
#   src/ruinmap.js                     window.OL_RUINMAP：尺寸、圖格、工程點、裝飾、區域、碰撞
#   tools/ruins/preview/*.jpg          全景圖與檢查用的圖
# 原始素材（PixelLab 生成，tools/ruins/raw/）不進遊戲；只依賴 Pillow。
import json, math, os, random, sys
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageOps

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
RAW = os.path.join(ROOT, 'tools', 'ruins', 'raw')
PRE = os.path.join(ROOT, 'tools', 'ruins', 'preview')
OUT = os.path.join(ROOT, 'assets', 'ruins')
FAST = '--fast' in sys.argv
LIB = '--lib' in sys.argv     # 只載入資料（給 fpview.py 用），不輸出任何檔案
os.makedirs(OUT, exist_ok=True); os.makedirs(PRE, exist_ok=True)

W, H = 3600, 2600          # 世界座標
GS = 1.5                   # 地面圖放大倍率
BW, BH = int(W / GS), int(math.ceil(H / GS))
RIVER = 360                # 河岸（x 小於這裡是河）
AVE = 1500                 # 晨曦大道的 y
rnd = random.Random(20270102)

# ───────── 圖：key → (原始檔, 種類)。種類 site＝工程點建築（各自一張）、decor＝共用小圖集、east＝中央村東側
SPR = {
    'keep': ('keep', 'site'), 'cgate': ('cgate', 'site'), 'ctower': ('ctower', 'site'),
    'gate': ('gate', 'site'), 'tower': ('tower', 'site'), 'wall': ('wall', 'site'), 'breach': ('breach', 'site'),
    'guild': ('guild', 'site'), 'academy': ('academy', 'site'), 'casino': ('casino', 'site'),
    'fountain': ('fountain', 'site'), 'monument': ('monument', 'site'),
    'house1': ('house1', 'site'), 'house2': ('house2', 'site'), 'house3': ('house3', 'site'),
    'shop': ('shop', 'site'), 'stalls': ('stalls', 'site'),
    's_pet': ('s_pet', 'site'), 's_curio': ('s_curio', 'site'), 's_alch': ('s_alch', 'site'), 's_tailor': ('s_tailor', 'site'), 's_stable': ('s_stable', 'site'), 's_inn': ('s_inn', 'site'),
    'bridge': ('bridge', 'site'),
    'rubble0': ('rubble0', 'decor'), 'rubble1': ('rubble1', 'decor'), 'rubble2': ('rubble2', 'decor'), 'rubble3': ('rubble3', 'decor'),
    'cart0': ('cart0', 'decor'), 'cart1': ('cart1', 'decor'), 'cart3': ('cart3', 'decor'),
    'pillar0': ('pillar0', 'decor'), 'pillar1': ('pillar1', 'decor'), 'pillar3': ('pillar3', 'decor'),
    'barrels0': ('barrels0', 'decor'), 'barrels2': ('barrels2', 'decor'),
    'sign0': ('sign0', 'decor'), 'sign1': ('sign1', 'decor'), 'sign2': ('sign2', 'decor'), 'sign3': ('sign3', 'decor'),
    'lamp0': ('lamp0', 'decor'), 'lamp1': ('lamp1', 'decor'), 'lamp2': ('lamp2', 'decor'), 'lamp3': ('lamp3', 'decor'),
    'bush0': ('bush0', 'decor'), 'bush1': ('bush1', 'decor'), 'bush2': ('bush2', 'decor'), 'bush3': ('bush3', 'decor'),
    'tree1': ('tree1', 'decor'), 'tree2': ('tree2', 'decor'),
    'well': ('well1', 'decor'), 'statue0': ('statue0', 'decor'), 'statue1': ('statue1', 'decor'), 'statue3': ('statue3', 'decor'),
    'camp': ('camp', 'decor'), 'fire': ('fire0', 'decor'), 'post': ('post3', 'decor'), 'notice': ('notice1', 'decor'), 'boat': ('boat', 'decor'),
    'scaffold': ('scaffold', 'decor'), 'mats0': ('mats0', 'decor'), 'mats1': ('mats1', 'decor'),
    # 完工後的街道小物（修好的路燈、活的樹、花叢、水井、雕像）與重建貢獻榜
    'lamp_d': ('lamp_done', 'decor'), 'tree_d': ('tree_done', 'decor'), 'bush_d': ('bush_done', 'decor'), 'well_d': ('well_done', 'decor'), 'statue_d': ('statue_done', 'decor'), 'board': ('board', 'decor'),
    # 完工版城市（tools/ruins/city.py）專用：新的民宅、教堂、宅邸、城外的風車與穀倉；行道樹、樹籬、花壇、旗幟、長椅、市集推車、乾草堆、柵欄
    'house4': ('c_townhouse', 'site'), 'house5': ('c_cottage', 'site'), 'chapel': ('c_chapel', 'site'), 'manor': ('c_manor', 'site'), 'windmill': ('c_windmill', 'site'), 'barn': ('c_barn', 'site'),
    'oak': ('c_oak', 'decor'), 'maple': ('c_maple', 'decor'), 'cypress': ('c_cypress', 'decor'), 'hedge': ('c_hedge', 'decor'), 'hedge2': ('c_hedge2', 'decor'), 'bed0': ('c_bed0', 'decor'), 'bed1': ('c_bed1', 'decor'),
    'banner': ('c_banner', 'decor'), 'bench': ('c_bench', 'decor'), 'mcart0': ('c_mcart0', 'decor'), 'mcart1': ('c_mcart1', 'decor'), 'mcart2': ('c_mcart2', 'decor'), 'hay0': ('c_hay0', 'decor'), 'hay1': ('c_hay1', 'decor'), 'fence': ('c_fence', 'decor'),
    'rock0': ('rock0', 'east'), 'rock1': ('rock1', 'east'), 'rock2': ('rock2', 'east'), 'reed0': ('reed0', 'east'), 'reed1': ('reed1', 'east'), 'reed2': ('reed2', 'east'), 'jetty': ('jetty', 'east'),
}
EAST = ['bridge', 'bridge_b', 'bridge_d', 'board', 'camp', 'fire', 'post', 'notice', 'boat', 'rock0', 'rock1', 'rock2', 'reed0', 'reed1', 'reed2', 'jetty']  # 中央村東側也會用到的（另外排一張小圖）
# 阻擋半徑（世界 px；0＝可以走過去）與「走到後面時變半透明」。沒列的：建築＝可見寬 × 0.3、小物＝0
RAD = {'keep': 0, 'cgate': 78, 'ctower': 46, 'gate': 0, 'tower': 58, 'wall': 0, 'breach': 0, 'fountain': 100, 'monument': 56, 'stalls': 0, 'bridge': 0,
       'tree1': 14, 'tree2': 16, 'well': 26, 'statue0': 18, 'statue1': 18, 'statue3': 18, 'pillar0': 16, 'pillar1': 16, 'pillar3': 16, 'lamp0': 8, 'lamp1': 8, 'lamp2': 8, 'lamp3': 8,
       'camp': 54, 'fire': 20, 'post': 8, 'notice': 18, 'boat': 40, 'scaffold': 34, 'cart0': 30, 'cart1': 30, 'cart3': 30, 'barrels0': 26, 'barrels2': 26, 'mats0': 28, 'mats1': 28,
       'rubble0': 36, 'rubble1': 34, 'rubble2': 36, 'rubble3': 36, 'sign0': 22, 'sign1': 22, 'sign2': 22, 'sign3': 22, 'rock0': 36, 'rock1': 36, 'rock2': 36,
       'lamp_d': 8, 'tree_d': 14, 'well_d': 26, 'statue_d': 18, 'board': 30,
       'oak': 14, 'maple': 13, 'cypress': 12, 'hedge': 0, 'hedge2': 0, 'bed0': 0, 'bed1': 0, 'banner': 7, 'bench': 22, 'mcart0': 30, 'mcart1': 30, 'mcart2': 30, 'hay0': 32, 'hay1': 32, 'fence': 0, 'bush_d': 0}
NOFADE = {'fountain', 'bridge', 'boat', 'fire', 'stalls', 'breach'}

BOX = {}   # 原始檔名 → 裁切框的左上角（同一棟的三種狀態用它對齊）
def load(name):
    im = Image.open(os.path.join(RAW, name + '.png')).convert('RGBA')
    if name in ('keep', 'keep_build'):  # 生成時底下多了一塊灰白色的底：去掉
        px = im.load()
        for y in range(330, im.height):
            for x in range(im.width):
                r, g, b, a = px[x, y]
                if a and min(r, g, b) > 168 and max(r, g, b) - min(r, g, b) < 26: px[x, y] = (0, 0, 0, 0)
    a = im.split()[3].point(lambda v: 255 if v > 40 else 0)
    box = a.getbbox()
    BOX[name] = (max(0, box[0] - 1), max(0, box[1] - 1))
    return im.crop((max(0, box[0] - 1), max(0, box[1] - 1), min(im.width, box[2] + 1), min(im.height, box[3] + 1)))

def foot(im):
    """落地點：底部四分之一的不透明像素的水平中心；y＝底邊往上一點（俯視的建築底面有深度）"""
    a = im.split()[3]; w, h = im.size; px = a.load()
    xs = [x for y in range(int(h * 0.78), h) for x in range(w) if px[x, y] > 128]
    ax = sum(xs) / len(xs) if xs else w / 2
    return round(ax, 1), round(h - min(h * 0.16, w * 0.13) - 1, 1)

IM, META = {}, {}
for k, (f, kind) in SPR.items():
    im = load(f); IM[k] = im; ax, ay = foot(im)
    big = kind == 'site'
    META[k] = {'kind': kind, 'w': im.width, 'h': im.height, 'ax': ax, 'ay': ay, 'r': RAD.get(k, round(im.width * 0.3) if big else 0), 'fade': 0 if k in NOFADE else (1 if big or k in ('tree1', 'tree2', 'camp', 'scaffold', 'oak', 'maple', 'cypress', 'tree_d') else 0)}
KS = 1.4  # 城堡是全城最大的建築：放大 1.4 倍
IM['keep'] = IM['keep'].resize((int(IM['keep'].width * KS), int(IM['keep'].height * KS)), Image.BICUBIC)
META['keep'].update(w=IM['keep'].width, h=IM['keep'].height, ax=round(255 * KS), ay=round(402 * KS))       # 城堡：落地點在正面樓梯口上方（阻擋另外用下面的 BLOCK）
META['jetty'].update(ax=0, ay=0)          # 小碼頭：左上角對齊（排在最前面畫，角色走在上面）
META['bridge'].update(ax=0, ay=52)        # 橋：左上角對齊（原圖可見範圍的左緣）、橋面中線在 y = 52
META['gate'].update(ay=META['gate']['h'] - 34)
META['breach'].update(ay=META['breach']['h'] - 30)
META['wall'].update(ay=META['wall']['h'] - 40)
META['stalls'].update(ay=META['stalls']['h'] - 26)

# ───────── 三種狀態（晨曦城全民重建）：每張工程點建築另有「建設中」（<圖>_b）與「完工」（<圖>_d）。
#   三張是同一張原圖改出來的（同一個畫布、同一個角度與落地位置），所以用各自的裁切框和原圖的差把落地點對齊，地圖上的座標不必改。
FPS = {'keep': KS}
VAR = {'b': '_build', 'd': '_done'}
VOFF = {}   # 狀態圖 → (原圖, 原圖座標的位移)：手寫的碰撞外框照這個位移搬過去
for k in [k for k, m in META.items() if m['kind'] == 'site']:
    f = SPR[k][0]; sc = FPS.get(k, 1)
    for v, suf in VAR.items():
        if not os.path.exists(os.path.join(RAW, f + suf + '.png')): continue
        im = load(f + suf); ox, oy = BOX[f][0] - BOX[f + suf][0], BOX[f][1] - BOX[f + suf][1]
        if sc != 1: im = im.resize((int(im.width * sc), int(im.height * sc)), Image.BICUBIC)
        kv = k + '_' + v; IM[kv] = im; VOFF[kv] = (k, ox, oy); FPS[kv] = sc
        META[kv] = dict(META[k], w=im.width, h=im.height, ax=round(META[k]['ax'] + ox * sc, 1), ay=round(META[k]['ay'] + oy * sc, 1))

# ───────── 碰撞外框（FP）：每張建築圖「實際接觸地面」的範圍，圖上座標的多邊形。沒有手寫的用 auto_quad 從底部輪廓推算（斜視角建築的底面是平行四邊形）。
#   CUT＝外框裡可以走的範圍（例如城堡正面的樓梯）；FPS＝這張圖載入後放大的倍率（手寫座標照原圖寫）。改完跑 python -I tools/ruins/fpview.py 看外框疊圖。
#   遊戲裡（src/game.js 的 ruinGrid）把這些多邊形畫進 8 px 的格子，角色腳下的格子被擋住就不能走；小物件（樹、柱子、石堆）仍用 RAD 的橢圓。
SLW = 20   # 遮擋用的直條寬度：建築切成直條，各自用「那一條最前面的落地線」排前後，角色站在斜牆前面才不會被牆蓋住
def contour(im):
    a = im.split()[3]; w, h = im.size; px = a.load(); bot = [None] * w
    for x in range(w):
        for y in range(h - 1, -1, -1):
            if px[x, y] > 128: bot[x] = y; break
    return bot
def auto_quad(im):
    bot = contour(im); xs = [x for x in range(im.width) if bot[x] is not None]; x0, x1 = xs[0], xs[-1]; ww = x1 - x0
    def med(a, b): v = sorted(bot[x] for x in range(int(a), int(b) + 1) if bot[x] is not None); return v[len(v) // 2]
    yF = max(bot[x] for x in xs); xf = [x for x in xs if bot[x] >= yF - 3]; xF = sum(xf) / len(xf)
    L = (x0 + 0.05 * ww, med(x0 + 0.02 * ww, x0 + 0.1 * ww)); R = (x1 - 0.05 * ww, med(x1 - 0.1 * ww, x1 - 0.02 * ww))
    return [[round(L[0]), round(L[1])], [round(xF), round(yF)], [round(R[0]), round(R[1])], [round(L[0] + R[0] - xF), round(L[1] + R[1] - yF)]]
def auto_hex(im, d=0.19):
    """一般的房子：左、前、右三個底角從輪廓抓，後面三個點往上推一個進深（圖寬 × d）"""
    L, F, R, _ = auto_quad(im); w = im.width; dd = w * d
    return [L, F, R, [round(R[0] - 0.04 * w), round(R[1] - dd)], [round((L[0] + R[0]) / 2), round(min(L[1], R[1]) - dd - 0.06 * w)], [round(L[0] + 0.04 * w), round(L[1] - dd)]]
def ell(cx, cy, rx, ry, n=14): return [[round(cx + rx * math.cos(i * 2 * math.pi / n)), round(cy + ry * math.sin(i * 2 * math.pi / n))] for i in range(n)]
FP_MAN = {
    # 城堡（原圖座標）：主體＋正面左右兩堆落石；正面樓梯可以走到門口（CUT）
    'keep': [[[58, 340], [72, 366], [100, 375], [150, 372], [330, 398], [352, 404], [378, 396], [465, 350], [462, 300], [335, 222], [160, 238], [62, 300]],
             [[262, 412], [300, 455], [400, 440], [440, 395], [380, 398], [352, 406]], [[20, 352], [40, 395], [95, 398], [100, 376], [70, 366], [58, 342]]],
    'ctower': [[[30, 222], [85, 252], [150, 225], [140, 200], [85, 182], [35, 200]]],
    'gate': [[[40, 150], [45, 172], [120, 186], [200, 200], [255, 190], [250, 150], [200, 135], [110, 130]]],
    'tower': [ell(118, 200, 78, 34)],
    'breach': [[[20, 165], [60, 185], [150, 225], [240, 205], [250, 170], [215, 120], [110, 120], [40, 140]]],
    'fountain': [ell(128, 112, 118, 66)],
    'cgate': [[[22, 150], [135, 205], [250, 180], [240, 120], [135, 95], [30, 105]]],
    'monument': [[[6, 178], [125, 234], [228, 182], [112, 128]]],
    'academy': [[[18, 205], [155, 260], [250, 222], [113, 168]]],
    'stalls': [[[12, 118], [190, 168], [260, 156], [255, 118], [90, 68], [18, 85]]],
}
FP_QUAD = {'wall', 'casino'}   # 底面就是平行四邊形的：直接用 auto_quad
CUT = {'keep': [[[105, 428], [185, 462], [227, 392], [248, 398], [248, 338], [198, 334], [168, 342]]]}
# 完工版城市：城門要走得過去（兩側的門柱各一塊，中間的門洞不擋）；風車是圓的。寫的是「完工那張圖」自己的座標
FP_OVR = {
    'gate_d': [[[8, 178], [32, 202], [78, 196], [98, 170], [96, 140], [62, 128], [36, 140]], [[128, 214], [160, 240], [226, 216], [232, 172], [204, 142], [152, 136], [140, 166], [150, 196]]],
    'cgate_d': [[[0, 150], [18, 186], [58, 174], [62, 122], [22, 104]], [[104, 188], [132, 226], [204, 202], [204, 122], [114, 108], [108, 150]]],
    'windmill': [ell(118, 262, 62, 30)],
}
FP = {}
for kv, (k0, ox, oy) in VOFF.items():   # 手寫的外框與可走範圍：三種狀態共用（搬到各自的圖上）
    if k0 in FP_MAN: FP_MAN[kv] = [[[x + ox, y + oy] for x, y in pol] for pol in FP_MAN[k0]]
    if k0 in CUT: CUT[kv] = [[[x + ox, y + oy] for x, y in pol] for pol in CUT[k0]]
    if k0 in FP_QUAD: FP_QUAD.add(kv)
for k, m in META.items():
    if m['kind'] != 'site' or k.split('_')[0] == 'bridge': continue
    FP[k] = FP_OVR.get(k) or FP_MAN.get(k) or [auto_quad(IM[k]) if k in FP_QUAD else auto_hex(IM[k])]
    s = FPS.get(k, 1); w, h = IM[k].size; mk = Image.new('L', (w, h), 0); d = ImageDraw.Draw(mk)
    for pol in FP[k]: d.polygon([(x * s, y * s) for x, y in pol], fill=255)
    for pol in CUT.get(k, []): d.polygon([(x * s, y * s) for x, y in pol], fill=0)
    px = mk.load(); sl = []
    for i in range((w + SLW - 1) // SLW):
        v = [max(y for y in range(h) if px[x, y]) for x in range(i * SLW, min(w, (i + 1) * SLW)) if mk.crop((x, 0, x + 1, h)).getbbox()]
        sl.append(min(v) if v else None)
    known = [i for i, v in enumerate(sl) if v is not None]
    sl = [sl[min(known, key=lambda j: abs(j - i))] if v is None else v for i, v in enumerate(sl)]
    m['sl'] = [round(v - m['ay'] - 2) for v in sl]; m['r'] = 0
    m['fp'] = [[[round(x * s - m['ax'], 1), round(y * s - m['ay'], 1)] for x, y in pol] for pol in FP[k]]
    m['cut'] = [[[round(x * s - m['ax'], 1), round(y * s - m['ay'], 1)] for x, y in pol] for pol in CUT.get(k, [])]

# ───────── 工程點（重建的最小單位）。st＝重建階段：1 橋、2 城鎮基礎建設（含商業街，逐間修復）、3 公會大廳／三轉職業公會、4 賭場、5 中央城堡
#   parts：[圖, x, y, 翻轉]（世界座標＝落地點）；at：查看點；tag：地圖上的名牌位置（省略＝不掛名牌，走近才看得到）
SITES = [
    dict(id='bridge', n='銀流河大橋', st=1, d='west', at=[430, AVE], tr=110, tag=[300, AVE - 120], parts=[['bridge', 383, AVE, 1]],
         lore='連接中央村與晨曦城的唯一通道。災變當夜，守軍親手炸斷了橋，才擋住追兵。', hope='橋修好的那一天，通往晨曦城的路才會真正打開。'),
    dict(id='gate', n='西城門', st=2, d='west', at=[930, 1520], tr=96, tag=[930, 1250], parts=[['gate', 930, 1440, 0], ['tower', 770, 1250, 0], ['wall', 1110, 1310, 0], ['breach', 800, 1700, 0], ['tower', 930, 1960, 1], ['wall', 990, 540, 0], ['tower', 720, 2420, 1]],
         lore='晨曦城的正門。鐵閘門卡死在半空，城牆在門邊塌出一個缺口——現在大家都從缺口進城。', hope='城門重新升起，商隊的馬車才進得來。'),
    dict(id='plaza', n='晨曦廣場', st=2, d='plaza', at=[1800, 1640], tr=120, tag=[1800, 1350], parts=[['fountain', 1800, 1510, 0]],
         lore='全城的中心。英雄像只剩下一雙腿，池底積著多年的雨水。', hope='噴泉再次湧水的那天，廣場會擠滿回家的人。'),
    dict(id='monument', n='重建紀念碑', st=2, d='plaza', at=[2080, 1640], tr=84, tag=[2080, 1420], parts=[['monument', 2080, 1590, 0]],
         lore='斷成兩截的方尖碑，碑文早已磨平。基座上還空著一塊銅牌的位置。', hope='重建晨曦城的人，名字會被刻在這裡。'),
    dict(id='homes', n='舊城住宅區', st=2, d='homes', at=[1150, 1130], tr=90, tag=[1150, 860], parts=[['house1', 1090, 1090, 0], ['house2', 1290, 930, 0], ['house3', 1060, 820, 0], ['house1', 1330, 740, 1], ['house2', 2640, 900, 1], ['house3', 2860, 1010, 0], ['house1', 2600, 1120, 0],
                ['house2', 950, 1000, 1], ['house3', 1270, 1140, 1], ['house1', 820, 700, 0], ['house2', 690, 900, 0], ['house3', 610, 1080, 1],
                ['house1', 2480, 760, 1], ['house3', 2750, 730, 0], ['house2', 3000, 850, 0], ['house1', 3080, 1060, 1], ['house3', 3180, 1230, 1],
                ['house2', 1230, 1730, 0], ['house1', 1450, 1810, 1], ['house3', 620, 1900, 0], ['house1', 700, 2150, 0],
                ['house1', 2240, 1740, 0], ['house3', 2460, 1810, 1], ['house2', 2670, 1730, 0], ['house2', 2800, 2100, 1], ['house3', 3100, 2250, 0]],
         lore='一排排民宅只剩焦黑的樑柱與石牆。門牌還釘在牆上。', hope='屋頂一間一間蓋回去，城裡才會再有炊煙。'),
    # 商業街「琥珀街」：每一間店都是獨立的工程點，之後逐間修復、商人逐一進駐
    dict(id='s_pet', n='寵物店舊址', st=2, d='market', at=[1120, 2070], tr=78, parts=[['s_pet', 1120, 2010, 0]], lore='招牌上的爪印還在，門口的鳥籠是空的。', hope='之後會有寵物商人在這裡開店。'),
    dict(id='s_curio', n='奇物店舊址', st=2, d='market', at=[1350, 2070], tr=78, parts=[['s_curio', 1350, 2010, 0]], lore='歪斜的小塔樓、碎掉的圓窗，陽台上還架著一支斷掉的望遠鏡。', hope='之後會有奇物商人在這裡開店。'),
    dict(id='s_alch', n='秘藥店舊址', st=2, d='market', at=[1580, 2070], tr=78, parts=[['s_alch', 1580, 2010, 0]], lore='櫥窗裡全是碎玻璃瓶，門邊的大鍋裂了一道縫。', hope='之後會有販售特殊道具的商人在這裡開店。'),
    dict(id='s_tailor', n='服飾店舊址', st=2, d='market', at=[2030, 2070], tr=78, parts=[['s_tailor', 2030, 2010, 0]], lore='褪色的布匹散落在台階上，木頭人台倒在櫥窗裡。', hope='之後會有服飾商人在這裡開店。'),
    dict(id='s_inn', n='旅店舊址', st=2, d='market', at=[2270, 2070], tr=78, parts=[['s_inn', 2270, 2010, 0]], lore='二樓的陽台塌了一半，酒杯招牌還在風裡晃。', hope='之後會成為冒險者歇腳的地方。'),
    dict(id='s_stable', n='坐騎廄舊址', st=2, d='market', at=[1260, 2390], tr=84, parts=[['s_stable', 1260, 2340, 0]], lore='馬蹄鐵招牌、翻倒的水槽，欄杆上還掛著一副舊馬鞍。', hope='之後會有坐騎商人在這裡開店。'),
    dict(id='s_shop', n='雜貨店舊址', st=2, d='market', at=[1560, 2400], tr=78, parts=[['shop', 1560, 2350, 0]], lore='橘白條紋的布棚垂了下來，櫃台被砸成兩半。', hope='之後會有商人在這裡開店。'),
    dict(id='s_fair', n='市集空地', st=2, d='market', at=[1850, 2400], tr=90, tag=[1680, 1880], tagn='琥珀街・商業街', parts=[['stalls', 1850, 2350, 0], ['stalls', 2150, 2370, 1]],
         lore='曾經是全城最熱鬧的露天市集，現在只剩斷掉的棚架。旁邊還留著好幾塊空著的店面地基。', hope='這裡預留給之後進駐的商人與特色店鋪。'),
    dict(id='guild', n='公會大廳', st=3, d='guild', at=[1400, 1250], tr=90, tag=[1400, 960], parts=[['guild', 1400, 1190, 0]],
         lore='各路冒險團曾經在這裡掛旗、接案、慶功。大門上的徽記被砸掉了一半。', hope='重建後，這裡會是公會的家。'),
    dict(id='academy', n='職業公會', st=3, d='guild', at=[2200, 1250], tr=90, tag=[2200, 960], parts=[['academy', 2200, 1190, 0]],
         lore='劍與杖交叉的徽記還留在門上。據說最強的導師們曾在這座塔裡授業。', hope='重建後，勇者將在這裡挑戰更高的職業階級。'),
    dict(id='casino', n='金獅館', st=4, d='east', at=[2900, 1400], tr=90, tag=[2900, 1110], parts=[['casino', 2900, 1340, 0]],
         lore='全城最奢華的娛樂館。金色圓頂裂了，門口的金獅倒在台階旁。', hope='重建後，這裡會再次燈火通明。'),
    dict(id='castle', n='晨曦城堡', st=5, d='castle', at=[1800, 760], tr=130, tag=[1800, 120], parts=[['keep', 1800, 640, 0], ['ctower', 1330, 600, 0], ['ctower', 2270, 600, 1], ['ctower', 1440, 330, 0], ['ctower', 2160, 330, 1], ['cgate', 1800, 1010, 0], ['wall', 1490, 950, 0], ['wall', 2110, 950, 1]],
         lore='整座城最高、最大的建築。災變從這裡開始，也在這裡結束。', hope='這會是整座城最後、也最浩大的工程。'),
    dict(id='egate', n='東城門遺址', st=2, d='east', at=[3330, 1520], tr=90, parts=[['tower', 3340, 1340, 1], ['breach', 3380, 1700, 1], ['tower', 3300, 430, 0], ['wall', 2760, 400, 1], ['breach', 3260, 2380, 0]],
         lore='東門外是通往內陸的舊商道，如今被落石與荒草掩埋。', hope='城外還有更遠的地方。'),
]
ZONES = [  # 走進去時畫面上方出現一次的區域名稱
    dict(n='銀流河東岸', b=[360, 1200, 860, 1800]), dict(n='舊城住宅區', b=[960, 640, 1480, 1180]), dict(n='晨曦廣場', b=[1500, 1300, 2180, 1760]),
    dict(n='琥珀街・商業街', b=[980, 1850, 2420, 2480]), dict(n='公會街', b=[1250, 1020, 2360, 1290]), dict(n='晨曦城堡', b=[1200, 150, 2400, 1000]),
    dict(n='金獅館', b=[2620, 1120, 3150, 1450]), dict(n='東城荒地', b=[2500, 1780, 3500, 2500]),
]
# 道路（世界座標的折線與寬度）。'c' 石板路、'p' 廣場石磚、's' 城堡石板
ROADS = [
    ('c', [(380, AVE), (900, AVE + 30), (1040, AVE + 40), (1250, AVE), (3360, AVE)], 120),          # 晨曦大道（在西城門旁繞過缺口）
    ('c', [(1800, AVE), (1800, 1060)], 150),                                                       # 往城堡的大道
    ('c', [(1800, 1230), (1400, 1260)], 90), ('c', [(1800, 1230), (2200, 1260)], 90),              # 公會街：兩座大廳門前
    ('c', [(1800, AVE), (1800, 2130)], 110),                                                       # 往商業街
    ('c', [(1000, 2130), (2420, 2130)], 120),                                                      # 琥珀街
    ('c', [(1040, AVE + 40), (1010, 1800), (1000, 2130)], 80),                                     # 城門旁的小路接琥珀街
    ('c', [(1180, 2130), (1200, 2290)], 70), ('c', [(1560, 2130), (1560, 2300)], 70), ('c', [(1850, 2130), (1850, 2300)], 90), ('c', [(2150, 2130), (2150, 2310)], 70),
    ('c', [(1180, AVE - 10), (1170, 1160), (1130, 880), (1200, 740)], 70),                         # 住宅區的巷子
    ('c', [(2900, AVE), (2900, 1390)], 100), ('c', [(2700, AVE), (2720, 1100), (2760, 960)], 64),   # 金獅館門前、東側住宅
    ('c', [(1470, 1010), (1560, 1060)], 60), ('c', [(2130, 1010), (2040, 1060)], 60),
]
PLAZAS = [('p', (1800, AVE + 10), 300, 215), ('p', (1850, 2330), 150, 80), ('p', (1400, 1250), 130, 60), ('p', (2200, 1250), 130, 60), ('p', (2900, 1400), 150, 70), ('p', (470, AVE), 110, 80)]
COURT = [(1230, 180), (2370, 180), (2420, 700), (2280, 1000), (1320, 1000), (1180, 700)]  # 城堡內庭（石板）
SCORCH = [((2950, 2120), 520, 330), ((1170, 900), 300, 260), ((2720, 960), 260, 200), ((1800, 560), 520, 330), ((700, 2250), 260, 200), ((3200, 700), 300, 240)]
# 手擺的裝飾：[圖, x, y, 翻轉, 屬於哪個工程點（那一處修好之後就不再出現）]
DECOR = [
    ['camp', 610, 1385, 0, ''], ['fire', 700, 1440, 0, ''], ['notice', 545, 1405, 0, ''], ['post', 575, 1560, 0, ''], ['boat', 395, 1640, 0, ''], ['barrels0', 690, 1350, 0, ''],
    ['mats0', 660, 1650, 0, ''],
    ['lamp0', 1130, AVE - 70, 0, 'gate'], ['lamp1', 1450, AVE + 70, 0, 'plaza'], ['lamp2', 2150, AVE + 70, 0, 'plaza'], ['lamp3', 2480, AVE - 70, 0, 'casino'], ['lamp0', 3050, AVE + 70, 1, 'casino'],
    ['lamp1', 1060, 2200, 0, 's_pet'], ['lamp2', 1460, 2190, 0, 's_alch'], ['lamp3', 1940, 2195, 0, 's_tailor'], ['lamp0', 2360, 2195, 1, 's_inn'],
    ['sign0', 1210, 2090, 0, 's_pet'], ['sign2', 1455, 2085, 0, 's_curio'], ['sign1', 1690, 2080, 0, 's_alch'], ['sign3', 2140, 2085, 0, 's_tailor'], ['sign1', 1400, 2400, 1, 's_stable'], ['sign2', 2300, 2330, 0, 's_fair'], ['sign0', 2000, 2420, 1, 's_fair'],
    ['cart0', 1290, 2180, 0, 's_fair'], ['cart1', 2010, 2185, 1, 's_fair'], ['barrels2', 1700, 2400, 0, 's_fair'], ['barrels0', 2400, 2090, 0, 's_inn'], ['cart3', 1240, AVE + 80, 0, 'gate'],
    ['pillar0', 1560, 1340, 0, 'plaza'], ['pillar1', 2040, 1340, 1, 'plaza'], ['pillar3', 1560, 1690, 0, 'plaza'], ['pillar0', 2040, 1700, 1, 'plaza'],
    ['statue0', 1690, 1130, 0, 'castle'], ['statue1', 1910, 1130, 1, 'castle'], ['statue3', 1640, 880, 0, 'castle'], ['statue0', 1960, 880, 1, 'castle'],
    ['pillar1', 1560, 700, 0, 'castle'], ['pillar3', 2040, 700, 1, 'castle'], ['pillar0', 1480, 470, 0, 'castle'], ['pillar1', 2120, 470, 1, 'castle'],
    ['well', 1230, 1060, 0, 'homes'], ['rubble0', 1010, 1600, 0, 'gate'], ['rubble2', 880, 1620, 0, 'gate'], ['rubble1', 1650, 980, 0, 'castle'], ['rubble3', 1960, 990, 0, 'castle'],
    ['statue1', 2790, 1420, 0, 'casino'], ['pillar3', 3010, 1430, 1, 'casino'], ['cart1', 2560, AVE + 90, 0, 'casino'],
    ['mats1', 1690, 1700, 0, ''],
]
# 不能走的範圍（多邊形，世界座標）：城堡主體
BLOCK = [[(1500, 170), (2100, 170), (2140, 560), (1950, 640), (1650, 640), (1460, 560)]]

def key_of(sp): return sp

# ───────── 素材輸出
def pack(keys, path, width=1024):
    """小圖排進一張圖集（由高到矮一列一列排），回傳 key → (sx, sy)"""
    ks = sorted(keys, key=lambda k: -IM[k].height); pos = {}; x = y = rowh = 0; PADP = 2
    for k in ks:
        im = IM[k]
        if x + im.width > width: x = 0; y += rowh + PADP; rowh = 0
        pos[k] = (x, y); x += im.width + PADP; rowh = max(rowh, im.height)
    sheet = Image.new('RGBA', (width, y + rowh), (0, 0, 0, 0))
    for k in ks: sheet.paste(IM[k], pos[k])
    sheet.save(path, optimize=True); return pos, sheet.size

if not FAST and not LIB:
    for k, m in META.items():
        if m['kind'] == 'site': IM[k].save(os.path.join(OUT, 'site-%s.png' % k), optimize=True)
if not LIB: DPOS, DSIZE = pack([k for k, m in META.items() if m['kind'] == 'decor'], os.path.join(OUT, 'decor.png'))
if not LIB: EPOS, ESIZE = pack(EAST, os.path.join(ROOT, 'assets', 'town', 'east.png'), 640)

# ───────── 地面
TSC = {'weeds': 0.62, 'cobble': 0.45, 'plaza': 0.42, 'scorch': 0.6, 'water': 0.7, 'slate': 0.45, 'cliff': 0.3, 'shore': 0.42, 'river': 0.5, 'grass': 0.62, 'cobble2': 0.45, 'plaza2': 0.42, 'slate2': 0.45, 'sand': 0.8, 'dirt': 0.9, 'wheat': 0.8, 'veg': 0.8}
def seam(name, band=64):
    """四邊無縫（同 生成新副本Skill/scripts/seamless.py 的最小誤差切線；這裡直接做成鏡射拼貼，比較省事也不會有切線）"""
    im = Image.open(os.path.join(RAW, 'g_%s.png' % name)).convert('RGB')
    if name == 'dirt': im = im.crop((70, 30, 200, 215))   # 生成的土路貼圖四角有草：只留中間
    im = im.resize((int(im.width * TSC[name]), int(im.height * TSC[name])), Image.LANCZOS)
    w, h = im.size; t = Image.new('RGB', (w * 2, h * 2))
    t.paste(im, (0, 0)); t.paste(ImageOps.mirror(im), (w, 0)); t.paste(ImageOps.flip(im), (0, h)); t.paste(ImageOps.flip(ImageOps.mirror(im)), (w, h))
    return t
def tiled(tex, size, off=(0, 0)):
    out = Image.new('RGB', size); tw, th = tex.size
    for x in range(-off[0] % tw - tw, size[0], tw):
        for y in range(-off[1] % th - th, size[1], th): out.paste(tex, (x, y))
    return out
def noise(size, blur, seed, lo=0, hi=255):
    random.seed(seed); small = (max(2, size[0] // 4), max(2, size[1] // 4))
    n = Image.effect_noise(small, 64).filter(ImageFilter.GaussianBlur(blur / 4)).resize(size, Image.BILINEAR)
    return ImageOps.autocontrast(n, cutoff=1).point(lambda v: int(lo + (hi - lo) * v / 255))
def ragged(mask, blur, seed, gain=4.0, amp=1.0):
    """把乾淨的遮罩邊緣弄成不規則的（先糊開，加雜訊，再拉高對比）"""
    m = mask.filter(ImageFilter.GaussianBlur(blur)); n = noise(mask.size, 10, seed).point(lambda v: int(128 + (v - 128) * amp))
    s = ImageChops.add(m, n, 1, -128)
    return s.point(lambda v: max(0, min(255, int((v - 128) * gain + 128))))
def dim(im, f): return im.point(lambda v: int(v * f))

def bake_ruin(done=False):
    """done＝城鎮基礎建設完工後的地面：草地、完整的石板路與廣場、乾淨的城堡內庭，沒有焦土（ground-done.jpg）"""
    k = 1 / GS; size = (BW, BH)
    T = {n: seam(n) for n in ('weeds', 'cobble', 'plaza', 'scorch', 'water', 'slate')}
    if done: T.update(weeds=seam('grass'), cobble=seam('cobble2'), plaza=seam('plaza2'), slate=Image.blend(seam('plaza2'), seam('slate2').resize(seam('plaza2').size), 0.22))   # 內庭：淺色石磚帶一點青灰（整片深色石板和草地反差太大）
    g = tiled(T['weeds'], size)
    # 焦土
    sm = Image.new('L', size, 0); d = ImageDraw.Draw(sm)
    for (cx, cy), rx, ry in SCORCH: d.ellipse([(cx - rx) * k, (cy - ry) * k, (cx + rx) * k, (cy + ry) * k], fill=255)
    sm = ImageChops.multiply(ragged(sm, 40, 11, 2.2, 1.6), noise(size, 26, 12, 120, 255))
    if not done: g = Image.composite(tiled(T['scorch'], size, (120, 60)), g, sm)
    # 城堡內庭
    cm = Image.new('L', size, 0); ImageDraw.Draw(cm).polygon([(x * k, y * k) for x, y in COURT], fill=255)
    cm = ragged(cm, 4, 21, 8, 0.4) if done else ImageChops.multiply(ragged(cm, 14, 21, 4, 1.2), noise(size, 14, 22, 150, 255).point(lambda v: 255 if v > 168 else int(v * 0.5)))
    g = Image.composite(tiled(T['slate'], size), g, cm)
    # 石板路：路面有缺損、邊緣不整齊，兩側壓一圈深色
    rm = Image.new('L', size, 0); d = ImageDraw.Draw(rm)
    for kind, pts, wd in ROADS:
        p = [(x * k, y * k) for x, y in pts]; d.line(p, fill=255, width=int(wd * k), joint='curve')
        for x, y in p: d.ellipse([x - wd * k / 2, y - wd * k / 2, x + wd * k / 2, y + wd * k / 2], fill=255)
    edge = rm.filter(ImageFilter.GaussianBlur(9)).point(lambda v: int(v * 0.45))
    g = Image.composite(dim(g, 0.82 if done else 0.72), g, edge)
    holes = noise(size, 9, 31).point(lambda v: 0 if v > 206 else 255)       # 石板被掀掉的地方露出土
    rmask = ragged(rm, 2, 32, 9, 0.35) if done else ImageChops.multiply(ragged(rm, 5, 32, 5, 1.5), holes.filter(ImageFilter.GaussianBlur(1.5)))
    g = Image.composite(tiled(T['cobble'], size), g, rmask)
    # 廣場石磚
    pm = Image.new('L', size, 0); d = ImageDraw.Draw(pm)
    for kind, (cx, cy), rx, ry in PLAZAS: d.ellipse([(cx - rx) * k, (cy - ry) * k, (cx + rx) * k, (cy + ry) * k], fill=255)
    pmask = ragged(pm, 2, 41, 9, 0.3) if done else ImageChops.multiply(ragged(pm, 6, 41, 5, 1.4), noise(size, 8, 42).point(lambda v: 0 if v > 214 else 255).filter(ImageFilter.GaussianBlur(1.5)))
    g = Image.composite(tiled(T['plaza'], size), g, pmask)
    # 河：岸邊一圈濕泥、水邊一道淺色
    wm = Image.new('L', size, 0)
    pts = [(0, 0)] + [((RIVER + 18 * math.sin(y / 170) + 10 * math.sin(y / 61 + 1.3)) * k, y * k) for y in range(0, H + 20, 20)] + [(0, BH)]
    ImageDraw.Draw(wm).polygon(pts, fill=255)
    bank = wm.filter(ImageFilter.GaussianBlur(16)).point(lambda v: min(255, int(v * 1.5)))
    g = Image.composite(dim(g, 0.55), g, bank)
    water = tiled(T['water'], size, (0, 0)).point(lambda v: int(v * 0.92))
    wsharp = ragged(wm, 3, 51, 8, 0.6)
    foam = ImageChops.subtract(wm.filter(ImageFilter.GaussianBlur(3)).point(lambda v: 255 if 90 < v < 200 else 0), Image.new('L', size, 0)).filter(ImageFilter.GaussianBlur(1.2))
    g = Image.composite(water, g, wsharp)
    g = Image.composite(Image.new('RGB', size, (168, 196, 196)), g, foam.point(lambda v: int(v * 0.42)))
    # 建築與大物件腳下的陰影
    sh = Image.new('L', size, 0); d = ImageDraw.Draw(sh)
    for s in SITES:
        for sp, x, y, fl in s['parts']:
            if sp == 'bridge': continue
            m = META[sp + '_d'] if done and sp + '_d' in META else META[sp]; rx = m['w'] * 0.42; ry = rx * 0.42
            d.ellipse([(x - rx) * k, (y - ry * 1.1) * k, (x + rx) * k, (y + ry * 0.9) * k], fill=150)
    g = Image.composite(dim(g, 0.5), g, sh.filter(ImageFilter.GaussianBlur(12)))
    # 地圖邊緣（北、東、南）沒入暗霧
    vg = Image.new('L', size, 0); d = ImageDraw.Draw(vg); d.rectangle([0, 70 * k, BW - 80 * k, BH - 70 * k], fill=255)
    vg = ImageOps.invert(vg.filter(ImageFilter.GaussianBlur(60)))
    g = Image.composite(Image.new('RGB', size, (30, 44, 34) if done else (26, 28, 30)), g, vg.point(lambda v: int(v * (0.55 if done else 0.8))))
    # 整體再壓一層雲影般的明暗，避免大片貼圖太平
    g = ImageChops.multiply(g, Image.merge('RGB', [noise(size, 90, 61, 214, 255)] * 3))
    g.save(os.path.join(OUT, 'ground-done.jpg' if done else 'ground.jpg'), quality=86, optimize=True, subsampling=1)
    if not done: rm.save(os.path.join(PRE, '_roads.png')); pm.save(os.path.join(PRE, '_plaza.png'))
    return g

# ───────── 中央村東側延伸（接在 town/ground.jpg 右邊；圖上 1px＝世界 1.25px）
#   地形（第一輪驗收改善）：村莊在台地上，台地邊緣是岩壁，下面是礫石河灘，再過去才是河。
#   · 高低差用「把高地的輪廓往下平移一個崖高」畫出來：平移後多出來的那一圈就是看得到的岩壁（朝南的崖面最寬、朝東的只剩一道邊），不需要地形引擎。
#   · 道路在台地上直走，接一段石砌引道到橋頭（之後橋修好，路面就是這一段接過去）；引道南側是下河灘的石階，河灘上有小碼頭與渡船。
#   · 能不能走另外輸出成 8 px 的格子（east.grid）：岩壁、崖邊、引道護牆、水面都擋住，只有石階連接台地與河灘。
EW = 512; EX0 = 1810; ES = 1.25; E_BANK = 2090; E_FAR = 2405; E_DECK = 882   # 世界座標：西岸、東岸、橋面中線
E_HC = 40                                  # 崖高（世界 px）
E_SIDE = 24                                # 朝東的崖面畫多寬（略帶一點從東南看的角度，不然朝東的崖只剩一條線）
E_LEDGE = 940                              # 這條線以南，台地往西退一階（朝南的崖面，石階開在這裡）
E_STAIR = (1922, 940, 1976, 1022)          # 石階（世界座標的矩形）
E_CAUSE = (1972, 830, 2114, 935)           # 石砌引道（含護牆）
E_JETTY = (2068, 1075)                     # 小碼頭圖的左上角
E_JDECK = [(-8, 32), (40, 4), (128, 46), (74, 74)]   # 小碼頭可以走的範圍（圖上座標；比橋面寬一點，角色的腳才站得進去）
E_BREAK = 2252                             # 斷橋的斷口
E_NPC = [1922, 838]                        # 重建工頭
E_BOARD = [1842, 812]                      # 重建貢獻榜（工頭旁邊）
E_FERRY = [2150, 1128]; E_LAND = [2128, 1118]        # 渡船互動點、從遺跡回來的落點
E_OBJ = [  # [圖, x, y, 翻轉]；'t:' 開頭的是村莊原本的樹
    ['bridge', 2040, E_DECK, 0], ['jetty', E_JETTY[0], E_JETTY[1], 0], ['boat', 2190, 1182, 0],
    ['camp', 1896, 742, 0], ['fire', 1948, 792, 0], ['post', 1852, 850, 0], ['notice', 1866, 1056, 0],
    ['rock1', 1960, 1204, 0], ['rock2', 2064, 1338, 1], ['rock0', 2128, 560, 0],
    ['reed0', 2096, 1262, 0], ['reed1', 2098, 690, 0], ['reed2', 2094, 300, 1],
    ['t:pinegrove', 1900, 130, 0], ['t:pine', 1936, 452, 0], ['t:oak1', 1878, 612, 0], ['t:grove1', 1838, 1292, 0], ['t:oak1', 1946, 262, 0],
]
def e_edge(y):
    """台地邊緣的 x（世界座標）：北段靠河、南段退一階；帶一點起伏與一階一階的岩階"""
    h = lambda n: ((n * 2654435761) >> 7 & 255) / 255
    if y < E_LEDGE: x = 1982 + 14 * math.sin(y / 150 + 0.5) + 7 * math.sin(y / 53) + 22 * (h(int(y // 74)) - 0.5)
    else: x = 1885 + 16 * math.sin(y / 160 + 2) + 8 * math.sin(y / 57) + 22 * (h(int(y // 74) + 40) - 0.5)
    if 800 < y < E_LEDGE: x = max(x, 1980)
    if E_LEDGE <= y < E_STAIR[3] + 30: x = min(x, 1890)
    return x
def e_bank(y): return E_BANK + 9 * math.sin(y / 120) + 5 * math.sin(y / 47 + 2)
def bake_east():
    src = Image.open(os.path.join(ROOT, 'assets', 'town', 'ground.jpg')).convert('RGB'); sw, shh = src.size
    base = ImageOps.mirror(src.crop((sw - EW, 0, sw, shh))); size = base.size; k = 1 / ES; HW = int(shh * ES)
    clean = src.crop((1010, 770, 1440, 1080)); cw, ch = clean.size
    t = Image.new('RGB', (cw * 2, ch * 2)); t.paste(clean, (0, 0)); t.paste(ImageOps.mirror(clean), (cw, 0)); t.paste(ImageOps.flip(clean), (0, ch)); t.paste(ImageOps.flip(ImageOps.mirror(clean)), (cw, ch))
    grass = tiled(t, size, (37, 53))
    # 鏡射出來的路全部換回草地
    rm = Image.new('L', size, 0); px = base.load(); mp = rm.load()
    for y in range(base.height):
        for x in range(EW):
            r, g_, b = px[x, y]
            if r > 140 and r > g_ + 12: mp[x, y] = 255
    rm = rm.filter(ImageFilter.MaxFilter(9)).filter(ImageFilter.GaussianBlur(4)).point(lambda v: min(255, v * 2))
    base = Image.composite(grass, base, rm)
    # 新的路：沿著原本路的中線取樣，一段一段蓋到新的路線上（到台地邊緣，最後一段是直的）；石階上方再鋪一小塊
    spx = src.load()
    def ctr(x):
        ys = [y for y in range(520, 760) if spx[x, y][0] > 150 and spx[x, y][0] > spx[x, y][1] + 25]
        return (ys[0] + ys[-1]) / 2 if ys else None
    def stamp_at(i, dx, dy, R):
        st = Image.new('L', (R * 2, R * 2), 0); ImageDraw.Draw(st).ellipse([R * 0.18, R * 0.18, R * 1.82, R * 1.82], fill=255); st = st.filter(ImageFilter.GaussianBlur(R * 0.1))
        sx = sw - 6 - (i * 6) % 300; cy = ctr(sx)
        if cy is not None: base.paste(src.crop((int(sx - R), int(cy - R), int(sx + R), int(cy + R))), (int(dx - R), int(dy - R)), st)
    bx = (E_CAUSE[0] + 12 - EX0) / ES; y0 = ctr(sw - 2); yb = E_DECK / ES; n = int(bx // 6) + 1
    for i in range(n + 1):
        u = i / n; e = u * u * (3 - 2 * u); stamp_at(i, u * bx, y0 + (yb - y0) * e + 0.30 * bx * u * (1 - u) * (1 - u), 40)
    for i, wx in enumerate(range(E_STAIR[0] + 4, E_STAIR[2], 9)):
        for wy in (912, 926): stamp_at(i * 3 + wy, (wx - EX0) * k, wy * k, 22)
    # 高地（台地＋引道）、石階、河
    P = [(0, 0)] + [((e_edge(y) - EX0) * k, y * k) for y in range(0, HW + 4, 4)] + [(0, shh)]
    up = Image.new('L', size, 0); d = ImageDraw.Draw(up); d.polygon(P, fill=255)
    up = ragged(up, 1.6, 81, 6, 0.35)
    d = ImageDraw.Draw(up); d.rectangle([(E_CAUSE[0] - EX0) * k, E_CAUSE[1] * k, (E_CAUSE[2] - EX0) * k, E_CAUSE[3] * k], fill=255)
    d.rectangle([(E_STAIR[0] - 40 - EX0) * k, (E_LEDGE - 30) * k, (E_CAUSE[0] - EX0) * k, E_LEDGE * k], fill=255)      # 石階上方的平台邊是直的
    d.rectangle([(E_STAIR[0] - 40 - EX0) * k, E_LEDGE * k + 1, (E_CAUSE[2] - EX0) * k, (E_LEDGE + 24) * k], fill=0)
    up = up.point(lambda v: 255 if v > 127 else 0)
    stair = Image.new('L', size, 0); ImageDraw.Draw(stair).rectangle([(E_STAIR[0] - EX0) * k, E_STAIR[1] * k, (E_STAIR[2] - EX0) * k, E_STAIR[3] * k], fill=255)
    hc = int(E_HC * k); sd = int(E_SIDE * k)
    # 岩壁＝高地輪廓往右下掃過的範圍（台地往東南、引道只往下）；tm 記每一點離崖頂多遠，拿來做上亮下暗
    plat = up.copy(); ImageDraw.Draw(plat).rectangle([(E_CAUSE[0] + 6 - EX0) * k, E_CAUSE[1] * k - 2, EW, E_CAUSE[3] * k + 2], fill=0)
    face = Image.new('L', size, 0); tm = Image.new('L', size, 0); N = 16
    for i in range(1, N + 1):
        lay = ImageChops.lighter(ImageChops.offset(plat, round(sd * i / N), round(hc * i / N)), ImageChops.offset(up, 0, round(hc * i / N)))
        new = ImageChops.subtract(lay, face); tm = ImageChops.lighter(tm, new.point(lambda v, i=i: v and int(255 * i / N))); face = ImageChops.lighter(face, lay)
    ImageDraw.Draw(face).rectangle([0, 0, EW, hc], fill=0); ImageDraw.Draw(face).rectangle([0, 0, sd, shh], fill=0)
    face = ImageChops.subtract(ImageChops.subtract(face, up), stair)
    wm = Image.new('L', size, 0)
    L = [((e_bank(y) - EX0) * k, y * k) for y in range(0, HW + 16, 16)]
    Rr = [((E_FAR - EX0 + 8 * math.sin(y / 140 + 1) + 5 * math.sin(y / 52)) * k, y * k) for y in range(0, HW + 16, 16)]
    ImageDraw.Draw(wm).polygon(L + Rr[::-1], fill=255)
    high = ImageChops.lighter(up, face)
    low = ImageOps.invert(ImageChops.lighter(high, stair))
    # 河灘：靠水是礫石、靠崖腳混著草；整體比台地暗一點
    shore = tiled(seam('shore'), size, (11, 40)); nz = noise(size, 14, 82)
    wet = wm.filter(ImageFilter.GaussianBlur(20)).point(lambda v: min(255, int(v * 2.2)))
    tuft = ImageChops.subtract(nz, wet.point(lambda v: int(v * 0.8))).point(lambda v: max(0, min(255, int((v - 150) * 5))))     # 草只長在離水遠一點的地方，一塊一塊的
    lowtex = Image.composite(dim(grass, 0.8), dim(shore, 0.9), tuft.filter(ImageFilter.GaussianBlur(2)))
    base = Image.composite(lowtex, base, low)
    # 高地投在河灘上的影子（光從左上來）
    shd = ImageChops.subtract(ImageChops.offset(high, 9, 7).filter(ImageFilter.GaussianBlur(5)), high)
    base = Image.composite(dim(base, 0.6), base, shd.point(lambda v: int(v * 0.85)))
    # 岩壁：上緣亮、往下變暗；引道下面那一段偏灰（砌石）
    cl = tiled(seam('cliff'), size, (0, 9))
    cl = ImageChops.multiply(cl, Image.merge('RGB', [tm.point(lambda v: 255 - int(v * 0.5))] * 3))
    grey = ImageOps.grayscale(cl).point(lambda v: int(v * 0.95)); cg = Image.blend(cl, Image.merge('RGB', [grey, grey, grey.point(lambda v: int(v * 0.97))]), 0.7)
    cm = Image.new('L', size, 0); ImageDraw.Draw(cm).rectangle([(E_CAUSE[0] + 8 - EX0) * k, E_CAUSE[1] * k, EW, (E_CAUSE[3] + E_HC + 6) * k], fill=255)
    base = Image.composite(Image.composite(cg, cl, cm), base, face)
    # 石階：一階一階的橫線（踏面亮、立面暗），兩側各一道邊石
    sx0, sy0, sx1, sy1 = [int(v) for v in ((E_STAIR[0] - EX0) * k, E_STAIR[1] * k, (E_STAIR[2] - EX0) * k, E_STAIR[3] * k)]
    stone = noise(size, 3, 83, 226, 255); sp = stone.load(); bp = base.load(); nstep = 9; sth = (sy1 - sy0) / nstep
    for y in range(sy0, sy1 + 1):
        ph = ((y - sy0) % sth) / sth; f = (0.66 if ph > 0.72 else 1.04 - 0.1 * ph) * (1.0 - 0.2 * (y - sy0) / (sy1 - sy0))
        for x in range(sx0, sx1 + 1):
            e = 0.74 if x - sx0 < 3 or sx1 - x < 3 else 1; v = sp[x, y] / 255 * f * e
            bp[x, y] = (int(178 * v), int(160 * v), int(132 * v))
    # 台地邊緣：一道土色的邊、最外緣一條暗線，邊緣才清楚
    rim = ImageChops.subtract(up, up.filter(ImageFilter.MinFilter(7))); ImageDraw.Draw(rim).rectangle([(E_CAUSE[0] - EX0) * k - 2, E_CAUSE[1] * k - 4, EW, E_CAUSE[3] * k + 4], fill=0)
    base = Image.composite(Image.blend(base, Image.new('RGB', size, (132, 104, 62)), 0.55), base, rim.filter(ImageFilter.GaussianBlur(1)))
    line = ImageChops.subtract(up, up.filter(ImageFilter.MinFilter(3)))
    base = Image.composite(dim(base, 0.55), base, line.point(lambda v: int(v * 0.8)))
    # 河：岸邊淺、中間深；水邊一道淺色；橋在水面上的影子
    water = tiled(seam('river'), size).point(lambda v: int(v * 0.9))
    deep = wm.filter(ImageFilter.GaussianBlur(22)).point(lambda v: max(0, min(255, int((v - 150) * 2.6))))
    water = Image.composite(dim(water, 0.8), Image.blend(water, Image.new('RGB', size, (150, 214, 206)), 0.22), deep)
    bs = Image.new('L', size, 0); ImageDraw.Draw(bs).rectangle([(E_BANK - 10 - EX0) * k, (E_DECK + 60) * k, (E_BREAK + 6 - EX0) * k, (E_DECK + 112) * k], fill=130)
    water = Image.composite(dim(water, 0.55), water, bs.filter(ImageFilter.GaussianBlur(5)))
    far = Image.new('L', size, 0); ImageDraw.Draw(far).polygon(Rr + [(EW, shh), (EW, 0)], fill=255)
    base = Image.composite(tiled(seam('weeds'), size), base, ragged(far, 6, 71, 5, 1.0))
    bankm = wm.filter(ImageFilter.GaussianBlur(9)).point(lambda v: min(255, int(v * 1.5)))
    base = Image.composite(dim(base, 0.72), base, ImageChops.multiply(bankm, ImageOps.invert(high)))
    wcut = ImageChops.multiply(ragged(wm, 2.5, 72, 8, 0.5), ImageOps.invert(high))       # 引道的橋台伸進水裡：那一段不是水
    base = Image.composite(water, base, wcut)
    foam = wm.filter(ImageFilter.GaussianBlur(2.5)).point(lambda v: 255 if 90 < v < 200 else 0).filter(ImageFilter.GaussianBlur(1))
    base = Image.composite(Image.new('RGB', size, (226, 244, 238)), base, ImageChops.multiply(foam, ImageOps.invert(high)).point(lambda v: int(v * 0.5)))
    # 引道路面：直接沿用斷橋那張圖的橋面與護牆，往西接到台地邊
    br = IM['bridge']; sl = br.crop((30, 0, 78, 108)); sl = sl.resize((int(sl.width * k), int(sl.height * k)), Image.LANCZOS)
    cr = [int((E_CAUSE[0] - EX0) * k), int(E_CAUSE[1] * k), int((E_CAUSE[2] - EX0) * k), int(E_CAUSE[3] * k)]
    base.paste(dim(cg, 0.8).crop(cr), cr[:2])      # 先鋪一層砌石，護牆圖上透明的地方才不會露出草
    x = cr[0]
    while x < cr[2]: base.paste(sl.crop((0, 0, min(sl.width, cr[2] - x), sl.height)), (x, int((E_DECK - 52) * k)), sl.crop((0, 0, min(sl.width, cr[2] - x), sl.height))); x += sl.width
    # 對岸沒入霧裡
    fog = Image.new('L', size, 0); fd = ImageDraw.Draw(fog); x0 = int((E_FAR - 60 - EX0) * k)
    for x in range(x0, EW): fd.line([(x, 0), (x, shh)], fill=int(215 * ((x - x0) / (EW - x0)) ** 1.1))
    base = Image.composite(Image.new('RGB', size, (196, 204, 200)), base, fog)
    base.save(os.path.join(ROOT, 'assets', 'town', 'ground-east.jpg'), quality=88, optimize=True, subsampling=1)
    # 能不能走（8 px 一格）：1＝擋住
    CS = 8; gw, gh = int(EW * ES) // CS, HW // CS + 1; upx, fx, sxp, wx = up.load(), face.load(), stair.load(), wm.load()
    jd = Image.new('L', (int(EW * ES), HW + 8), 0); ImageDraw.Draw(jd).polygon([(E_JETTY[0] - EX0 + a, E_JETTY[1] + b) for a, b in E_JDECK], fill=255); jp = jd.load()
    def at(m, wxx, wyy):
        ix, iy = int(wxx * k), int(wyy * k); return 0 <= ix < EW and 0 <= iy < shh and m[ix, iy] > 127
    rows = []
    for cy in range(gh):
        row = ''
        for cx in range(gw):
            x, y = cx * CS + CS / 2, cy * CS + CS / 2; wxx = x + EX0; u, st, fc, wt = at(upx, x, y), at(sxp, x, y), at(fx, x, y), at(wx, x, y)
            if st: b = 0
            elif u: b = 1 if (E_CAUSE[0] <= wxx <= E_CAUSE[2] and E_CAUSE[1] - 8 <= y <= E_CAUSE[3] + 8 and abs(y - E_DECK) > 26) else 0
            elif wt or wxx > E_BANK + 20: b = 0 if (wxx <= E_BREAK and abs(y - E_DECK) <= 26) or jp[int(x), int(y)] else 1
            elif fc: b = 1
            else: b = 1 if any(at(upx, x, y + dd) for dd in range(CS, E_HC + CS + 1, CS)) or at(upx, x - CS, y) or at(upx, x + CS, y) or at(upx, x, y - CS) else 0
            row += str(b)
        rows.append(row)
    return base, rows

# ───────── 散落的裝飾（固定亂數種子；避開道路、建築與手擺的東西）
def scatter(roads, plaza):
    out = []; taken = [(x, y, 70) for sp, x, y, fl, s in DECOR]
    for s in SITES:
        for sp, x, y, fl in s['parts']: taken.append((x, y - 30, META[sp]['w'] * 0.5 + 30))
    rp, pp = roads.load(), plaza.load(); k = 1 / GS
    def free(x, y, gap, road_ok=False):
        if x < RIVER + 60 or x > W - 50 or y < 90 or y > H - 40: return False
        if not road_ok and (rp[int(x * k), int(y * k)] or pp[int(x * k), int(y * k)]): return False
        if 1430 < x < 2170 and 100 < y < 680: return False
        return all((x - tx) ** 2 + ((y - ty) * 1.5) ** 2 > (tr + gap) ** 2 for tx, ty, tr in taken)
    def put(keys, n, gap, region=None, site='', road_ok=False, tries=4000):
        c = 0
        for _ in range(tries):
            if c >= n: break
            x0, y0, x1, y1 = region or (RIVER + 60, 90, W - 50, H - 40)
            x, y = rnd.randint(x0, x1), rnd.randint(y0, y1)
            if not free(x, y, gap, road_ok): continue
            out.append([rnd.choice(keys), x, y, rnd.randint(0, 1), site]); taken.append((x, y, gap)); c += 1
    border = [(RIVER + 60, 90, W - 50, 300), (RIVER + 60, H - 260, W - 50, H - 40), (W - 330, 90, W - 50, H - 40)]
    for b in border: put(['tree1', 'tree2', 'tree1'], 16, 80, b)
    put(['tree1', 'tree2'], 20, 170)
    put(['rubble0', 'rubble1', 'rubble2', 'rubble3'], 18, 60, (960, 640, 1480, 1300), 'homes'); put(['rubble0', 'rubble1', 'rubble2', 'rubble3'], 12, 60, (2480, 760, 3000, 1180), 'homes')
    put(['rubble0', 'rubble1', 'rubble2', 'rubble3'], 14, 60, (1280, 330, 2320, 1000), 'castle'); put(['rubble0', 'rubble1', 'rubble2', 'rubble3'], 12, 60, (1000, 2180, 2420, 2470), 's_fair')
    put(['rubble0', 'rubble1', 'rubble2', 'rubble3'], 26, 120)
    put(['rubble1', 'rubble2'], 14, 90, None, 'plaza', True)      # 路上也有幾堆（修路之後清掉）
    put(['bush0', 'bush1', 'bush2', 'bush3'], 90, 70)
    put(['cart0', 'cart1', 'cart3', 'barrels0', 'barrels2'], 12, 200)
    put(['pillar0', 'pillar1', 'pillar3', 'statue3'], 8, 200, (1250, 330, 2350, 1300), 'castle')
    return out

# ───────── 重建（晨曦城全民重建）：六項工程各自包含哪些工程點；工程點的狀態跟著所屬工程（未開放＝廢墟、開放或暫停＝建設中、完工＝完工）。
#   紀念碑不屬於任何一項：城鎮基礎建設完工後開始立碑（建設中），全部工程完成、最終結算後才落成。
PROJ = [
    dict(id='bridge', n='銀流河大橋', sites=['bridge'], d='修復通往晨曦城的唯一通道。完工後，所有冒險者都能走過大橋進城。'),
    dict(id='base', n='城鎮基礎建設', sites=['gate', 'egate', 'plaza', 'homes'], d='城門、城牆、道路、晨曦廣場與民宅。'),
    dict(id='guild', n='公會街', sites=['guild', 'academy'], d='公會大廳與職業公會。'),
    dict(id='market', n='琥珀商業街', sites=['s_pet', 's_curio', 's_alch', 's_tailor', 's_inn', 's_stable', 's_shop', 's_fair'], d='寵物、奇物、秘藥、服飾、坐騎等特色店面與露天市集。'),
    dict(id='casino', n='金獅館', sites=['casino'], d='全城最奢華的娛樂館。'),
    dict(id='castle', n='晨曦城堡', sites=['castle'], d='整座城最高、最大的建築，也是最後、最浩大的工程。'),
]
SWAP = {'tree1': 'tree_d', 'tree2': 'tree_d', 'lamp0': 'lamp_d', 'lamp1': 'lamp_d', 'lamp2': 'lamp_d', 'lamp3': 'lamp_d', 'bush0': 'bush_d', 'bush1': 'bush_d', 'bush2': 'bush_d', 'bush3': 'bush_d',
        'well': 'well_d', 'statue0': 'statue_d', 'statue1': 'statue_d', 'statue3': 'statue_d'}   # 完工後換成修好的版本（同一個位置）
JUNK = ['rubble0', 'rubble1', 'rubble2', 'rubble3', 'cart0', 'cart1', 'cart3', 'pillar0', 'pillar1', 'pillar3', 'sign0', 'sign1', 'sign2', 'sign3', 'barrels2', 'mats0', 'mats1']   # 完工後清掉的
def decor_done():
    """完工後才出現的街道小物：[圖, x, y, 翻轉, 所屬工程點]（那個工程點完工才出現）。路燈沿著大道與商業街兩側，花叢在廣場與大廳門前"""
    out = []
    for x in range(1180, 3300, 250):
        if abs(x - 1800) < 330: continue
        out.append(['lamp_d', x, AVE - 78, 0, 'plaza']); out.append(['lamp_d', x + 120, AVE + 78, 1, 'plaza'])
    for y in (1120, 1250, 1380): out.append(['lamp_d', 1705, y, 0, 'castle']); out.append(['lamp_d', 1895, y, 1, 'castle'])
    for x in range(1080, 2400, 220): out.append(['lamp_d', x, 2200, x // 220 % 2, 's_fair'])
    for a in range(0, 360, 45):
        if a in (0, 90, 180, 270): continue
        out.append(['bush_d', round(1800 + 255 * math.cos(math.radians(a))), round(AVE + 10 + 178 * math.sin(math.radians(a))), a // 45 % 2, 'plaza'])
    for x, y in ((1290, 1290), (1510, 1290), (2090, 1290), (2310, 1290)): out.append(['bush_d', x, y, 0, 'guild' if x < 1800 else 'academy'])
    for x, y in ((2770, 1440), (3030, 1440)): out.append(['bush_d', x, y, 0, 'casino'])
    for x, y in ((1620, 1060), (1980, 1060), (1560, 560), (2040, 560)): out.append(['statue_d', x, y, x > 1800, 'castle'])
    return out

exec(compile(open(os.path.join(os.path.dirname(os.path.abspath(__file__)), 'city.py'), encoding='utf-8').read(), 'city.py', 'exec'))   # 完工版城市（同一份素材與工具函式）

def panorama(g, decor, st=0, decor2=()):
    pan = g.resize((W, H), Image.BICUBIC).convert('RGBA'); items = []; suf = ['', '_b', '_d'][st]
    var = lambda sp: sp + suf if suf and sp + suf in IM else sp
    for s in SITES:
        for i, (sp, x, y, fl) in enumerate(s['parts']):
            items.append((y if sp != 'bridge' else -1, var(sp), x, y, fl))
            if sp == 'bridge' and st == 2: items.append((-1, var(sp), x - 300, y, fl))
            if st == 1 and var(sp) == sp and i < 4 and sp != 'bridge': items.append((y + 16, 'scaffold', x + (-1 if fl else 1) * META[sp]['w'] * 0.3, y + 16, fl))
    for sp, x, y, fl, s in decor:
        if st == 0 or (not s and st == 1): items.append((y, sp, x, y, fl))
        elif st == 2 and sp in SWAP: items.append((y, SWAP[sp], x, y, fl))
        elif not s and sp not in JUNK: items.append((y, sp, x, y, fl))
    if st == 2:
        for sp, x, y, fl, s in decor2: items.append((y, sp, x, y, fl))
    for _, sp, x, y, fl in sorted(items, key=lambda t: t[0]):
        im, m = IM[sp], META[sp]; ax = m['ax']
        if fl: im = ImageOps.mirror(im); ax = m['w'] - ax
        pan.alpha_composite(im, (int(x - ax), int(y - m['ay'])))
    return pan

def east_preview(base, rows):
    """中央村東側的預覽：地面＋物件（_east.jpg），另一張疊上擋住的格子（_eastcoll.jpg）"""
    w, h = int(EW * ES), int(base.height * ES); im = base.resize((w, h), Image.BICUBIC).convert('RGBA')
    tp = {'pinegrove': ('oldland-central-pinegrove-224x224.png', 112, 204), 'pine': ('oldland-central-pine-224x224.png', 112, 214), 'oak1': ('oldland-central-oak-168x168.png', 84, 144), 'grove1': ('oldland-central-mixedgrove-224x224.png', 112, 198)}
    for sp, x, y, fl in sorted(E_OBJ, key=lambda o: -1 if o[0] == 'jetty' else o[2]):
        if sp.startswith('t:'):
            f, ax, ay = tp[sp[2:]]; o = Image.open(os.path.join(ROOT, 'assets', 'props', f)).convert('RGBA')
        else: o, ax, ay = IM[sp], META[sp]['ax'], META[sp]['ay']
        if fl: o = ImageOps.mirror(o); ax = o.width - ax
        im.alpha_composite(o, (int(x - EX0 - ax), int(y - ay))) if x - EX0 - ax >= 0 else im.alpha_composite(o.crop((int(ax - (x - EX0)), 0, o.width, o.height)), (0, int(y - ay)))
    im.convert('RGB').save(os.path.join(PRE, '_east.jpg'), quality=88)
    ov = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
    for cy, row in enumerate(rows):
        for cx, c in enumerate(row):
            if c == '1': d.rectangle([cx * 8, cy * 8, cx * 8 + 7, cy * 8 + 7], fill=(255, 0, 0, 90))
    im.alpha_composite(ov); im.convert('RGB').save(os.path.join(PRE, '_eastcoll.jpg'), quality=85)

def main():
    gpath = os.path.join(OUT, 'ground.jpg')
    g = Image.open(gpath).convert('RGB') if FAST and os.path.exists(gpath) else bake_ruin()
    if FAST and os.path.exists(os.path.join(PRE, '_eastgrid.json')): egrid = json.load(open(os.path.join(PRE, '_eastgrid.json')))
    else:
        east, egrid = bake_east(); json.dump(egrid, open(os.path.join(PRE, '_eastgrid.json'), 'w'))
        east_preview(east, egrid)
    roads = Image.open(os.path.join(PRE, '_roads.png')); plaza = Image.open(os.path.join(PRE, '_plaza.png'))
    decor = DECOR + scatter(roads, plaza)
    gd_path = os.path.join(OUT, 'ground-done.jpg')
    gd = Image.open(gd_path).convert('RGB') if FAST and os.path.exists(gd_path) else bake_ruin(True)
    decor2 = decor_done()
    for st, nm in enumerate(['', '-build', '-done']):   # 三種狀態的全景圖（廢墟／全部建設中／全部完工）
        pan = panorama(gd if st == 2 else g, decor, st, decor2)
        pan.convert('RGB').save(os.path.join(PRE, 'panorama%s.jpg' % nm), quality=88)
        pan.convert('RGB').resize((W // 2, H // 2), Image.LANCZOS).save(os.path.join(PRE, 'panorama%s-half.jpg' % nm), quality=86)

    city = city_main()
    # ───────── src/ruinmap.js
    spr = {}
    for kk, m in META.items():
        if m['kind'] == 'site': spr[kk] = ['s', 0, 0, m['w'], m['h'], m['ax'], m['ay'], m['r'], m['fade'], m.get('fp', []), m.get('cut', []), m.get('sl', []), SLW]
        elif m['kind'] == 'decor': spr[kk] = ['d', DPOS[kk][0], DPOS[kk][1], m['w'], m['h'], m['ax'], m['ay'], m['r'], m['fade']]
    east_spr = {kk: [EPOS[kk][0], EPOS[kk][1], META[kk]['w'], META[kk]['h'], META[kk]['ax'], META[kk]['ay'], META[kk]['r']] for kk in EAST}
    data = dict(W=W, H=H, gs=GS, river=RIVER, ave=AVE, spr=spr, sites=SITES, decor=decor, decor2=decor2, swap=SWAP, junk=JUNK, proj=PROJ, zones=ZONES, block=BLOCK, city=city,
                east=dict(x0=EX0, w=int(EW * ES), bank=E_BANK, far=E_FAR, deck=E_DECK, brk=E_BREAK, spr=east_spr, objs=E_OBJ, grid=egrid, cs=8, npc=E_NPC, board=E_BOARD, ferry=E_FERRY, land=E_LAND, stair=list(E_STAIR)))
    with open(os.path.join(ROOT, 'src', 'ruinmap.js'), 'w', encoding='utf-8', newline='\n') as f:
        f.write('// 由 tools/ruins/build.py 產生，請勿手改（晨曦城遺跡的地圖資料：尺寸、圖格、工程點、裝飾、區域）。\n')
        f.write('window.OL_RUINMAP = ' + json.dumps(data, ensure_ascii=False, separators=(',', ':')) + '\n')
    print('sites', len(SITES), 'parts', sum(len(s['parts']) for s in SITES), 'decor', len(decor), 'decor sheet', DSIZE, 'east sheet', ESIZE)
    for f in ['ground.jpg', 'decor.png']: print(f, os.path.getsize(os.path.join(OUT, f)) // 1024, 'KB')
    print('site pngs', sum(os.path.getsize(os.path.join(OUT, x)) for x in os.listdir(OUT) if x.startswith('site-')) // 1024, 'KB')

if not LIB: main()
