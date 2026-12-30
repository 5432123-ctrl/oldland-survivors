# v1.0.2 素材轉換：把原始素材（assets/ 底下的 PNG／MP3）轉成手機用的版本，輸出到 assets/v2/，並產生 src/atlas.js。
#   python tools/pack_assets.py
#   python tools/pack_assets.py --bgm soul-bgm      只重新編碼指定的背景音樂（新增一首音樂時用；src/atlas.js 只加這一項）
#   python tools/pack_assets.py --only hero_blader   只重做指定的圖頁組（換單一角色的圖時用；其他圖、音樂、影片不重新編碼，src/atlas.js 只換那一組）
# 1. 動畫圖集（角色、怪物、騎士技能、特效）：原圖是固定大小的圖格，大部分是透明的。逐格裁掉透明邊（留 1px 透明邊，
#    縮放平滑取樣時和原圖一樣），內容相同的格子只存一份，重新排進最大 2048×2048 的圖頁，存成無損 WebP（另存 PNG 給不支援 WebP 的瀏覽器）。
#    每一格的位置寫進 src/atlas.js：OL_ATLAS[圖集] = { cw, ch, cols, p: [圖頁…], f: [圖頁, sx, sy, w, h, ox, oy] × 格數 }（圖頁 -1 = 空白格）。
#    遊戲用 ox/oy 把裁切後的圖放回原本圖格的位置，所以錨點、頭飾、特效位置都不用改。
# 2. 地面、登入背景：高品質有損 WebP（q90）；小圖（地圖物件、NPC、道具、介面）：無損 WebP。都保留原檔給不支援 WebP 的瀏覽器。
# 3. 音樂：320kbps → 128kbps MP3（相容性最好；手機喇叭聽不出差別）。音效不動（本來就很小）。
# 檔名都帶內容雜湊（name.<hash>.webp）：內容沒變檔名就不變，Service Worker 可以放心長期快取，換圖時自動換檔名。
import hashlib, io, json, os, subprocess, sys
from PIL import Image

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
SRC = os.path.join(ROOT, 'assets')
OUT = os.path.join(SRC, 'v2')
PAGE = 2048
PAD = 1

