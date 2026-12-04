# OLDLAND Survivors — 頭部紙娃娃：離線計算每一幀的頭頂錨點，輸出 src/head.js（window.OL_HEAD）。
#   python tools/head_track.py            產生 src/head.js
#   python tools/head_track.py --debug D  另外把「帽子疊在每一幀上」的檢查圖存到資料夾 D
# 做法：角色的頭髮（騎士）是一塊顏色固定的色塊，逐幀找出這塊色塊，取「水平中心、最上緣」當錨點；
# 找不到（翻滾時縮成一團、被特效蓋住）就記成 0,0，遊戲裡那一幀不畫頭飾。
# 之後新增角色：在 SHEETS 加一筆（圖檔、圖格、每列幀數、髮色範圍）再重跑即可。
import sys, json, colorsys
from collections import deque
from PIL import Image

ROOT = __file__.replace('\\', '/').rsplit('/tools/', 1)[0] + '/'
KNIGHT_HAIR = dict(h=(345, 32), l=(0.13, 0.50), s=(0.18, 0.62))
NF_K = [8, 8, 9, 9, 8, 8]  # idle, walk, attack, hurt, death, roll
SHEETS = {
    # key: 圖檔, 圖格寬高, 每列幀數（list = 每 8 列換一個數）, 髮色, spin = 單方向圖（順便估計朝向）
    'knight': dict(img='assets/sprites/knight.png', w=112, h=112, nf=NF_K, hair=KNIGHT_HAIR),
    'kfire': dict(img='assets/sprites/knight-fire.png', w=212, h=194, nf=[9], hair=KNIGHT_HAIR),
    'kgiant': dict(img='assets/sprites/knight-giant.png', w=232, h=212, nf=[8], hair=KNIGHT_HAIR),
    'kgold': dict(img='assets/sprites/knight-gold.png', w=112, h=112, nf=[9], hair=KNIGHT_HAIR),
    'kspin': dict(img='assets/sprites/knight-spin.png', w=148, h=128, nf=[7], hair=KNIGHT_HAIR, spin=True),
}

def in_hue(h, lo, hi): return lo <= h <= hi if lo <= hi else (h >= lo or h <= hi)

def mask_of(px, w, h, rule, memo):
    m = [[False] * w for _ in range(h)]
    for y in range(h):
        for x in range(w):
            p = px[x, y]
            if p[3] < 200: continue
            k = p[:3]
            v = memo.get(k)
            if v is None:
                hh, l, s = colorsys.rgb_to_hls(p[0] / 255, p[1] / 255, p[2] / 255)
                v = memo[k] = in_hue(hh * 360, *rule['h']) and rule['l'][0] <= l <= rule['l'][1] and rule['s'][0] <= s <= rule['s'][1]
            m[y][x] = v
    return m

def blobs(m, w, h):
    seen = [[False] * w for _ in range(h)]; out = []
    for y in range(h):
        for x in range(w):
            if not m[y][x] or seen[y][x]: continue
            q = deque([(x, y)]); seen[y][x] = True; pts = []
            while q:
                a, b = q.popleft(); pts.append((a, b))
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        nx, ny = a + dx, b + dy
                        if 0 <= nx < w and 0 <= ny < h and m[ny][nx] and not seen[ny][nx]: seen[ny][nx] = True; q.append((nx, ny))
            out.append(pts)
    return out

SKIN = dict(h=(8, 40), l=(0.52, 0.90), s=(0.25, 1.0))

def track(key, S):
    im = Image.open(ROOT + S['img']).convert('RGBA'); W, H = im.size; w, h = S['w'], S['h']
    rows = H // h; memo = {}; smemo = {}; res = []
    for r in range(rows):
        nf = S['nf'][min(r // 8, len(S['nf']) - 1)] if len(S['nf']) > 1 else S['nf'][0]
        row = []; prev = None
        for f in range(nf):
            cell = im.crop((f * w, r * h, f * w + w, r * h + h)); px = cell.load()
            bs = [b for b in blobs(mask_of(px, w, h, S['hair'], memo), w, h) if 60 <= len(b) <= 520]
            best = None
            for b in bs:
                xs = [p[0] for p in b]; ys = [p[1] for p in b]
                bw, bh = max(xs) - min(xs) + 1, max(ys) - min(ys) + 1
                if bw > 34 or bh > 34 or bw < 9: continue
                cx, top = (min(xs) + max(xs)) / 2, min(ys)
                score = len(b) - (0 if prev is None else 6 * (abs(cx - prev[0]) + abs(top - prev[1])))
                if best is None or score > best[0]: best = (score, cx, top, b)
            if best is None: row.append([0, 0] + ([0] if S.get('spin') else [])); continue
            _, cx, top, b = best; prev = (cx, top)
            ent = [round(cx), top]
            if S.get('spin'):  # 朝向：臉（膚色）相對頭髮中心的位置；看不到臉 = 背對
                sm = mask_of(px, w, h, SKIN, smemo); cy = sum(p[1] for p in b) / len(b)
                pts = [(x, y) for y in range(max(0, top - 2), min(h, top + 24)) for x in range(max(0, round(cx) - 14), min(w, round(cx) + 15)) if sm[y][x]]
                if len(pts) < 6: d = 4
                else:
                    dx = sum(p[0] for p in pts) / len(pts) - cx
                    d = 0 if abs(dx) < 2.2 else (1 if dx < 0 else 7) if abs(dx) < 5 else (2 if dx < 0 else 6)
                ent.append(d)
            row.append(ent)
        res.append(row)
    return res

def main():
    out = {k: track(k, S) for k, S in SHEETS.items()}
    js = '// 由 tools/head_track.py 產生，請勿手改。頭部紙娃娃的錨點：OL_HEAD[圖集][列][幀] = [頭頂中心 x, 頭頂 y]（相對該圖格左上角；0,0 = 這一幀不畫頭飾）。\n// kspin 多一個值：那一幀角色的朝向（0 下 … 4 上）。\nwindow.OL_HEAD = ' + json.dumps(out, separators=(',', ':')) + '\n'
    open(ROOT + 'src/head.js', 'w', encoding='utf-8', newline='\n').write(js)
    miss = {k: sum(1 for r in v for e in r if not e[1]) for k, v in out.items()}
    print('written src/head.js', {k: (sum(len(r) for r in v), miss[k]) for k, v in out.items()})
    if '--debug' in sys.argv:
        D = sys.argv[sys.argv.index('--debug') + 1].rstrip('/') + '/'
        hat = Image.open(ROOT + 'assets/hats/cap.png').convert('RGBA')
        for k, S in SHEETS.items():
            im = Image.open(ROOT + S['img']).convert('RGBA'); bg = Image.new('RGBA', im.size, (70, 90, 70, 255)); bg.alpha_composite(im)
            for r, row in enumerate(out[k]):
                for f, e in enumerate(row):
                    if not e[1]: continue
                    d = e[2] if len(e) > 2 else r % 8
                    bg.alpha_composite(hat.crop((d * 32, 0, d * 32 + 32, 32)), (f * S['w'] + e[0] - 16, r * S['h'] + e[1] - 8))
            bg.save(D + 'dbg_' + k + '.png')

main()
