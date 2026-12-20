# 世界 BOSS 血月古龍：把 512×512 的母圖切成骨架動畫用的圖層（身體、頭、尾、左右翼），並產生斷角、斷翼、發光紋路的版本。
#   python tools/worldboss/cut-dragon.py   → assets/v2/wb/drg_*.png（全部同一個 512×512 座標系，裁掉空白後的位置印在最後，貼進 src/wb.js 的 ART）
# 母圖：tools/worldboss/art/dragon-master.png（PixelLab 生成；正面、雙翼展開）。圖層互相重疊一小段，轉動時接縫不會露出來。
import random, json, os
from PIL import Image, ImageDraw, ImageFilter, ImageChops
random.seed(7)
ROOT = os.path.join(os.path.dirname(__file__), '..', '..')
src = Image.open(os.path.join(os.path.dirname(__file__), 'art', 'dragon-master.png')).convert('RGBA')
W, H = src.size
px = src.load()
# 背景去掉（母圖可能是白底）：從四個角落往內填
if px[0, 0][3] > 0:
    bg = Image.new('L', (W, H), 0)
    seen = set(); stack = [(0, 0), (W - 1, 0), (0, H - 1), (W - 1, H - 1)]
    while stack:
        x, y = stack.pop()
        if (x, y) in seen or x < 0 or y < 0 or x >= W or y >= H: continue
        r, g, b, a = px[x, y]
        if a > 0 and min(r, g, b) < 235: continue
        seen.add((x, y)); stack += [(x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)]
    for (x, y) in seen: px[x, y] = (0, 0, 0, 0)

def mask(poly):
    m = Image.new('L', (W, H), 0); ImageDraw.Draw(m).polygon(poly, fill=255); return m
def cut(m):
    out = Image.new('RGBA', (W, H), (0, 0, 0, 0)); out.paste(src, (0, 0), m); return out
WL = [(0, 0), (192, 0), (192, 150), (176, 205), (156, 236), (163, 288), (150, 330), (142, 425), (0, 425)]
WR = [(W - x, y) for (x, y) in WL]
TAIL = [(170, 60), (360, 60), (360, 175), (318, 182), (300, 160), (262, 150), (215, 168), (170, 150)]
HEAD = [(204, 250), (232, 262), (256, 280), (280, 262), (310, 250), (318, 330), (300, 372), (282, 420), (232, 420), (212, 372), (196, 330)]
mWL, mWR, mT, mH = mask(WL), mask(WR), mask(TAIL), mask(HEAD)
# 角：頭兩側的骨色像素也算頭（角彎到前腳前面；爪子在更下面，不會被算進來）
_hp = mH.load()
for y in range(250, 393):
    for x in list(range(190, 237)) + list(range(276, 332)):
        r, g, b, a = px[x, y]
        if a and r > 140 and g > 115 and b > 80 and r - b < 110 and r - g < 60: _hp[x, y] = 255
mH = mH.filter(ImageFilter.MaxFilter(5))
grow = lambda m, n: m.filter(ImageFilter.MaxFilter(n * 2 + 1))
wl, wr, tail, head = cut(mWL), cut(mWR), cut(mT), cut(mH)
# 身體：扣掉翼、尾、頭（各留 14px 重疊）；頭底下補上鱗片（從胸口複製），頭移動時不會露出洞
inner = ImageChops.lighter(ImageChops.lighter(grow(mWL, 1).filter(ImageFilter.MinFilter(29)), grow(mWR, 1).filter(ImageFilter.MinFilter(29))), mT.filter(ImageFilter.MinFilter(29)))
inner = ImageChops.lighter(inner, mask([(165, 55), (252, 55), (252, 166), (165, 162)]))  # 尾巴尖整段歸尾巴層
bm = ImageChops.invert(inner)
body = cut(bm)
patch = src.crop((216, 176, 300, 262)).resize((120, 160), Image.NEAREST)
under = Image.new('RGBA', (W, H), (0, 0, 0, 0)); under.paste(patch, (196, 262))
hm = mH.filter(ImageFilter.MinFilter(5))
dark = Image.new('RGBA', (W, H), (0, 0, 0, 0)); dark.paste(under, (0, 0), hm)
dark = Image.eval(dark, lambda v: v)  # 補的鱗片壓暗一點（在頭的陰影裡）
dp = dark.load()
for y in range(H):
    for x in range(W):
        r, g, b, a = dp[x, y]
        if a: dp[x, y] = (int(r * 0.55), int(g * 0.5), int(b * 0.5), a)
