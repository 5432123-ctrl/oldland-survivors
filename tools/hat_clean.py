# 頭飾後處理：PixelLab 轉出的八方向帽子，帽口內側是一塊實心的深色陰影，戴在角色頭上會蓋住臉。
# 把帽簷以下、成片的最深色（輪廓色）挖空，讓臉露出來。  python tools/hat_clean.py assets/hats/cap.png
import sys
from collections import deque
from PIL import Image
p = sys.argv[1]; im = Image.open(p).convert('RGBA'); px = im.load(); W, H = im.size
dark = lambda c: c[3] > 0 and c[0] + c[1] + c[2] < 80
seen = set()
for y0 in range(H):
    for x0 in range(W):
        if (x0, y0) in seen or not dark(px[x0, y0]): continue
        q = deque([(x0, y0)]); seen.add((x0, y0)); comp = []
        while q:
            x, y = q.popleft(); comp.append((x, y))
            for nx, ny in ((x + 1, y), (x - 1, y), (x, y + 1), (x, y - 1)):
                if 0 <= nx < W and 0 <= ny < H and nx // 32 == x0 // 32 and (nx, ny) not in seen and dark(px[nx, ny]): seen.add((nx, ny)); q.append((nx, ny))
        if len(comp) >= 8 and min(c[1] for c in comp) >= 13:
            for x, y in comp: px[x, y] = (0, 0, 0, 0)
im.save(p)