# 圖集：key → (原檔, 圖格寬, 圖格高, 每列格數)。每列格數 None = 圖寬 / 圖格寬
SHEETS = {
    'knight': ('sprites/knight.png', 192, 192), 'mage': ('sprites/mage.png', 136, 136), 'ranger': ('sprites/archer.png', 144, 144),
    'blader': ('sprites/swordsman.png', 128, 128), 'royal': ('sprites/royal.png', 96, 96), 'dknight': ('sprites/deathknight.png', 128, 128),
    'paladin': ('sprites/paladin.png', 164, 164), 'darkknight': ('sprites/darkknight.png', 144, 144), # 二轉（v1.15.0，使用者提供的素材：素材包/角色/2轉）
    'archmage': ('sprites/archmage.png', 140, 140), 'warlock': ('sprites/warlock.png', 140, 140), 'cleric': ('sprites/cleric.png', 140, 140), # 法師二轉（魔導士／咒術師／聖靈使，使用者提供的素材：素材包/角色/2轉）
    'sharpshooter': ('sprites/sharpshooter.png', 152, 152), 'bloodarcher': ('sprites/bloodarcher.png', 152, 152), 'kensei': ('sprites/kensei.png', 160, 160), 'asura': ('sprites/asura.png', 160, 160), # 弓箭手二轉（神射手／血弓使，使用者提供的素材：素材包/角色/2轉；神射手站立攻擊缺東方，暫用跑步攻擊東方）
    'kfire': ('sprites/knight-fire.png', 212, 194), 'kgiant': ('sprites/knight-giant.png', 232, 212), 'kgold': ('sprites/knight-gold.png', 112, 112), 'kspin': ('sprites/knight-spin.png', 148, 128),
    'slime': ('sprites/slime.png', 96, 96), 'rabbit': ('sprites/scar-rabbit.png', 96, 96), 'goblin': ('sprites/goblin.png', 96, 96),
    'archer': ('sprites/goblin-archer.png', 96, 96), 'warrior': ('sprites/goblin-warrior.png', 96, 96), 'king': ('sprites/goblin-king.png', 192, 192),
    'cskel': ('sprites/crypt-skeleton.png', 124, 124), 'cghoul': ('sprites/crypt-ghoul.png', 126, 126), 'cnecro': ('sprites/crypt-necromancer.png', 132, 132), 'cguard': ('sprites/crypt-guardian.png', 132, 132),
    'rwraith_idle': ('sprites/raid2-rwraith-idle.png', 254, 254), 'rwraith_walk': ('sprites/raid2-rwraith-walk.png', 254, 254), 'rwraith_attack': ('sprites/raid2-rwraith-attack.png', 254, 254), 'rwraith_hurt': ('sprites/raid2-rwraith-hurt.png', 254, 254), 'rwraith_death': ('sprites/raid2-rwraith-death.png', 254, 254),
    'lich_idle': ('sprites/crypt-lich-idle.png', 228, 228), 'lich_walk': ('sprites/crypt-lich-walk.png', 228, 228), 'lich_attack': ('sprites/crypt-lich-attack.png', 228, 228),
    'lich_hurt': ('sprites/crypt-lich-hurt.png', 228, 228), 'lich_death': ('sprites/crypt-lich-death.png', 228, 228),
    # 2026-12-13 各副本專屬小王（不再沿用終局王的圖）：哥布林法師（使用者在 PixelLab 設計的造型，動作由 AI 補做）、喪鐘守墓人
    'gmage': ('sprites/goblin-mage.png', 112, 112), 'knell': ('sprites/crypt-knell.png', 166, 166),
    # 失落的王城（第三章，2026-12-13）：一般怪只生成 5 個方向、西側由東側翻轉補上（build_anim_sheets.py --mirror）；墮落之王依動作拆成 5 張
    'kfoot': ('sprites/castle-footman.png', 100, 100), 'kxbow': ('sprites/castle-crossbow.png', 132, 132), 'kexec': ('sprites/castle-executioner.png', 174, 174),
    'klance': ('sprites/castle-lancer.png', 132, 132), 'kshield': ('sprites/castle-shield.png', 132, 132), 'kbanner': ('sprites/castle-banner.png', 136, 136),
    'fking_idle': ('sprites/castle-king-idle.png', 254, 254), 'fking_walk': ('sprites/castle-king-walk.png', 254, 254), 'fking_attack': ('sprites/castle-king-attack.png', 254, 254),
    'fking_hurt': ('sprites/castle-king-hurt.png', 254, 254), 'fking_death': ('sprites/castle-king-death.png', 254, 254),
    # 凜冬熔爐（第四章，2026-12-22 Beta）：一般怪西側由東側翻轉（霜狩者、霜火巨人 8 方向）；霜火巨人依動作拆成 5 張（hurt 只有 4 格）
    'fraid': ('sprites/forge-fraid.png', 132, 132), 'fwolf': ('sprites/forge-fwolf.png', 132, 132), 'fbomb': ('sprites/forge-fbomb.png', 132, 132),
    'fsham': ('sprites/forge-fsham.png', 132, 132), 'ftroll': ('sprites/forge-ftroll.png', 162, 162), 'fhunt': ('sprites/forge-fhunt.png', 168, 168),
    'fgiant_idle': ('sprites/forge-fgiant-idle.png', 228, 228), 'fgiant_walk': ('sprites/forge-fgiant-walk.png', 228, 228), 'fgiant_attack': ('sprites/forge-fgiant-attack.png', 228, 228),
    'fgiant_hurt': ('sprites/forge-fgiant-hurt.png', 228, 228), 'fgiant_death': ('sprites/forge-fgiant-death.png', 228, 228),
}
# 特效（和 game.js 的 FXD 一致：[幀寬, 幀高, 每列幀數, 總幀數]）
FXD = {
    'orb': [44, 44, 3, 8], 'explosion': [72, 79, 4, 10], 'lightning': [82, 128, 3, 8], 'shield': [92, 60, 4, 16], 'portal': [89, 112, 4, 12], 'sigil': [120, 89, 4, 12],
    'circle': [126, 126, 4, 12], 'heal': [74, 95, 4, 12], 'crystal': [66, 46, 6, 31], 'chain': [248, 40, 6, 32], 'laser': [294, 80, 6, 32], 'poison': [121, 66, 6, 31],
    'shock': [152, 120, 6, 31], 'blast': [214, 202, 6, 32], 'hole': [208, 199, 6, 31], 'holy': [205, 202, 6, 30], 'bubble': [89, 89, 3, 8], 'islash': [138, 98, 3, 8],
    'lsoul': [73, 33, 3, 8], 'lspike': [103, 65, 5, 18], 'lrise': [74, 93, 5, 22], 'lnova': [202, 126, 4, 10], 'lfire': [68, 50, 3, 8],
    'potr': [41, 42, 3, 5], 'poto': [41, 42, 3, 5], 'potw': [41, 42, 3, 5],
}
for k, (w, h, cols, n) in FXD.items(): SHEETS['fx_' + k] = ('fx/' + k + '.png', w, h, cols, n)
# 二轉職業的專屬特效（PixelLab VFX 工作台製作）：每個職業一組圖頁，出征／觀戰用到時才載入（和 game.js 的 FXD 一致）
FX_ADV = {
    'fx_pal': {'p_wave': [130, 100, 4, 8], 'p_slash': [170, 130, 4, 7], 'p_smite': [220, 160, 5, 10], 'p_aurora': [210, 140, 4, 8], 'p_cross': [360, 250, 5, 15], 'p_hit': [84, 84, 4, 8], 'p_aegis': [136, 136, 4, 12], 'p_bash': [260, 180, 4, 12], 'p_sigil': [280, 168, 4, 16], 'p_pillar': [64, 128, 5, 10], 'p_lance': [120, 270, 5, 14], 'p_domain': [340, 204, 4, 16], 'p_sword': [220, 340, 6, 18], 'p_feather': [150, 150, 4, 11], 'p_mark': [30, 30, 6, 6]},
    'fx_dk': {'d_blood': [84, 84, 4, 7], 'd_cleave': [190, 150, 4, 7], 'd_burst': [250, 200, 5, 9], 'd_crescent': [160, 150, 4, 8], 'd_gate': [270, 200, 5, 14], 'd_scythe': [300, 200, 4, 12], 'd_rend': [180, 140, 4, 8], 'd_soul': [52, 34, 4, 8], 'd_bleed': [26, 30, 6, 6], 'd_rune': [210, 126, 4, 12], 'd_aura': [124, 150, 6, 12], 'd_reap': [320, 210, 5, 9], 'd_grasp': [260, 190, 5, 15], 'd_doom': [210, 310, 5, 15], 'd_moon': [300, 300, 4, 16], 'd_nova': [360, 250, 5, 15]},
    'fx_arc': {'a_aura': [150, 150, 4, 12], 'a_bolt': [124, 281, 4, 11], 'a_final': [378, 323, 4, 16], 'a_orbf': [72, 32, 3, 8], 'a_orbi': [72, 32, 3, 8], 'a_orbl': [72, 32, 3, 8], 'a_plasma': [152, 115, 4, 11], 'a_rit': [298, 184, 4, 12], 'a_shatter': [127, 138, 4, 11], 'a_star': [300, 376, 4, 16], 'a_steam': [127, 110, 4, 11], 'a_thun': [272, 174, 4, 12], 'a_torn': [96, 177, 4, 12], 'a_zero': [326, 227, 4, 15]},
    'fx_wlk': {'w_bolt': [64, 25, 3, 8], 'w_boom': [240, 220, 4, 15], 'w_gate': [240, 284, 4, 16], 'w_hex': [32, 32, 3, 8], 'w_hit': [80, 80, 3, 8], 'w_mark': [110, 110, 4, 12], 'w_plague': [91, 111, 4, 11], 'w_reap': [380, 266, 4, 15], 'w_ritual': [312, 205, 4, 16], 'w_sac': [312, 280, 4, 15], 'w_soul': [42, 24, 3, 8], 'w_wraith': [64, 64, 3, 8]},
    'fx_cle': {'c_angel': [200, 340, 4, 13], 'c_bloom': [314, 247, 4, 13], 'c_bolt': [78, 26, 3, 8], 'c_buff': [84, 120, 4, 12], 'c_burst': [150, 130, 4, 11], 'c_heal': [84, 118, 4, 9], 'c_hit': [72, 72, 3, 7], 'c_hymn': [304, 214, 4, 12], 'c_judg': [384, 300, 4, 16], 'c_lotus': [248, 172, 4, 12], 'c_nova': [348, 240, 4, 13], 'c_pulse': [116, 92, 4, 9], 'c_spirit': [53, 40, 3, 8], 'c_tree': [96, 183, 4, 12], 'c_wings': [224, 150, 4, 16]},
    'fx_ssh': {'s_arrow': [56, 18, 6, 6], 's_pierce': [110, 34, 6, 8], 's_hit': [56, 56, 6, 6], 's_crit': [110, 110, 6, 9], 's_ric': [40, 40, 6, 6], 's_feather': [48, 20, 6, 6], 's_lock': [80, 80, 6, 12], 's_shot': [70, 50, 6, 6], 's_hawk': [160, 100, 6, 8], 's_phantom': [70, 100, 6, 8], 's_bow': [140, 200, 6, 12], 's_meteor': [40, 140, 6, 6], 's_star': [180, 130, 6, 11], 's_final': [420, 110, 4, 14], 's_aura': [150, 150, 6, 12]},  # 神射手
    'fx_bla': {'b_arrow': [56, 20, 6, 6], 'b_big': [110, 38, 4, 8], 'b_burst': [130, 110, 5, 9], 'b_hit': [56, 56, 4, 7], 'b_rip': [90, 90, 5, 9], 'b_streak': [40, 14, 4, 4], 'b_hook': [90, 90, 5, 9], 'b_rain': [30, 120, 6, 6], 'b_sigil': [170, 110, 6, 12], 'b_charge': [110, 110, 5, 10], 'b_comet': [200, 70, 4, 8], 'b_river': [200, 80, 4, 8], 'b_nova': [260, 200, 6, 12], 'b_sky': [360, 200, 4, 12], 'b_final': [120, 150, 6, 12], 'b_aura': [150, 150, 6, 12],
               'b_orb': [32, 16, 6, 6], 'b_absorb': [120, 100, 6, 9], 'b_pay': [80, 120, 6, 10], 'b_thorns': [44, 40, 5, 5], 'b_ripe': [64, 40, 6, 8],
               'b_lance': [80, 20, 6, 6], 'b_splash': [56, 32, 6, 6], 'b_moon': [170, 170, 6, 13], 'b_pillar': [80, 260, 6, 8], 'b_doom': [340, 280, 6, 13]},  # 血弓使（b_orb 起：血債與血棘的回饋、血獄天穹）
    'fx_ken': {'k_cut': [151, 164, 3, 7], 'k_wave': [91, 70, 3, 6], 'k_iai': [229, 35, 3, 7], 'k_hit': [50, 44, 3, 6], 'k_crit': [107, 104, 3, 8], 'k_dodge': [89, 95, 3, 7], 'k_eye': [26, 21, 3, 6], 'k_flow': [206, 114, 4, 12], 'k_deflect': [65, 56, 3, 6], 'k_swallow': [91, 64, 3, 6], 'k_ghost': [108, 112, 3, 9], 'k_ring': [254, 155, 3, 8], 'k_line': [408, 30, 3, 9], 'k_mark': [78, 78, 3, 8], 'k_domain': [428, 268, 4, 12], 'k_flash': [72, 70, 3, 6], 'k_issen': [636, 40, 4, 12], 'k_aura': [98, 114, 4, 10], 'k_burst': [198, 132, 3, 8], 'k_txt_issen': [234, 144, 4, 12]},  # 劍豪（k_txt_issen：tools/gen-calli.py）
    'fx_asu': {'r_cut': [207, 101, 3, 7], 'r_spin': [264, 164, 3, 7], 'r_hit': [62, 60, 3, 6], 'r_crit': [116, 108, 3, 8], 'r_aura': [106, 150, 4, 10], 'r_wisp': [22, 43, 3, 6], 'r_roar': [354, 227, 4, 9], 'r_six': [139, 117, 3, 6], 'r_cross': [204, 223, 3, 8], 'r_field': [384, 245, 4, 12], 'r_kill': [111, 122, 3, 8], 'r_cleave': [195, 287, 4, 10], 'r_crack': [264, 171, 4, 9], 'r_avatar': [240, 235, 4, 8], 'r_avup': [274, 239, 4, 10], 'r_avend': [300, 267, 4, 13], 'r_shard': [51, 17, 2, 4], 'r_burst': [436, 280, 4, 11], 'r_ink': [173, 164, 3, 8], 'r_slam': [219, 269, 4, 9], 'r_txt_0': [96, 96, 6, 12], 'r_txt_1': [96, 96, 6, 12], 'r_txt_2': [101, 101, 6, 12], 'r_txt_3': [96, 96, 6, 12], 'r_txt_mie': [264, 264, 5, 14]},
}
for g, d in FX_ADV.items():
    for k, (w, h, cols, n) in d.items(): SHEETS['fx_' + k] = ('fx/' + k + '.png', w, h, cols, n)
