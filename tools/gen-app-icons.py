# 產生「放到桌面」（PWA）用的 App 圖示與 iPhone 啟動畫面：python tools/gen-app-icons.py [官網倉庫的資料夾]
#
# 設計（2026-12-17 正式版 App Icon）：王國獅盾。
#   - 獅子：取自官網品牌圖示 assets/icons/icon-512.png（金獅盾徽）的人立獅剪影，放大後平滑成乾淨的輪廓，重新上金色漸層、
#     深色描邊與受光細邊——是同一隻獅子（品牌辨識），只是畫得更清楚，縮到 48px 仍看得出來。
#   - 盾：鳶尾盾（heater），金色斜光的盾緣＋細內金線；盾面用王國旗幟的深紅（標題畫面的紅底金獅旗），在手機桌面上比黑盾面醒目。
#   - 底：深夜藍的放射漸層＋盾後的金色光暈；沒有文字，也沒有細碎的劍與天空（縮小後只會變成雜點）。
#   - 不動玩家角色美術與遊戲內素材。
# 輸出（assets/ui/app/，檔名帶內容雜湊：圖示一改網址就變，瀏覽器快取、Service Worker、iOS 都不會拿到舊圖）：
#   icon-1024.png                     原稿（滿版、不透明；遊戲不引用，留給商店頁或宣傳）
#   apple-touch-icon.<雜湊>.png        180，iPhone／iPad 主畫面（滿版不透明，iOS 自己切圓角）
#   icon-192／512.<雜湊>.png           any：圓角方形、四角透明（Android 安裝視窗與啟動畫面、桌機的 App 視窗）
#   icon-maskable-192／512.<雜湊>.png  maskable：Android 桌面會裁成圓形或圓角方形，盾縮在中央半徑 40% 的安全圓內
#   icon-64.<雜湊>.png                 瀏覽器分頁的小圖示
#   splash/splash-<寬>x<高>.<雜湊>.png  iPhone 從桌面開啟時的啟動畫面：遊戲頁底色 #07080c＋同一枚獅盾與光暈，接著就是標題畫面
# 同時改寫：src/manifest.webmanifest 的 icons、index.html 裡 <!-- app-icons:start --> … <!-- app-icons:end --> 之間的 <link>。
# 不再使用的舊圖會從 assets/ui/app/ 刪掉（部署時 tools/beta.mjs 不刪根目錄的素材，還開著的舊版頁面仍找得到舊圖）。
import hashlib
import json
import sys
from pathlib import Path
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageMath

root = Path(__file__).resolve().parent.parent
args = [a for a in sys.argv[1:] if not a.startswith('--')]
web = Path(args[0]) if args else root.parent / 'oldland-web'
SRC = web / 'assets' / 'icons' / 'icon-512.png'
out = root / 'assets' / 'ui' / 'app'
(out / 'splash').mkdir(parents=True, exist_ok=True)

BG_PAGE = (7, 8, 12)                        # 遊戲頁底色（style.css html, body）
NAVY_IN, NAVY_OUT = (40, 58, 100), (6, 9, 20)
CRIMSON_IN, CRIMSON_OUT = (150, 24, 36), (78, 10, 20)
GOLD_GLOW = (214, 170, 92)

# ── 小工具
def lerp(a, b, t): return tuple(round(a[i] + (b[i] - a[i]) * t) for i in range(len(a)))
def solid(size, c): return Image.new('RGB', size, c)
def vgrad(size, stops):
    w, h = size; col = Image.new('RGB', (1, 256))
    for y in range(256):
        t = y / 255
        for i in range(len(stops) - 1):
            if stops[i][0] <= t <= stops[i + 1][0]:
                col.putpixel((0, y), lerp(stops[i][1], stops[i + 1][1], (t - stops[i][0]) / max(1e-6, stops[i + 1][0] - stops[i][0]))); break
    return col.resize((w, h), Image.BILINEAR)