body = Image.alpha_composite(body, Image.composite(dark, Image.new('RGBA', (W, H), (0, 0, 0, 0)), hm))
body_nohead = body.copy(); bp = body_nohead.load(); hp = mH.load()
# 身體層裡原本的頭：換成補的鱗片（頭層另外畫）
base = Image.alpha_composite(Image.new('RGBA', (W, H), (0, 0, 0, 0)), body)
b2 = cut(ImageChops.subtract(bm, hm)); b2 = Image.alpha_composite(Image.composite(dark, Image.new('RGBA', (W, H), (0, 0, 0, 0)), hm), b2)
body = b2

def broken_wing(im, flip):
    im = im.copy(); p = im.load(); d = ImageDraw.Draw(im)
    for _ in range(26):  # 撕裂的破洞（集中在下半）
        x = random.randint(20, 170); y = random.randint(150, 420); r = random.randint(7, 20)
        if flip: x = W - x
        d.polygon([(x + random.randint(-r, r), y + random.randint(-r, r)) for _ in range(6)], fill=(0, 0, 0, 0))
    for y in range(H):
        for x in range(W):
            r, g, b, a = p[x, y]
            if not a: continue
            xx = W - x if flip else x
            if y > 300 + (xx % 37) and (xx * 7 + y * 3) % 5 < 3 and r > g * 1.3: p[x, y] = (0, 0, 0, 0); continue  # 下緣的翼膜撕掉（骨頭留著）
            p[x, y] = (int(r * 0.62), int(g * 0.6), int(b * 0.62), a)
    return im
def broken_head(im):
    im = im.copy(); p = im.load()
    for y in range(H):
        for x in range(W):
            r, g, b, a = p[x, y]
            if not a: continue
            horn = r > 150 and g > 130 and b > 95 and abs(r - g) < 50  # 骨色
            if horn and y > 318 + ((x * 13) % 9) and (x < 236 or x > 276): p[x, y] = (0, 0, 0, 0)  # 角的下半截斷掉（鋸齒斷面）
    return im
# 發光紋路（裂縫、眼睛）：之後用加亮模式疊上去，會呼吸
glow = Image.new('RGBA', (W, H), (0, 0, 0, 0)); gp = glow.load(); sp = src.load()
for y in range(H):
    for x in range(W):
        r, g, b, a = sp[x, y]
        if a and r > 170 and g < 80 and b < 80: gp[x, y] = (255, 70, 40, 255)
glow = Image.alpha_composite(glow.filter(ImageFilter.GaussianBlur(2.2)), glow)
gh = cut(mH); glow_head = Image.new('RGBA', (W, H), (0, 0, 0, 0)); glow_head.paste(glow, (0, 0), mH)
glow_body = Image.new('RGBA', (W, H), (0, 0, 0, 0)); glow_body.paste(glow, (0, 0), ImageChops.subtract(bm, mH))
# 剪影（登入預告卡、天空的影子）
sil = Image.new('RGBA', (W, H), (0, 0, 0, 0)); sil.paste((10, 4, 6, 255), (0, 0), src.split()[3])
out = {'body': body, 'wl': wl, 'wr': wr, 'tail': tail, 'head': head, 'wl_b': broken_wing(wl, False), 'wr_b': broken_wing(wr, True), 'head_b': broken_head(head), 'glow': glow_body, 'glow_h': glow_head, 'sil': sil}
info = {}
dst = os.path.join(ROOT, 'assets', 'v2', 'wb'); os.makedirs(dst, exist_ok=True)
for k, im in out.items():
    box = im.getbbox(); im.crop(box).save(os.path.join(dst, 'drg_' + k + '.png'), optimize=True); info[k] = [box[0], box[1], box[2] - box[0], box[3] - box[1]]
# 檢查用：把圖層疊回去
chk = Image.new('RGBA', (W, H), (40, 60, 40, 255))
for k in ['wl', 'wr', 'tail', 'body', 'head']: chk = Image.alpha_composite(chk, out[k])
chk.save(os.path.join(os.path.dirname(__file__), 'art', 'check-layers.png'))
chk2 = Image.new('RGBA', (W, H), (40, 60, 40, 255))
for k in ['wl_b', 'wr_b', 'tail', 'body', 'head_b']: chk2 = Image.alpha_composite(chk2, out[k])
chk2.save(os.path.join(os.path.dirname(__file__), 'art', 'check-broken.png'))
bo = Image.new('RGBA', (W, H), (40, 60, 40, 255)); bo = Image.alpha_composite(bo, out['body']); bo.save(os.path.join(os.path.dirname(__file__), 'art', 'check-body.png'))
print(json.dumps(info))