# 圖集分組：同一組排在同一批圖頁（一起載入、一起釋放）
GROUPS = {
    'hero_knight': ['knight', 'kfire', 'kgiant', 'kgold', 'kspin'], 'hero_mage': ['mage'], 'hero_ranger': ['ranger'], 'hero_blader': ['blader'], 'hero_royal': ['royal'], 'hero_dknight': ['dknight'], 'hero_paladin': ['paladin'], 'hero_darkknight': ['darkknight'], 'hero_archmage': ['archmage'], 'hero_warlock': ['warlock'], 'hero_cleric': ['cleric'], 'hero_sharpshooter': ['sharpshooter'], 'hero_bloodarcher': ['bloodarcher'], 'hero_kensei': ['kensei'], 'hero_asura': ['asura'],
    'goblin': ['slime', 'rabbit', 'goblin', 'archer', 'warrior', 'king'],
    # 亡骨墓穴：每隻怪物各自一組（2026-12-09）。一般變身只需要載入自己那一隻（巫妖王變身只要 crypt_lich：待機、走路、攻擊；受傷與死亡在 crypt_lich2），
    # 不必為了一個變身解碼整個副本的怪物圖頁。game.js 的 DSETS.crypt.pg 列出整組。舊的 'crypt' 圖頁檔保留到正式站也換成這一版為止
    'crypt_skel': ['cskel'], 'crypt_ghoul': ['cghoul'], 'crypt_necro': ['cnecro'], 'crypt_guard': ['cguard'],
    'crypt_lich': ['lich_idle', 'lich_walk', 'lich_attack'], 'crypt_lich2': ['lich_hurt', 'lich_death'],
    'raid2_wraith': ['rwraith_idle', 'rwraith_walk', 'rwraith_attack'], 'raid2_wraith2': ['rwraith_hurt', 'rwraith_death'], # 第二章團本「永夜聖所」：巫妖王的冥魂型態（進那個團本才載入）
    'castle_foot': ['kfoot'], 'castle_xbow': ['kxbow'], 'castle_exec': ['kexec'], 'castle_lance': ['klance'], 'castle_shield': ['kshield'], 'castle_banner': ['kbanner'],
    'castle_king': ['fking_idle', 'fking_walk', 'fking_attack'], 'castle_king2': ['fking_hurt', 'fking_death'], # 墮落之王（魂魄入體只要 castle_king）
    'forge_raid': ['fraid'], 'forge_wolf': ['fwolf'], 'forge_bomb': ['fbomb'], 'forge_sham': ['fsham'], 'forge_troll': ['ftroll'], 'forge_hunt': ['fhunt'],
    'forge_giant': ['fgiant_idle', 'fgiant_walk', 'fgiant_attack'], 'forge_giant2': ['fgiant_hurt', 'fgiant_death'], # 霜火巨人（魂魄入體只要 forge_giant）
    'mb_gmage': ['gmage'], 'mb_knell': ['knell'], # 小王（各自一組；圖頁組名不能以 goblin 開頭，那是會重新上色的獨立圖頁）
    'fx': ['fx_' + k for k in FXD], **{g: ['fx_' + k for k in d] for g, d in FX_ADV.items()},
}
# 會在困難／地獄難度重新上色的怪物：各自獨立成圖頁（換色只處理這隻怪的圖頁）
SOLO = {'slime', 'rabbit', 'goblin', 'archer', 'warrior', 'king'}
LOSSY = {'ground/grass-1.png': 90, 'ground/crypt-2.png': 90, 'ground/castle-1.png': 90, 'ground/castle-2.png': 90, 'ground/forge-snow.png': 90, 'ground/forge-ice.png': 90, 'ground/forge-ash.png': 90, 'ground/hall-1.png': 90, 'ground/raid2-1.png': 90, 'town/ground.jpg': 90, 'ui/oldland-login-bg.png': 88}
SMALL_DIRS = ['props', 'npc', 'items', 'ui']
FLOORS = ['ground/castle-floor.png', 'ground/forge-floor.png'] # 地面裝飾圖集（透明、無損）：整份重跑時也要產生（以前只用 --file 轉過）
BGM = ['lonely-wandering', 'scent-danger', 'start-fight', 'soul-bgm', 'forge-battle', 'forge-boss', 'arena-duel'] # forge-*：凜冬熔爐（第四章）的戰鬥與首領音樂（進那個副本才載入） # soul-bgm：招魂師介面的情境音樂（只在打開招魂師時才載入）

