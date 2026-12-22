# -*- coding: utf-8 -*-
"""角色染色：從職業原圖產生「染色分區」資料（頭髮／服裝），不修改任何角色美術。

  python tools/gen-dye-masks.py                 全部職業 → assets/v2/dye/<圖集>.<雜湊>.bin＋src/dyemap.js
  python tools/gen-dye-masks.py knight mage     只重做指定的圖集
  python tools/gen-dye-masks.py --preview DIR   另外輸出檢查圖（頭髮＝綠、服裝＝洋紅）到 DIR，不寫 .bin 時加 --dry

做法：玩家職業的圖是固定調色盤的像素畫（每個職業約 20～50 色）。每個職業列出「頭髮用的顏色」與「服裝主色」，
  頭髮另外用連通區域判斷（同樣的棕色也用在皮帶、箭筒上：只留和頭部那一塊相連的），服裝只看顏色。
  輸出的是每一格（和 src/atlas.js 裁切後的圖格一致）的分區遮罩，遊戲裡依遮罩把那些像素換成色票的顏色（保留明暗）。
  換了角色素材或重新打包（pack_assets.py）之後要重跑；遊戲用 .bin 裡記的圖格尺寸總和核對，對不上就不染色（不會染錯）。

.bin 格式（小端序）：'OLDY' 版本(1) 圖集數(1)；每個圖集：名稱長度(1) 名稱 格數(u16) 尺寸核對(u32)
  頭髮明度範圍 lo,hi(2) 服裝明度範圍 lo,hi(2) 淺色服裝明度範圍 lo,hi(2) 位移表(u32 × (格數+1)) 資料
  每格資料：逐列 RLE，一個位元組＝分區(高 2 位元：0 無／1 頭髮／2 服裝／3 淺色服裝) + 長度-1(低 6 位元)。
  淺色服裝（版本 2，2026-12-23）：白袍這類接近白色的主要服裝。和服裝用同一個色票，但有自己的明度範圍、換成色階比較亮的那一段
  （白袍的皺褶陰影才留得住；和帽子、衣襟同一個色系但比較淺）。
"""
import os, sys, json, struct, colorsys, re, hashlib
from collections import deque
from PIL import Image

ROOT = os.path.join(os.path.dirname(os.path.abspath(__file__)), '..')
SRC = os.path.join(ROOT, 'assets')
OUT = os.path.join(SRC, 'v2', 'dye')
PAD = 1  # 和 pack_assets.py 相同
LK = 0.45  # 淺色服裝用色階的 LK～1 這一段（和 src/dye.js 的 LK 相同）

# 圖集 → (原圖, 圖格寬, 圖格高)
SHEETS = {
    'knight': ('sprites/knight.png', 192, 192), 'mage': ('sprites/mage.png', 136, 136), 'ranger': ('sprites/archer.png', 144, 144),
    'blader': ('sprites/swordsman.png', 128, 128), 'paladin': ('sprites/paladin.png', 164, 164), 'darkknight': ('sprites/darkknight.png', 144, 144),
    'archmage': ('sprites/archmage.png', 140, 140), 'warlock': ('sprites/warlock.png', 140, 140), 'cleric': ('sprites/cleric.png', 140, 140),
    'sharpshooter': ('sprites/sharpshooter.png', 152, 152), 'bloodarcher': ('sprites/bloodarcher.png', 152, 152),
    'kensei': ('sprites/kensei.png', 160, 160), 'asura': ('sprites/asura.png', 160, 160),
    'kfire': ('sprites/knight-fire.png', 212, 194), 'kgiant': ('sprites/knight-giant.png', 232, 212), 'kgold': ('sprites/knight-gold.png', 112, 112), 'kspin': ('sprites/knight-spin.png', 148, 128),
}

def rng(h0, h1, s0=0, s1=100, v0=0, v1=100):
    return lambda h, s, v: h0 <= h <= h1 and s0 <= s <= s1 and v0 <= v <= v1
def any_of(*fs):
    return lambda h, s, v: any(f(h, s, v) for f in fs)

# 每個圖集的規則：hair／outfit = 顏色判斷（h 0–360、s／v 0–100，和調色盤清單同一種取整）
#   near：離頭髮主體幾格以內的同色小塊也算頭髮；grow：侵蝕後往回長幾格（0 = 不做侵蝕，直接用連通區域）
RULES = {}
KN_HAIR = rng(0, 21, 45, 60, 0, 65)
KN_OUT = rng(215, 232, 40, 100)
RULES['knight'] = dict(hair=KN_HAIR, outfit=any_of(KN_OUT, rng(238, 244, 30, 45, 30, 40)))
for k in ('kfire', 'kgiant', 'kgold', 'kspin'):
    RULES[k] = RULES['knight']

