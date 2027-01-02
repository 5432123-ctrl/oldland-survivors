# 碰撞巡查：照遊戲裡同一套規則（src/game.js 的 ruinBuild／gridHit／townPush）把整張遺跡地圖算一遍，
#   · 從渡口出發用走的能到哪裡（每 8 px 取一點）；每個工程點的查看點到不到得了；有沒有被圍住、看起來能走卻進不去的空地
#   · 輸出 tools/ruins/preview/_coll.jpg：紅＝建築與河的格子、橘＝小物件的橢圓、藍＝走不到的空地
# 用法：python -I tools/ruins/audit.py [廢墟|建設中|完工]   （先跑過 build.py）
import os, sys, json, math
from collections import deque
from PIL import Image, ImageDraw
ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
M = json.loads(open(os.path.join(ROOT, 'src', 'ruinmap.js'), encoding='utf-8').read().split('window.OL_RUINMAP = ', 1)[1])
ST = {'廢墟': 0, '建設中': 1, '完工': 2}.get(sys.argv[1] if len(sys.argv) > 1 else '', 0)
CS = 8; GW, GH = math.ceil(M['W'] / CS), math.ceil(M['H'] / CS); G = [bytearray(GW) for _ in range(GH)]
DONE = {'fountain': 96, 'house1': 62, 'house2': 70, 'house3': 70, 'shop': 72, 'guild': 92, 'stalls': 46}   # 完工示意借用的村莊建築的阻擋半徑（game.js 的 TPROP／RUIN_DONE）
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
    y = cy * CS + CS / 2; bx = M['river'] + 18 * math.sin(y / 170) + 10 * math.sin(y / 61 + 1.3) + 6; deck = abs(y - M['ave']) <= 26
    for cx in range(GW):
        x = cx * CS + CS / 2
        if x >= bx: break
        if not (deck and x >= 160): G[cy][cx] = 1
circ = []; cuts = []
for s in M['sites']:
    for i, (k, x, y, fl) in enumerate(s['parts']):
        q = M['spr'][k]; w = lambda pts: [[x + (-a if fl else a), y + b] for a, b in pts]
        if ST == 2 and k in DONE: circ.append((x, y, DONE[k]))
        elif len(q) > 11 and q[11]:
            for pl in q[9]: poly(w(pl), 1)
            for pl in q[10]: cuts.append(w(pl))
        if ST == 1 and i < 4 and k != 'bridge': circ.append((x + (-1 if fl else 1) * q[3] * 0.3, y + 16, M['spr']['scaffold'][7]))
    if ST == 1: circ.append((s['at'][0] - 84, s['at'][1] + 14, M['spr']['mats0'][7])); circ.append((s['at'][0] + 84, s['at'][1] + 10, M['spr']['notice'][7]))
for c in cuts: poly(c, 0)
for k, x, y, fl, sid in M['decor']:
    if ST and sid: continue
    if M['spr'][k][7]: circ.append((x, y, M['spr'][k][7]))
def gat(x, y):
    cx, cy = int(x // CS), int(y // CS); return 0 if cx < 0 or cy < 0 or cx >= GW or cy >= GH else G[cy][cx]
def hit(x, y): return gat(x, y) or gat(x - 9, y) or gat(x + 9, y) or gat(x, y - 5) or gat(x, y + 5)
CB = [bytearray(GW) for _ in range(GH)]   # 小物件的橢圓（角色中心進不去的範圍：半徑 r + 10，y 方向壓扁 1.6 倍）
for x, y, r in circ:
    R = r + 10
    for cy in range(max(0, int((y - R / 1.6) // CS)), min(GH - 1, int((y + R / 1.6) // CS)) + 1):
        for cx in range(max(0, int((x - R) // CS)), min(GW - 1, int((x + R) // CS)) + 1):
            if math.hypot(cx * CS + CS / 2 - x, (cy * CS + CS / 2 - y) * 1.6) < R: CB[cy][cx] = 1
def free(cx, cy):
    x, y = cx * CS + CS / 2, cy * CS + CS / 2
    return 24 <= x <= M['W'] - 24 and 70 <= y <= M['H'] - 16 and not hit(x, y) and not CB[cy][cx]
F = [bytearray(free(cx, cy) for cx in range(GW)) for cy in range(GH)]
seen = [bytearray(GW) for _ in range(GH)]; q = deque([(490 // CS, 1655 // CS)]); seen[1655 // CS][490 // CS] = 1
while q:
    cx, cy = q.popleft()
    for dx, dy in ((1, 0), (-1, 0), (0, 1), (0, -1)):
        nx, ny = cx + dx, cy + dy
        if 0 <= nx < GW and 0 <= ny < GH and F[ny][nx] and not seen[ny][nx]: seen[ny][nx] = 1; q.append((nx, ny))
print('狀態：', ['廢墟', '建設中', '完工'][ST], '｜能走的格子', sum(sum(r) for r in F), '走得到', sum(sum(r) for r in seen))
bad = 0
for s in M['sites']:
    cx, cy = int(s['at'][0] // CS), int(s['at'][1] // CS)
    near = min((abs(dx) + abs(dy) for dy in range(-6, 7) for dx in range(-6, 7) if 0 <= cy + dy < GH and 0 <= cx + dx < GW and seen[cy + dy][cx + dx]), default=None)
    if near is None or near * CS > s['tr'] * 0.6: bad += 1; print('  ✗ 查看點到不了：', s['id'], s['at'], '最近', near)
print('工程點查看點：%d 個，%d 個到不了' % (len(M['sites']), bad))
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
print('被圍住、走不到的空地（6 格以上）：', len(pockets))
for n, x0, y0, x1, y1 in sorted(pockets, reverse=True)[:30]: print('   %4d 格  x %d–%d  y %d–%d' % (n, x0, x1, y0, y1))
pan = os.path.join(ROOT, 'tools', 'ruins', 'preview', 'panorama.jpg')
if os.path.exists(pan) and ST == 0:
    im = Image.open(pan).convert('RGBA'); ov = Image.new('RGBA', im.size, (0, 0, 0, 0)); d = ImageDraw.Draw(ov)
    for cy in range(GH):
        for cx in range(GW):
            c = (255, 0, 0, 96) if G[cy][cx] else (255, 150, 0, 110) if CB[cy][cx] else (0, 90, 255, 120) if F[cy][cx] and not seen[cy][cx] else None
            if c: d.rectangle([cx * CS, cy * CS, cx * CS + CS - 1, cy * CS + CS - 1], fill=c)
    im.alpha_composite(ov); im.convert('RGB').save(os.path.join(ROOT, 'tools', 'ruins', 'preview', '_coll.jpg'), quality=82)