def h8(b): return hashlib.sha1(b).hexdigest()[:8]

def save_hashed(rel_noext, data, ext):
    name = f'{rel_noext}.{h8(data)}.{ext}'
    p = os.path.join(OUT, name); os.makedirs(os.path.dirname(p), exist_ok=True)
    with open(p, 'wb') as f: f.write(data)
    return name

def enc(im, fmt, **kw):
    b = io.BytesIO(); im.save(b, fmt, **kw); return b.getvalue()

def frames_of(key):
    spec = SHEETS[key]
    path, cw, ch = spec[0], spec[1], spec[2]
    im = Image.open(os.path.join(SRC, path)).convert('RGBA')
    cols = spec[3] if len(spec) > 3 else im.width // cw
    rows = im.height // ch
    n = spec[4] if len(spec) > 4 else cols * rows
    out = []
    for i in range(n):
        x, y = (i % cols) * cw, (i // cols) * ch
        cell = im.crop((x, y, x + cw, y + ch))
        bb = cell.getchannel('A').getbbox()
        if not bb: out.append(None); continue
        l, t, r, b = max(0, bb[0] - PAD), max(0, bb[1] - PAD), min(cw, bb[2] + PAD), min(ch, bb[3] + PAD)
        out.append((cell.crop((l, t, r, b)), l, t))
    return dict(cw=cw, ch=ch, cols=cols, n=n, frames=out, src_px=im.width * im.height)

def pack(rects):
    """貨架排列（依高度排序）。rects: [(id, w, h)] → {id: (page, x, y)}, 每頁大小"""
    order = sorted(rects, key=lambda r: (-r[2], -r[1]))
    pages, pos, page, x, y, shelf = [], {}, 0, 0, 0, 0
    used_w = used_h = 0
    for rid, w, h in order:
        w2, h2 = w + 2, h + 2
        if x + w2 > PAGE: x, y, shelf = 0, y + shelf, 0
        if y + h2 > PAGE:
            pages.append((used_w, used_h)); page += 1; x = y = shelf = used_w = used_h = 0
        pos[rid] = (page, x + 1, y + 1)
        x += w2; shelf = max(shelf, h2); used_w = max(used_w, x); used_h = max(used_h, y + shelf)
    pages.append((used_w, used_h))
    return pos, pages

def build_group(gname, keys):
    """把一組圖集排進圖頁；回傳 atlas 描述"""
    infos = {k: frames_of(k) for k in keys}
    uniq, ref, rects = {}, {}, []
    for k, inf in infos.items():
        for i, fr in enumerate(inf['frames']):
            if fr is None: continue
            img, l, t = fr
            hk = h8(img.tobytes() + bytes(str(img.size), 'ascii'))
            if hk not in uniq: uniq[hk] = img; rects.append((hk, img.width, img.height))
            ref[(k, i)] = (hk, l, t)
    pos, sizes = pack(rects)
    canv = [Image.new('RGBA', s, (0, 0, 0, 0)) for s in sizes]
    for hk, img in uniq.items():
        p, x, y = pos[hk]; canv[p].paste(img, (x, y))
    names = []
    for pi, c in enumerate(canv):
        webp = enc(c, 'WEBP', lossless=True, quality=100, method=6, exact=True)
        png = enc(c, 'PNG', optimize=True)
        wn = save_hashed(f'pk/{gname}-{pi}', webp, 'webp'); pn = save_hashed(f'pk/{gname}-{pi}', png, 'png')
        names.append([wn, pn, c.width, c.height])
    atl = {}
    for k, inf in infos.items():
        f = []
        for i in range(inf['n']):
            r = ref.get((k, i))
            if not r: f += [-1, 0, 0, 0, 0, 0, 0]; continue
            hk, l, t = r; p, x, y = pos[hk]; img = uniq[hk]
            f += [p, x, y, img.width, img.height, l, t]
        atl[k] = {'cw': inf['cw'], 'ch': inf['ch'], 'cols': inf['cols'], 'g': gname, 'f': f}
    src_px = sum(i['src_px'] for i in infos.values())
    dst_px = sum(w * h for _, _, w, h in names)
    return atl, names, src_px, dst_px

def enc_bgm(n):
    """音樂：128kbps／44.1kHz MP3，拿掉內嵌的封面圖（-vn；原本沒有封面的音樂輸出不變）"""
    src = os.path.join(SRC, 'audio', n + '.mp3'); tmp = os.path.join(OUT, 'tmp.mp3')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-vn', '-codec:a', 'libmp3lame', '-b:a', '128k', '-ar', '44100', tmp], check=True)
    data = open(tmp, 'rb').read(); os.remove(tmp)
    return save_hashed('audio/' + n, data, 'mp3')

def only_bgm(names):
    """只重新編碼指定的背景音樂：讀現有的 src/atlas.js，只換 OL_FILES 裡那幾首"""
    path = os.path.join(ROOT, 'src', 'atlas.js'); lines = open(path, encoding='utf-8').read().split('\n')
    val = lambda pre: json.loads(next(l for l in lines if l.startswith(pre))[len(pre):])
    atlas, groups, files = val('window.OL_ATLAS = '), val('window.OL_PAGES = '), val('window.OL_FILES = ')
    for n in names:
        old = files.get('audio/' + n + '.mp3'); new = enc_bgm(n)
        if old and old != new and os.path.exists(os.path.join(OUT, old)): os.remove(os.path.join(OUT, old))
        files['audio/' + n + '.mp3'] = new
        print(f'{n}: {os.path.getsize(os.path.join(SRC, "audio", n + ".mp3")) / 1024:.0f} KB → {new} {os.path.getsize(os.path.join(OUT, new)) / 1024:.0f} KB')
    write_js(atlas, groups, files)

def only(names):
    """只重做指定的圖頁組：讀現有的 src/atlas.js，換掉那幾組的圖集與圖頁，刪掉那幾組的舊圖頁檔"""
    path = os.path.join(ROOT, 'src', 'atlas.js'); lines = open(path, encoding='utf-8').read().split('\n')
    val = lambda pre: json.loads(next(l for l in lines if l.startswith(pre))[len(pre):])
    atlas, groups, files = val('window.OL_ATLAS = '), val('window.OL_PAGES = '), val('window.OL_FILES = ')
    for g in names:
        keys = GROUPS[g]
        if any(k in SOLO for k in keys): sys.exit(f'{g} 有獨立圖頁的圖集，請整份重跑')
        old = {n for p in groups.get(g, []) for n in p[:2]}
        atl, pages, sp, dp = build_group(g, keys)
        atlas.update(atl); groups[g] = pages
        for n in old - {n for p in pages for n in p[:2]}: os.remove(os.path.join(OUT, n))
        print(f'{g:18s} 原圖 {sp * 4 / 1e6:6.1f} MB → 圖頁 {dp * 4 / 1e6:5.1f} MB（{len(pages)} 頁）', pages)
    write_js(atlas, groups, files)

def only_file(rels):
    """只轉換指定的小圖（props／npc／items／ui 底下的 png），更新 OL_FILES 的那幾筆；舊檔不刪（線上舊版用戶端可能還在用）"""
    path = os.path.join(ROOT, 'src', 'atlas.js'); lines = open(path, encoding='utf-8').read().split('\n')
    val = lambda pre: json.loads(next(l for l in lines if l.startswith(pre))[len(pre):])
    atlas, groups, files = val('window.OL_ATLAS = '), val('window.OL_PAGES = '), val('window.OL_FILES = ')
    for rel in rels:
        im = Image.open(os.path.join(SRC, rel)); q = LOSSY.get(rel)
        if q: im = im.convert('RGB') if im.mode != 'RGBA' else im # 地面等大圖：有損 WebP（和整份重跑時相同）
        else: im = im.convert('RGBA')
        files[rel] = save_hashed('img/' + os.path.splitext(rel)[0], enc(im, 'WEBP', quality=q, method=6) if q else enc(im, 'WEBP', lossless=True, quality=100, method=6, exact=True), 'webp')
        print(rel, os.path.getsize(os.path.join(SRC, rel)), '→', files[rel], os.path.getsize(os.path.join(OUT, files[rel])))
    write_js(atlas, groups, files)

def write_js(atlas, groups, files):
    js = ('// 由 tools/pack_assets.py 產生，請勿手改。\n'
          '// OL_ATLAS[圖集] = { cw, ch, cols, g: 圖頁組, f: [圖頁, sx, sy, w, h, ox, oy] × 格數 }；OL_PAGES[圖頁組] = [[webp, png, 寬, 高], …]；OL_FILES[原檔] = 轉換後的檔案（assets/v2/ 底下）\n'
          'window.OL_ATLAS = ' + json.dumps(atlas, separators=(',', ':')) + '\n'
          'window.OL_PAGES = ' + json.dumps(groups, separators=(',', ':')) + '\n'
          'window.OL_FILES = ' + json.dumps(files, separators=(',', ':'), ensure_ascii=False) + '\n')
    open(os.path.join(ROOT, 'src', 'atlas.js'), 'w', encoding='utf-8').write(js)

def main():
    os.makedirs(OUT, exist_ok=True)
    report, atlas, groups = [], {}, {}
    plan = []
    for g, keys in GROUPS.items():
        solo = [k for k in keys if k in SOLO]
        rest = [k for k in keys if k not in SOLO]
        if rest: plan.append((g, rest))
        for k in solo: plan.append((g + '_' + k, [k]))
    for gname, keys in plan:
        atl, pages, sp, dp = build_group(gname, keys)
        atlas.update(atl); groups[gname] = pages
        report.append(f'{gname:18s} 原圖 {sp * 4 / 1e6:6.1f} MB → 圖頁 {dp * 4 / 1e6:5.1f} MB（{len(pages)} 頁）')
    files = {}
    for rel, q in LOSSY.items():
        im = Image.open(os.path.join(SRC, rel)); im = im.convert('RGB') if im.mode != 'RGBA' else im
        files[rel] = save_hashed('img/' + os.path.splitext(rel)[0], enc(im, 'WEBP', quality=q, method=6), 'webp')
    for rel in FLOORS:
        files[rel] = save_hashed('img/' + os.path.splitext(rel)[0], enc(Image.open(os.path.join(SRC, rel)).convert('RGBA'), 'WEBP', lossless=True, quality=100, method=6, exact=True), 'webp')
    for d in SMALL_DIRS:
        for fn in sorted(os.listdir(os.path.join(SRC, d))):
            rel = d + '/' + fn
            if not fn.endswith('.png') or rel in LOSSY: continue
            im = Image.open(os.path.join(SRC, rel)).convert('RGBA')
            files[rel] = save_hashed('img/' + os.path.splitext(rel)[0], enc(im, 'WEBP', lossless=True, quality=100, method=6, exact=True), 'webp')
    for n in BGM: files['audio/' + n + '.mp3'] = enc_bgm(n)
    # 登入影片（2026-12-31 換成和官網首頁同一支循環影片：血月下的四人隊伍，30 秒、24 格、無音軌）：assets/ui/login-bg.mp4 ＝官網的 assets/hero/party-720.mp4（位元組相同，
    # 來源 D:\\OP\\Output\\OLDLAND_party_wind_loop_30s.mp4）；封面 login-bg.jpg ＝影片第一格。
    # 一般手機用 854×480 版。兩支與封面圖都用雜湊檔名，換片後不會被舊快取蓋住。
    files['ui/login-bg.mp4'] = save_hashed('ui/login-bg', open(os.path.join(SRC, 'ui', 'login-bg.mp4'), 'rb').read(), 'mp4')
    files['ui/login-bg.jpg'] = save_hashed('ui/login-bg', open(os.path.join(SRC, 'ui', 'login-bg.jpg'), 'rb').read(), 'jpg')
    src = os.path.join(SRC, 'ui', 'login-bg.mp4'); tmp = os.path.join(OUT, 'tmp.mp4')
    subprocess.run(['ffmpeg', '-v', 'error', '-y', '-i', src, '-vf', 'scale=854:-2', '-c:v', 'libx264', '-profile:v', 'main', '-crf', '27', '-preset', 'veryslow', '-pix_fmt', 'yuv420p', '-g', '48', '-an', '-movflags', '+faststart', tmp], check=True)
    data = open(tmp, 'rb').read(); os.remove(tmp)
    files['ui/login-bg-480.mp4'] = save_hashed('ui/login-bg-480', data, 'mp4')
    # 清掉這次沒有產生的舊檔（雜湊變了的舊版本）
    keep = {n for pages in groups.values() for p in pages for n in p[:2]} | set(files.values())
    for dp, _, fns in os.walk(OUT):
        for fn in fns:
            rel = os.path.relpath(os.path.join(dp, fn), OUT).replace('\\', '/')
            if rel.startswith('dye/'): continue  # 角色染色的區域遮罩（tools/gen-dye-masks.py 產生與清理，圖集重排後要重跑它）
            if rel not in keep: os.remove(os.path.join(dp, fn))
    js = ('// 由 tools/pack_assets.py 產生，請勿手改。\n'
          '// OL_ATLAS[圖集] = { cw, ch, cols, g: 圖頁組, f: [圖頁, sx, sy, w, h, ox, oy] × 格數 }；OL_PAGES[圖頁組] = [[webp, png, 寬, 高], …]；OL_FILES[原檔] = 轉換後的檔案（assets/v2/ 底下）\n'
          'window.OL_ATLAS = ' + json.dumps(atlas, separators=(',', ':')) + '\n'
          'window.OL_PAGES = ' + json.dumps(groups, separators=(',', ':')) + '\n'
          'window.OL_FILES = ' + json.dumps(files, separators=(',', ':'), ensure_ascii=False) + '\n')
    open(os.path.join(ROOT, 'src', 'atlas.js'), 'w', encoding='utf-8').write(js)
    print('\n'.join(report))

if __name__ == '__main__':
    if '--only' in sys.argv: only(sys.argv[sys.argv.index('--only') + 1:])
    elif '--file' in sys.argv: only_file(sys.argv[sys.argv.index('--file') + 1:])
    elif '--bgm' in sys.argv: only_bgm(sys.argv[sys.argv.index('--bgm') + 1:])
    else: main()
