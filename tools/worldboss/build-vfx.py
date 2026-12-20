# 世界 BOSS 的技能特效（PixelLab VFX 匯出的格子圖 + JSON）→ assets/v2/wb/fx_<代號>.png + fx.json
#   python -I tools/worldboss/build-vfx.py 素材包/世界BOSS/vfx assets/v2/wb
#   fx.json：{ 代號: [格寬, 格高, 幀數, 每列幾格, 每秒幀數, 錨點 x, 錨點 y, 循環(1/0)] }
import json, shutil, sys, os

SRC, OUT = sys.argv[1], sys.argv[2]
MAP = {  # 代號 → 匯出檔名、是否循環
    'jet': ('wb-dragon-breath-jet', 1), 'orb': ('wb-blood-fireball', 1), 'boom': ('wb-blood-explosion', 0),
    'claw': ('wb-dragon-claw', 0), 'slam': ('wb-dragon-slam', 0), 'scorch': ('wb-scorch', 1),
    'meteor': ('wb-blood-meteor', 0), 'charge': ('wb-breath-charge', 0), 'tail': ('wb-tail-sweep', 0),
    'gust': ('wb-wing-gust', 1), 'dust': ('wb-landing-dust', 0), 'gfire': ('wb-ground-fire', 1),
}
meta = {}
for k, (n, loop) in MAP.items():
    j = json.load(open(os.path.join(SRC, n + '.json'), encoding='utf-8'))
    fr = j['frames']; f0 = fr[0]; w, h = f0['frame']['w'], f0['frame']['h']
    cols = j['meta']['size']['w'] // w
    for i, f in enumerate(fr):  # 必須是由左到右、由上到下的等寬格子
        assert f['frame']['x'] == (i % cols) * w and f['frame']['y'] == (i // cols) * h, (k, i)
    fps = round(1000 / max(1, f0.get('duration', 83)))
    meta[k] = [w, h, len(fr), cols, fps, round(f0['pivot']['x'] * w), round(f0['pivot']['y'] * h), loop]
    shutil.copyfile(os.path.join(SRC, n + '.png'), os.path.join(OUT, 'fx_' + k + '.png'))
json.dump(meta, open(os.path.join(OUT, 'fx.json'), 'w', encoding='utf-8'), separators=(',', ':'))
print(json.dumps(meta))
