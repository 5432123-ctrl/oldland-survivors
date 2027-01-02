# 晨曦城・完工版（城鎮基礎建設完工後的整張城市）。由 build.py 用 exec 載入，共用它的素材（IM／META）與工具函式。
#   創辦人 2027-01-03：完工版不必和廢墟的物件位置一致，當成一張獨立的正式城鎮地圖重新設計；允許整區切換。
#   做法：
#   · 整座城用一組斜向座標（a 沿著建築正面的方向往右下、b 沿著側面的方向往右上）來排：街道、廣場、建築基地都是這組座標裡的矩形，
#     所以建築的正面會貼齊街道、石板的接縫順著街道走，不再是「一棟一棟放在草地上」。
#   · 主軸：銀流河大橋 → 橋頭廣場 → 西城門 → 晨曦大道 → 晨曦廣場（噴泉）→ 重建紀念碑 → 護城河與吊橋 → 晨曦城堡。
#     大道左邊是公會區（公會廣場、公會大廳、職業公會），右邊是琥珀街（一整排店面對著露天市集），街尾是金獅館與東城門。
#   · 城牆沿著 b = WALL_B 連成一線（牆外是河岸、田野、風車與農舍），東側一道牆接到地圖邊緣；城堡有自己的城牆、四角塔樓與護城河。
#   · 公會區、琥珀街、金獅館、城堡在各自的工程完工前，用原本的「廢墟／建設中」建築圖放在新的位置上，腳下的鋪面是荒廢的版本（city-<區>-pre.jpg 蓋在地面圖上）。
# 輸出：assets/ruins/ground-city.jpg、city-<區>-pre.jpg、src/ruinmap.js 的 city 欄位、tools/ruins/preview/city*.jpg
CU1, CV1, CO = 0.40, -0.48, (800.0, 1500.0); CDET = CV1 - CU1
def cp(a, b): return (CO[0] + a + b, CO[1] + a * CU1 + b * CV1)
def cab(x, y): dx, dy = x - CO[0], y - CO[1]; return ((dx * CV1 - dy) / CDET, (dy - CU1 * dx) / CDET)
def crect(a0, a1, b0, b1): return [cp(a0, b0), cp(a1, b0), cp(a1, b1), cp(a0, b1)]
def rp(p): return [round(p[0]), round(p[1])]
WALL_B, EAST_A = 170, 1400
crnd = random.Random(20270103)
def kd(k): return k + '_d' if k + '_d' in META else k
def fext(k, fl):
    """建築落地範圍在斜向座標裡的外框（相對落地點）"""
    A = []; B = []
    for pol in META[kd(k)]['fp']:
        for x, y in pol:
            if fl: x = -x
            A.append((x * CV1 - y) / CDET); B.append((y - CU1 * x) / CDET)
    return min(A), max(A), min(B), max(B)

C_N2 = {'gate': '西城門', 'egate': '東城門與南城門', 'plaza': '晨曦廣場', 'monument': '重建紀念碑', 'homes': '晨曦城民宅', 's_pet': '寵物店', 's_curio': '奇物店', 's_alch': '秘藥店', 's_tailor': '服飾店', 's_inn': '旅店',
        's_stable': '坐騎廄', 's_shop': '雜貨店', 's_fair': '琥珀街・露天市集', 'guild': '公會大廳', 'academy': '職業公會', 'casino': '金獅館', 'castle': '晨曦城堡', 'bridge': '銀流河大橋'}
C_NOW = {'gate': '鐵閘門重新升起，城牆沿著河岸連成一線。商隊的馬車從這裡進城。', 'egate': '東門通往內陸的舊商道，南門外是城郊的田野與風車。', 'plaza': '噴泉再次湧水，廣場上又有了腳步聲與叫賣聲。',
         'monument': '方尖碑重新立起，基座上留著一塊銅牌的位置。', 'homes': '屋頂一間一間蓋了回去，傍晚的窗子裡亮起燈火。', 's_pet': '門口的鳥籠不再是空的。店面已經修好，等商人進駐。', 's_curio': '小塔樓扶正了，陽台上架著新的望遠鏡。店面已經修好，等商人進駐。',
         's_alch': '櫥窗裡擺回一排排玻璃瓶，門邊的大鍋冒著綠煙。店面已經修好，等商人進駐。', 's_tailor': '櫥窗裡的人台換上了新衣。店面已經修好，等商人進駐。', 's_inn': '酒杯招牌擦亮了，二樓的陽台重新搭好。', 's_stable': '馬蹄鐵招牌下，水槽裝滿了水。店面已經修好，等商人進駐。',
         's_shop': '橘白條紋的布棚重新撐開。店面已經修好，等商人進駐。', 's_fair': '全城最熱鬧的露天市集回來了：布棚、推車、一箱一箱的貨。', 'guild': '大門上的徽記補齊了，各路冒險團的旗子重新掛上。外觀已經完工，公會功能之後開放。',
         'academy': '劍與杖交叉的徽記重新發亮。外觀已經完工，職業進階之後開放。', 'casino': '金色圓頂補好了，門口的一對金獅站回台階兩旁。外觀已經完工，館內之後開放。', 'castle': '整座城最高、最大的建築。旗幟重新升起，護城河映著塔樓的影子。', 'bridge': '連接中央村與晨曦城的大橋。'}

