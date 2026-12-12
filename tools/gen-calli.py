# 武士二轉的書法文字特效（修羅「無間修羅」「滅」、劍豪「一閃」）：python -I tools/gen-calli.py
#   字形一律來自 Windows 內建的標楷體（C:/Windows/Fonts/kaiu.ttf）——筆畫與字形保證正確，不用 AI 生成文字（AI 會寫錯字）。
#   這支程式只做「風格化」：加粗、毛筆的飛白與粗糙邊緣、墨點、像素化與上色，再排成逐格動畫（寫出 → 停留 → 碎裂／被斬開）。
#   輸出 assets/fx/<key>.png（和 PixelLab VFX 相同的圖格排法），尺寸與錨點印在最後，填進 game.js 的 FXD 與 tools/pack_assets.py 的 FX_ADV。
#   固定亂數種子：重跑結果完全相同。
import math, random, sys
from PIL import Image, ImageDraw, ImageFont, ImageFilter, ImageChops

FONT = 'C:/Windows/Fonts/kaiu.ttf'
OUT = 'assets/fx/'
W0 = 512  # 風格化時的工作解析度（字高）

def glyph(ch, h, bold, rough, dry, seed):
    """字高 h 的筆墨遮罩（L，0/255）：在 4 倍解析度加粗、加細微毛邊與飛白，再縮回 h 並二值化。
       bold / rough 以「目標像素」計（0.5 = 半個像素），dry = 飛白的多寡（0 = 不加；小字不加，免得筆畫斷掉看不清）"""
    rnd = random.Random(seed); SS = 4; H = h * SS
    f = ImageFont.truetype(FONT, H)
    c = Image.new('L', (H * 3, H * 3), 0)
    ImageDraw.Draw(c).text((H, H // 2), ch, font=f, fill=255)
    c = c.crop(c.getbbox())
    # 字形的實際高度縮放成 H（字型的 em 方框比筆畫外框大）
    c = c.resize((max(1, round(c.width * H / c.height)), H), Image.LANCZOS)
    pad = SS * 8
    m = Image.new('L', (c.width + pad * 2, c.height + pad * 2), 0); m.paste(c, (pad, pad))
    k = int(round(bold * SS)) * 2 + 1
    if k > 1: m = m.filter(ImageFilter.MaxFilter(k))
    def noise(cell, amp):
        w, hh = m.width // cell + 2, m.height // cell + 2
        n = Image.new('L', (w, hh)); n.putdata([rnd.randint(128 - amp, 128 + amp) for _ in range(w * hh)])
        return n.resize((w * cell, hh * cell), Image.BICUBIC).crop((0, 0, m.width, m.height))
    if rough > 0:  # 毛邊：邊界附近的灰階被低頻雜訊推進推出（幅度約 rough 個目標像素）
        b = m.filter(ImageFilter.GaussianBlur(SS * 0.9))
        m = ImageChops.add(b, noise(SS * 3, int(min(127, rough * 70))), 1, -128).point(lambda v: 255 if v > 128 else 0)
    if dry > 0:  # 飛白：筆畫邊緣的細斜紋缺口，只在雜訊高的區塊出現
        edge = ImageChops.subtract(m, m.filter(ImageFilter.MinFilter(SS * 2 + 1)))
        st = Image.new('L', m.size, 0); d = ImageDraw.Draw(st)
        for _ in range(int(m.width * m.height / (SS * SS * 30) * dry)):
            x, y = rnd.randrange(m.width), rnd.randrange(m.height); L = rnd.randint(SS * 3, SS * 8); a = math.radians(rnd.choice([-24, -18, 18, 26]))
            d.line([(x, y), (x + math.cos(a) * L, y + math.sin(a) * L)], fill=255, width=SS)
        zone = noise(SS * 10, 127).point(lambda v: 255 if v > 170 else 0)
        m = ImageChops.subtract(m, ImageChops.multiply(ImageChops.multiply(st, edge), zone))
    m = m.crop(m.getbbox())
    s = m.resize((max(1, round(m.width / SS)), max(1, round(m.height / SS))), Image.LANCZOS)
    return s.point(lambda v: 255 if v > 120 else 0)

def splat(mask, n, seed, reach=10):
    """收筆甩出的小墨點（目標像素尺度），往右下多一點"""
    rnd = random.Random(seed); W, H = mask.size; pad = reach + 3
    out = Image.new('L', (W + pad * 2, H + pad * 2), 0); out.paste(mask, (pad, pad)); d = ImageDraw.Draw(out)
    mp = mask.load(); pts = [(x, y) for y in range(H) for x in range(W) if mp[x, y] and (x + 1 >= W or not mp[x + 1, y] or y + 1 >= H or not mp[x, y + 1])]
    for _ in range(n):
        if not pts: break
        x, y = rnd.choice(pts); a = rnd.uniform(-0.4, 1.8); r = rnd.uniform(3, reach)
        cx, cy = x + pad + math.cos(a) * r, y + pad + math.sin(a) * r; s = rnd.choice([0.6, 0.9, 1.3])
        d.ellipse([cx - s, cy - s, cx + s, cy + s], fill=255)
    return out.crop(out.getbbox())

def shade(mask, pal, glow):
    """mask（L）→ 上色的 RGBA：由上到下的漸層筆身、左上受光的亮邊、右下的暗邊、1px 墨線外框、墨色落影、柔和外光"""
    W, H = mask.size; P = 4
    big = Image.new('L', (W + P * 2, H + P * 2), 0); big.paste(mask, (P, P)); mask = big; W, H = mask.size
    mp = mask.load(); im = Image.new('RGBA', (W, H), (0, 0, 0, 0)); px = im.load()
    top, bot = pal['top'], pal['bot']
    ys = [y for y in range(H) for x in range(W) if mp[x, y]]; y0, y1 = min(ys), max(ys)
    for y in range(H):
        k = (y - y0) / max(1, y1 - y0)
        col = tuple(int(top[i] + (bot[i] - top[i]) * k) for i in range(3))
        for x in range(W):
            if not mp[x, y]: continue
            c = col
            if not mp[x + 1, y] or not mp[x, y + 1]: c = pal['dark']          # 右下暗邊
            if not mp[x - 1, y] or not mp[x, y - 1]: c = pal['rim']           # 左上受光
            px[x, y] = c + (255,)
    ol = ImageChops.subtract(mask.filter(ImageFilter.MaxFilter(3)), mask).load()
    for y in range(H):
        for x in range(W):
            if ol[x, y]: px[x, y] = pal['line'] + (255,)
    out = Image.new('RGBA', (W, H), (0, 0, 0, 0))
    if glow:
        g = mask.filter(ImageFilter.MaxFilter(5)).filter(ImageFilter.GaussianBlur(2.2))
        gi = Image.new('RGBA', (W, H), glow[0] + (0,)); gi.putalpha(g.point(lambda v: int(v * glow[1]))); out.alpha_composite(gi)
    sh = Image.new('RGBA', (W, H), pal['shadow'][0] + (0,))
    sh.putalpha(mask.filter(ImageFilter.MaxFilter(3)).point(lambda v: int(v / 255 * pal['shadow'][1])))
    out.alpha_composite(sh, (1, 2)); out.alpha_composite(im)
    return out.crop(out.getbbox())

def canvas(sz): return Image.new('RGBA', sz, (0, 0, 0, 0))

def wipe(im, k, diag=True, rnd=None, jag=6, lead=None):
    """筆勢寫出：沿左上→右下（或左→右）揭開；前緣用 3px 區塊雜訊（像墨暈開），lead = 前緣 3px 的發亮顏色"""
    W, H = im.size; out = im.copy(); px = out.load()
    tot = (W + H) if diag else W; cut = k * tot
    jn = {}
    for y in range(H):
        for x in range(W):
            b = (x // 3, y // 3)
            if b not in jn: jn[b] = rnd.uniform(-jag, jag) if rnd else 0
            v = ((x + y) if diag else x) + jn[b]
            if v > cut: px[x, y] = (0, 0, 0, 0)
            elif lead and k < 1 and v > cut - 3 and px[x, y][3] > 200: px[x, y] = lead + (255,)
    return out

def brighten(im, amt):
    out = im.copy(); px = out.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            if a: px[x, y] = (min(255, int(r + (255 - r) * amt)), min(255, int(g + (255 - g) * amt * 0.8)), min(255, int(b + (255 - b) * amt * 0.55)), a)
    return out

def tint(im, col, amt):
    out = im.copy(); px = out.load()
    for y in range(im.height):
        for x in range(im.width):
            r, g, b, a = px[x, y]
            if a: px[x, y] = (int(r + (col[0] - r) * amt), int(g + (col[1] - g) * amt), int(b + (col[2] - b) * amt), a)
    return out

def fade(im, a):
    out = im.copy(); out.putalpha(im.getchannel('A').point(lambda v: int(v * a))); return out

def burst(f, parts, g, C, t, spread, lift, streak):
    """碎片往外飛：碎片本身漸亮、淡出；每塊碎片拖一道赤金刀光"""
    d = ImageDraw.Draw(f)
    for (s, (sx, sy)) in parts:
        dx, dy = sx - g.width / 2, sy - g.height / 2; r = math.hypot(dx, dy) or 1; ux, uy = dx / r, dy / r
        off = spread * t * (0.7 + 0.3 * ((int(sx) * 7 + int(sy) * 13) % 10) / 10)
        piece = fade(tint(s, (255, 214, 150), 0.2 + 0.4 * t), max(0, 1 - t ** 2.2))
        ox, oy = round(C - g.width / 2 + ux * off), round(C - g.height / 2 + uy * off - lift * t)
        f.alpha_composite(piece, (ox, oy))
        if streak and t < 0.85:
            hx, hy = C + dx + ux * off, C + dy + uy * off - lift * t; L = streak * (0.4 + t)
            a = int(255 * (1 - t))
            d.line([(hx, hy), (hx + ux * L, hy + uy * L)], fill=(255, 226, 160, a), width=1)

def shards(im, n, seed):
    """把字切成 n 塊碎片（Voronoi）：回傳 [(碎片圖, 中心)]"""
    rnd = random.Random(seed); W, H = im.size; A = im.getchannel('A').load()
    opq = [(x, y) for y in range(H) for x in range(W) if A[x, y] > 200]
    seeds = rnd.sample(opq, min(n, len(opq)))
    own = {}
    for (x, y) in [(x, y) for y in range(H) for x in range(W) if A[x, y] > 0]:
        best = min(range(len(seeds)), key=lambda i: (seeds[i][0] - x) ** 2 + (seeds[i][1] - y) ** 2)
        own.setdefault(best, []).append((x, y))
    src = im.load(); out = []
    for i, pts in own.items():
        s = canvas((W, H)); sp = s.load()
        for (x, y) in pts: sp[x, y] = src[x, y]
        cx = sum(p[0] for p in pts) / len(pts); cy = sum(p[1] for p in pts) / len(pts)
        out.append((s, (cx, cy)))
    return out

def sheet(frames, cols, key):
    fw, fh = frames[0].size; rows = (len(frames) + cols - 1) // cols
    s = canvas((fw * cols, fh * rows))
    for i, f in enumerate(frames): s.alpha_composite(f, ((i % cols) * fw, (i // cols) * fh))
    s.save(OUT + key + '.png', optimize=True)
    print(f"{key}: [{fw}, {fh}, {cols}, {len(frames)}, {fw // 2}, {fh // 2}]")

def place(fr, img, cx, cy, sc=1.0):
    if sc != 1.0: img = img.resize((max(1, round(img.width * sc)), max(1, round(img.height * sc))), Image.NEAREST)
    fr.alpha_composite(img, (round(cx - img.width / 2), round(cy - img.height / 2)))

# ── 修羅：赤紅字身（上亮下暗）、餘燼金的受光邊、墨黑外框與落影；碎裂時化為赤金的刀光碎片
ASU = {'top': (255, 74, 48), 'bot': (168, 16, 26), 'rim': (255, 196, 110), 'dark': (96, 8, 16), 'line': (10, 2, 4), 'shadow': ((6, 1, 2), 210)}
ASU_GLOW = ((220, 30, 36), 0.6)

def asura_char(ch, h, seed, key):
    rnd = random.Random(seed + 7)
    g = shade(splat(glyph(ch, h, 0.5, 0.35, 0, seed), 6, seed), ASU, ASU_GLOW)
    S = max(g.width, g.height) + 26; C = S / 2; frames = []
    for k in (0.25, 0.5, 0.78, 1.0):  # 寫出（筆勢由左上到右下）
        f = canvas((S, S)); place(f, wipe(g, k, True, rnd, 5, (255, 214, 140)), C, C); frames.append(f)
    f = canvas((S, S)); place(f, brighten(g, 0.45), C, C); frames.append(f)  # 寫完的一瞬間發亮
    f = canvas((S, S)); place(f, g, C, C); frames.append(f)  # 停留
    parts = shards(g, 14, seed)
    for i in range(6):  # 碎裂：碎片往外飛、轉成刀光的赤金色、淡出
        t = (i + 1) / 6; f = canvas((S, S))
        burst(f, parts, g, C, t, 18, 5, 10)
        frames.append(f)
    sheet(frames, 6, key)

def asura_final(seed):  # 「滅」：大字壓下、裂痕發光、碎裂成刀光
    rnd = random.Random(seed)
    g = shade(splat(glyph('滅', 150, 2.2, 0.8, 1.0, seed), 16, seed, 22), ASU, ASU_GLOW)
    S = max(g.width, g.height) + 96; S += S % 2; C = S / 2; frames = []
    for i, (k, sc, al) in enumerate([(0.35, 1.28, 0.55), (0.7, 1.15, 0.8), (1.0, 1.04, 1.0)]):  # 從身後壓下
        f = canvas((S, S)); place(f, fade(wipe(g, k, True, rnd, 9, (255, 214, 140)), al), C, C, sc); frames.append(f)
    f = canvas((S, S)); place(f, brighten(g, 0.55), C, C); frames.append(f)  # 落定的閃光
    f = canvas((S, S)); place(f, g, C, C); frames.append(f)
    # 裂痕：從中心往外的發光裂紋（越來越多），然後碎裂
    cr = Image.new('L', g.size, 0); d = ImageDraw.Draw(cr); cx, cy = g.width / 2, g.height / 2
    lines = []
    for j in range(9):
        a = j / 9 * math.tau + rnd.uniform(-0.3, 0.3); x, y = cx, cy; seg = [(x, y)]
        for _ in range(5): a += rnd.uniform(-0.5, 0.5); x += math.cos(a) * rnd.uniform(10, 22); y += math.sin(a) * rnd.uniform(10, 22); seg.append((x, y))
        lines.append(seg)
    for n in (3, 6, 9):
        cr2 = cr.copy(); d2 = ImageDraw.Draw(cr2)
        for seg in lines[:n]: d2.line(seg, fill=255, width=3)
        lit = g.copy(); lp = lit.load(); cp = cr2.load(); A = g.getchannel('A').load()
        for y in range(g.height):
            for x in range(g.width):
                if cp[x, y] and A[x, y]: lp[x, y] = (255, 196, 110, 255)
        f = canvas((S, S)); place(f, lit, C, C); frames.append(f)
        if n == 9: g_cracked = lit
    parts = shards(g_cracked, 22, seed)
    for i in range(6):
        t = (i + 1) / 6; f = canvas((S, S))
        burst(f, parts, g, C, t, 40, 0, 24)
        frames.append(f)
    sheet(frames, 5, 'r_txt_mie')

# ── 劍豪：金白的細鋒、藏青外框；一刀橫斬，字被斬成上下兩半滑開
KEN = {'top': (255, 250, 228), 'bot': (255, 208, 108), 'rim': (255, 255, 246), 'dark': (196, 140, 44), 'line': (12, 22, 54), 'shadow': ((8, 14, 36), 200)}
KEN_GLOW = ((111, 184, 255), 0.45)

def kensei_issen(seed):
    rnd = random.Random(seed)
    a = shade(glyph('一', 13, 1.2, 0.5, 0.8, seed), KEN, KEN_GLOW); b = shade(glyph('閃', 84, 1.0, 0.5, 0.8, seed + 1), KEN, KEN_GLOW)
    gap = 14; Wt = a.width + gap + b.width; Ht = b.height
    g = canvas((Wt, Ht)); g.alpha_composite(a, (0, (Ht - a.height) // 2)); g.alpha_composite(b, (a.width + gap, 0))
    SW, SH = Wt + 70, Ht + 50; CX, CY = SW / 2, SH / 2; frames = []
    for k in (0.3, 0.62, 1.0):  # 由左到右寫出
        f = canvas((SW, SH)); place(f, wipe(g, k, False, rnd, 3, (255, 255, 250)), CX, CY); frames.append(f)
    f = canvas((SW, SH)); place(f, brighten(g, 0.3), CX, CY); frames.append(f)
    f = canvas((SW, SH)); place(f, g, CX, CY); frames.append(f)
    cut = Ht * 0.52  # 斬線（稍微往右下傾斜）
    top = g.copy(); bot = g.copy(); tp = top.load(); bp = bot.load()
    for y in range(Ht):
        for x in range(Wt):
            yy = cut + (x - Wt / 2) * 0.06
            if y > yy: tp[x, y] = (0, 0, 0, 0)
            else: bp[x, y] = (0, 0, 0, 0)
    for i in range(7):  # 斬開：上半往左上、下半往右下滑開，斬線發光
        t = i / 6; f = canvas((SW, SH))
        f.alpha_composite(fade(top, 1 - t ** 1.5), (round(CX - Wt / 2 - 18 * t), round(CY - Ht / 2 - 7 * t)))
        f.alpha_composite(fade(bot, 1 - t ** 1.5), (round(CX - Wt / 2 + 18 * t), round(CY - Ht / 2 + 7 * t)))
        if i < 4:
            d = ImageDraw.Draw(f); y0 = CY - Ht / 2 + cut
            w = [3, 2, 1, 1][i]; col = [(255, 250, 225, 255), (255, 226, 140, 230), (255, 210, 120, 150), (160, 200, 255, 90)][i]
            d.line([(4, y0 - Wt / 2 * 0.06 - 2), (SW - 4, y0 + Wt / 2 * 0.06 + 2)], fill=col, width=w)
        frames.append(f)
    sheet(frames, 4, 'k_txt_issen')

if __name__ == '__main__':
    for i, ch in enumerate('無間修羅'): asura_char(ch, 62, 11 + i * 17, 'r_txt_' + str(i))
    asura_final(97)
    kensei_issen(41)
