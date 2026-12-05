"""讓地面貼圖四邊無縫（最小誤差切線拼接，不混色）。
用法: python -I seamless.py in.png out.png [band=64] [scale=2] [--preview]
寬高各減 band；scale 用最近鄰放大；--preview 另存 <out>_2x2.png 拼接預覽。"""
import sys
from PIL import Image

args = [a for a in sys.argv[1:] if not a.startswith('--')]
preview = '--preview' in sys.argv
src, dst = args[0], args[1]
k = int(args[2]) if len(args) > 2 else 64
scale = int(args[3]) if len(args) > 3 else 2


def wrap_x(im):
    """讓左右邊可以接上：右端 k 欄與左端 k 欄重疊，沿誤差最小的路徑切開。"""
    W, H = im.size
    px = im.load()
    cost = [[sum(abs(a - b) for a, b in zip(px[W - k + c, y], px[c, y])) for c in range(k)] for y in range(H)]
    acc = [row[:] for row in cost]
    back = [[0] * k for _ in range(H)]
    for y in range(1, H):
        for c in range(k):
            best, bc = None, c
            for d in (-1, 0, 1):
                cc = c + d
                if 0 <= cc < k and (best is None or acc[y - 1][cc] < best):
                    best, bc = acc[y - 1][cc], cc
            acc[y][c] += best
            back[y][c] = bc
    c = min(range(k), key=lambda i: acc[H - 1][i])
    cut = [0] * H
    for y in range(H - 1, -1, -1):
        cut[y] = c
        c = back[y][c]
    out = im.crop((0, 0, W - k, H))
    op = out.load()
    for y in range(H):
        for x in range(cut[y]):  # 切線左側改用右端的像素，接續到下一張磚
            op[x, y] = px[W - k + x, y]
    return out


im = Image.open(src).convert('RGB')
im = wrap_x(im)
im = wrap_x(im.transpose(Image.Transpose.TRANSPOSE)).transpose(Image.Transpose.TRANSPOSE)
if scale > 1:
    im = im.resize((im.width * scale, im.height * scale), Image.Resampling.NEAREST)
im.save(dst)
print('saved', dst, im.size)

# 檢查：接縫處差異應與一般相鄰像素差異相近
p, w, h = im.load(), im.width, im.height
d = lambda a, b: sum(abs(x - y) for x, y in zip(a, b)) / 3
st = scale
print('seam L-R %.1f vs normal %.1f' % (sum(d(p[0, y], p[w - 1, y]) for y in range(h)) / h, sum(d(p[0, y], p[st, y]) for y in range(h)) / h))
print('seam T-B %.1f vs normal %.1f' % (sum(d(p[x, 0], p[x, h - 1]) for x in range(w)) / w, sum(d(p[x, 0], p[x, st]) for x in range(w)) / w))

if preview:
    m = Image.new('RGB', (w * 2, h * 2))
    for i in range(2):
        for j in range(2):
            m.paste(im, (i * w, j * h))
    pv = dst.rsplit('.', 1)[0] + '_2x2.png'
    m.save(pv)
    print('preview', pv)