_PLAN = None
def city_plan():
    global _PLAN
    if _PLAN: return _PLAN
    G = []; PARTS = {}; OCC = []; DEC = []; AT = {}; FRONT = {}
    def g(kind, a0, a1, b0, b1, tag=''): G.append((kind, crect(a0, a1, b0, b1), tag))
    def gw(kind, pts, tag=''): G.append((kind, pts, tag))
    def place(sid, k, a, b, fl=0, occ=True):
        x, y = cp(a, b); PARTS.setdefault(sid, []).append([k, round(x), round(y), fl])
        e = fext(k, fl)
        if occ: OCC.append((a + e[0], a + e[1], b + e[2], b + e[3]))
        return e
    def row_u(sid, keys, a0, bf, gap=12):
        """正面朝左下、沿著一條 b = bf 的線（街道的上緣）排一排；回傳排到哪裡"""
        cur = a0
        for i, k in enumerate(keys):
            s = sid[i] if isinstance(sid, list) else sid; e = fext(k, 0); a = cur - e[0]; b = bf - e[2]; place(s, k, a, b, 0)
            AT.setdefault(s, rp(cp(a + (e[0] + e[1]) / 2, bf - 34))); FRONT.setdefault(s, (a, b, k, 0)); cur += e[1] - e[0] + gap
        return cur
    def row_v(sid, keys, b0, af, gap=12):
        """正面朝右下（左右翻轉的圖）、沿著一條 a = af 的線（街道的左緣）排一排"""
        cur = b0
        for i, k in enumerate(keys):
            s = sid[i] if isinstance(sid, list) else sid; e = fext(k, 1); a = af - e[1]; b = cur - e[2]; place(s, k, a, b, 1)
            AT.setdefault(s, rp(cp(af + 34, b + (e[2] + e[3]) / 2))); FRONT.setdefault(s, (a, b, k, 1)); cur += e[3] - e[2] + gap
        return cur
    def dec(k, a, b, fl=0, sid='', mode=0): x, y = cp(a, b); DEC.append([k, round(x), round(y), fl, sid, mode])
    def decw(k, x, y, fl=0, sid='', mode=0): DEC.append([k, round(x), round(y), fl, sid, mode])

    # ── 街道（石板路）與人行道
    g('road', -70, 70, -70, 1204)                                   # 晨曦大道
    g('walk', -96, -70, WALL_B + 40, 640); g('walk', 70, 96, WALL_B + 40, 640)
    g('road', 210, 1500, 795, 905); g('walk', 210, 1045, 905, 935, 'market'); g('walk', 210, 1370, 770, 795); g('dirt_u', 1500, 2100, 810, 890)   # 琥珀街（往東出東城門）
    g('road', -1190, -210, 800, 900); g('walk', -1190, -210, 900, 924)                                         # 公會街（往西到河岸）
    g('road', 70, 1372, 392, 468); g('walk', 96, 1372, 468, 490)                                               # 城牆內側的住宅街
    g('road', -560, -70, 440, 500); g('walk', -560, -96, 500, 520)                                             # 大道西側的小巷
    g('road', 482, 558, 230, 2180); g('walk', 458, 482, 490, 770)                                              # 直街（東一）：一路往北沿著護城河東岸
    g('road', 955, 1045, 70, 1178)                                                                             # 直街（東二）：南城門
    g('road', 1300, 1372, 392, 1178)                                                                           # 城牆內側的直街（東三）
    g('road', 482, 1372, 1102, 1178); g('walk', 558, 1300, 1178, 1200)                                         # 北街
    g('road', -535, -465, 900, 2180)                                                                           # 護城河西岸
    g('road', -1250, -465, 1262, 1338); g('walk', -1250, -535, 1338, 1360)                                     # 西北住宅街
    g('road', 558, 960, 1562, 1638); g('walk', 558, 960, 1638, 1660)                                         # 東北（宅邸與教堂）
    g('road', -465, 482, 1204, 1262)                                                                           # 護城河前的橫街
    gw('road', [(350, 1462), (760, 1462), (760, 1538), (350, 1538)])                                           # 橋頭引道
    # ── 廣場
    g('plaza', -110, 110, -130, 60)                                 # 橋頭廣場（城門外）
    g('plaza', -210, 210, 640, 1204, 'plaza')                       # 晨曦廣場＋城堡前庭
    g('plaza', -650, -300, 924, 1160, 'guild')                      # 公會廣場
    g('plaza', 580, 940, 490, 770, 'market')                        # 露天市集
    g('plaza', 1060, 1290, 905, 1060, 'casino')                     # 金獅館前庭
    # ── 城堡：護城河、吊橋前的石橋、內庭與中央步道
    g('moat', -430, 430, 1285, 2165, 'castle'); g('court', -300, 300, 1385, 2065, 'castle')
    g('plaza', -62, 62, 1255, 1400, 'castle'); g('plaza', -56, 56, 1400, 1640, 'castle')
    g('lawn', -262, -84, 1412, 1610, 'castle'); g('lawn', 84, 262, 1412, 1610, 'castle')
    # ── 城外：沿著城牆的土路、往農莊的小路、麥田與菜園
    g('dirt_u', 110, 2760, -24, 48); g('dirt_v', 966, 1034, -900, 70); g('dirt_u', 560, 1034, -470, -410)
    g('wheat', 180, 900, -380, -80); g('veg', 1100, 1500, -330, -80); g('wheat', 1570, 2300, -520, -90); g('veg', 420, 740, -760, -500); g('wheat', 1100, 1500, -700, -400)

    # ── 城牆、城門
    def wall_u(sid, a0, a1, b, tw=()):
        n = max(1, math.ceil((a1 - a0) / 192)); sp = (a1 - a0) / n
        for i in range(n): x, y = cp(a0 + sp * (i + .5), b); PARTS.setdefault(sid, []).append(['wall', round(x + 61), round(y + 16), 1])
        for a in tw: x, y = cp(a, b); PARTS[sid].append(['tower', round(x), round(y + 25), 0])
    def wall_v(sid, b0, b1, a, tw=()):
        n = max(1, math.ceil((b1 - b0) / 192)); sp = (b1 - b0) / n
        for i in range(n): x, y = cp(a, b0 + sp * (i + .5)); PARTS.setdefault(sid, []).append(['wall', round(x - 61), round(y + 16), 0])
        for b in tw: x, y = cp(a, b); PARTS[sid].append(['tower', round(x), round(y + 25), 1])
    x, y = cp(0, WALL_B); PARTS['gate'] = [['gate', round(x + 32), round(y + 37), 0]]; AT['gate'] = rp(cp(0, WALL_B - 110))
    wall_u('gate', -500, -112, WALL_B, tw=(-500,)); wall_u('gate', 112, 888, WALL_B, tw=(500,))
    x, y = cp(1000, WALL_B); PARTS['egate'] = [['gate', round(x + 32), round(y + 37), 0]]                       # 南城門
    wall_u('egate', 1112, EAST_A, WALL_B, tw=(EAST_A,))
    x, y = cp(EAST_A, 850); PARTS['egate'].append(['gate', round(x - 32), round(y + 37), 1]); AT['egate'] = rp(cp(EAST_A - 120, 850))   # 東城門（翻轉：門洞朝右下）
    wall_v('egate', WALL_B, 738, EAST_A, tw=(460,)); wall_v('egate', 962, 1346, EAST_A, tw=(1154,))
    OCC.append((-520, EAST_A + 30, WALL_B - 40, WALL_B + 50)); OCC.append((EAST_A - 50, EAST_A + 40, WALL_B, 1200))

    # ── 晨曦廣場：噴泉在正中央，紀念碑在往城堡的軸線上
    x, y = cp(0, 850); PARTS['plaza'] = [['fountain', round(x + 3), round(y + 51), 0]]; AT['plaza'] = rp(cp(0, 700)); OCC.append((-130, 130, 720, 980))
    x, y = cp(0, 1120); PARTS['monument'] = [['monument', round(x + 17), round(y + 29), 0]]; AT['monument'] = rp(cp(0, 1010)); OCC.append((-95, 95, 1040, 1200))

    # ── 城堡：主堡、城牆、四角塔樓、正門（吊橋）
    x, y = cp(0, 1835); PARTS['castle'] = [['keep', round(x - 10), round(y + 112), 0]]; OCC.append((-300, 300, 1385, 2065)); AT['castle'] = rp(cp(0, 1330))
    x, y = cp(0, 1392); PARTS['castle'].append(['cgate', round(x + 22), round(y + 44), 0])
    def cw_u(a0, a1, b):
        n = max(1, math.ceil((a1 - a0) / 192)); sp = (a1 - a0) / n
        for i in range(n): x, y = cp(a0 + sp * (i + .5), b); PARTS['castle'].append(['wall', round(x + 61), round(y + 16), 1])
    def cw_v(b0, b1, a):
        n = max(1, math.ceil((b1 - b0) / 192)); sp = (b1 - b0) / n
        for i in range(n): x, y = cp(a, b0 + sp * (i + .5)); PARTS['castle'].append(['wall', round(x - 61), round(y + 16), 0])
    cw_u(-300, 300, 2065); cw_v(1385, 2065, -300); cw_v(1385, 2065, 300); cw_u(-300, -100, 1385); cw_u(100, 300, 1385)
    for a, b, fl in ((-300, 2065, 0), (300, 2065, 1), (-300, 1385, 0), (300, 1385, 1)): x, y = cp(a, b); PARTS['castle'].append(['ctower', round(x), round(y + 22), fl])

    # ── 公會區：公會大廳在廣場北側（正面朝廣場）、職業公會在西側
    e = fext('guild', 0); place('guild', 'guild', -470 - (e[0] + e[1]) / 2, 1160 - e[2]); AT['guild'] = rp(cp(-470, 1120))
    e = fext('academy', 1); place('academy', 'academy', -650 - e[1], 1042 - (e[2] + e[3]) / 2, 1); AT['academy'] = rp(cp(-610, 1042))
    # ── 琥珀街：店面一整排在街的北側，對面是露天市集；街尾是金獅館
    row_u(['s_curio', 's_alch'], ['s_curio', 's_alch'], 232, 935, 16)
    row_u(['s_pet', 's_tailor', 's_shop'], ['s_pet', 's_tailor', 'shop'], 572, 935, 8)
    e = fext('casino', 0); place('casino', 'casino', 1175 - (e[0] + e[1]) / 2, 1060 - e[2]); AT['casino'] = rp(cp(1175, 1010))
    for a, b, fl in ((690, 700, 0), (905, 640, 0), (770, 545, 1)): x, y = cp(a, b); PARTS.setdefault('s_fair', []).append(['stalls', round(x), round(y), fl])
    AT['s_fair'] = rp(cp(760, 620)); OCC.append((580, 940, 490, 770))
    # ── 民宅
    H = 'homes'
    row_v(['s_inn', H, H], ['s_inn', 'house2', 'house4'], 250, -96, 14)      # 大道西側（正面朝大道）：進城第一間是旅店
    row_u(H, ['house5', 'house3'], -548, 520)                                # 大道西側的小巷
    row_u(H, ['house3', 'house1'], 112, 490, 20); row_u(['s_stable', H], ['s_stable', 'house4'], 1066, 490, 14)      # 城牆內側的住宅街
    row_v(H, ['house5', 'house3'], 628, 1300, 18)                            # 東三直街
    row_u(H, ['house1', 'house5', 'house3'], 572, 1200, 10); row_u(H, ['house4'], 1120, 1200, 10)                         # 北街
    row_u(H, ['manor', 'chapel'], 585, 1660, 30)                   # 東北：宅邸與教堂
    row_v(H, ['house2', 'house4', 'house1'], 1372, -535, 26)                 # 護城河西岸
    row_u(H, ['house5', 'house3', 'house1', 'house4', 'house2'], -1236, 1360, 14)   # 西北住宅街
    row_u(H, ['house1', 'house3'], -1170, 924, 18)                           # 公會街西段
    AT[H] = rp(cp(300, 430))
    # ── 城外：風車、穀倉與農舍
    place('egate', 'windmill', 880, -560); place('egate', 'barn', 1170, -800); place('egate', 'house5', 1330, -760)

    # ── 手擺的街道家具（mode：0 一直都在、1 所屬工程點完工後、2 完工前、3 只有施工中、4 只有廢墟）
    for b in range(250, 640, 130): dec('oak', 124, b, b // 130 % 2)
    for b in (330, 560): dec('lamp_d', -83, b); dec('lamp_d', 83, b + 90, 1)
    dec('banner', -100, WALL_B + 86); dec('banner', 100, WALL_B + 86, 1); dec('banner', -92, WALL_B - 70); dec('banner', 92, WALL_B - 70, 1)
    for a, b in ((-150, 742), (150, 742), (-150, 958), (150, 958)): dec('bed0' if a * (b - 850) > 0 else 'bed1', a, b, a > 0, 'plaza', 1)
    for a, b, fl in ((-186, 850, 1), (186, 850, 0), (0, 664, 0)): dec('bench', a, b, fl, 'plaza', 1)
    for b in (1075, 1135, 1190): dec('banner', -192, b, 0, 'plaza', 1); dec('banner', 192, b, 1, 'plaza', 1)
    for a, b in ((-250, 640), (250, 640), (-250, 1060), (250, 1060)): dec('maple' if a < 0 else 'oak', a, b, a > 0)
    # 城堡：橋頭的雕像、內庭的柏樹列、花壇與旗幟
    dec('statue_d', -104, 1236, 0, 'castle', 1); dec('statue_d', 104, 1236, 1, 'castle', 1)
    for b in (1440, 1520, 1600): dec('cypress', -82, b, 0, 'castle', 1); dec('cypress', 82, b, 1, 'castle', 1)
    for a in (-214, -132, 132, 214): dec('bed0' if abs(a) > 150 else 'bed1', a, 1450, a > 0, 'castle', 1); dec('bed1' if abs(a) > 150 else 'bed0', a, 1560, a < 0, 'castle', 1)
    for a in (-250, 250): dec('banner', a, 1650, a > 0, 'castle', 1)
    for a, b in ((-200, 1480), (150, 1520), (-120, 1620), (230, 1700)): dec('rubble%d' % (abs(a) % 4), a, b, 0, 'castle', 4)
    dec('scaffold', -150, 1620, 0, 'castle', 3); dec('scaffold', 190, 1560, 1, 'castle', 3); dec('mats0', 40, 1470, 0, 'castle', 3); dec('mats1', -60, 1330, 0, 'castle', 3)
    # 公會廣場：中央雕像、四角旗幟、花壇、長椅
    dec('statue_d', -470, 1020, 0, 'guild', 1)
    for a, b in ((-630, 944), (-320, 944), (-320, 1140)): dec('banner', a, b, a > -400, 'guild', 1)
    for a, b in ((-560, 950), (-390, 950)): dec('bed0', a, b, a > -470, 'guild', 1)
    dec('bench', -330, 1040, 0, 'guild', 1); dec('lamp_d', -640, 1150, 0, 'guild', 1)
    dec('rubble1', -420, 990, 0, 'guild', 4); dec('rubble3', -560, 1090, 0, 'guild', 4); dec('scaffold', -360, 1120, 0, 'guild', 3); dec('mats0', -520, 980, 0, 'guild', 3)
    # 露天市集：推車、木桶、水井
    dec('well_d', 640, 560, 0, 's_fair', 1); dec('mcart0', 610, 660, 0, 's_fair', 1); dec('mcart1', 830, 730, 1, 's_fair', 1); dec('mcart2', 900, 540, 0, 's_fair', 1); dec('barrels0', 860, 500, 0, 's_fair', 1)
    dec('rubble0', 700, 600, 0, 's_fair', 4); dec('rubble2', 860, 700, 0, 's_fair', 4); dec('mats1', 640, 700, 0, 's_fair', 3); dec('scaffold', 880, 560, 0, 's_fair', 3)
    for a in (470, 960): dec('lamp_d', a, 921, a // 10 % 2, 's_fair', 1)
    for a in (330, 700): dec('barrels0', a, 925, a > 500, 's_fair', 1)
    # 金獅館前庭
    for a in (1078, 1272): dec('banner', a, 922, a > 1175, 'casino', 1); dec('lamp_d', a, 1040, a > 1175, 'casino', 1); dec('bed0', a + (22 if a < 1175 else -22), 985, a > 1175, 'casino', 1)
    dec('rubble2', 1150, 970, 0, 'casino', 4); dec('scaffold', 1262, 1030, 1, 'casino', 3); dec('mats0', 1100, 990, 0, 'casino', 3)
    # 大道旁的小公園（廣場東南角）：樹、長椅、花壇
    for a, b in ((270, 690), (420, 700), (340, 755)): dec('oak' if (a + b) % 3 else 'maple', a, b, a % 2)
    dec('bench', 350, 700, 0); dec('bed1', 410, 745, 0)
    # 街燈：住宅街、北街、公會街
    for a in range(240, 1360, 340): dec('lamp_d', a, 479, a // 230 % 2)
    for a in range(620, 1300, 270): dec('lamp_d', a, 1189, a // 270 % 2)
    for a in range(-1100, -250, 280): dec('lamp_d', a, 912, a // 280 % 2)
    # 河岸（城門外）：小船、路標；城外：乾草堆、柵欄
    decw('boat', 398, 1652); decw('post', 610, 1568); decw('notice', 640, 1440)
    for a, b in ((300, -200), (820, -330), (1620, -140), (2150, -440), (1150, -640), (1440, -450)): dec('hay0' if a % 3 else 'hay1', a, b, a % 2)
    for a in range(240, 900, 100): dec('fence', a, -62, 1)
    for a in range(1120, 1500, 100): dec('fence', a, -62, 1)
    for a in range(1590, 2300, 100): dec('fence', a, -72, 1)
    for b in range(-360, -90, 100): dec('fence', 918, b, 0); dec('fence', 1082, b, 0)
    dec('hay0', 1050, -770); dec('barrels0', 1250, -700)

    SITES_C = []
    base = {s['id']: s for s in SITES}
    for s in SITES:
        if s['id'] == 'bridge': c = dict(s)
        else:
            c = {k: s[k] for k in ('id', 'n', 'st', 'd', 'lore', 'hope')}; c['parts'] = PARTS.get(s['id'], []); c['at'] = AT[s['id']]; c['tr'] = s['tr']
            if 'tag' in s or s['id'] in ('egate',):
                f = FRONT.get(s['id'])
                if f: x, y = cp(f[0], f[1]); c['tag'] = [round(x), round(y - META[kd(f[2])]['h'] * 0.86)]
            if s.get('tagn'): c['tagn'] = s['tagn']
        c['n2'] = C_N2[s['id']]; c['now'] = C_NOW[s['id']]
        SITES_C.append(c)
    # 名牌：放在代表那個工程點的建築頂上（民宅不掛名牌）
    def top(part):
        k, x, y, fl = part; m = META[kd(k)]; cx = x + (-1 if fl else 1) * (m['w'] / 2 - m['ax'])
        return [round(cx), round(y - m['ay'] + 6)]
    for c in SITES_C:
        if c['id'] == 'bridge': continue
        if c['id'] == 'homes' or not c['parts']: c.pop('tag', None); continue
        c['tag'] = top(next(q for q in c['parts'] if q[0] == 'gate' and q[3]) if c['id'] == 'egate' else c['parts'][0])
        if c['id'] == 'egate': c['tagn'] = '東城門'
    for c in SITES_C:
        if c['id'] == 's_fair': c['tagn'] = '琥珀街・商業街'
    zones = [dict(n='銀流河東岸', q=crect(-700, 2800, -1300, WALL_B - 30)), dict(n='晨曦廣場', q=crect(-210, 210, 640, 1204)), dict(n='公會區', q=crect(-700, -250, 900, 1250)), dict(n='琥珀街・商業街', q=crect(210, 1050, 490, 1050)),
             dict(n='金獅館', q=crect(1050, 1300, 905, 1180)), dict(n='晨曦城堡', q=crect(-430, 430, 1262, 2165)), dict(n='西城住宅區', q=crect(-1300, -535, 1250, 1600)), dict(n='北城・宅邸區', q=crect(540, 1300, 1200, 1900)), dict(n='晨曦大道', q=crect(-100, 100, WALL_B + 30, 640))]
    block = [crect(-430, -62, 1285, 1385), crect(62, 430, 1285, 1385), crect(-430, -300, 1385, 2165), crect(300, 430, 1385, 2165), crect(-300, 300, 2065, 2165),   # 護城河
             [(330, 1130), (470, 1185), (470, 1262), (330, 1262)]]                                                                                           # 城牆西端到河邊
    _PLAN = dict(G=G, PARTS=PARTS, OCC=OCC, DEC=DEC, sites=SITES_C, zones=[dict(n=z['n'], q=[rp(p) for p in z['q']]) for z in zones], block=[[rp(p) for p in pl] for pl in block])
    return _PLAN

# ───────── 遮罩與地面
def c_mask(plan, kinds, tags=None, size=None):
    size = size or (BW, BH); k = 1 / GS; m = Image.new('L', size, 0); d = ImageDraw.Draw(m)
    for kind, pts, tag in plan['G']:
        if kind in kinds and (tags is None or tag in tags): d.polygon([(x * k, y * k) for x, y in pts], fill=255)
    return m
def c_river(size):
    wm = Image.new('L', size, 0); k = 1 / GS
    pts = [(0, 0)] + [((RIVER + 18 * math.sin(y / 170) + 10 * math.sin(y / 61 + 1.3)) * k, y * k) for y in range(0, H + 20, 20)] + [(0, BH)]
    ImageDraw.Draw(wm).polygon(pts, fill=255); return wm
def iso_tex(tex, size, s=0.72, swap=False):
    """把一張貼圖順著城市的斜向座標鋪開（接縫平行於街道）"""
    A0, B0 = 1800, 1400; n = int(s * 4700) + 8; big = tiled(tex, (n, n))
    ax, ay, ac = CV1 * GS / CDET, -GS / CDET, (-CO[0] * CV1 + CO[1]) / CDET
    bx, by, bc = -CU1 * GS / CDET, GS / CDET, (-CO[1] + CU1 * CO[0]) / CDET
    ra = (s * ax, s * ay, s * (ac + A0)); rb = (s * bx, s * by, s * (bc + B0))
    return big.transform(size, Image.AFFINE, (rb + ra) if swap else (ra + rb), Image.BILINEAR)
def c_edge(g, mask, dark=0.62, rim=3, out=0.8):
    """鋪面的邊：內側一圈深色的緣石、外側一點陰影"""
    er = mask.filter(ImageFilter.MinFilter(rim)); ring = ImageChops.subtract(mask, er)
    g = Image.composite(dim(g, dark), g, ring)
    di = mask.filter(ImageFilter.MaxFilter(5)); ring2 = ImageChops.subtract(di, mask).filter(ImageFilter.GaussianBlur(1.2))
    return Image.composite(dim(g, out), g, ring2)

def city_decor(plan):
    """行道樹以外的樹、灌木：城裡種在街區內側的後院與綠地，城外稀疏，地圖邊緣是樹林。避開鋪面、建築與田地"""
    k = 1 / GS; size = (BW, BH)
    paved = c_mask(plan, ('road', 'walk', 'plaza', 'court', 'moat', 'dirt_u', 'dirt_v', 'wheat', 'veg', 'lawn')).filter(ImageFilter.MaxFilter(9)); pp = paved.load(); riv = c_river(size).filter(ImageFilter.MaxFilter(21)).load()
    occ = [(a0 - 26, a1 + 26, b0 - 26, b1 + 40) for a0, a1, b0, b1 in plan['OCC']]
    for sid, parts in plan['PARTS'].items():
        for kk, x, y, fl in parts:
            if kk in ('wall', 'tower', 'gate', 'ctower', 'cgate', 'keep', 'stalls', 'fountain', 'monument'): continue
            a, b = cab(x, y); e = fext(kk, fl); occ.append((a + e[0] - 22, a + e[1] + 22, b + e[2] - 22, b + e[3] + 44))
    taken = [(d[1], d[2], 46) for d in plan['DEC']]; out = []
    def free(x, y, gap):
        if x < 60 or x > W - 40 or y < 110 or y > H - 30: return False
        if pp[int(x * k), int(y * k)] or riv[int(x * k), int(y * k)]: return False
        a, b = cab(x, y)
        if any(a0 < a < a1 and b0 < b < b1 for a0, a1, b0, b1 in occ): return False
        return all((x - tx) ** 2 + ((y - ty) * 1.5) ** 2 > (tr + gap) ** 2 for tx, ty, tr in taken)
    def put(keys, n, gap, ok, tries=9000):
        c = 0
        for _ in range(tries):
            if c >= n: break
            x, y = crnd.randint(60, W - 40), crnd.randint(110, H - 30); a, b = cab(x, y)
            if not ok(a, b, x, y) or not free(x, y, gap): continue
            out.append([crnd.choice(keys), x, y, crnd.randint(0, 1), '', 0]); taken.append((x, y, gap)); c += 1
    inside = lambda a, b, x, y: b > WALL_B + 60 and a < EAST_A - 50
    outside = lambda a, b, x, y: not (b > WALL_B - 70 and a < EAST_A + 60)
    put(['oak', 'oak', 'oak', 'maple'], 40, 84, lambda a, b, x, y: inside(a, b, x, y) and a > -560 and b < 2200)
    put(['bush_d'], 44, 34, lambda a, b, x, y: inside(a, b, x, y) and a > -560 and b < 2200)
    def grove(cx, cy, n, rx, ry, keys=('oak', 'oak', 'maple', 'oak')):
        c = 0
        for _ in range(n * 40):
            if c >= n: break
            x, y = int(crnd.gauss(cx, rx)), int(crnd.gauss(cy, ry)); a, b = cab(x, y)
            if (inside(a, b, x, y) and b < 2400) and not (a < -560 or b > 2200): continue
            if not free(x, y, 30): continue
            out.append([crnd.choice(keys), x, y, crnd.randint(0, 1), '', 0]); taken.append((x, y, 30)); c += 1
    for cx, cy, n, rx, ry in ((3380, 2300, 16, 150, 130), (2880, 2480, 12, 170, 70), (3420, 1950, 12, 110, 120), (3440, 1250, 12, 100, 150), (3300, 560, 14, 150, 120), (2200, 2500, 9, 160, 50),
                              (1500, 2520, 8, 170, 40), (520, 2420, 9, 100, 90), (480, 1850, 5, 60, 70), (1500, 190, 14, 300, 40), (2500, 170, 10, 220, 30), (560, 330, 10, 110, 110), (3080, 300, 9, 120, 80),
                              (2650, 2180, 7, 90, 60), (3150, 1500, 6, 80, 70)): grove(cx, cy, n, rx, ry)
    put(['oak', 'oak', 'maple'], 9, 200, lambda a, b, x, y: outside(a, b, x, y))
    put(['bush_d'], 22, 40, outside)
    return out

def city_bake(plan, decor, undone=frozenset()):
    k = 1 / GS; size = (BW, BH)
    T = {n: seam(n) for n in ('grass', 'cobble2', 'plaza2', 'slate2', 'water', 'sand', 'dirt', 'wheat', 'veg', 'weeds', 'cobble')}
    g = tiled(T['grass'], size)
    g = Image.composite(dim(g, 0.9), g, noise(size, 70, 71).point(lambda v: 255 if v > 150 else 0).filter(ImageFilter.GaussianBlur(26)))      # 草地深淺
    g = Image.composite(Image.blend(g, Image.new('RGB', size, (150, 176, 84)), 0.16), g, noise(size, 50, 72).point(lambda v: 255 if v > 176 else 0).filter(ImageFilter.GaussianBlur(20)))
    # 建築腳下的基地（夯土）：落地範圍往外擴一圈，邊緣不規則
    lot = Image.new('L', size, 0); d = ImageDraw.Draw(lot)
    for sid, parts in plan['PARTS'].items():
        for kk, x, y, fl in parts:
            if kk in ('keep', 'fountain', 'monument'): continue
            for pol in META[kd(kk)].get('fp', []): d.polygon([((x + (-px if fl else px)) * k, (y + py) * k) for px, py in pol], fill=255)
    lot = ragged(lot.filter(ImageFilter.MaxFilter(13)), 3, 81, 5, 0.9)
    earth = ImageChops.multiply(tiled(T['dirt'], size, (40, 90)), Image.new('RGB', size, (214, 204, 196)))
    g = Image.composite(earth, g, lot.point(lambda v: int(v * 0.92)))
    # 城外：田地（順著斜向座標成排）與土路
    for kind, sw in (('wheat', False), ('veg', False)):
        m = c_mask(plan, (kind,)); mr = ragged(m, 2, 82, 9, 0.35)
        g = Image.composite(dim(g, 0.7), g, m.filter(ImageFilter.MaxFilter(7)).filter(ImageFilter.GaussianBlur(2)))
        g = Image.composite(iso_tex(T[kind], size, 0.8, sw), g, mr)
    for kind, sw in (('dirt_u', True), ('dirt_v', False)):
        m = c_mask(plan, (kind,)); g = Image.composite(iso_tex(T['dirt'], size, 0.7, sw), g, ragged(m, 6, 83, 3.2, 1.3))
    # 石板路
    rm = c_mask(plan, ('road',)); g = Image.composite(iso_tex(T['cobble2'], size, 1.0), g, rm); g = c_edge(g, rm, 0.55, 3)
    # 人行道
    wk = c_mask(plan, ('walk',)); g = Image.composite(dim(iso_tex(T['sand'], size, 0.62), 0.93), g, wk); g = c_edge(g, wk, 0.66, 3, 0.86)
    # 廣場：淺色石磚，邊上一圈深色鑲邊；噴泉腳下一圈圓環
    pm = c_mask(plan, ('plaza',)); g = Image.composite(iso_tex(T['plaza2'], size, 0.7), g, pm)
    band = ImageChops.subtract(pm.filter(ImageFilter.MinFilter(9)), pm.filter(ImageFilter.MinFilter(17)))
    g = Image.composite(Image.blend(iso_tex(T['slate2'], size, 0.7), iso_tex(T['plaza2'], size, 0.7), 0.45), g, band)
    fx, fy = cp(0, 850); ring = Image.new('L', size, 0); d = ImageDraw.Draw(ring)
    for r0, r1 in ((196, 182), (152, 146)): d.ellipse([(fx - r0) * k, (fy - r0 * 0.5) * k, (fx + r0) * k, (fy + r0 * 0.5) * k], fill=255); d.ellipse([(fx - r1) * k, (fy - r1 * 0.5) * k, (fx + r1) * k, (fy + r1 * 0.5) * k], fill=0)
    g = Image.composite(Image.blend(iso_tex(T['slate2'], size, 0.7), iso_tex(T['plaza2'], size, 0.7), 0.4), g, ring.filter(ImageFilter.GaussianBlur(0.6)))
    g = c_edge(g, pm, 0.6, 3)
    # 城堡：護城河（石砌的河岸）、內庭、花圃草地
    mo = c_mask(plan, ('moat',)); co = c_mask(plan, ('court',)); cz = c_mask(plan, ('plaza',), ('castle',))
    water = ImageChops.multiply(tiled(T['water'], size, (30, 10)), Image.new('RGB', size, (214, 232, 236)))
    rim = ImageChops.subtract(mo, mo.filter(ImageFilter.MinFilter(7)))
    g = Image.composite(water, g, mo); g = Image.composite(dim(g, 0.62), g, ImageChops.subtract(mo.filter(ImageFilter.MinFilter(7)), mo.filter(ImageFilter.MinFilter(21))).filter(ImageFilter.GaussianBlur(3)))
    g = Image.composite(dim(iso_tex(T['cobble2'], size, 1.0), 0.85), g, rim)
    court = Image.blend(iso_tex(T['plaza2'], size, 0.7), iso_tex(T['slate2'], size, 0.7), 0.3)
    g = Image.composite(court, g, co); g = c_edge(g, co, 0.6, 3)
    g = Image.composite(iso_tex(T['plaza2'], size, 0.7), g, cz); g = c_edge(g, cz, 0.7, 3, 0.9)
    lw = c_mask(plan, ('lawn',)); g = Image.composite(dim(tiled(T['grass'], size, (60, 20)), 1.0), g, lw); g = c_edge(g, lw, 0.55, 5, 0.9)
    # 還沒完工的區：鋪面荒廢（雜草從石縫長出來、顏色暗）、護城河是一潭死水
    for tag in undone:
        m = c_mask(plan, ('plaza', 'walk', 'court', 'lawn'), (tag,))
        if not m.getbbox(): continue
        weeds = ImageChops.multiply(m, noise(size, 12, 90 + len(tag)).point(lambda v: 255 if v > 118 else 0).filter(ImageFilter.GaussianBlur(2)))
        g = Image.composite(dim(g, 0.74), g, m); g = Image.composite(tiled(T['weeds'], size), g, weeds.point(lambda v: int(v * 0.9)))
        holes = ImageChops.multiply(m, noise(size, 6, 95 + len(tag)).point(lambda v: 255 if v > 206 else 0).filter(ImageFilter.GaussianBlur(1.2)))
        g = Image.composite(dim(tiled(T['dirt'], size), 0.7), g, holes)
        mm = c_mask(plan, ('moat',), (tag,))
        if mm.getbbox(): g = Image.composite(Image.blend(dim(g, 0.6), Image.new('RGB', size, (52, 70, 44)), 0.35), g, mm.filter(ImageFilter.MinFilter(7)))
    # 河（和廢墟版同一條岸線）：岸邊濕泥、水邊一道淺色；橋頭引道壓在上面
    wm = c_river(size); bank = wm.filter(ImageFilter.GaussianBlur(16)).point(lambda v: min(255, int(v * 1.5)))
    road_w = Image.new('L', size, 0); ImageDraw.Draw(road_w).rectangle([330 * k, 1462 * k, 700 * k, 1538 * k], fill=255)
    g = Image.composite(dim(g, 0.6), g, ImageChops.subtract(bank, road_w))
    g = Image.composite(tiled(T['water'], size).point(lambda v: int(v * 0.92)), g, ragged(wm, 3, 51, 8, 0.6))
    foam = wm.filter(ImageFilter.GaussianBlur(3)).point(lambda v: 255 if 90 < v < 200 else 0).filter(ImageFilter.GaussianBlur(1.2))
    g = Image.composite(Image.new('RGB', size, (168, 196, 196)), g, foam.point(lambda v: int(v * 0.42)))
    # 陰影：建築的落地範圍往右下偏一點；樹是一個橢圓
    sh = Image.new('L', size, 0); d = ImageDraw.Draw(sh)
    for sid, parts in plan['PARTS'].items():
        for kk, x, y, fl in parts:
            for pol in META[kd(kk)].get('fp', []): d.polygon([((x + (-px if fl else px) + 20) * k, (y + py + 9) * k) for px, py in pol], fill=170)
    for kk, x, y, fl, sid, mode in decor:
        if mode in (0, 1) and kk in ('oak', 'maple', 'tree_d', 'cypress'): rx = 50 if kk != 'cypress' else 22; d.ellipse([(x - rx + 14) * k, (y - rx * 0.36) * k, (x + rx + 14) * k, (y + rx * 0.4) * k], fill=130)
    g = Image.composite(dim(g, 0.55), g, sh.filter(ImageFilter.GaussianBlur(5)))
    # 地圖邊緣沒入暗霧、雲影
    vg = Image.new('L', size, 0); d = ImageDraw.Draw(vg); d.rectangle([0, 70 * k, BW - 80 * k, BH - 70 * k], fill=255)
    vg = ImageOps.invert(vg.filter(ImageFilter.GaussianBlur(60)))
    g = Image.composite(Image.new('RGB', size, (30, 44, 34)), g, vg.point(lambda v: int(v * 0.55)))
    return ImageChops.multiply(g, Image.merge('RGB', [noise(size, 90, 61, 218, 255)] * 3))

C_TAGS = {'guild': 'guild', 'market': 's_fair', 'casino': 'casino', 'castle': 'castle'}   # 區 → 代表它的工程點（那個工程點完工前，蓋上荒廢版的鋪面）
def city_pan(g, plan, decor, st):
    """st：{工程點: 0／1／2}，沒列的是 2"""
    pan = g.resize((W, H), Image.BICUBIC).convert('RGBA'); items = []
    for s in plan['sites']:
        v = st.get(s['id'], 2)
        for sp, x, y, fl in s['parts']:
            kk = sp + ['', '_b', '_d'][v] if sp + ['', '_b', '_d'][v] in IM else sp
            if sp == 'bridge': items.append((-1, kk, x, y, fl)); items.append((-1, kk, x - 300, y, fl)); continue
            m = META[kk]
            if m.get('sl'):
                for i, sv in enumerate(m['sl']): items.append((y + sv, kk, x, y, fl, i))
            else: items.append((y, kk, x, y, fl))
    for kk, x, y, fl, sid, mode in decor:
        v = st.get(sid, 2) if sid else 2
        if mode == 0 or (mode == 1 and v == 2) or (mode == 2 and v < 2) or (mode == 3 and v == 1) or (mode == 4 and v == 0): items.append((y, kk, x, y, fl))
    for it in sorted(items, key=lambda t: t[0]):
        kk, x, y, fl = it[1:5]; im, m = IM[kk], META[kk]; ax = m['ax']
        if len(it) > 5:
            i = it[5]; im = im.crop((i * SLW, 0, min(m['w'], (i + 1) * SLW + 1), m['h'])); ax = ax - i * SLW
            if fl: im = ImageOps.mirror(im); ax = im.width - ax
        elif fl: im = ImageOps.mirror(im); ax = m['w'] - ax
        pan.alpha_composite(im, (int(x - ax), int(y - m['ay']))) if x - ax >= 0 and y - m['ay'] >= 0 else pan.alpha_composite(im.crop((max(0, int(ax - x)), max(0, int(m['ay'] - y)), im.width, im.height)), (max(0, int(x - ax)), max(0, int(y - m['ay']))))
    return pan

def city_audit(plan, decor, st, pan=None, name='city'):
    """照遊戲的規則算一次碰撞：從橋上走進來能到哪裡、每個查看點到不到得了、有沒有被圍住的空地；城門關起來時城裡應該進不去（城牆沒有漏洞）"""
    from collections import deque
    CS = 8; GW, GH = math.ceil(W / CS), math.ceil(H / CS)
    def build(close_gates=False):
        G = [bytearray(GW) for _ in range(GH)]
        def poly(pts, v):
            xs = [p[0] for p in pts]; ys = [p[1] for p in pts]
            for cy in range(max(0, int(min(ys) // CS)), min(GH - 1, int(max(ys) // CS)) + 1):
                for cx in range(max(0, int(min(xs) // CS)), min(GW - 1, int(max(xs) // CS)) + 1):
                    x, y = cx * CS + CS / 2, cy * CS + CS / 2; ins = False; j = len(pts) - 1
                    for i in range(len(pts)):
                        a, b = pts[i], pts[j]
                        if (a[1] > y) != (b[1] > y) and x < (b[0] - a[0]) * (y - a[1]) / (b[1] - a[1]) + a[0]: ins = not ins
                        j = i
                    if ins: G[cy][cx] = v
        for cy in range(GH):
            y = cy * CS + CS / 2; bx = RIVER + 18 * math.sin(y / 170) + 10 * math.sin(y / 61 + 1.3) + 6; deck = abs(y - AVE) <= 26
            for cx in range(GW):
                if cx * CS + CS / 2 >= bx: break
                if not deck: G[cy][cx] = 1
        cuts = []; circ = []
        for s in plan['sites']:
            v = st.get(s['id'], 2)
            for sp, x, y, fl in s['parts']:
                kk = sp + ['', '_b', '_d'][v] if sp + ['', '_b', '_d'][v] in META else sp; m = META[kk]; w = lambda pts: [[x + (-a if fl else a), y + b] for a, b in pts]
                for pl in m.get('fp', []): poly(w(pl), 1)
                for pl in m.get('cut', []): cuts.append(w(pl))
                if close_gates and sp in ('gate',): poly([[x - 130, y - 120], [x + 130, y - 120], [x + 130, y + 40], [x - 130, y + 40]], 1)
        for pl in plan['block']: poly(pl, 1)
        for c in cuts: poly(c, 0)
        for kk, x, y, fl, sid, mode in decor:
            v = st.get(sid, 2) if sid else 2
            if (mode == 0 or (mode == 1 and v == 2) or (mode == 2 and v < 2) or (mode == 3 and v == 1) or (mode == 4 and v == 0)) and META[kk]['r']: circ.append((x, y, META[kk]['r']))
        CB = [bytearray(GW) for _ in range(GH)]
        for x, y, r in circ:
            R = r + 10
            for cy in range(max(0, int((y - R / 1.6) // CS)), min(GH - 1, int((y + R / 1.6) // CS)) + 1):
                for cx in range(max(0, int((x - R) // CS)), min(GW - 1, int((x + R) // CS)) + 1):
                    if math.hypot(cx * CS + CS / 2 - x, (cy * CS + CS / 2 - y) * 1.6) < R: CB[cy][cx] = 1
        gat = lambda x, y: 0 if x < 0 or y < 0 or x >= W or y >= H else G[int(y // CS)][int(x // CS)]
        hit = lambda x, y: gat(x, y) or gat(x - 9, y) or gat(x + 9, y) or gat(x, y - 5) or gat(x, y + 5)
        F = [bytearray((24 <= cx * CS + 4 <= W - 24 and 70 <= cy * CS + 4 <= H - 16 and not hit(cx * CS + 4, cy * CS + 4) and not CB[cy][cx]) for cx in range(GW)) for cy in range(GH)]
        seen = [bytearray(GW) for _ in range(GH)]; q = deque([(64 // CS, 1494 // CS)]); seen[1494 // CS][64 // CS] = 1
        while q:
            cx, cy = q.popleft()
            for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                nx, ny = cx + dx, cy + dy
                if 0 <= nx < GW and 0 <= ny < GH and F[ny][nx] and not seen[ny][nx]: seen[ny][nx] = 1; q.append((nx, ny))
        return G, CB, F, seen
    G, CB, F, seen = build(); rep = []; bad = 0
    for s in plan['sites']:
        if s['id'] == 'bridge': continue
        cx, cy = int(s['at'][0] // CS), int(s['at'][1] // CS)
        near = min((abs(dx) + abs(dy) for dy in range(-6, 7) for dx in range(-6, 7) if 0 <= cy + dy < GH and 0 <= cx + dx < GW and seen[cy + dy][cx + dx]), default=None)
        if near is None or near * CS > s['tr'] * 0.6: bad += 1; rep.append('  NG 查看點到不了：%s %s' % (s['id'], s['at']))
    mark = [bytearray(GW) for _ in range(GH)]; pockets = []
    for cy in range(GH):
        for cx in range(GW):
            if F[cy][cx] and not seen[cy][cx] and not mark[cy][cx]:
                comp = []; dq = deque([(cx, cy)]); mark[cy][cx] = 1
                while dq:
                    ax, ay = dq.popleft(); comp.append((ax, ay))
                    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
                        nx, ny = ax + dx, ay + dy
                        if 0 <= nx < GW and 0 <= ny < GH and F[ny][nx] and not seen[ny][nx] and not mark[ny][nx]: mark[ny][nx] = 1; dq.append((nx, ny))
                if len(comp) >= 6: pockets.append((len(comp), min(c[0] for c in comp) * CS, min(c[1] for c in comp) * CS, max(c[0] for c in comp) * CS + CS, max(c[1] for c in comp) * CS + CS))
    _, _, _, seen2 = build(True); px, py = cp(0, 850); leak = seen2[int(py // CS)][int(px // CS)]
    kx, ky = plan['sites'][[s['id'] for s in plan['sites']].index('castle')]['parts'][0][1:3]; door = seen[int((ky - 20) // CS)][int((kx - 70) // CS)]
    print('%s｜能走 %d 格、走得到 %d 格｜查看點到不了 %d｜被圍住的空地 %d｜城門關上後城裡%s｜城堡樓梯口%s' % (name, sum(sum(r) for r in F), sum(sum(r) for r in seen), bad, len(pockets), '還進得去（城牆有漏洞）NG' if leak else '進不去 OK', '走得到 OK' if door else '走不到 NG'))
    for r in rep: print(r)
    for n, x0, y0, x1, y1 in sorted(pockets, reverse=True)[:12]: print('   %4d 格  x %d–%d  y %d–%d' % (n, x0, x1, y0, y1))
    if pan is not None:
        im = pan.copy(); ov = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
        for cy in range(GH):
            for cx in range(GW):
                c = (255, 0, 0, 96) if G[cy][cx] else (255, 150, 0, 110) if CB[cy][cx] else (0, 90, 255, 130) if F[cy][cx] and not seen[cy][cx] else None
                if c: d.rectangle([cx * CS, cy * CS, cx * CS + CS - 1, cy * CS + CS - 1], fill=c)
        im.alpha_composite(ov); im.convert('RGB').save(os.path.join(PRE, '_%s-coll.jpg' % name), quality=80)
    return bad, len(pockets), leak, door

def city_main():
    plan = city_plan(); decor = plan['DEC'] + city_decor(plan)
    gp = os.path.join(OUT, 'ground-city.jpg'); patches = []; k = 1 / GS
    g = Image.open(gp).convert('RGB') if FAST and os.path.exists(gp) else city_bake(plan, decor)
    if not FAST: g.save(gp, quality=86, optimize=True, subsampling=1)
    for tag, sid in C_TAGS.items():
        pts = [p for kind, pl, t in plan['G'] if t == tag for p in pl]
        x0 = int(max(0, min(p[0] for p in pts) * k - 12)) // 16 * 16; y0 = int(max(0, min(p[1] for p in pts) * k - 12)) // 16 * 16
        x1 = min(BW, (int(max(p[0] for p in pts) * k + 12) // 16 + 1) * 16); y1 = min(BH, (int(max(p[1] for p in pts) * k + 12) // 16 + 1) * 16)
        f = 'city-%s-pre.jpg' % tag
        if not FAST: city_bake(plan, decor, frozenset([tag])).crop((x0, y0, x1, y1)).save(os.path.join(OUT, f), quality=86, optimize=True, subsampling=1)
        patches.append(dict(sid=sid, f=f, x=round(x0 * GS, 2), y=round(y0 * GS, 2), w=round((x1 - x0) * GS, 2), h=round((y1 - y0) * GS, 2), bx=x0, by=y0))
    def ground(st):
        gg = g.copy()
        for p in patches:
            if st.get(p['sid'], 2) < 2: gg.paste(Image.open(os.path.join(OUT, p['f'])), (p['bx'], p['by']))
        return gg
    allst = lambda v: {s['id']: v for s in plan['sites'] if s['id'] in ('guild', 'academy', 'casino', 'castle') or s['id'].startswith('s_')}
    for nm, st in (('', {}), ('-base', allst(0)), ('-build', allst(1))):
        pan = city_pan(ground(st), plan, decor, st)
        pan.convert('RGB').save(os.path.join(PRE, 'city%s.jpg' % nm), quality=90)
        pan.convert('RGB').resize((W // 2, H // 2), Image.LANCZOS).save(os.path.join(PRE, 'city%s-half.jpg' % nm), quality=88)
        city_audit(plan, decor, st, pan, 'city' + nm)
    print('city parts', sum(len(s['parts']) for s in plan['sites']), 'decor', len(decor), 'ground', os.path.getsize(gp) // 1024, 'KB', 'patches', [os.path.getsize(os.path.join(OUT, p['f'])) // 1024 for p in patches])
    return dict(sites=plan['sites'], decor=decor, zones=plan['zones'], block=plan['block'], ground='ground-city.jpg', patches=[{kk: p[kk] for kk in ('sid', 'f', 'x', 'y', 'w', 'h')} for p in patches], spawn=[64, 1494], safe=rp(cp(0, 60)))
