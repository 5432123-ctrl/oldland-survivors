# 畫面比對（開發工具）：比較兩個資料夾裡同名的 PNG（tools/perf-bench.mjs shot 拍的），輸出差異像素比例與差異圖。
#   python tools/perf-shot-diff.py <優化前資料夾> <優化後資料夾> [差異圖資料夾]
# 差異圖：有差的像素標成洋紅色疊在原圖（變暗）上，方便看差在哪裡（例如傷害數字的排字解析度）。
import sys, os
from PIL import Image, ImageChops

a_dir, b_dir = sys.argv[1], sys.argv[2]
out = sys.argv[3] if len(sys.argv) > 3 else None
if out: os.makedirs(out, exist_ok=True)
for f in sorted(os.listdir(a_dir)):
    if not f.endswith('.png') or not os.path.exists(os.path.join(b_dir, f)): continue
    a = Image.open(os.path.join(a_dir, f)).convert('RGB'); b = Image.open(os.path.join(b_dir, f)).convert('RGB')
    if a.size != b.size: print(f, 'size differs', a.size, b.size); continue
    d = ImageChops.difference(a, b).convert('L')
    hist = d.histogram(); total = a.size[0] * a.size[1]
    any_ = total - hist[0]; big = sum(hist[16:])  # 亮度差 ≥ 16 才算肉眼可見
    print(f'{f}: {a.size[0]}x{a.size[1]}  changed {any_ / total * 100:.2f}%  visible(>=16) {big / total * 100:.2f}%  bbox {d.point(lambda v: 255 if v >= 16 else 0).getbbox()}')
    if out:
        m = d.point(lambda v: 255 if v >= 16 else 0)
        base = Image.blend(a, Image.new('RGB', a.size, (0, 0, 0)), 0.55)
        base.paste(Image.new('RGB', a.size, (255, 0, 255)), mask=m)
        base.save(os.path.join(out, f))
