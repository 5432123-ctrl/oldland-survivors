# 有待機動畫的 NPC（v1.0.3：裝備商人 班洛、倉庫管理員 酷酷虎）：把素材包的 Idle 動畫排成一張圖，並登記到 src/atlas.js 的 OL_FILES。
#   python tools/npc_sheet.py <解壓縮後的素材資料夾> <動畫名稱> <輸出名稱>
#   例：python tools/npc_sheet.py scratch/npc_banlo idle_breathing banlo
# 圖：assets/npc/<名稱>.png，列 = 8 個方向（下、左下、左、左上、上、右上、右、右下，同 dirOf），欄 = 動畫幀。
# 所有幀用同一個裁切框（各幀內容的聯集，左右以原畫布中心對稱），所以角色不會因為裁切而晃動。
# 印出的 fw／fh／ax／ay（圖格大小、腳底位置）填進 src/game.js 的 NPCS。
# 轉換後的 WebP（檔名帶雜湊）放進 assets/v2/img/npc/，做法和 tools/pack_assets.py 的小圖相同（之後重跑 pack_assets.py 結果一樣）。
import hashlib, io, json, os, re, sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DIRS = ['south', 'south-west', 'west', 'north-west', 'north', 'north-east', 'east', 'south-east']

def main(src, anim, name):
    base = os.path.join(src, 'Idle', 'animations', anim)
    rows = [[Image.open(os.path.join(base, d, f)).convert('RGBA') for f in sorted(os.listdir(os.path.join(base, d)))] for d in DIRS]
    nf = min(len(r) for r in rows); W, H = rows[0][0].size
    l, t, r, b = W, H, 0, 0
    for row in rows:
        for im in row[:nf]:
            bb = im.getchannel('A').getbbox()
            if bb: l, t, r, b = min(l, bb[0]), min(t, bb[1]), max(r, bb[2]), max(b, bb[3])
    half = max(W // 2 - l, r - W // 2) + 1
    x0, x1, y0, y1 = W // 2 - half, W // 2 + half, max(0, t - 1), min(H, b + 1)
    fw, fh = x1 - x0, y1 - y0
    out = Image.new('RGBA', (fw * nf, fh * 8), (0, 0, 0, 0))
    for ri, row in enumerate(rows):
        for ci, im in enumerate(row[:nf]): out.paste(im.crop((x0, y0, x1, y1)), (ci * fw, ri * fh))
    rel = f'npc/{name}.png'
    out.save(os.path.join(ROOT, 'assets', rel), optimize=True)
    # 腳底：正面那一列最下面的不透明像素（往上收 3px，和其他角色一樣踩在影子中間）
    foot = max(im.getchannel('A').getbbox()[3] for im in rows[0][:nf]) - y0
    buf = io.BytesIO(); out.save(buf, 'WEBP', lossless=True, quality=100, method=6, exact=True); data = buf.getvalue()
    hashed = f'img/npc/{name}.{hashlib.sha1(data).hexdigest()[:8]}.webp'
    d = os.path.join(ROOT, 'assets', 'v2', 'img', 'npc')
    for fn in os.listdir(d):
        if re.fullmatch(re.escape(name) + r'\.[0-9a-f]{8}\.webp', fn): os.remove(os.path.join(d, fn))
    open(os.path.join(ROOT, 'assets', 'v2', hashed), 'wb').write(data)
    p = os.path.join(ROOT, 'src', 'atlas.js'); js = open(p, encoding='utf-8', newline='').read()
    i = js.index('window.OL_FILES = ') + len('window.OL_FILES = '); j = js.index('\n', i)
    files = json.loads(js[i:j]); files[rel] = hashed
    open(p, 'w', encoding='utf-8', newline='').write(js[:i] + json.dumps(files, separators=(',', ':'), ensure_ascii=False) + js[j:])
    print(f'{rel}: {out.width}x{out.height}  fw {fw}  fh {fh}  nf {nf}  ax {fw // 2}  ay {foot - 3}  → {hashed} ({len(data) // 1024} KB)')

if __name__ == '__main__':
    main(*sys.argv[1:4])