RULES['mage'] = dict(big=(0.2, 18), hair=rng(314, 335, 44, 70, 25, 85), outfit=any_of(rng(280, 297, 45, 60, 38, 100), rng(336, 340, 80, 88, 50, 56)))  # 第二段：背面的酒紅披風（單一顏色 89153e）
RULES['ranger'] = dict(hair=rng(22, 39, 44, 57, 68, 100), outfit=rng(336, 346, 30, 72, 38, 100), near=2)
SKIN_S = rng(22, 32, 40, 56, 62, 100)   # 武士系的膚色（臉），倒地動作用來定位頭部
RULES['blader'] = dict(fallroll=1, band=1, fall=SKIN_S, cap=650, anti=({(0x2d, 0x2b, 0x32)}, 0.4), hair=rng(244, 272, 12, 37, 12, 33), outfit=any_of(rng(330, 356, 70, 80), rng(300, 320, 62, 72, 0, 15)), near=4)
RULES['paladin'] = dict(hair=rng(0, 19, 40, 55, 0, 48), outfit=rng(210, 255, 33, 65))
RULES['darkknight'] = dict(ofx=(2, 6), hair=rng(0, 21, 40, 55, 0, 50), outfit=rng(268, 280, 43, 70, 24, 90))
RULES['archmage'] = dict(big=(0.2, 18), hair=rng(306, 346, 40, 68, 26, 80), outfit=rng(283, 305, 42, 60, 38, 66))
RULES['warlock'] = dict(big=(0.2, 18), hair=rng(304, 326, 48, 70, 27, 78), outfit=rng(264, 290, 24, 60, 24, 56))
# 聖靈使的白袍：米白色（彩度 16 以下）；皮膚（彩度 27 以上）、金色法杖（彩度 20 以上）不在範圍內。
#   眼白、法杖與帽子上的亮點也是米白：只留夠大的一塊（lmin），以及緊貼著它的小塊。純白（彩度 3 以下）是刀光與亮點的顏色，白袍幾乎不用，不算
RULES['cleric'] = dict(big=(0.2, 18), hair=rng(304, 330, 44, 72, 23, 90), outfit=rng(270, 287, 15, 50, 40, 85),
                       light=any_of(rng(0, 60, 4, 20, 60, 100), rng(300, 360, 4, 24, 60, 100)), lmin=24, lfx=0.12, lnear=6, lfar=10)
RULES['sharpshooter'] = dict(hair=rng(22, 39, 44, 57, 58, 100), outfit=rng(90, 150, 25, 70), near=2)
RULES['bloodarcher'] = dict(hair=rng(21, 38, 45, 57, 55, 100), outfit=rng(343, 358, 49, 84, 23, 82), near=2)
RULES['kensei'] = dict(band=1, fall=SKIN_S, hair=any_of(rng(250, 278, 10, 20, 17, 29), rng(250, 278, 30, 36, 14, 18)), outfit=any_of(rng(328, 354, 66, 76), rng(313, 317, 58, 62, 14, 16)), near=2)
RULES['asura'] = dict(band=1, fall=SKIN_S, fallold=1, chin=1, fallt=0.95, fallband=0.5, low=0.2, cap=650, jsig=0.15, sig=({(0x22, 0x1a, 0x25)}, 0.2), anti=({(0x37, 0x31, 0x38)}, 0.45), hair=rng(280, 292, 5, 30, 13, 26), outfit=rng(338, 353, 60, 75), near=4)

CLASS_KEYS = ('knight', 'mage', 'ranger', 'blader', 'paladin', 'darkknight', 'archmage', 'warlock', 'cleric', 'sharpshooter', 'bloodarcher', 'kensei', 'asura')

def hsv_i(rgb):
    h, s, v = colorsys.rgb_to_hsv(rgb[0] / 255, rgb[1] / 255, rgb[2] / 255)
    return int(h * 360), int(s * 100), int(v * 100)

def lum(rgb):
    return (rgb[0] * 299 + rgb[1] * 587 + rgb[2] * 114) // 1000

def comps(mask, W, H):
    """8 連通區域 → [[索引…], …]"""
    seen = bytearray(W * H); out = []
    for i in range(W * H):
        if not mask[i] or seen[i]: continue
        q = deque([i]); seen[i] = 1; c = []
        while q:
            j = q.popleft(); c.append(j); x, y = j % W, j // W
            for dy in (-1, 0, 1):
                yy = y + dy
                if yy < 0 or yy >= H: continue
                for dx in (-1, 0, 1):
                    xx = x + dx
                    if xx < 0 or xx >= W: continue
                    k = yy * W + xx
                    if mask[k] and not seen[k]: seen[k] = 1; q.append(k)
        out.append(c)
    return out

