# 產生「加到主畫面」（PWA）用的 App 圖示：python tools/gen-app-icons.py [官網倉庫的資料夾]
# 來源是官網（oldland-web）已經公開使用的品牌圖示 assets/icons/icon-512.png（金獅盾徽），不重畫、不修改圖案：
#   icon-64／icon-192／icon-512：原圖縮放（瀏覽器分頁、Android 一般圖示、安裝畫面）
#   apple-touch-icon（180）：iPhone／iPad 主畫面（iOS 自己會切圓角，所以滿版）
#   icon-maskable-512：Android 自適應圖示會把四周裁成圓形或圓角方形；盾徽縮到 68% 放在中央的安全區，
#     四周用同一張圖放大模糊後的底色接起來（夜空的藍黑色），裁切後看不出接縫
# 輸出：assets/ui/app/
import sys
from pathlib import Path
from PIL import Image, ImageFilter

root = Path(__file__).resolve().parent.parent
web = Path(sys.argv[1]) if len(sys.argv) > 1 else root.parent / 'oldland-web'
src = Image.open(web / 'assets' / 'icons' / 'icon-512.png').convert('RGB')
out = root / 'assets' / 'ui' / 'app'
out.mkdir(parents=True, exist_ok=True)

def save(im, name):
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