def dgrad(size, c0, c1):  # 左上亮 → 右下暗（橫向與直向漸層平均，沒有接縫）
    h = Image.linear_gradient('L').rotate(90).transpose(Image.FLIP_LEFT_RIGHT).resize(size)
    v = Image.linear_gradient('L').resize(size)
    g = ImageChops.add(h.point(lambda x: x // 2), v.point(lambda x: x // 2))
    return Image.composite(solid(size, c1), solid(size, c0), g)
def rgrad(size, c_in, c_out, k=1.0, dy=0):  # 放射漸層：半徑＝k × 畫面的一半；半徑以外都是 c_out（不會在邊上出現接縫）
    n = 256; g = Image.new('L', (n, n)); oy = dy / size[1] * n
    g.putdata([min(255, int(255 * (((x + .5 - n / 2) / (k * n / 2)) ** 2 + ((y + .5 - n / 2 - oy) / (k * n / 2)) ** 2) ** .5)) for y in range(n) for x in range(n)])
    return Image.composite(solid(size, c_out), solid(size, c_in), g.resize(size, Image.BILINEAR))
def layer(fill, mask):
    img = solid(mask.size, fill) if isinstance(fill, tuple) else fill
    img = img.convert('RGBA'); img.putalpha(mask); return img
def bez(p0, p1, p2, n=64):
    return [((1 - t) ** 2 * p0[0] + 2 * (1 - t) * t * p1[0] + t * t * p2[0], (1 - t) ** 2 * p0[1] + 2 * (1 - t) * t * p1[1] + t * t * p2[1]) for t in [i / n for i in range(n + 1)]]
def shield(cx, top, w, h, arch=0.07):  # 鳶尾盾：上緣微拱、兩側直下到 45%、收成下方尖端
    l, r, b = cx - w / 2, cx + w / 2, top + h
    p = bez((l, top + h * .02), (cx, top - h * arch), (r, top + h * .02))
    p += bez((r, top + h * .02), (r, top + h * .3), (r, top + h * .45), 20)[1:]
    p += bez((r, top + h * .45), (r, top + h * .8), (cx, b))[1:]
    p += bez((cx, b), (l, top + h * .8), (l, top + h * .45))[1:]
    p += bez((l, top + h * .45), (l, top + h * .3), (l, top + h * .02), 20)[1:]
    return p
def pmask(size, pts):
    m = Image.new('L', size, 0); ImageDraw.Draw(m).polygon(pts, fill=255); return m
def fade(m, k): return m.point(lambda v: int(v * k))

def lion_mask():
    im = Image.open(SRC).convert('RGB'); r, g, b = im.split()
    ev = getattr(ImageMath, 'unsafe_eval', None) or ImageMath.eval
    m = ev("convert(((r>140)&(g>80)&((r-b)>70))*255,'L')", r=r, g=g, b=b)  # 金色的部分
    box = Image.new('L', im.size, 0); box.paste(255, (130, 100, 372, 388)); m = ImageChops.multiply(m, box)  # 只取盾面裡的獅子
    m = m.crop(m.getbbox())
    return m.resize((m.width * 8, m.height * 8), Image.BICUBIC).filter(ImageFilter.GaussianBlur(7)).point(lambda v: 255 if v > 118 else 0)
LION = lion_mask()

def emblem(S):
    """S×S 的透明畫布：獅盾（高 0.80 S）＋金色光暈＋落影。2 倍超取樣畫，再縮回 S"""
    T = S * 2; size = (T, T); cx = T / 2
    sh = T * .80; sw = sh * .82; top = (T - sh) / 2 + sh * .035
    om = pmask(size, shield(cx, top, sw, sh))
    im = Image.new('RGBA', size, (0, 0, 0, 0))
    im = Image.alpha_composite(im, layer(GOLD_GLOW, fade(om.filter(ImageFilter.GaussianBlur(T * .05)), .45)))   # 光暈
    sd = Image.new('L', size, 0); sd.paste(om, (0, int(T * .018)))
    im = Image.alpha_composite(im, layer((0, 0, 0), fade(sd.filter(ImageFilter.GaussianBlur(T * .02)), .7)))     # 落影
    im = Image.alpha_composite(im, layer(dgrad(size, (255, 236, 170), (150, 92, 30)), om))                      # 金色盾緣
    k = .075
    im = Image.alpha_composite(im, layer((52, 28, 10), pmask(size, shield(cx, top + sh * k * .75, sw * (1 - k * 1.25), sh * (1 - k * 1.25)))))
    fm = pmask(size, shield(cx, top + sh * k * .95, sw * (1 - k * 1.55), sh * (1 - k * 1.55)))
    im = Image.alpha_composite(im, layer(rgrad(size, CRIMSON_IN, CRIMSON_OUT, .95, -int(T * .08)), fm))         # 深紅盾面
    il = ImageChops.subtract(pmask(size, shield(cx, top + sh * k * 1.45, sw * (1 - k * 2.45), sh * (1 - k * 2.45))),
                             pmask(size, shield(cx, top + sh * k * 1.62, sw * (1 - k * 2.8), sh * (1 - k * 2.8))))
    im = Image.alpha_composite(im, layer((222, 172, 88), fade(il, .8)))                                          # 內金線
    lh = sh * .60; lw = LION.width * lh / LION.height
    lm = LION.resize((int(lw), int(lh)), Image.LANCZOS)
    lx, ly = int(cx - lw / 2 + sw * .005), int(top + sh * .155)
    full = Image.new('L', size, 0); full.paste(lm, (lx, ly))
    outline = full.filter(ImageFilter.MaxFilter(int(T * .012) | 1))
    ds = Image.new('L', size, 0); ds.paste(outline, (int(T * .006), int(T * .012)))
    im = Image.alpha_composite(im, layer((20, 2, 4), fade(ImageChops.multiply(ds.filter(ImageFilter.GaussianBlur(T * .008)), fm), .8)))
    im = Image.alpha_composite(im, layer((42, 8, 6), outline))                                                   # 獅子描邊
    gold = vgrad(size, [(0, (255, 240, 176)), ((ly + lh * .45) / T, (240, 182, 72)), ((ly + lh) / T, (166, 96, 26)), (1, (120, 60, 10))])
    im = Image.alpha_composite(im, layer(gold, full))                                                            # 金獅
    hl = ImageChops.subtract(full, ImageChops.offset(full, int(T * .004), int(T * .006)))
    im = Image.alpha_composite(im, layer((255, 250, 220), fade(hl, .7)))                                         # 受光細邊
    return im.resize((S, S), Image.LANCZOS)

EM = emblem(1400)  # 原稿：之後各尺寸都從這張縮

def tile(S, k=1.0):
    """滿版方形：深夜藍放射底＋獅盾（k＝獅盾的縮放；maskable 要縮進安全圓）"""
    bg = rgrad((S, S), NAVY_IN, NAVY_OUT, 1.45).convert('RGBA')
    e = EM.resize((int(S * k),) * 2, Image.LANCZOS)
    bg.alpha_composite(e, ((S - e.width) // 2, (S - e.height) // 2))
    return bg.convert('RGB')
def rounded(img):
    S = img.width; m = Image.new('L', (S * 4,) * 2, 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, S * 4 - 1, S * 4 - 1), radius=int(S * 4 * .2237), fill=255)
    o = img.convert('RGBA'); o.putalpha(m.resize((S, S), Image.LANCZOS)); return o
def splash(W, H):
    short, L = min(W, H), max(W, H)
    g = rgrad((L, L), (24, 34, 62), BG_PAGE, 2 * short / L)  # 盾後一圈深藍（半徑＝短邊），往外漸漸變成遊戲頁的底色
    im = g.crop(((L - W) // 2, (L - H) // 2, (L - W) // 2 + W, (L - H) // 2 + H)).convert('RGBA')
    s = int(short * .58)  # 盾高約 0.46 × 短邊
    e = EM.resize((s, s), Image.LANCZOS)
    im.alpha_composite(e, ((W - s) // 2, (H - s) // 2))
    return im.convert('RGB').quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG)

# iPhone 啟動畫面：（CSS 寬, 高, 像素比）直向；橫向用同一組數字對調。新機型出來時加一行、重新執行
IPHONES = [
    (440, 956, 3),  # 16 Pro Max、17 Pro Max
    (430, 932, 3),  # 14 Pro Max、15 Plus／Pro Max、16 Plus
    (428, 926, 3),  # 12／13 Pro Max、14 Plus
    (420, 912, 3),  # iPhone Air
    (414, 896, 3),  # XS Max、11 Pro Max
    (414, 896, 2),  # XR、11
    (414, 736, 3),  # 6／7／8 Plus
    (402, 874, 3),  # 16 Pro、17、17 Pro
    (393, 852, 3),  # 14 Pro、15、15 Pro、16
    (390, 844, 3),  # 12、12 Pro、13、13 Pro、14、16e
    (375, 812, 3),  # X、XS、11 Pro、12 mini、13 mini
    (375, 667, 2),  # 6／7／8、SE 第 2、3 代
    (320, 568, 2),  # SE 第 1 代
]

written = {}
def save(img, stem, hashed=True):
    tmp = out / (stem + '.tmp.png')
    img.save(tmp, optimize=True)
    h = hashlib.sha1(tmp.read_bytes()).hexdigest()[:8]
    name = f'{stem}.{h}.png' if hashed else f'{stem}.png'
    dst = out / name
    if dst.exists(): dst.unlink()
    tmp.rename(dst)
    written[stem] = name
    print(f'{name:46s} {img.size[0]}x{img.size[1]}  {dst.stat().st_size / 1024:.1f} KB')
    return name

master = tile(1024)
save(master, 'icon-1024', hashed=False)
save(master.resize((180, 180), Image.LANCZOS), 'apple-touch-icon')
for s in (64, 192, 512):
    save(rounded(master.resize((s, s), Image.LANCZOS)), f'icon-{s}')
mk = tile(1024, .75)  # 盾高 0.60 S：盾的四個角都在半徑 0.40 S 的安全圓內
for s in (192, 512):
    save(mk.resize((s, s), Image.LANCZOS), f'icon-maskable-{s}')
links = []
for w, h, r in IPHONES:
    for o, (W, H) in (('portrait', (w * r, h * r)), ('landscape', (h * r, w * r))):
        n = save(splash(W, H), f'splash/splash-{W}x{H}')
        links.append(f'<link rel="apple-touch-startup-image" media="(device-width: {w}px) and (device-height: {h}px) and (-webkit-device-pixel-ratio: {r}) and (orientation: {o})" href="assets/ui/app/{n}">')

# 刪掉不再使用的舊圖
keep = set(written.values())
for p in list(out.glob('*.png')) + list((out / 'splash').glob('*.png')):
    rel = p.relative_to(out).as_posix()
    if rel not in keep:
        p.unlink(); print('刪除舊圖', rel)

# manifest：icons
mf = root / 'src' / 'manifest.webmanifest'
m = json.loads(mf.read_text('utf8'))
A = lambda k: '../assets/ui/app/' + written[k]
m['icons'] = [
    {'src': A('icon-192'), 'sizes': '192x192', 'type': 'image/png', 'purpose': 'any'},
    {'src': A('icon-512'), 'sizes': '512x512', 'type': 'image/png', 'purpose': 'any'},
    {'src': A('icon-maskable-192'), 'sizes': '192x192', 'type': 'image/png', 'purpose': 'maskable'},
    {'src': A('icon-maskable-512'), 'sizes': '512x512', 'type': 'image/png', 'purpose': 'maskable'},
]
mf.write_text(json.dumps(m, ensure_ascii=False, indent=2) + '\n', 'utf8', newline='\n')

# index.html：<!-- app-icons:start --> … <!-- app-icons:end -->
ix = root / 'index.html'
html = ix.read_bytes().decode('utf8')
S0, S1 = '<!-- app-icons:start -->', '<!-- app-icons:end -->'
if S0 not in html or S1 not in html: sys.exit('index.html 找不到 ' + S0 + ' … ' + S1)
nl = '\r\n' if '\r\n' in html else '\n'
block = nl.join([
    S0 + '<!-- 由 tools/gen-app-icons.py 產生，不要手改：分頁圖示、iPhone 主畫面圖示、iPhone 啟動畫面（每種螢幕直橫各一張，只有尺寸相符的那一張會被下載） -->',
    f'<link rel="icon" type="image/png" sizes="64x64" href="assets/ui/app/{written["icon-64"]}">',
    f'<link rel="apple-touch-icon" href="assets/ui/app/{written["apple-touch-icon"]}">',
    *links,
    S1,
])
a, b = html.index(S0), html.index(S1) + len(S1)
ix.write_bytes((html[:a] + block + html[b:]).encode('utf8'))
print('已更新 src/manifest.webmanifest、index.html')
