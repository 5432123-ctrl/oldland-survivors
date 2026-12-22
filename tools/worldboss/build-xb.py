# 黑化聖誕老人（聖誕節限定世界 BOSS）的素材整理：PixelLab 下載的原始檔 → assets/v2/xb/（進戰場前才下載，不進圖集）
#   python tools/worldboss/build-xb.py <原始檔資料夾>
#   原始檔資料夾：char/Idle/animations/<動作>/<方向>/frame_NNN.png（角色壓縮檔解開）、obj/<名稱>.png（場景物件）、sfx/<名稱>.wav、music.mp3
# 輸出：xb_<動作>.png（列＝下、左下、左、左上、上；右側三個方向由用戶端水平翻轉）、xb.json（每個動作 [格寬, 格高, 幀數, 腳底 x, 腳底 y]）、
#       場景物件 ob_<名稱>.png、音效 assets/audio/xb-*.mp3（需要 ffmpeg）
import sys, os, glob, json, subprocess
from PIL import Image
SRC = sys.argv[1]
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), '..', '..'))
OUT = os.path.join(ROOT, 'assets', 'v2', 'xb'); AUD = os.path.join(ROOT, 'assets', 'audio')
os.makedirs(OUT, exist_ok=True)
DIRS = ['south', 'south-west', 'west', 'north-west', 'north']
ACTS = ['idle', 'walk', 'slam', 'sweep', 'throw', 'cast', 'stun']
FOOT = (128, 220)  # 256 畫布上腳底的位置（站姿：靴底往上一點）
meta = {}
for a in ACTS:
    rows = [[Image.open(f).convert('RGBA') for f in sorted(glob.glob(os.path.join(SRC, 'char', 'Idle', 'animations', a, d, '*.png')))] for d in DIRS]
    n = min(len(r) for r in rows); rows = [r[len(r) - n:] for r in rows]  # 多出來的第一張是參考圖
    box = None
    for r in rows:
        for im in r:
            b = im.getbbox()
            if b: box = b if box is None else (min(box[0], b[0]), min(box[1], b[1]), max(box[2], b[2]), max(box[3], b[3]))
    x0, y0, x1, y1 = box; w, h = x1 - x0, y1 - y0
    sheet = Image.new('RGBA', (w * n, h * len(DIRS)))
    for j, r in enumerate(rows):
        for i, im in enumerate(r): sheet.paste(im.crop(box), (i * w, j * h))
    q = sheet.quantize(colors=192, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    q.save(os.path.join(OUT, 'xb_%s.png' % a), optimize=True)
    meta[a] = [w, h, n, FOOT[0] - x0, FOOT[1] - y0]
    print(a, w, h, n, os.path.getsize(os.path.join(OUT, 'xb_%s.png' % a)))
objs = {}
for f in sorted(glob.glob(os.path.join(SRC, 'obj', '*.png'))):
    name = os.path.splitext(os.path.basename(f))[0]; im = Image.open(f).convert('RGBA'); b = im.getbbox(); im = im.crop(b)
    if name == 'gate': im = im.crop((22, 0, 366, 236))  # 大門：只留兩根拐杖糖柱之間的牆與門，去掉下方的雪地與兩側斷掉的牆（放進戰場才不會像一張貼上去的方形圖）
    im.quantize(colors=160, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE).save(os.path.join(OUT, 'ob_%s.png' % name), optimize=True)
    objs[name] = [im.width, im.height]; print('obj', name, im.size)
json.dump({'act': meta, 'obj': objs}, open(os.path.join(OUT, 'xb.json'), 'w'), separators=(',', ':'))
for f in sorted(glob.glob(os.path.join(SRC, 'sfx', '*.wav'))):
    name = os.path.splitext(os.path.basename(f))[0]
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', f, '-ac', '1', '-b:a', '80k', os.path.join(AUD, name + '.mp3')], check=True); print('sfx', name)
m = os.path.join(SRC, 'music.mp3')
if os.path.exists(m): subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', m, '-b:a', '128k', os.path.join(AUD, 'xb-santa.mp3')], check=True); print('music')
