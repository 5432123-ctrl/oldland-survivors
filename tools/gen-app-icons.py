# 產生「加到主畫面」（PWA）用的 App 圖示：python tools/gen-app-icons.py [官網倉庫的資料夾]
# 來源是官網（oldland-web）已經公開使用的品牌圖示 assets/icons/icon-512.png（金獅盾徽），不重畫、不修改圖案：
#   icon-64／icon-192／icon-512：原圖縮放（瀏覽器分頁、Android 一般圖示、安裝畫面）
#   apple-touch-icon（180）：iPhone／iPad 主畫面（iOS 自己會切圓角，所以滿版）
#   icon-maskable-512：Android 自適應圖示會把四周裁成圓形或圓角方形；盾徽縮到 68% 放在中央的安全區，
#     四周用同一張圖放大模糊後的底色接起來（夜空的藍黑色），裁切後看不出接縫
#   splash/splash-<寬>x<高>.png：iPhone 從桌面開啟時的啟動畫面（apple-touch-startup-image）。底色＝遊戲頁的底色 #07080c，
#     中央放同一枚盾徽（主畫面圖示的圓角）＋淡淡的夜空色光暈，接著就是遊戲的標題畫面。iOS 要每種螢幕尺寸、直橫各一張，
#     尺寸對不上就不顯示（退回底色）；index.html 的 <link rel="apple-touch-startup-image"> 由這支工具印出（--links）
# 輸出：assets/ui/app/
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter

root = Path(__file__).resolve().parent.parent
args = [a for a in sys.argv[1:] if not a.startswith('--')]
web = Path(args[0]) if args else root.parent / 'oldland-web'
src = Image.open(web / 'assets' / 'icons' / 'icon-512.png').convert('RGB')
out = root / 'assets' / 'ui' / 'app'
out.mkdir(parents=True, exist_ok=True)

def save(im, name):
    if '--links' in sys.argv:  # 只印出 index.html 要用的 <link>，不寫檔
        return
    im.save(out / name, optimize=True)
    print(f'{name:24s} {im.size[0]}x{im.size[1]}  {(out / name).stat().st_size / 1024:.1f} KB')

for s in (64, 192, 512):
    save(src if s == 512 else src.resize((s, s), Image.LANCZOS), f'icon-{s}.png')
save(src.resize((180, 180), Image.LANCZOS), 'apple-touch-icon.png')

# maskable：底＝原圖上緣（夜空藍）到下緣（近黑）的直向漸層，取自原圖本身的邊緣顏色；上面放 68% 的原圖，四周 56px 羽化接進底色
S, k = 512, 0.68
def avg(box):
    return src.crop(box).resize((1, 1), Image.BOX).getpixel((0, 0))
top, bot = avg((0, 0, 512, 24)), avg((0, 488, 512, 512))
bg = Image.new('RGB', (S, S))
for y in range(S):
    t = y / (S - 1)
    bg.paste(tuple(round(top[i] * (1 - t) + bot[i] * t) for i in range(3)), (0, y, S, y + 1))
fg = src.resize((int(S * k),) * 2, Image.LANCZOS)
m = Image.new('L', fg.size, 0)
f = 56
for i in range(f):  # 方形羽化遮罩（越往外越透明）
    a = int(255 * ((i + 1) / f) ** 1.6)
    m.paste(a, (i, i, fg.size[0] - i, fg.size[1] - i))
p = (S - fg.size[0]) // 2
bg.paste(fg, (p, p), m)
save(bg, 'icon-maskable-512.png')

# iPhone 啟動畫面：（CSS 寬, 高, 像素比）直向；橫向用同一組數字對調。新機型出來時加一行、重新執行、把 --links 的輸出換進 index.html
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
BG = (7, 8, 12)  # 遊戲頁的底色（style.css html, body）
glow = src.crop((0, 0, 512, 40)).resize((1, 1), Image.BOX).getpixel((0, 0))  # 盾徽上緣的夜空色

def splash(W, H):
    s = round(min(W, H) * 0.34)
    im = Image.new('RGB', (W, H), BG)
    m = Image.new('L', (s * 4, s * 4), 0)
    ImageDraw.Draw(m).rounded_rectangle((0, 0, s * 4 - 1, s * 4 - 1), radius=round(s * 4 * 0.2237), fill=255)
    m = m.resize((s, s), Image.LANCZOS)
    g, gs = Image.new('L', (W, H), 0), round(s * 1.2)
    g.paste(m.resize((gs, gs)), ((W - gs) // 2, (H - gs) // 2))
    g = g.filter(ImageFilter.GaussianBlur(s * 0.18)).point(lambda v: int(v * 0.55))
    im.paste(Image.new('RGB', (W, H), glow), (0, 0), g)
    im.paste(src.resize((s, s), Image.LANCZOS), ((W - s) // 2, (H - s) // 2), m)
    return im.quantize(colors=256, method=Image.Quantize.MEDIANCUT, dither=Image.Dither.FLOYDSTEINBERG)

(out / 'splash').mkdir(exist_ok=True)
links = []
for w, h, r in IPHONES:
    for o, (W, H) in (('portrait', (w * r, h * r)), ('landscape', (h * r, w * r))):
        name = f'splash/splash-{W}x{H}.png'
        if '--links' not in sys.argv:
            save(splash(W, H), name)
        links.append(f'<link rel="apple-touch-startup-image" media="(device-width: {w}px) and (device-height: {h}px) and (-webkit-device-pixel-ratio: {r}) and (orientation: {o})" href="assets/ui/app/{name}">')
if '--links' in sys.argv:
    print('\n'.join(links))