def bbox(c, W):
    xs = [j % W for j in c]; ys = [j // W for j in c]
    return min(xs), min(ys), max(xs), max(ys)

def gap(a, b):
    dx = max(0, max(a[0], b[0]) - min(a[2], b[2])); dy = max(0, max(a[1], b[1]) - min(a[3], b[3]))
    return max(dx, dy)

def near_px(c, m, W, H, d):
    for j in c:
        x, y = j % W, j // W
        for yy in range(max(0, y - d), min(H, y + d + 1)):
            row = yy * W
            for xx in range(max(0, x - d), min(W, x + d + 1)):
                if m[row + xx]: return True
    return False

def frame_mask(cell, rule, cache, body):
    """cell：裁切後的一格（RGBA）→ bytearray(W*H)：0 無、1 頭髮、2 服裝"""
    W, H = cell.size; px = cell.getdata() if not hasattr(cell, 'get_flattened_data') else cell.get_flattened_data()
    hairc = bytearray(W * H); z = bytearray(W * H)
    hf, of = rule['hair'], rule['outfit']; lf = rule.get('light'); lt = bytearray(W * H) if lf else None
    for i, p in enumerate(px):
        if p[3] < 255: continue
        key = p[:3]; t = cache.get(key)
        if t is None:
            hsv = hsv_i(key); t = 0 if key not in body else 1 if hf(*hsv) else 2 if of(*hsv) else 3 if lf and lf(*hsv) else 0; cache[key] = t
        if t == 1: hairc[i] = 1
        elif t == 2: z[i] = 2
        elif t == 3: lt[i] = 1
    if lf:
        # 白袍：只留夠大的一塊，以及緊貼著它的小塊（眼白、法杖與帽子上的亮點也是米白）。
        # 攻擊格裡烘進去的白色刀光、瞬移的白光和白袍同色，這裡先都算進來，把每一塊的資料留給 build() 對照站立格的白袍位置再篩一次
        lc = comps(lt, W, H); lm = rule.get('lmin', 24); kept = bytearray(W * H)
        big_ = [list(c) for c in lc if len(c) >= lm]
        for c in big_:
            for j in c: kept[j] = 1
        for c in lc:
            if len(c) < lm and len(c) >= 3 and near_px(c, kept, W, H, 1):
                big_.append(list(c))
                for j in c: kept[j] = 2
        def dirty(j, d):
            x, y = j % W, j // W
            for yy in range(max(0, y - d), min(H, y + d + 1)):
                for xx in range(max(0, x - d), min(W, x + d + 1)):
                    q = px[yy * W + xx]
                    if (0 < q[3] < 255) or (q[3] == 255 and q[:3] not in body): return True
            return False
        rule['_lc'] = [(c, {j for j in c if not dirty(j, 1)}) for c in big_]
        for j in range(W * H):
            if kept[j]: z[j] = 3
    if rule.get('thin'):
        # 武器上的同色鑲條（劍身中線、弓臂）：又細又長的一條 → 不算服裝
        om = bytearray(1 if t == 2 else 0 for t in z)
        def erode(m):
            o = bytearray(W * H)
            for y in range(1, H - 1):
                for x in range(1, W - 1):
                    j = y * W + x
                    if m[j] and m[j - 1] and m[j + 1] and m[j - W] and m[j + W]: o[j] = 1
            return o
        e2 = erode(erode(om))
        for c in comps(om, W, H):
            b = bbox(c, W); diag = max(b[2] - b[0], b[3] - b[1]) + 1
            if diag >= rule['thin'] and not any(e2[j] for j in c):
                for j in c: z[j] = 0
    cs = comps(hairc, W, H)
    if cs:
        cs.sort(key=len, reverse=True)
        # 黑髮系：頭髮的深灰和護甲、褲子、刀光共用，靠「這一塊的用色比例」分辨（頭髮以最深的髮色為主，褲子、刀光以另一個灰為主）
        cap = rule.get('cap', 1 << 30); sig = rule.get('sig'); anti = rule.get('anti')
        def ok(c, strict=True):
            if len(c) > cap: return False
            if sig and sum(1 for j in c if px[j][:3] in sig[0]) < (sig[1] if strict else rule.get('jsig', 0)) * len(c): return False
            if anti and sum(1 for j in c if px[j][:3] in anti[0]) > anti[1] * len(c): return False
            return True
        cand = [c for c in cs if ok(c)]
        main = cand[0] if cand else []
        cs = [c for c in cs if ok(c, False)]
        if len(main) >= rule.get('min', 12):
            near = rule.get('near', 3); big = rule.get('big')  # big=(比例, 距離)：正面被臉隔開的另一半頭髮（夠大、離主體不遠）也算
            kept = bytearray(W * H); keep = [main]
            for j in main: kept[j] = 1
            rest = [c for c in cs if c is not main and len(c) <= len(main)]
            if rule.get('low') is not None:
                # 從頭髮底部才開始的小塊（肩甲、手甲和頭髮同色）不算頭髮
                mb = bbox(main, W); cut = mb[3] - rule['low'] * (mb[3] - mb[1] + 1)
                rest = [c for c in rest if bbox(c, W)[1] < cut]
            grew = True
            while grew:
                grew = False
                for c in rest[:]:
                    if near_px(c, kept, W, H, near) or (big and len(c) >= big[0] * len(main) and near_px(c, kept, W, H, big[1])):
                        rest.remove(c); keep.append(c); grew = True
                        for j in c: kept[j] = 1
            for c in keep:
                for j in c: z[j] = 1
    return z

def rle(z, W, H):
    out = bytearray()
    for y in range(H):
        row = z[y * W:(y + 1) * W]; x = 0
        while x < W:
            v = row[x]; n = 1
            while x + n < W and row[x + n] == v and n < 64: n += 1
            out.append((v << 6) | (n - 1)); x += n
    return bytes(out)

def load_atlas():
    s = open(os.path.join(ROOT, 'src', 'atlas.js'), encoding='utf-8').read()
    m = re.search(r'window\.OL_ATLAS = (\{.*?\});?\s*\n', s, re.S)
    return json.loads(m.group(1))

def build(key, atlas, preview=None):
    path, cw, ch = SHEETS[key]; rule = RULES[key]; a = atlas[key]; f = a['f']; n = len(f) // 7
    im = Image.open(os.path.join(SRC, path)).convert('RGBA'); cols = a['cols']
    # 身體用色＝站立＋移動（沒有任何招式特效）出現過的顏色；攻擊格裡烘進去的刀光、法術不在裡面，就不會被染
    bk = key if key in CLASS_KEYS else 'knight'; bp, bcw, bch = SHEETS[bk]
    base = Image.open(os.path.join(SRC, bp)).convert('RGBA'); base = base.crop((0, 0, base.size[0], 16 * bch))
    body = {c[:3] for n_, c in base.getcolors(1 << 24) if c[3] == 255 and n_ >= rule.get('pal', 8)}
    per = []
    cache = {}; blobs = []; chk = 0; hl = []; ol = []; ll = []; cnt = [0, 0, 0, 0]; shots = []
    fr = {}; hh = {}; band = rule.get('band') and n > 72; drops = {}
    for i in range(n):
        pg, sx, sy, w, h, ox, oy = f[i * 7:i * 7 + 7]
        if pg < 0: continue
        chk = (chk + (w * 31 + h) * (i + 1)) & 0xffffffff
        x0, y0 = (i % cols) * cw + ox, (i // cols) * ch + oy
        cell = im.crop((x0, y0, x0 + w, y0 + h)); z = frame_mask(cell, rule, cache, body)
        if band:
            # 頭髮和同色的外套連成一塊時：頭髮只留在「頭頂往下一個頭髮高度」以內（高度取自同方向的站立格）
            r = i // cols; ys = [j // w for j in range(w * h) if z[j] == 1]
            if ys and r < 8: hh.setdefault(0, []).append(max(ys) - min(ys) + 1)
        fr[i] = [cell, z, ox, oy, w, h]; drops[i] = rule.pop('_lc', None)
    if band:
        for i, (cell, z, ox, oy, w, h) in fr.items():
            r = i // cols; hs = sorted(hh.get(0, []))   # 全方向取中位數：側面站立格本身就可能黏到護甲
            if r // 8 in (4, 5) or not hs: continue
            ys = [j // w for j in range(w * h) if z[j] == 1]
            if not ys: continue
            lim = min(ys) + int(hs[len(hs) // 2] * rule.get('bandk', 1.15)) + 2
            for j in range(min(w * h, lim * w), w * h):
                if z[j] == 1: z[j] = 0
        # 整格頭髮沒抓到（和刀光黏成一大塊）：借同一列鄰格的頭髮位置
        def hbox(i):
            c, z, ox, oy, w, h = fr[i]; js = [j for j in range(w * h) if z[j] == 1]
            if not js: return 0, None
            return len(js), (ox + min(j % w for j in js), oy + min(j // w for j in js), ox + max(j % w for j in js), oy + max(j // w for j in js))
        for r in range(8, n // cols):
            if r // 8 in (4, 5): continue
            ids = [r * cols + k for k in range(cols) if r * cols + k in fr]; info = {i: hbox(i) for i in ids}
            cnts = sorted(v[0] for v in info.values())
            if not cnts: continue
            med = cnts[len(cnts) // 2]
            for i in ids:
                if info[i][0] >= 0.5 * med: continue
                good = [k for k in ids if info[k][0] >= 0.8 * med]
                if not good: continue
                b = info[min(good, key=lambda k: abs(k - i))][1]; c, z, ox, oy, w, h = fr[i]; px = c.load(); m = rule.get('borrow', 4)
                for y in range(max(0, b[1] - m - oy), min(h, b[3] + m - oy + 1)):
                    for x in range(max(0, b[0] - m - ox), min(w, b[2] + m - ox + 1)):
                        p = px[x, y]
                        if p[3] == 255 and cache.get(p[:3]) == 1: z[y * w + x] = 1
    if rule.get('fall') and n > 72:
        # 黑髮系的倒地動作：人躺下之後頭髮、外套、褲子黏成一大塊，連通區域分不出來。改用臉來定位：
        #   每一列第 0 格（還站著，原本的判斷可靠）量出「頭髮離臉中心最遠多遠」，之後每一格找到臉（最大的一塊膚色，從上一格的位置追蹤），
        #   頭髮＝這個距離以內、和臉相連（或貼著已經算頭髮的部分）的髮色像素。找不到臉（背面）就維持原本的結果。
        #   背面看不到臉：從上一格的頭髮位置追蹤（頭髮自己的半徑以內）。外套的主色（anti）先不算，選完再把被頭髮包住的補回來。
        sk = rule['fall']; pct = rule.get('fallp', 0.9); fk = rule.get('fallk', 1.1); av = (rule.get('anti') or (set(),))[0]
        def main_only(js, keep, w, h):
            # 最大的一塊，加上貼著它（2 格內）的小塊；離得遠的（刀、手甲）不算
            m = bytearray(w * h)
            for j in js: m[j] = 1
            cs_ = sorted(comps(m, w, h), key=len, reverse=True)
            if not cs_: return
            for j in cs_[0]: keep[j] = 1
            rest_ = cs_[1:]; grew_ = True
            while grew_:
                grew_ = False
                for c in rest_[:]:
                    if near_px(c, keep, w, h, 2):
                        rest_.remove(c); grew_ = True
                        for j in c: keep[j] = 1
        def hcen(z, w, ox, oy):
            js = [j for j in range(len(z)) if z[j] == 1]
            if len(js) < 12: return None
            c = (sum(j % w for j in js) / len(js) + ox, sum(j // w for j in js) / len(js) + oy)
            ds = sorted(((j % w + ox - c[0]) ** 2 + (j // w + oy - c[1]) ** 2) ** 0.5 for j in js)
            return c, ds[int(len(ds) * pct)]
        for r in range(32, min(48 if rule.get('fallroll') else 40, n // cols)):   # 倒地（32～39）與翻滾／衝刺（40～47）
            prev = None; rho = None; hc = None; hr = None; h0 = None
            for k in range(cols):
                i = r * cols + k
                if i not in fr: continue
                cell, z, ox, oy, w, h = fr[i]; px = cell.load()
                sm = bytearray(w * h)
                for y in range(h):
                    for x in range(w):
                        q = px[x, y]
                        if q[3] == 255 and q[:3] in body and sk(*hsv_i(q[:3])): sm[y * w + x] = 1
                cs = [c for c in comps(sm, w, h) if len(c) >= (10 if k == 0 else 5)]
                def cen(c): return (sum(j % w for j in c) / len(c) + ox, sum(j // w for j in c) / len(c) + oy)
                def dist(c, p): return ((cen(c)[0] - p[0]) ** 2 + (cen(c)[1] - p[1]) ** 2) ** 0.5
                if k == 0:
                    t = hcen(z, w, ox, oy)
                    if not t: break
                    hc, hr = t; h0 = h; a0 = sum(1 for t_ in z if t_ == 1)
                    ys0 = [j // w for j in range(w * h) if z[j] == 1]; hh0 = max(ys0) - min(ys0) + 1
                    cs = [c for c in cs if len(c) >= 20 and dist(c, hc) < hr * 1.3]   # 臉要貼著頭髮（背面只看得到手：不算）
                    face = max(cs, key=len) if cs else None; fc = cen(face) if face else None
                    if face:
                        dv = (hc[0] - fc[0], hc[1] - fc[1])
                        ds = sorted(((j % w + ox - fc[0]) ** 2 + (j // w + oy - fc[1]) ** 2) ** 0.5 for j in range(w * h) if z[j] == 1)
                        rho = ds[int(len(ds) * pct)] * fk; prev = fc
                    continue
                if hc is None: break
                if prev is not None: cs = [c for c in cs if dist(c, prev) < rule.get('fallm', 30)]
                else: cs = []
                face = max(cs, key=lambda c: len(c) - 1.5 * dist(c, prev)) if cs else None; fc = cen(face) if face else None   # 手臂也是膚色：離上一格的臉越近越優先
                if face is None and prev is not None and rho is not None:
                    # 這一格臉被擋住了：沿用上一格臉的位置
                    fc = prev; face = [y * w + x for y in range(h) for x in range(w) if (x + ox - fc[0]) ** 2 + (y + oy - fc[1]) ** 2 <= 16]
                    if not face: face = None
                if face and rho is not None:
                    prev = fc; ctr = fc; rad = rho
                else:
                    ctr = hc; rad = hr * rule.get('fallt', 1.25) + (6 if 'fallt' not in rule else 2)
                # 選出來的面積比站著時的頭髮大很多＝把外套也算進來了：把範圍縮小再選一次
                for _try in range(7):
                    cand = bytearray(w * h); dn = (dv[0] ** 2 + dv[1] ** 2) ** 0.5 if rho is not None else 0
                    for y in range(h):
                        for x in range(w):
                            q = px[x, y]
                            if q[3] == 255 and cache.get(q[:3]) == 1 and q[:3] not in av and (x + ox - ctr[0]) ** 2 + (y + oy - ctr[1]) ** 2 <= rad * rad:
                                # 頭髮在臉的哪一側（從上一格延續）：另一側的是外套、褲子
                                if face and rho is not None and dn and ((x + ox - ctr[0]) * dv[0] + (y + oy - ctr[1]) * dv[1]) / dn < -rule.get('fallside', 0.3) * rho: continue
                                cand[y * w + x] = 1
                    keep = bytearray(w * h); rest = comps(cand, w, h)
                    if rule.get('fallold') and face and rho is not None:
                        # 修羅：頭髮、護甲、刀都是同一組深灰，原本用「用色比例」的判斷比較準 → 範圍內夠多就沿用，只去掉範圍外的
                        old = [j for j in range(w * h) if z[j] == 1 and (j % w + ox - ctr[0]) ** 2 + (j // w + oy - ctr[1]) ** 2 <= rad * rad
                               and (not dn or ((j % w + ox - ctr[0]) * dv[0] + (j // w + oy - ctr[1]) * dv[1]) / dn >= -rule.get('fallside', 0.3) * rho)]
                        if len(old) >= 0.5 * a0:
                            main_only(old, keep, w, h); break
                    if face and rho is not None:
                        fm = bytearray(w * h)
                        for j in face: fm[j] = 1
                        grew = True; any_ = False
                        while grew:
                            grew = False
                            for c in rest[:]:
                                if near_px(c, fm, w, h, 2) or (any_ and near_px(c, keep, w, h, 2)):
                                    rest.remove(c); grew = True; any_ = True
                                    for j in c: keep[j] = 1
                    else:
                        # 看不到臉：原本的判斷（用色比例）在範圍內的部分夠多就沿用，只去掉範圍外的；太少（整塊沒被認出來）才改用範圍內的髮色
                        old = [j for j in range(w * h) if z[j] == 1 and (j % w + ox - ctr[0]) ** 2 + (j // w + oy - ctr[1]) ** 2 <= rad * rad]
                        if len(old) >= 0.5 * a0:
                            main_only(old, keep, w, h); break
                        for c in rest:
                            if len(c) >= 6:
                                for j in c: keep[j] = 1
                    if sum(keep) <= rule.get('fallarea', 1.3) * a0: break
                    rad *= 0.86
                if rule.get('fallband') and not (face and rho is not None):
                    # 背面跪地：頭低下去，頭髮只剩頂端一小段；往下延伸的是刀鞘 → 只留頂端往下 fallband × 站立時頭髮高度
                    ys = [j // w for j in range(w * h) if keep[j]]
                    if ys:
                        lim = min(ys) + int(rule['fallband'] * hh0) + 1
                        for j in range(min(w * h, lim * w), w * h): keep[j] = 0
                if sum(keep) < 12: continue
                # 外套的主色頭髮裡也有一些：在頭髮這一側、離臉夠近、又貼著已選部分的補回來
                if face and rho is not None and dn:
                    am = bytearray(w * h)
                    for y in range(h):
                        for x in range(w):
                            q = px[x, y]
                            if q[3] == 255 and q[:3] in av and cache.get(q[:3]) == 1:
                                dx_, dy_ = x + ox - ctr[0], y + oy - ctr[1]
                                if dx_ * dx_ + dy_ * dy_ <= (0.8 * rho) ** 2 and (dx_ * dv[0] + dy_ * dv[1]) / dn >= -0.1 * rho: am[y * w + x] = 1
                    for c in comps(am, w, h):
                        if near_px(c, keep, w, h, 1) and sum(keep) + len(c) <= rule.get('fallarea', 1.3) * a0:
                            for j in c: keep[j] = 1
                # 被頭髮包住的外套主色像素補回來
                for _ in range(2):
                    add = []
                    for y in range(1, h - 1):
                        for x in range(1, w - 1):
                            j = y * w + x
                            if keep[j]: continue
                            q = px[x, y]
                            if q[3] == 255 and q[:3] in av and cache.get(q[:3]) == 1 and sum(keep[j + d] for d in (-1, 1, -w, w, -w - 1, -w + 1, w - 1, w + 1)) >= 5: add.append(j)
                    for j in add: keep[j] = 1
                for j in range(w * h):
                    if z[j] == 1 and not keep[j]: z[j] = 0
                    elif keep[j]: z[j] = 1
                t = hcen(z, w, ox, oy)
                if t:
                    hc = t[0]
                    if face and rho is not None:
                        nv = (hc[0] - fc[0], hc[1] - fc[1]); nn = (nv[0] ** 2 + nv[1] ** 2) ** 0.5
                        if nn > 1 and dn and (nv[0] * dv[0] + nv[1] * dv[1]) / (nn * dn) > 0.5 and _try == 0: dv = nv   # 方向一格最多轉 60 度；縮過範圍的那一格不拿來更新
    if rule.get('ofx') and n > 72:
        # 攻擊／跑攻列：刀光和披風同色（刀光裡混著身體沒有的顏色）→ 周圍 2 格內「身體沒有的顏色」夠多的服裝像素不染
        rad_, need_ = rule['ofx']
        for i, (cell, z, ox, oy, w, h) in fr.items():
            if (i // cols) // 8 not in (2, 6): continue
            px = cell.load(); nb = bytearray(w * h)
            for y in range(h):
                for x in range(w):
                    q = px[x, y]
                    if q[3] and (q[3] < 255 or q[:3] not in body): nb[y * w + x] = 1
            if sum(nb) < 30: continue
            for y in range(h):
                for x in range(w):
                    if z[y * w + x] != 2: continue
                    c_ = 0
                    for yy in range(max(0, y - rad_), min(h, y + rad_ + 1)):
                        for xx in range(max(0, x - rad_), min(w, x + rad_ + 1)): c_ += nb[yy * w + xx]
                    if c_ >= need_: z[y * w + x] = 0
    if rule.get('chin') is not None and n > 72:
        # 翻滾／衝刺列：腰甲和頭髮同色又連在一起 → 臉（最靠近頭髮的膚色塊）下緣再往下 chin 格以下不算頭髮
        sk = rule['fall']
        for r in range(40, min(48, n // cols)):
            for k in range(cols):
                i = r * cols + k
                if i not in fr: continue
                cell, z, ox, oy, w, h = fr[i]; px = cell.load()
                hs = [j for j in range(w * h) if z[j] == 1]
                if len(hs) < 12: continue
                hx = sum(j % w for j in hs) / len(hs); hy = sum(j // w for j in hs) / len(hs)
                sm = bytearray(w * h)
                for y in range(h):
                    for x in range(w):
                        q = px[x, y]
                        if q[3] == 255 and q[:3] in body and sk(*hsv_i(q[:3])): sm[y * w + x] = 1
                cs = [c for c in comps(sm, w, h) if len(c) >= 6]
                if not cs: continue
                def d2(c): return (sum(j % w for j in c) / len(c) - hx) ** 2 + (sum(j // w for j in c) / len(c) - hy) ** 2
                cs = [c for c in cs if d2(c) <= 20 * 20]
                if not cs: continue
                face = max(cs, key=len)   # 臉是頭髮附近最大的膚色塊（手比較小）
                fb = bbox(face, w); cut = fb[3] + rule['chin']
                for j in hs:   # 只看臉正下方（左右各 8 格）：馬尾在頭的另一側，不受影響
                    if j // w > cut and fb[0] - 8 <= j % w <= fb[2] + 8: z[j] = 0
    if rule.get('light') and n > 72:
        # 攻擊、翻滾（瞬移）、跑步攻擊的格子：白袍應該在「同方向站立／移動格的白袍位置」附近。
        #   一塊白色有三成以上落在外面（刀光、白光），或緊貼著身體沒有的顏色 → 只留貼近白袍位置、又不貼著光的像素；
        #   整格幾乎看不到頭髮和帽子（瞬移時整個人變成白光）→ 這一格的白色都不算
        D1, D2 = rule.get('lnear', 3), rule.get('lfar', 8); ref = {}; vis = []
        for i, (cell, z, ox, oy, w, h) in fr.items():
            r = i // cols
            if r >= 16: continue
            vis.append(sum(1 for t in z if t in (1, 2)))
            a_, b_ = ref.setdefault(r % 8, (set(), set()))
            for j, t in enumerate(z):
                if t == 3:
                    x, y = j % w + ox, j // w + oy
                    for dy in range(-D2, D2 + 1):
                        for dx in range(-D2, D2 + 1):
                            b_.add((x + dx, y + dy))
                            if abs(dx) <= D1 and abs(dy) <= D1: a_.add((x + dx, y + dy))
        vis.sort(); vmed = vis[len(vis) // 2] if vis else 0
        for i, lcs in drops.items():
            r = i // cols
            if not lcs or r // 8 not in (2, 5, 6): continue
            cell, z, ox, oy, w, h = fr[i]; a_, b_ = ref.get(r % 8, (set(), set()))
            gone = sum(1 for t in z if t in (1, 2)) < 0.3 * vmed
            for c, clean in lcs:
                out = sum(1 for j in c if (j % w + ox, j // w + oy) not in b_)
                if not gone and out <= 0.3 * len(c) and len(clean) >= (1 - rule.get('lfx', 0.12)) * len(c): continue
                for j in c:
                    if gone or j not in clean or (j % w + ox, j // w + oy) not in a_: z[j] = 0
                # 篩完剩下的碎片：太小、或只是細細一條（刀光邊緣）→ 不算
                m = bytearray(w * h)
                for j in c:
                    if z[j] == 3: m[j] = 1
                for sc in comps(m, w, h):
                    core = sum(1 for j in sc if w <= j < w * (h - 1) and 0 < j % w < w - 1 and m[j - 1] and m[j + 1] and m[j - w] and m[j + w])
                    if len(sc) < rule.get('lkeep', 40) or core < 0.15 * len(sc):
                        for j in sc: z[j] = 0
    for i in range(n):
        if i not in fr: blobs.append(b''); continue
        cell, z, ox, oy, w, h = fr[i]
        px = list(cell.getdata())
        for j, t in enumerate(z):
            if t: cnt[t] += 1; (hl if t == 1 else ol if t == 2 else ll).append(lum(px[j]))
        blobs.append(rle(z, w, h)); per.append((i, sum(1 for t in z if t == 1)))
        if preview is not None: shots.append((i, cell, z, ox, oy))
    def pr(l):
        if not l: return 0, 255
        l.sort(); return l[len(l) * 2 // 100], l[min(len(l) - 1, len(l) * 98 // 100)]
    hr, orr, lr = pr(hl), pr(ol), pr(ll)
    head = bytes([len(key)]) + key.encode() + struct.pack('<HI6B', n, chk, hr[0], hr[1], orr[0], orr[1], lr[0], lr[1])
    offs = [0]
    for b in blobs: offs.append(offs[-1] + len(b))
    data = head + struct.pack('<%dI' % (n + 1), *offs) + b''.join(blobs)
    print(f'{key}: {n} frames, hair {cnt[1]} px (lum {hr}), outfit {cnt[2]} px (lum {orr}), light {cnt[3]} px (lum {lr}), {len(data)} bytes', flush=True)
    if n > 72:
        hc = dict(per); bad = {}
        for d in range(8):
            ref = sorted(hc.get(d * cols + k, 0) for k in range(cols))[cols // 2] or 1
            for r in range(d, n // cols, 8):
                if r // 8 == 4: continue   # 倒地
                for k in range(cols):
                    v = hc.get(r * cols + k)
                    if v is None: continue
                    q = v / ref
                    if q < 0.55 or q > 1.6: bad.setdefault(r, []).append('%d:%.1f' % (k, q))
        print('   outliers %d' % sum(len(v) for v in bad.values()), ' '.join('r%d[%s]' % (r, ','.join(v)) for r, v in sorted(bad.items()))[:700], flush=True)
    if preview is not None:
        global MODE
        RNG[1], RNG[2], RNG[3] = hr, orr, lr
        for MODE in ('orig', 'dye'): save_preview(key, cw, ch, cols, n, shots, preview)
    return data

MODE = 'dye'; RNG = {1: (0, 255), 2: (0, 255), 3: (0, 255)}

def save_preview(key, cw, ch, cols, n, shots, d):
    """檢查圖：每個動作 × 8 方向取 2 格；頭髮＝綠、服裝＝洋紅（保留明暗）"""
    os.makedirs(d, exist_ok=True)
    by = {i: (c, z, ox, oy) for i, c, z, ox, oy in shots}
    rows = n // cols; win = 104
    pick = [(r, fr) for r in range(rows) for fr in ((1, 5) if rows > 8 else range(0, cols, max(1, cols // 4)))]
    per = 16 if rows > 8 else 8
    W = per * win; Hh = ((len(pick) + per - 1) // per) * win
    out = Image.new('RGB', (W, Hh), (72, 100, 72))
    for k, (r, fr) in enumerate(pick):
        i = r * cols + fr
        if i not in by: continue
        c, z, ox, oy = by[i]; c = c.copy(); px = c.load(); w, h = c.size
        if MODE != 'orig':
            for j, t in enumerate(z):
                if not t: continue
                x, y = j % w, j // w; p = px[x, y]
                if MODE == 'flat':
                    l = 60 + lum(p) * 195 // 255; px[x, y] = (0, l, 0, 255) if t == 1 else (0, l, l, 255)
                else:
                    lo, hi = RNG[t]; u = min(1.0, max(0.0, (lum(p) - lo) / max(1, hi - lo)))
                    hue, sat = (0.48, 0.75) if t == 1 else (0.28, 0.7)
                    if t == 3: u = LK + (1 - LK) * u
                    r, g, b = colorsys.hsv_to_rgb((hue - 0.04 * (1 - u)) % 1, sat * (1 - 0.35 * u * u), 0.16 + 0.8 * u)
                    px[x, y] = (int(r * 255), int(g * 255), int(b * 255), 255)
        cx, cy = (k % per) * win + win // 2, (k // per) * win + win // 2
        out.paste(c, (cx - cw // 2 + ox, cy - ch // 2 + oy), c)
    out.save(os.path.join(d, f'dye-{key}-{MODE}.png'))

def main():
    args = [a for a in sys.argv[1:]]
    preview = None; dry = '--dry' in args
    if '--preview' in args: preview = args[args.index('--preview') + 1]
    keys = [a for a in args if a in SHEETS] or [k for k in SHEETS if k in RULES]
    atlas = load_atlas()
    if not dry: os.makedirs(OUT, exist_ok=True)
    mp = os.path.join(ROOT, 'src', 'dyemap.js'); cur = {}
    if os.path.exists(mp):
        m = re.search(r'window\.OL_DYEF = (\{.*?\})', open(mp, encoding='utf-8').read(), re.S)
        if m: cur = json.loads(m.group(1))
    for k in keys:
        data = b'OLDY' + bytes([2, 1]) + build(k, atlas, preview)
        if not dry:
            fn = '%s.%s.bin' % (k, hashlib.sha1(data).hexdigest()[:10])   # 檔名帶內容雜湊：和 assets/v2 其他素材一樣永久快取、新舊版並存
            with open(os.path.join(OUT, fn), 'wb') as fp: fp.write(data)
            cur[k] = fn
    if not dry:
        for fn in os.listdir(OUT):
            if fn not in cur.values(): os.remove(os.path.join(OUT, fn))
        with open(mp, 'w', encoding='utf-8', newline='\n') as fp:
            fp.write('// 由 tools/gen-dye-masks.py 產生，請勿手改。角色染色的區域遮罩：圖集 → assets/v2/dye/ 底下的檔案\nwindow.OL_DYEF = ' + json.dumps(cur, sort_keys=True) + '\n')

if __name__ == '__main__':
    main()
