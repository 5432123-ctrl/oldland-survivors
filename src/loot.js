// OLDLAND Survivors — 裝備與掉落資料
// 這一份同時給三個地方用，改這裡就好：
//   1. 遊戲用戶端（src/game.js）：裝備能力、說明、掉落物一覽、訪客模式的本機擲骰
//   2. 伺服器（supabase/schema.sql 的 run_* 函式）：CFG 這一段由 `node tools/gen-loot-sql.mjs` 寫進 supabase/loot.sql，
//      在 SQL Editor 執行後存進 game_config，帳號玩家的掉落、轉盤、結算都由伺服器照這份表擲骰
//   3. 本機測試後台（tools/pg-mock.mjs）
// 改了掉落表或新增裝備之後：重跑 gen-loot-sql.mjs，並把 supabase/loot.sql 貼到 SQL Editor 執行。
;(function (root) {
'use strict'
// 品質：0 白（初心者／一般道具）1 綠 2 藍 3 紫 4 紅 5 金
// 裝備：slot 欄位　cls 職業限定　st 基礎能力（攻擊 atk／防禦 def／生命 hp，會隨強化成長）　ex 固定附加能力（不受強化影響）　fx 特殊能力（game.js 的 GFX）
// li：assets/items/loot.png 的圖格（10 欄 × 32px）　from：掉落來源（顯示用）
const GEAR = {
    // ───── 哥布林之夜：掠奪與野性（攻擊、暴擊、移速、金幣）
    g_sword1: { name: '粗鐵闊劍', li: 0, slot: 'weapon', cls: 'knight', q: 1, st: { atk: 12 }, desc: '哥布林戰士從商隊搶來的闊劍，刃口滿是缺角，但夠重。' },
    g_staff1: { name: '獸骨法杖', li: 1, slot: 'weapon', cls: 'mage', q: 1, st: { atk: 11 }, ex: { area: 4 }, desc: '杖頭綁著小獸的頭骨，哥布林薩滿學徒的入門法器。' },
    g_head1: { name: '哥布林皮盔', li: 2, slot: 'head', q: 1, st: { hp: 16, def: 1.5 }, desc: '釘了幾顆鐵釘的硬皮盔，尺寸意外地合人類的頭。' },
    g_foot1: { name: '疤兔毛靴', li: 3, slot: 'foot', q: 1, st: { hp: 10, def: 1 }, ex: { spd: 5 }, desc: '用疤兔的毛皮滾邊，穿上後腳步輕得像在草上跳。' },
    g_ring1: { name: '史萊姆膠戒', li: 4, slot: 'ring', q: 1, st: { hp: 12 }, ex: { regen: 0.15 }, desc: '凝固的史萊姆核做成的戒面，傷口沾到會慢慢癒合。' },
    g_hand1: { name: '獵手護腕', li: 5, slot: 'hand', q: 1, st: { atk: 3 }, ex: { crit: 3 }, desc: '哥布林弓手的護腕，手腕穩了，下手自然準。' },
    g_belt1: { name: '掠奪者腰帶', li: 6, slot: 'belt', q: 1, st: { hp: 12 }, ex: { gold: 12, regen: 0.08 }, desc: '掛滿錢袋的腰帶，金幣好像會自己跳進來。' },
    g_sword2: { name: '血牙戰刃', li: 7, slot: 'weapon', cls: 'knight', q: 2, st: { atk: 22 }, ex: { crit: 5 }, desc: '鋸齒狀的彎刃，砍中要害時撕得特別深。' },
    g_staff2: { name: '薩滿圖騰杖', li: 8, slot: 'weapon', cls: 'mage', q: 2, st: { atk: 21 }, ex: { cdr: 5 }, desc: '刻著鬼臉的圖騰杖，羽毛隨咒語節奏顫動。' },
    g_body2k: { name: '戰士鎖甲', li: 9, slot: 'body', cls: 'knight', q: 2, st: { hp: 32, def: 4 }, ex: { regen: 0.1 }, desc: '哥布林戰士隊長的鎖子甲，環扣粗糙卻扎實。' },
    g_body2m: { name: '薩滿獸皮袍', li: 10, slot: 'body', cls: 'mage', q: 2, st: { hp: 22, def: 3 }, ex: { cdr: 4 }, desc: '毛領獸皮袍，內襯縫滿助咒的獸牙。' },
    g_legs2: { name: '獵手皮褲', li: 11, slot: 'legs', q: 2, st: { hp: 18, def: 2.5 }, ex: { spd: 4 }, desc: '便於追獵的軟皮長褲。' },
    g_neck2: { name: '狼牙項鍊', li: 12, slot: 'neck', q: 2, st: {}, ex: { dmg: 5, critd: 15 }, desc: '一串邊境野狼的獠牙，戴著它的人下手特別狠。' },
    g_ring2: { name: '幸運兔腳戒', li: 13, slot: 'ring', q: 2, st: { hp: 8 }, ex: { xp: 6, magnet: 20 }, desc: '繫著疤兔後腳的戒指，據說能帶來好運。' },
    g_sword3: { name: '狂戰士裂顱斧', li: 14, slot: 'weapon', cls: 'knight', q: 3, st: { atk: 37 }, ex: { boss: 12, sk_giant: 15 }, desc: '血月狂戰士的重斧，專為劈開大傢伙的腦袋而生。' },
    g_staff3: { name: '烈焰圖騰杖', li: 15, slot: 'weapon', cls: 'mage', q: 3, st: { atk: 36 }, ex: { sk_meteor: 15, burn: 12 }, desc: '杖頭的火焰從不熄滅，薩滿祭司用它點燃整片草原。' },
    g_ring3: { name: '哥布林王的指環', li: 16, slot: 'ring', q: 3, st: {}, ex: { dmg: 8, gold: 15, boss: 8 }, desc: '哥布林王從手指上被拔下來的金戒，還留著牠的貪婪。' },
    g_belt3: { name: '戰吼腰帶', li: 17, slot: 'belt', q: 3, st: { hp: 24 }, ex: { fury: 15, regen: 0.15 }, desc: '獸角扣環的戰腰帶，繫上後胸口像有戰鼓在敲。' },
    g_foot3: { name: '疾風綁腿', li: 18, slot: 'foot', q: 3, st: { hp: 14, def: 1.5 }, ex: { spd: 7, dash: 10 }, desc: '綁著風羽的輕綁腿，翻身閃躲快上一拍。' },
    g_sword4: { name: '霸王裂地劍', li: 19, slot: 'weapon', cls: 'knight', q: 4, st: { atk: 58 }, ex: { area: 10, sk_flame: 20 }, desc: '終焉・哥布林霸王的巨劍，劍身裂縫裡還流著熔岩般的怒火。' },
    g_staff4: { name: '血月祭司杖', li: 20, slot: 'weapon', cls: 'mage', q: 4, st: { atk: 57 }, ex: { cdr: 6, sk_chain: 20 }, desc: '杖頭的血色彎月會呼應雷雲，祭司用它召來血月。' },
    g_head4: { name: '哥布林王冠', li: 21, slot: 'head', q: 4, st: { hp: 30, def: 4 }, ex: { gold: 20, xp: 8 }, desc: '粗金打成、插著獠牙的王冠——王倒下之後，它就是你的了。' },
    g_hand5: { name: '霸王護手', li: 22, slot: 'hand', q: 5, st: { atk: 6 }, ex: { crit: 6 }, fx: 'king', desc: '霸王揮劍時戴的尖刺護手。斬下強敵的那一刻，它會燒起來。' },
    g_neck5: { name: '血月獠牙', li: 23, slot: 'neck', q: 5, st: {}, ex: { dmg: 10, critd: 25 }, fx: 'rage', desc: '嵌在黃金裡的赤紅獠牙，主人流的血越多，它越亢奮。' },
    g_legs5: { name: '霸王脛甲', li: 24, slot: 'legs', q: 5, st: { hp: 36, def: 5 }, ex: { spd: 5 }, fx: 'stomp', desc: '鑲金的重脛甲，落地的每一步都讓大地發顫。' },
    g_ring5: { name: '霸王印戒', li: 25, slot: 'ring', q: 5, st: { hp: 10 }, ex: { dmg: 10, crit: 4 }, fx: 'bolt', desc: '號令哥布林大軍的印戒，雷黃色的寶石裡困著一場風暴。' },
    // ───── 亡骨墓穴：不死與詛咒（生命、防禦、冷卻、冰凍、反傷）
    c_sword1: { name: '鏽蝕骨刃', li: 26, slot: 'weapon', cls: 'knight', q: 1, st: { atk: 13 }, desc: '磨尖的大腿骨配上生鏽的護手，骷髏兵的制式武器。' },
    c_staff1: { name: '朽骨法杖', li: 27, slot: 'weapon', cls: 'mage', q: 1, st: { atk: 12 }, ex: { area: 4 }, desc: '朽木杖身接著一截指骨，仍殘留著亡靈術的餘溫。' },
    c_belt1: { name: '裹屍布腰帶', li: 28, slot: 'belt', q: 1, st: { hp: 16 }, ex: { regen: 0.12 }, desc: '從古老裹屍布撕下的布條，纏在腰上竟有些安心。' },
    c_hand1: { name: '食屍鬼爪套', li: 29, slot: 'hand', q: 1, st: { atk: 3 }, ex: { lifek: 0.1, cdr: 2 }, desc: '食屍鬼的利爪做成的手套，嚐到血就會長回力氣。' },
    c_legs1: { name: '墓土護脛', li: 30, slot: 'legs', q: 1, st: { hp: 18, def: 1.5 }, desc: '沾滿墓土的鐵護脛，沉，但擋得住啃咬。' },
    c_ring1: { name: '白骨指環', li: 31, slot: 'ring', q: 1, st: { hp: 6 }, ex: { crit: 2 }, desc: '整塊白骨磨成的素戒，冰涼而堅硬。' },
    c_neck1: { name: '殘燭護符', li: 32, slot: 'neck', q: 1, st: { hp: 12 }, ex: { magnet: 15, cdr: 2 }, desc: '一小截不滅的殘燭，替你照出黑暗裡散落的東西。' },
    c_sword2: { name: '守衛重劍', li: 33, slot: 'weapon', cls: 'knight', q: 2, st: { atk: 23 }, ex: { boss: 8 }, desc: '墓穴守衛守了千年的重劍，專斬闖入的強者。' },
    c_staff2: { name: '亡靈術士之杖', li: 34, slot: 'weapon', cls: 'mage', q: 2, st: { atk: 22 }, ex: { sk_poison: 15 }, desc: '杖頭骷髏的眼窩冒著綠光，瘴氣聞之而來。' },
    c_body2k: { name: '墓穴守衛胸甲', li: 35, slot: 'body', cls: 'knight', q: 2, st: { hp: 36, def: 4.5 }, desc: '厚重的殉葬鐵甲，上頭的鏽比鐵還硬。' },
    c_body2m: { name: '亡靈術士長袍', li: 36, slot: 'body', cls: 'mage', q: 2, st: { hp: 24, def: 3 }, ex: { area: 6 }, desc: '暗紫長袍，下襬繡著擴張咒域的符文。' },
    c_neck2: { name: '冥燈護符', li: 37, slot: 'neck', q: 2, st: { hp: 16 }, ex: { cdr: 5 }, desc: '一盞小小的冥燈，照著它念咒特別順口。' },
    c_ring2: { name: '縛魂戒', li: 38, slot: 'ring', q: 2, st: {}, ex: { dmg: 5, chill: 12 }, desc: '纏著細鎖鏈的黑戒，被凍住的靈魂逃不出它的手心。' },
    c_head2: { name: '骷髏兵頭盔', li: 39, slot: 'head', q: 2, st: { hp: 22, def: 2.5 }, ex: { thorn: 3 }, desc: '帶刺的鐵盔，撞上來的東西會先痛。' },
    c_sword3: { name: '霜寒處刑劍', li: 40, slot: 'weapon', cls: 'knight', q: 3, st: { atk: 37 }, ex: { sk_kice: 15, chill: 12 }, desc: '結著千年寒霜的處刑大劍，凍住的脖子最好砍。' },
    c_staff3: { name: '冥魂法典杖', li: 41, slot: 'weapon', cls: 'mage', q: 3, st: { atk: 36 }, ex: { sk_hole: 15, sk_laser: 15 }, desc: '杖頭懸著一本自己翻頁的禁書，紫色魂火為它照明。' },
    c_head3: { name: '守衛長塔盔', li: 42, slot: 'head', q: 3, st: { hp: 30, def: 3.5 }, ex: { thorn: 6 }, desc: '墓穴守衛長的高塔盔，敲上去的東西都會被震回去。' },
    c_neck3: { name: '魂匣碎片', li: 43, slot: 'neck', q: 3, st: {}, ex: { dmg: 6, fury: 12, cdr: 4 }, desc: '擊碎魂匣時留下的晶片，裡頭的魂力還在翻湧。' },
    c_foot3: { name: '幽魂步履', li: 44, slot: 'foot', q: 3, st: { hp: 14, def: 1.5 }, ex: { spd: 5, dash: 12 }, desc: '半透明的靴子，穿上後連自己的腳步聲都聽不見。' },
    c_sword4: { name: '亡骨王劍', li: 45, slot: 'weapon', cls: 'knight', q: 4, st: { atk: 59 }, ex: { critd: 20 }, fx: 'corpse', desc: '以脊骨鑄成的王者之劍，死在它之下的亡骸會再炸開一次。' },
    c_staff4: { name: '巫妖王的冥魂杖', li: 46, slot: 'weapon', cls: 'mage', q: 4, st: { atk: 58 }, ex: { cdr: 8 }, fx: 'bone', desc: '骷髏手掌托著一團冥魂火，巫妖王用它號令萬骨。' },
    c_belt4: { name: '守衛長鎖鏈腰帶', li: 47, slot: 'belt', q: 4, st: { hp: 40 }, ex: { regen: 0.2 }, fx: 'nova', desc: '骷髏扣環的重鎖鏈，受到衝擊時會噴出墓穴的寒氣。' },
    c_head5: { name: '巫妖王冠', li: 48, slot: 'head', q: 5, st: { hp: 34, def: 5 }, ex: { cdr: 6 }, fx: 'soul', desc: '黃金與白骨交纏的王冠，每一個倒下的敵人都會成為它的祭品。' },
    c_hand5: { name: '冥魂法手', li: 49, slot: 'hand', q: 5, st: { atk: 6 }, ex: { cdr: 6, area: 8 }, fx: 'curse', desc: '燃著冥火的手套，被它碰過的敵人會從內側開始腐朽。' },
    c_body5k: { name: '亡骨君王鎧', li: 50, slot: 'body', cls: 'knight', q: 5, st: { hp: 48, def: 9 }, ex: { dr: 8 }, fx: 'undying', desc: '白骨與黃金鑄成的王鎧，穿著它的人，死神也得多敲一次門。' },
    c_body5m: { name: '亡骨君王袍', li: 51, slot: 'body', cls: 'mage', q: 5, st: { hp: 34, def: 7 }, ex: { cdr: 5, dr: 5 }, fx: 'undying', desc: '黑金王袍，織進了巫妖王一半的不死之力。' },
    c_ring5: { name: '永眠之戒', li: 52, slot: 'ring', q: 5, st: { hp: 20 }, ex: { dr: 4, regen: 0.3 }, fx: 'sshield', desc: '戒面是一隻闔上的眼。它睡著的時候，會有魂魄替你擋刀。' },
    // ───── v1.1.1 弓手與武士的副本武器（和騎士劍、法師杖同一套品質與攻擊力曲線：弓比照法杖、刀比照騎士劍；附加能力對應自己的技能）
    g_bow1: { name: '哥布林短弓', li: 79, slot: 'weapon', cls: 'archer', q: 1, st: { atk: 11 }, ex: { crit: 3 }, desc: '哥布林弓手用彎木和獸筋綁成的短弓，拉起來嘎吱作響，倒也射得準。' },
    g_bow2: { name: '血牙獵弓', li: 80, slot: 'weapon', cls: 'archer', q: 2, st: { atk: 21 }, ex: { crit: 5 }, desc: '弓臂兩端嵌著染血的獠牙，箭還沒離弦，獵物就先怕了。' },
    g_bow3: { name: '狂嵐獸角弓', li: 81, slot: 'weapon', cls: 'archer', q: 3, st: { atk: 36 }, ex: { boss: 12, sk_snipe: 15 }, desc: '用兩支巨獸彎角接成的反曲弓，專門射穿大傢伙的眼睛。' },
    g_bow4: { name: '血月長弓', li: 82, slot: 'weapon', cls: 'archer', q: 4, st: { atk: 57 }, ex: { cdr: 6, sk_rain: 20 }, desc: '霸王親衛的長弓，握把裡的血月寶石一亮，天上就下起箭雨。' },
    g_blade1: { name: '缺口彎刀', li: 83, slot: 'weapon', cls: 'swordsman', q: 1, st: { atk: 12 }, desc: '哥布林搶來又砍缺了的彎刀，刀柄纏著髒皮繩，揮起來倒很順手。' },
    g_blade2: { name: '血牙彎刀', li: 84, slot: 'weapon', cls: 'swordsman', q: 2, st: { atk: 22 }, ex: { critd: 15 }, desc: '刃口是一排鋸齒獠牙，劃開的傷口特別難癒合。' },
    g_blade3: { name: '狂嵐太刀', li: 85, slot: 'weapon', cls: 'swordsman', q: 3, st: { atk: 37 }, ex: { boss: 12, sk_iai: 15 }, desc: '刀身刻著旋風紋的長太刀，出鞘的一瞬間連風都會被斬斷。' },
    g_blade4: { name: '霸王斬月刀', li: 86, slot: 'weapon', cls: 'swordsman', q: 4, st: { atk: 58 }, ex: { area: 10, sk_sever: 20 }, desc: '新月形的巨刃，裂縫裡流著霸王的怒火，一刀能把夜空斬成兩半。' },
    c_bow1: { name: '朽骨弓', li: 87, slot: 'weapon', cls: 'archer', q: 1, st: { atk: 12 }, ex: { crit: 3 }, desc: '用發黃的腿骨和朽木拼成的弓，射出去的箭帶著墓土的味道。' },
    c_bow2: { name: '亡靈獵弓', li: 88, slot: 'weapon', cls: 'archer', q: 2, st: { atk: 22 }, ex: { sk_bomb: 15 }, desc: '握把上嵌著一顆小頭骨，弓弦在黑暗中泛著幽綠的光。' },
    c_bow3: { name: '霜魂弓', li: 89, slot: 'weapon', cls: 'archer', q: 3, st: { atk: 36 }, ex: { sk_frost: 15, chill: 12 }, desc: '千年寒霜凝成的長弓，被它射中的靈魂會先凍住，再碎掉。' },
    c_bow4: { name: '骨翼王弓', li: 90, slot: 'weapon', cls: 'archer', q: 4, st: { atk: 58 }, ex: { cdr: 8 }, fx: 'bone', desc: '巫妖王以骨翼製成的王弓，冥魂火化成的弓弦會自己射出骨矛。' },
    c_blade1: { name: '鏽蝕彎刀', li: 91, slot: 'weapon', cls: 'swordsman', q: 1, st: { atk: 13 }, desc: '骨柄配上鏽透的刀身，墓穴裡的骷髏劍客用它守了好幾百年。' },
    c_blade2: { name: '守墓人之刀', li: 92, slot: 'weapon', cls: 'swordsman', q: 2, st: { atk: 23 }, ex: { boss: 8 }, desc: '黑鐵打成的長刀，刀柄末端是一顆小骷髏，專斬闖進墓穴的強者。' },
    c_blade3: { name: '冥火太刀', li: 93, slot: 'weapon', cls: 'swordsman', q: 3, st: { atk: 37 }, ex: { sk_wave: 15, sk_thrust: 15 }, desc: '黑色刀身纏著紫色冥火，揮出的劍氣會在空中燒出一道裂痕。' },
    c_blade4: { name: '亡骨王刀', li: 94, slot: 'weapon', cls: 'swordsman', q: 4, st: { atk: 59 }, ex: { critd: 20 }, fx: 'corpse', desc: '以脊骨與黃金鑄成的王刀，死在它之下的亡骸會再炸開一次。' },
    // ───── 白色基礎裝備（每個副本都會掉）：木製（1 階）→ 皮革（2 階）。只有基礎能力，可以強化。
    // 武器四個職業各一把；防具（頭、衣服、手、褲子、腳、腰帶）全職業通用。掉落時只會掉目前職業穿得上的（見 wearOK）。
    w_sword1: { name: '木劍', li: 56, slot: 'weapon', cls: 'knight', q: 0, st: { atk: 4 }, desc: '新兵訓練場用的橡木劍。打不死人，但能讓哥布林痛得跳腳。' },
    w_sword2: { name: '皮柄鐵劍', li: 57, slot: 'weapon', cls: 'knight', q: 0, st: { atk: 6 }, desc: '村裡鐵匠的普通鐵劍，握柄纏著防滑的牛皮。' },
    w_staff1: { name: '木杖', li: 58, slot: 'weapon', cls: 'mage', q: 0, st: { atk: 4 }, desc: '一根削得筆直的樹枝。魔力的流向勉強算得上順暢。' },
    w_staff2: { name: '皮纏法杖', li: 59, slot: 'weapon', cls: 'mage', q: 0, st: { atk: 6 }, desc: '杖身纏著皮繩、頂端嵌了顆灰石，見習法師的標準配備。' },
    w_bow1: { name: '木弓', li: 60, slot: 'weapon', cls: 'archer', q: 0, st: { atk: 4 }, desc: '用一整根白蠟木彎成的短弓，射兔子剛好。' },
    w_bow2: { name: '皮握獵弓', li: 61, slot: 'weapon', cls: 'archer', q: 0, st: { atk: 6 }, desc: '握把纏著皮革的獵弓，拉得滿、放得穩。' },
    w_blade1: { name: '木刀', li: 62, slot: 'weapon', cls: 'swordsman', q: 0, st: { atk: 4 }, desc: '武士入門時每天揮一千次的木刀，刀身被手汗磨得發亮。' },
    w_blade2: { name: '皮柄彎刀', li: 63, slot: 'weapon', cls: 'swordsman', q: 0, st: { atk: 6 }, desc: '刀鞘與刀柄都包著皮革的輕彎刀，出鞘不帶聲響。' },
    w_head1: { name: '木片盔', li: 64, slot: 'head', q: 0, st: { hp: 8, def: 0.5 }, desc: '幾片木板用麻繩綁成的頭盔，至少擋得住落石。' },
    w_head2: { name: '皮帽', li: 65, slot: 'head', q: 0, st: { hp: 10, def: 1 }, desc: '縫線紮實的旅人皮帽，戴上去頗有冒險者的樣子。' },
    w_body1: { name: '木片甲', li: 66, slot: 'body', q: 0, st: { hp: 12, def: 1 }, desc: '布衣外頭綁上一排木片，聊勝於無的胸甲。' },
    w_body2: { name: '皮甲', li: 67, slot: 'body', q: 0, st: { hp: 18, def: 1.5 }, desc: '硝製過的牛皮甲，輕便又耐刮，冒險者的第一件護甲。' },
    w_hand1: { name: '木護腕', li: 68, slot: 'hand', q: 0, st: { atk: 1 }, desc: '綁在前臂的木片護腕，揮劍時手腕不容易扭到。' },
    w_hand2: { name: '皮手套', li: 69, slot: 'hand', q: 0, st: { atk: 2 }, ex: { cdr: 2 }, desc: '貼手的皮手套，握得住武器，就打得出力氣。' },
    w_legs1: { name: '木護膝褲', li: 70, slot: 'legs', q: 0, st: { hp: 8, def: 0.5 }, desc: '膝蓋綁了木片的布褲，跪下來撿金幣也不痛。' },
    w_legs2: { name: '皮褲', li: 71, slot: 'legs', q: 0, st: { hp: 12, def: 1 }, desc: '結實的皮長褲，草叢裡的荊棘刺不穿。' },
    w_foot1: { name: '木屐', li: 72, slot: 'foot', q: 0, st: { hp: 6, def: 0.5 }, ex: { spd: 2 }, desc: '喀啦喀啦響的木頭鞋。走路很吵，但很耐穿。' },
    w_foot2: { name: '皮靴', li: 73, slot: 'foot', q: 0, st: { hp: 9, def: 0.5 }, ex: { spd: 3 }, desc: '軟底皮靴，長途跋涉也不磨腳。' },
    w_belt1: { name: '麻繩腰帶', li: 74, slot: 'belt', q: 0, st: { hp: 6 }, ex: { regen: 0.05 }, desc: '麻繩配上木頭扣環，能掛一個水壺。' },
    w_belt2: { name: '皮腰帶', li: 75, slot: 'belt', q: 0, st: { hp: 10 }, ex: { regen: 0.08 }, desc: '鐵扣皮腰帶，掛得了錢袋，也掛得了短刀。' },
    // ───── v1.13.0 裝備池擴充（Beta）：補齊部位與職業缺口，同品質的裝備走不同的能力取向（不是上下位）。
    //   哥布林之夜＝進攻（暴擊、攻速、移速、對王）；亡骨墓穴＝生存與施法（生命、防禦、冷卻、鬥氣、回復、反傷、凍結）。
    //   aspd 攻擊速度（普攻與必殺技的出手頻率，game.js calcStats）：普攻流派的對應能力。sk_<技能>：補上沒有裝備對應的技能。
    //   這些裝備只出現在新規則的掉落池（dg.*.g2，見 CFG.gn），舊版用戶端的場次照舊用原本的池子。
    // 綠
    g_sword1b: { name: '掠奪者短劍', li: 98, slot: 'weapon', cls: 'knight', q: 1, st: { atk: 10 }, ex: { aspd: 4 }, desc: '從商隊護衛手上搶來的輕短劍，比闊劍輕得多，揮得也快得多。' },
    g_blade1b: { name: '獵頭木太刀', li: 99, slot: 'weapon', cls: 'swordsman', q: 1, st: { atk: 11 }, ex: { critd: 10 }, desc: '哥布林獵頭者削的硬木長刀，刀刃不利，打中要害卻能敲碎骨頭。' },
    g_body1: { name: '掠奪者鎖子衫', li: 100, slot: 'body', q: 1, st: { hp: 16, def: 1.5 }, ex: { crit: 2, spd: 2 }, desc: '用搶來的鐵環胡亂串成的鎖子衫，輕得能邊跑邊砍。' },
    g_legs1: { name: '疤兔皮短褲', li: 101, slot: 'legs', q: 1, st: { hp: 12, def: 1 }, ex: { spd: 3, dash: 5 }, desc: '疤兔毛皮縫的短褲，翻滾、閃躲都不卡腿。' },
    g_neck1: { name: '獸爪繩鍊', li: 102, slot: 'neck', q: 1, st: {}, ex: { crit: 2, critd: 8 }, desc: '一串野獸的利爪，哥布林相信它能讓刀子找到要害。' },
    c_staff1b: { name: '冥燭短杖', li: 103, slot: 'weapon', cls: 'mage', q: 1, st: { atk: 10 }, ex: { cdr: 3 }, desc: '頂端插著一截不滅殘燭的短杖，咒文念得比平常快半拍。' },
    c_bow1b: { name: '骨弦短弓', li: 104, slot: 'weapon', cls: 'archer', q: 1, st: { atk: 10 }, ex: { aspd: 4 }, desc: '以細骨當弓弦的輕弓，拉得淺、放得快。' },
    c_body1: { name: '裹屍麻衣', li: 105, slot: 'body', q: 1, st: { hp: 20, def: 2 }, ex: { regen: 0.1 }, desc: '一層又一層的裹屍布，厚得能擋下骷髏兵的鈍刀。' },
    c_head1: { name: '骷髏面罩', li: 106, slot: 'head', q: 1, st: { hp: 12, def: 1 }, ex: { magnet: 15, xp: 4 }, desc: '掏空的骷髏頭蓋骨，戴上後眼窩裡看得見散落的魂火。' },
    c_foot1: { name: '墓土短靴', li: 107, slot: 'foot', q: 1, st: { hp: 12, def: 1.5 }, ex: { thorn: 2 }, desc: '鞋頭包鐵的短靴，踢開撲上來的食屍鬼剛好。' },
    // 藍：弓手、武士的專屬衣服（各兩件，兩個副本各一）＋手套、鞋子、腰帶、頭盔、褲子
    g_body2a: { name: '獵手皮甲', li: 108, slot: 'body', cls: 'archer', q: 2, st: { hp: 26, def: 3 }, ex: { aspd: 4, sk_multi: 12 }, desc: '哥布林獵手隊長的皮甲，胸前的箭袋一次能抽出好幾支箭。' },
    g_body2s: { name: '赤牙胴丸', li: 109, slot: 'body', cls: 'swordsman', q: 2, st: { hp: 30, def: 3.5 }, ex: { critd: 12, sk_dance: 12 }, desc: '漆成赤紅的輕胴，綁繩上掛著獠牙，劍舞時會一起叮噹作響。' },
    g_hand2: { name: '掠奪者鐵手套', li: 110, slot: 'hand', q: 2, st: { atk: 4 }, ex: { crit: 4, aspd: 3 }, desc: '指節釘滿鐵刺的手套，哥布林掠奪者用它搶得又快又狠。' },
    g_foot2: { name: '狼騎兵長靴', li: 111, slot: 'foot', q: 2, st: { hp: 12, def: 1 }, ex: { spd: 5, dash: 6 }, desc: '狼騎兵的長靴，滾著灰狼毛，跑起來沒有聲音。' },
    g_belt2: { name: '戰利品皮帶', li: 112, slot: 'belt', q: 2, st: { hp: 16 }, ex: { fury: 8, gold: 8 }, desc: '扣環是一顆獸頭骨，打得越凶，掛上去的戰利品越多。' },
    g_head2: { name: '狼首戰盔', li: 113, slot: 'head', q: 2, st: { hp: 18, def: 2 }, ex: { crit: 3, boss: 5 }, desc: '打成狼頭形狀的鐵盔，戴著它衝向大傢伙時特別有膽。' },
    c_body2a: { name: '夜鴉斗篷', li: 114, slot: 'body', cls: 'archer', q: 2, st: { hp: 26, def: 3 }, ex: { cdr: 4, sk_gale: 12 }, desc: '墓穴守夜人的連帽斗篷，風從下襬灌進來，會捲成一道旋風。' },
    c_body2s: { name: '冥鐵胴甲', li: 115, slot: 'body', cls: 'swordsman', q: 2, st: { hp: 34, def: 4 }, ex: { lifek: 0.1, regen: 0.08 }, desc: '黑鐵鑄成的胴甲，每斬倒一個亡者，冰冷的甲片就暖一分。' },
    c_hand2: { name: '亡靈術士指套', li: 116, slot: 'hand', q: 2, st: { atk: 4 }, ex: { cdr: 4, fury: 6 }, desc: '指尖套著骨環的術士手套，結印時魔力不會漏掉。' },
    c_foot2: { name: '守墓人鐵靴', li: 117, slot: 'foot', q: 2, st: { hp: 16, def: 2 }, ex: { thorn: 3, regen: 0.06 }, desc: '鉚著小骷髏的鐵靴，踩過墓穴千年也沒有磨穿。' },
    c_belt2: { name: '縛屍鎖帶', li: 118, slot: 'belt', q: 2, st: { hp: 20, def: 1.5 }, ex: { regen: 0.12 }, desc: '捆過屍體的布帶浸過防腐香油，繫上後傷口不容易惡化。' },
    c_legs2: { name: '霜縛腿甲', li: 119, slot: 'legs', q: 2, st: { hp: 22, def: 3 }, ex: { chill: 8 }, desc: '結著白霜的鐵腿甲，踢中的敵人會慢上半拍。' },
    // 紫：衣服（近戰共用＝騎士款，武士可借穿；遠程共用＝法師款，弓手可借穿）、褲子、手套，以及頭、鞋、腰帶、項鍊、戒指的第二種取向
    g_body3k: { name: '狂戰士獸骨鎧', li: 120, slot: 'body', cls: 'knight', q: 3, st: { hp: 40, def: 5 }, ex: { crit: 4, aspd: 5 }, desc: '血月狂戰士披掛的獸骨重鎧，穿上的人只想往前衝。騎士與武士都能穿。' },
    g_body3m: { name: '血月祭袍', li: 121, slot: 'body', cls: 'mage', q: 3, st: { hp: 30, def: 4 }, ex: { crit: 4, aspd: 5 }, desc: '繡著血色彎月的祭司長袍，羽飾隨著詠唱的節奏抖動。法師與弓手都能穿。' },
    g_legs3: { name: '霸王親衛綁褲', li: 122, slot: 'legs', q: 3, st: { hp: 24, def: 3 }, ex: { spd: 5, aspd: 4 }, desc: '霸王親衛的紅黑綁褲，金扣一緊，腳步就跟著快起來。' },
    g_hand3: { name: '狂嵐獸爪套', li: 123, slot: 'hand', q: 3, st: { atk: 5 }, ex: { crit: 5, critd: 12 }, desc: '鍍金的獸爪手套，抓得住每一個破綻。' },
    g_head3: { name: '哥布林戰帥盔', li: 124, slot: 'head', q: 3, st: { hp: 28, def: 3 }, ex: { boss: 8, crit: 3 }, desc: '插著紅羽的牛角戰盔，只有帶兵獵過大傢伙的戰帥才配戴。' },
    g_neck3: { name: '霸王獠牙鍊', li: 125, slot: 'neck', q: 3, st: {}, ex: { crit: 4, critd: 18 }, desc: '霸王親手拔下的獠牙，磨得比刀還利。' },
    c_body3k: { name: '守衛長骨鎧', li: 126, slot: 'body', cls: 'knight', q: 3, st: { hp: 46, def: 6 }, ex: { thorn: 5, sk_judge: 12 }, desc: '肋骨紋樣的象牙重鎧，聖光打在上頭會加倍反射。騎士與武士都能穿。' },
    c_body3m: { name: '冥魂術士法袍', li: 127, slot: 'body', cls: 'mage', q: 3, st: { hp: 32, def: 4 }, ex: { cdr: 5, sk_ice: 12 }, desc: '紫黑法袍，袍角永遠結著一層霜，冰刺會從腳下自己長出來。法師與弓手都能穿。' },
    c_legs3: { name: '骨鐵重脛甲', li: 128, slot: 'legs', q: 3, st: { hp: 32, def: 4 }, ex: { regen: 0.15, thorn: 4 }, desc: '膝上長著骨刺的重脛甲，撲上來的亡者先被刺穿。' },
    c_hand3: { name: '冥火術士手套', li: 129, slot: 'hand', q: 3, st: { atk: 5 }, ex: { cdr: 5, fury: 10 }, desc: '燃著紫色冥火的手套，每一道咒文都在替下一道蓄力。' },
    c_foot3b: { name: '霜骨戰靴', li: 130, slot: 'foot', q: 3, st: { hp: 20, def: 2.5 }, ex: { regen: 0.12, chill: 8 }, desc: '白骨與寒鐵打成的戰靴，站過的地方都會留下一層霜。' },
    c_belt3: { name: '冥鎖魂帶', li: 131, slot: 'belt', q: 3, st: { hp: 30 }, ex: { dr: 3, regen: 0.1 }, desc: '骷髏扣環鎖著一縷殘魂，替主人擋下一部分的痛。' },
    c_ring3: { name: '冥河封魂戒', li: 132, slot: 'ring', q: 3, st: { hp: 12 }, ex: { cdr: 4, chill: 10 }, desc: '暗色戒台上的綠石封著冥河的水，摸起來冰得發疼。' },
    // 紅：補齊部位（每個副本 4 件非武器：哥布林 頭・手・鞋・戒指，墓穴 腰帶・衣服・褲子・項鍊）
    g_hand4: { name: '霸王戰爪', li: 133, slot: 'hand', q: 4, st: { atk: 8 }, ex: { crit: 6, aspd: 6 }, desc: '霸王近衛的尖刺金爪，揮得越快，裂開的傷口越多。' },
    g_foot4: { name: '霸王疾行靴', li: 134, slot: 'foot', q: 4, st: { hp: 20, def: 2.5 }, ex: { spd: 8, dash: 15 }, desc: '鑲著血紅寶石的翼飾戰靴，霸王的傳令兵穿著它一夜跑遍整片草原。' },
    g_ring4: { name: '血月掠奪戒', li: 135, slot: 'ring', q: 4, st: { hp: 10 }, ex: { dmg: 8, critd: 20 }, desc: '新月形的紅寶石戒指，在血月下會滲出光來。' },
    c_body4: { name: '巫妖王的冥魂披風', li: 136, slot: 'body', q: 4, st: { hp: 44, def: 6 }, ex: { cdr: 6, fury: 15 }, desc: '襯著冥魂火的破舊黑披風，巫妖王披著它看過一千年的死亡。所有職業都能穿。' },
    c_legs4: { name: '亡骨君王脛甲', li: 137, slot: 'legs', q: 4, st: { hp: 40, def: 5 }, ex: { dr: 4, regen: 0.2 }, desc: '黑金脛甲，膝甲上的骷髏睜著紫色的眼睛。' },
    c_neck4: { name: '巫妖王的魂匣', li: 138, slot: 'neck', q: 4, st: { hp: 20 }, ex: { dmg: 8, cdr: 5 }, desc: '一只小小的黑匣，裡頭的魂晶還在跳動——巫妖王的不死，有一部分就封在這裡。' },
    // ───── 第三章〈失落的王城〉（2026-12-13 Beta）：王城的通用裝備＋二轉專屬裝備（藍色以上）。
    //   數值：同品質比前兩章高約 8%（藍武 25、紫武 40、紅武 62～64），留給三轉、四轉的副本繼續往上；附加能力偏向二轉技能（sk_<二轉技能>）。
    //   cls ＋ adv：該一轉職業的「二轉職業」才能穿（例如騎士二轉＝聖騎士、闇騎士；借穿規則照舊：武士二轉可穿騎士二轉的衣服）；
    //   cls 寫二轉職業本身（paladin…）＝只有那個二轉職業能穿（紅色專武）。一轉玩家撿到可以賣、擺攤，穿不上。
    // 綠（通用）
    k_head1: { name: '詛咒步兵盔', li: 139, slot: 'head', q: 1, st: { hp: 14, def: 1.5 }, ex: { thorn: 2 }, desc: '王城步兵的制式鐵盔，內襯還留著百年前的名字。' },
    k_hand1: { name: '弩手皮護手', li: 140, slot: 'hand', q: 1, st: { atk: 3 }, ex: { aspd: 2, crit: 1 }, desc: '上弦磨出凹痕的皮護手，扣下扳機的手指不會發抖。' },
    k_foot1: { name: '槍兵行軍靴', li: 141, slot: 'foot', q: 1, st: { hp: 10, def: 1 }, ex: { spd: 4, dash: 4 }, desc: '鞋底釘著鐵片的行軍靴，衝鋒時踩得出火花。' },
    // 藍（通用）
    k_belt2: { name: '軍團武裝帶', li: 142, slot: 'belt', q: 2, st: { hp: 20 }, ex: { fury: 8, dr: 2 }, desc: '掛滿彈袋與短刀的寬皮帶，繫緊了就像回到列隊的那一天。' },
    k_legs2: { name: '盾衛鐵腿甲', li: 143, slot: 'legs', q: 2, st: { hp: 24, def: 3 }, ex: { dr: 2 }, desc: '皇家盾衛的重腿甲，站穩了，連處刑人的斧頭都推不動。' },
    k_neck2: { name: '褪色軍旗徽章', li: 144, slot: 'neck', q: 2, st: {}, ex: { dmg: 5, aspd: 3 }, desc: '從詛咒旗手的旗面剪下的徽章，戰鼓聲好像還在耳邊。' },
    // 藍（二轉專屬：各一轉職業的二轉都能用）
    k_sword2: { name: '王城騎士長劍', li: 145, slot: 'weapon', cls: 'knight', adv: 1, q: 2, st: { atk: 25 }, ex: { aspd: 4, boss: 5 }, desc: '王國騎士團的制式長劍。只有走上誓約或深淵之路的騎士，才握得住它的重量。' },
    k_staff2: { name: '宮廷術士法杖', li: 146, slot: 'weapon', cls: 'mage', adv: 1, q: 2, st: { atk: 24 }, ex: { cdr: 5, area: 4 }, desc: '宮廷術士的白銀法杖，杖頭的寶石只回應已經覺醒的魔力。' },
    k_bow2: { name: '王城長弓', li: 147, slot: 'weapon', cls: 'archer', adv: 1, q: 2, st: { atk: 24 }, ex: { crit: 4, aspd: 3 }, desc: '城牆守備隊的紫杉長弓，拉滿要的不只是力氣。' },
    k_blade2: { name: '近衛太刀', li: 148, slot: 'weapon', cls: 'swordsman', adv: 1, q: 2, st: { atk: 25 }, ex: { critd: 15 }, desc: '近衛武士的佩刀，刀鐔刻著王家的紋章，出鞘時會輕輕鳴響。' },
    // 紫（通用）
    k_head3: { name: '皇家近衛盔', li: 149, slot: 'head', q: 3, st: { hp: 32, def: 3.5 }, ex: { dr: 3, boss: 6 }, desc: '插著褪色紅羽的高盔，近衛隊長戴著它守在王座前，直到最後一刻。' },
    k_ring3: { name: '處刑人的血戒', li: 150, slot: 'ring', q: 3, st: { hp: 10 }, ex: { critd: 18, boss: 8 }, desc: '處刑人每砍下一顆頭，就在戒圈上刻一道痕。戒圈已經刻滿了。' },
    k_hand3: { name: '王城槍術護手', li: 151, slot: 'hand', q: 3, st: { atk: 6 }, ex: { crit: 4, aspd: 5 }, desc: '突擊槍兵隊長的鐵護手，掌心的握痕和槍桿完全吻合。' },
    // 紫（二轉專屬）
    k_sword3: { name: '誓約騎士劍', li: 152, slot: 'weapon', cls: 'knight', adv: 1, q: 3, st: { atk: 40 }, ex: { boss: 10, dr: 3 }, desc: '騎士團長立誓時所持的劍，劍身上的誓詞在詛咒裡依然發亮。' },
    k_staff3: { name: '王室秘法杖', li: 153, slot: 'weapon', cls: 'mage', adv: 1, q: 3, st: { atk: 39 }, ex: { cdr: 6, dmg: 4 }, desc: '王室首席術士的法杖，封著一顆還在跳動的星辰碎片。' },
    k_bow3: { name: '鷹衛長弓', li: 154, slot: 'weapon', cls: 'archer', adv: 1, q: 3, st: { atk: 39 }, ex: { crit: 5, aspd: 5 }, desc: '王城鷹衛隊長的反曲長弓，弓臂兩端鑲著鷹爪。' },
    k_blade3: { name: '斷罪太刀', li: 155, slot: 'weapon', cls: 'swordsman', adv: 1, q: 3, st: { atk: 40 }, ex: { critd: 18, boss: 8 }, desc: '王國用來斬斷叛徒的長刀。刀身沒有刃紋，只有一行罪名。' },
    k_body3k: { name: '誓約騎士鎧', li: 156, slot: 'body', cls: 'knight', adv: 1, q: 3, st: { hp: 50, def: 6.5 }, ex: { dr: 4 }, desc: '騎士團長的白金重鎧，胸甲上的獅紋被冥火燒黑了一半。騎士與武士的二轉都能穿。' },
    k_body3m: { name: '宮廷大法師袍', li: 157, slot: 'body', cls: 'mage', adv: 1, q: 3, st: { hp: 36, def: 4.5 }, ex: { cdr: 6, dr: 2 }, desc: '繡滿星圖的深藍長袍，宮廷大法師在王國淪陷那夜穿的就是它。法師與弓手的二轉都能穿。' },
    // 紅（通用）
    k_neck4: { name: '墮落王冠碎片', li: 158, slot: 'neck', q: 4, st: { hp: 20 }, ex: { dmg: 9, cdr: 5 }, desc: '詛咒王冠崩落的一角。握著它的時候，會聽見遠方的加冕鐘聲。' },
    k_ring4: { name: '王國印璽戒', li: 159, slot: 'ring', q: 4, st: { hp: 14 }, ex: { dmg: 8, crit: 5 }, desc: '蓋過無數詔書的國王印戒。王國已經不在了，它的命令還在。' },
    k_foot4: { name: '王之凱旋靴', li: 160, slot: 'foot', q: 4, st: { hp: 24, def: 3 }, ex: { spd: 8, dr: 3 }, desc: '國王凱旋遊行時穿的金邊戰靴，走過的地方，士兵會自動讓路。' },
    // 紅（二轉職業專屬武器：每個二轉職業一把，附加自己的技能加成）
    k_pal4: { name: '晨曦誓劍', li: 161, slot: 'weapon', cls: 'paladin', q: 4, st: { atk: 63 }, ex: { sk_hsword: 20, sk_sanct: 20 }, desc: '第一代聖騎士的佩劍。王城陷落時，它是唯一沒有被詛咒染黑的東西。聖騎士專用。' },
    k_dk4: { name: '暗月血契劍', li: 162, slot: 'weapon', cls: 'darkknight', q: 4, st: { atk: 64 }, ex: { sk_rend: 20, sk_reap: 20 }, desc: '和墮落之王立下血契的騎士所持的大劍，劍脊裡流著不屬於任何人的血。闇騎士專用。' },
    k_am4: { name: '元素王笏', li: 163, slot: 'weapon', cls: 'archmage', q: 4, st: { atk: 62 }, ex: { sk_atorn: 20, sk_astar: 20 }, desc: '國王加冕時手持的權杖，三顆寶石分別封著火、冰、雷。魔導士專用。' },
    k_wl4: { name: '魂鎖冥杖', li: 164, slot: 'weapon', cls: 'warlock', q: 4, st: { atk: 62 }, ex: { sk_wplague: 20, sk_writual: 20 }, desc: '處刑場的鎖鏈熔鑄成的法杖，被它鎖住的靈魂，連死亡都帶不走。咒術師專用。' },
    k_cl4: { name: '天籟聖杖', li: 165, slot: 'weapon', cls: 'cleric', q: 4, st: { atk: 62 }, ex: { sk_cspirit: 20, sk_clotus: 20 }, desc: '王城大教堂的聖杖，杖頂的銀鈴在詛咒之中仍然奏著讚歌。聖靈使專用。' },
    k_ss4: { name: '鷹眼天穹弓', li: 166, slot: 'weapon', cls: 'sharpshooter', q: 4, st: { atk: 62 }, ex: { sk_sseek: 20, sk_sdead: 20 }, desc: '王國首席射手的長弓，據說能從城牆上射落三里外敵將的頭盔羽飾。神射手專用。' },
    k_ba4: { name: '荊棘血獄弓', li: 167, slot: 'weapon', cls: 'bloodarcher', q: 4, st: { atk: 62 }, ex: { sk_bchain: 20, sk_bcomet: 20 }, desc: '弓臂纏著會吸血的荊棘，拉弓的手越痛，箭就越致命。血弓使專用。' },
    k_ks4: { name: '明鏡無想刀', li: 168, slot: 'weapon', cls: 'kensei', q: 4, st: { atk: 63 }, ex: { sk_kflow: 20, sk_kghost: 20 }, desc: '刀身清澈得像一面鏡子，握刀的人看得見對手下一刀的影子。劍豪專用。' },
    k_as4: { name: '業火修羅刀', li: 169, slot: 'weapon', cls: 'asura', q: 4, st: { atk: 64 }, ex: { sk_rsix: 20, sk_rdemon: 20 }, desc: '在處刑場的業火裡淬了一百年的長刀，每一次揮砍都在燃燒持有者的殺意。修羅專用。' },
    // ───── 第四章〈凜冬熔爐〉（2026-12-22 Beta）：凜冬熔爐的通用裝備＋二轉專屬裝備。
    //   數值：同品質比第三章再高約 8%（藍武 26～27、紫武 42～43、紅武 67～69），延續每章 +8% 的節奏。
    //   fres（寒氣抗性 %）：減少在凜冬熔爐累積的寒氣——只在這一章有用的「降低打寶成本」型屬性，不提高其他副本的戰力上限。
    //   套裝「凜冬熔爐」：同時穿戴的 f_ 裝備件數 2／4／6 件 → 寒氣抗性 +20%／最大生命 +4%／擊敗精英或首領後 8 秒內傷害 +8%（FSET，見 game.js 的 calcStats）。
    //   紅色二轉專武強化「自己職業另外兩招」（第三章專武強化的是另一組），並帶 fx 'ffire'（霜火共鳴）。
    // 綠（通用）
    f_head1: { name: '掠奪者角盔', li: 170, slot: 'head', q: 1, st: { hp: 15, def: 1.6 }, ex: { fres: 10 }, desc: '北地掠奪者的雙角鐵盔，內襯塞滿了羊毛，暴風雪裡也不會凍僵耳朵。' },
    f_hand1: { name: '狼人爪套', li: 171, slot: 'hand', q: 1, st: { atk: 3 }, ex: { aspd: 2, fres: 8 }, desc: '用霜牙狼人的爪子縫成的手套，抓過的地方會結一層薄霜。' },
    f_foot1: { name: '雪原獵靴', li: 172, slot: 'foot', q: 1, st: { hp: 11, def: 1.1 }, ex: { spd: 4, fres: 8 }, desc: '鞋底綁著骨釘的獵靴，在冰湖上奔跑也不會滑倒。' },
    // 藍（通用）
    f_belt2: { name: '熔岩彈帶', li: 173, slot: 'belt', q: 2, st: { hp: 22 }, ex: { fury: 8, fres: 10 }, desc: '投彈手的寬皮帶，彈袋裡的熔岩還有餘溫，貼在腰上暖烘烘的。' },
    f_legs2: { name: '冰甲巨魔腿甲', li: 174, slot: 'legs', q: 2, st: { hp: 26, def: 3.2 }, ex: { dr: 2, fres: 8 }, desc: '從冰甲巨魔身上剝下的冰甲片，鍛進了鐵腿甲裡，永遠不會融化。' },
    f_neck2: { name: '薩滿冰晶墜', li: 175, slot: 'neck', q: 2, st: {}, ex: { dmg: 5, fres: 12 }, desc: '霜咒薩滿的冰晶項墜，對著月光看，裡頭有一圈轉動的符文。' },
    // 藍（二轉專屬：各一轉職業的二轉都能用）
    f_sword2: { name: '霜鍛騎士劍', li: 176, slot: 'weapon', cls: 'knight', adv: 1, q: 2, st: { atk: 27 }, ex: { aspd: 4, boss: 6 }, desc: '在冰原上淬火的騎士劍，劍身冷得會冒白煙。只有完成二轉的騎士握得住。' },
    f_staff2: { name: '冰晶法杖', li: 177, slot: 'weapon', cls: 'mage', adv: 1, q: 2, st: { atk: 26 }, ex: { cdr: 5, area: 5 }, desc: '杖頭嵌著一整塊永凍冰晶，魔力流過時會發出細細的鈴聲。' },
    f_bow2: { name: '狼骨長弓', li: 178, slot: 'weapon', cls: 'archer', adv: 1, q: 2, st: { atk: 26 }, ex: { crit: 4, aspd: 4 }, desc: '以霜牙狼人的腿骨做弓臂，拉滿時會傳出一聲低低的狼嚎。' },
    f_blade2: { name: '寒鐵太刀', li: 179, slot: 'weapon', cls: 'swordsman', adv: 1, q: 2, st: { atk: 27 }, ex: { critd: 16 }, desc: '北地寒鐵打成的太刀，刀刃上的冰紋會隨著殺氣慢慢擴散。' },
    // 紫（通用）
    f_head3: { name: '獵首者狼首盔', li: 180, slot: 'head', q: 3, st: { hp: 34, def: 3.8 }, ex: { dr: 3, fres: 15 }, desc: '凜冬獵首者親手獵下的白狼頭顱，戴上它，暴風雪會替你讓路。' },
    f_ring3: { name: '熔爐火種戒', li: 181, slot: 'ring', q: 3, st: { hp: 11 }, ex: { critd: 18, boss: 8 }, desc: '戒台上封著一粒熔爐的火種，冰天雪地裡也燒得通紅。' },
    f_hand3: { name: '巨人鍛工手套', li: 182, slot: 'hand', q: 3, st: { atk: 6.5 }, ex: { crit: 4, aspd: 5 }, desc: '巨人鍛工的厚皮手套，掌心燒出了鐵鎚握柄的形狀。' },
    // 紫（二轉專屬）
    f_sword3: { name: '熔心鍛劍', li: 183, slot: 'weapon', cls: 'knight', adv: 1, q: 3, st: { atk: 43 }, ex: { boss: 10, dr: 3 }, desc: '在巨人的熔爐裡重鍛過的騎士劍，劍脊裡流著一道不會冷卻的熔岩。' },
    f_staff3: { name: '極光法杖', li: 184, slot: 'weapon', cls: 'mage', adv: 1, q: 3, st: { atk: 42 }, ex: { cdr: 6, dmg: 4 }, desc: '杖身纏著一縷極光，詠唱時會在頭頂鋪開一片綠色的天幕。' },
    f_bow3: { name: '凜冬獵首長弓', li: 185, slot: 'weapon', cls: 'archer', adv: 1, q: 3, st: { atk: 42 }, ex: { crit: 5, aspd: 5 }, desc: '凜冬獵首者年輕時用的長弓，後來她改用冰矛，因為弓已經殺不夠快了。' },
    f_blade3: { name: '霜火太刀', li: 186, slot: 'weapon', cls: 'swordsman', adv: 1, q: 3, st: { atk: 43 }, ex: { critd: 18, boss: 8 }, desc: '一半結霜、一半燒紅的太刀，冷與熱在刀身上爭鬥，從來沒有分出勝負。' },
    f_body3k: { name: '巨人鍛甲', li: 187, slot: 'body', cls: 'knight', adv: 1, q: 3, st: { hp: 54, def: 7 }, ex: { dr: 4, fres: 15 }, desc: '巨人鍛工替人類戰士打的重甲，對巨人來說只是一片護腕。騎士與武士的二轉都能穿。' },
    f_body3m: { name: '極光長袍', li: 188, slot: 'body', cls: 'mage', adv: 1, q: 3, st: { hp: 39, def: 4.9 }, ex: { cdr: 6, fres: 15 }, desc: '用極光織成的長袍，穿著它站在冰原上，寒氣會繞道而行。法師與弓手的二轉都能穿。' },
    // 紅（通用）
    f_neck4: { name: '熔心碎片', li: 189, slot: 'neck', q: 4, st: { hp: 22 }, ex: { dmg: 10, cdr: 5 }, desc: '熔心巨人胸口剝落的一塊熔爐碎片，握在手裡，像握著一顆還在跳動的心臟。' },
    f_ring4: { name: '凜冬王印', li: 190, slot: 'ring', q: 4, st: { hp: 15 }, ex: { dmg: 9, crit: 5 }, desc: '巨人王統治冰原時用的印戒。王冠是在這裡鍛造的，這枚戒指也是。' },
    f_foot4: { name: '霜火巨人靴', li: 191, slot: 'foot', q: 4, st: { hp: 26, def: 3.2 }, ex: { spd: 8, fres: 20 }, desc: '左腳結冰、右腳冒火的戰靴，走過的雪地會留下一串冒著白煙的腳印。' },
    // 紅（二轉職業專屬武器：每個二轉職業一把，強化自己職業另外兩招——和第三章的專武是不同的組合）
    f_pal4: { name: '凜冬誓約聖劍', li: 192, slot: 'weapon', cls: 'paladin', q: 4, st: { atk: 68 }, ex: { sk_aegis: 20, sk_lance: 20 }, fx: 'ffire', desc: '冰封了千年的聖劍，劍身裡的晨光從來沒有熄滅。聖騎士專用。' },
    f_dk4: { name: '熔心噬魂劍', li: 193, slot: 'weapon', cls: 'darkknight', q: 4, st: { atk: 69 }, ex: { sk_grasp: 20, sk_doom: 20 }, fx: 'ffire', desc: '劍心嵌著一塊熔爐碎片，越是飲血，越是灼熱。闇騎士專用。' },
    f_am4: { name: '霜炎雙極杖', li: 194, slot: 'weapon', cls: 'archmage', q: 4, st: { atk: 67 }, ex: { sk_azero: 20, sk_athun: 20 }, fx: 'ffire', desc: '杖的一端是永凍之冰，另一端是熔爐之火，中間鎖著一道雷。魔導士專用。' },
    f_wl4: { name: '永凍咒骨杖', li: 195, slot: 'weapon', cls: 'warlock', q: 4, st: { atk: 67 }, ex: { sk_wsoul: 20, sk_wmark: 20 }, fx: 'ffire', desc: '凍死在冰原上的咒術師留下的骨杖，杖裡的怨靈至今還在找回家的路。咒術師專用。' },
    f_cl4: { name: '極光聖鈴杖', li: 196, slot: 'weapon', cls: 'cleric', q: 4, st: { atk: 67 }, ex: { sk_chymn: 20, sk_cnova: 20 }, fx: 'ffire', desc: '掛著冰晶銀鈴的聖杖，搖響時，極光會跟著聖歌一起降下。聖靈使專用。' },
    f_ss4: { name: '凜冬獵神弓', li: 197, slot: 'weapon', cls: 'sharpshooter', q: 4, st: { atk: 67 }, ex: { sk_sric: 20, sk_sphantom: 20 }, fx: 'ffire', desc: '射出的箭會在冰面上彈跳，獵首者說這把弓「比狼群還會包抄」。神射手專用。' },
    f_ba4: { name: '冰棘血誓弓', li: 198, slot: 'weapon', cls: 'bloodarcher', q: 4, st: { atk: 67 }, ex: { sk_brecall: 20, sk_bsac: 20 }, fx: 'ffire', desc: '弓弦結滿血色的冰棘，每射一箭，冰棘就往手心多扎一分。血弓使專用。' },
    f_ks4: { name: '雪月燕返刀', li: 199, slot: 'weapon', cls: 'kensei', q: 4, st: { atk: 68 }, ex: { sk_kswallow: 20, sk_kiron: 20 }, fx: 'ffire', desc: '刀身映著雪與月，揮刀時看起來像是同時斬了兩次。劍豪專用。' },
    f_as4: { name: '熔爐修羅刀', li: 200, slot: 'weapon', cls: 'asura', q: 4, st: { atk: 69 }, ex: { sk_rroar: 20, sk_rfield: 20 }, fx: 'ffire', desc: '在巨人的熔爐裡燒了三天三夜的長刀，刀身比鐵砧還燙。修羅專用。' }
}
// v1.13.0 新增的裝備（照 GEAR 的順序）。CFG.gn 與舊版用戶端的相容保護都用這份清單
const GEAR_NEW = Object.keys(GEAR).slice(Object.keys(GEAR).indexOf('g_sword1b'), Object.keys(GEAR).indexOf('k_head1'))
// 第三章〈失落的王城〉的裝備（Beta 測試中：CFG.kn，見下方與 tools/gen-loot-sql.mjs）
const GEAR_K = Object.keys(GEAR).filter((k) => k.startsWith('k_'))
// 第四章〈凜冬熔爐〉的裝備（Beta 測試中：CFG.fn，見下方與 tools/gen-loot-sql.mjs）
const GEAR_F = Object.keys(GEAR).filter((k) => k.startsWith('f_'))
// 新道具
const MISC = {
    purse2: { name: '大金幣袋', li: 53, use: 'gold', v: 1000, q: 2, stack: 99, desc: '塞得鼓鼓的大錢袋。使用後獲得 1000 金幣。' },
    jobbook: { name: '勇者手記', li: 54, use: 'jobxp', v: 300, q: 2, stack: 99, desc: '前人留下的討伐筆記。使用後，目前的職業獲得 JOB 經驗。' },
    // v1.4.0 回溯沙漏：全職業 JOB 重置（伺服器 use_jobreset），累積的 JOB 經驗換成勇者手記。只由 GM 信件發放
    jobreset: { name: '回溯沙漏', li: 95, use: 'jobreset', q: 3, stack: 99, desc: '王國大書庫的時之賢者留下的沙漏。倒轉之後，所有職業的修行都會回到起點，一路累積的歷練化為一本本勇者手記，讓你重新選擇要走的路。只能在城鎮使用。' },
    // 治癒藥水（莉娜的道具商店販售）：帶在背包裡出征，戰鬥中依「設定 → 自動喝水」自動使用。恢復量與價格在 CFG.pot
    pot_r: { name: '紅色治癒藥水', li: 76, use: 'potion', q: 0, stack: 999, desc: '最常見的治癒藥水，一口恢復少量生命。放在背包裡出征，戰鬥中會依照「設定」裡的自動喝水條件自動使用。' },
    pot_o: { name: '橙色治癒藥水', li: 77, use: 'potion', q: 1, stack: 999, desc: '濃縮過的治癒藥水，恢復量是紅色的兩倍，價格也更高。放在背包裡出征，戰鬥中會依照「設定」裡的自動喝水條件自動使用。' },
    pot_w: { name: '白色治癒藥水', li: 78, use: 'potion', q: 2, stack: 999, desc: '高純度的治癒藥水，危急時一口就能拉回大量生命，但每一點生命的代價最高。放在背包裡出征，戰鬥中會依照「設定」裡的自動喝水條件自動使用。' }
}
const SELL = [5, 20, 50, 120, 300, 800] // 各品質裝備賣給商人的價格（v1.0.2 以前；v1.0.3 公開後由 SELL2 取代）
// v1.0.3 裝備商人班洛的收購價（2026-12 使用者指定）：白 50（皮製白裝 200）、綠 1200、藍 3200、紫 8800、紅 22000、金 100000。
//   公開前只在 shop_sell（測試玩家）使用；town.on = 'all' 之後 items[k].sell 也改用這份（背包滿自動賣出、存檔檢查的總值都跟著換）。
const SELL2 = [50, 1200, 3200, 8800, 22000, 100000], SELL2_LEATHER = 200
const sell2Of = (k, I) => (I.q === 0 && /^w_.+2$/.test(k) ? SELL2_LEATHER : SELL2[I.q])
const W = (o) => Object.entries(o) // { key: 權重 } → [[key, 權重]]
// ───── 伺服器也會用到的設定（純資料，會原封不動存成 JSON）
const CFG = {
    v: 19, // v19（v1.12.0，2026-12-10 公開）：哥布林之夜的新節奏規則 dg.goblin.p2（2:30 小王、5:00 終局王），掉落機率與獎勵都沒有改。v18（v1.2.0，2026-12-07 公開）：強化石第二次下修（王不再掉強化石，sc／se 降低）。v17（Beta，2026-12-07）：JOB 難度與章節收益（job.kill.mob、job.clear、dg.jm）、強化石產量下修（sc／se／sb）。v16（Beta，副本節奏加速）：終局王 6:00、出怪模型壓縮（dg.kt／lt／es／ee／ef／ew）。v15（v1.1.1，2026-12-07 公開）：弓手與武士的副本武器加進掉落池
    // 目前開放的最高品質（4 = 紅）。金裝（5）暫時封鎖：不會掉落、不會出現在轉盤，討伐委託也不列出；資料、圖片、特殊能力都保留。
    // 重新開放金裝：把 qmax 改成 5、在 pl 與討伐寶箱的金色欄填上機率，重跑 gen-loot-sql.mjs 並執行 loot.sql。
    qmax: 4,
    // ───── 各章節副本的掉落品質範圍（2026-12-21 使用者確立，所有章節同一套）：qr[難度] = [最低品質, 最高品質]
    //   普通 白～藍、困難 綠～紫、地獄 藍～紅。精英、王、終局王、討伐寶箱（小瑪莉）的裝備都在這個範圍內；超出的品質一律算沒掉（機率不轉給其他品質）。
    //   tblOf／makeBoard 依它截掉（顯示、本機擲骰）；tools/gen-loot-sql.mjs 產生伺服器設定前檢查每個副本的表，有超出範圍的就拒絕產生（伺服器擲骰只讀設定，所以設定本身不能違規）。
    //   團本、世界 BOSS 不是章節副本，不受這條規則限制。
    qr: [[0, 2], [1, 3], [2, 4]],
    // ───── 裝備掉落（v1.0.3，2026-12-06 使用者定案；同日第二版全面調降機率，掉落池與來源不變）：三種來源各有自己的品質範圍與掉落池
    //   精英：基礎裝備（白、綠）＋少數藍色飾品，和強化石。　王（第一隻王：正式 v15 在 5:00、v16 在 3:00；地獄終局時另一隻也算）：較稀有的裝備與王專屬裝備。
    //   終局王：副本最高價值的裝備＋討伐寶箱（小瑪莉）。
    // 每打倒一隻擲一次，一次最多一件。表[難度] = [白, 綠, 藍, 紫, 紅, 金] 的實際掉落機率（%），剩下的就是沒掉裝備。
    // 抽中品質後只從「這個來源的掉落池」抽同品質的裝備（nofb：池裡沒有這個品質就不掉，不會從整個副本補抽——王專屬裝備不會從精英身上掉出來）。
    // 白裝（基礎裝備）不在掉落池裡：從全部白裝裡只抽「這場的職業穿得上的」（wearOK）。有色裝備不分職業。一般怪物不掉裝備。
    //   品質範圍　普通：精英 白綠、王 綠藍、終局王 綠藍　困難：精英 綠藍、王 綠藍紫、終局王 藍紫　地獄：精英 藍、王 藍紫、終局王 藍紫紅（整體規則見 qr）
    // 完整通關每場有色裝備期望（小瑪莉轉 1 次）約 普通 0.17、困難 0.20、地獄 0.21 件（每小時約 0.9／1.0／1.1 件）；精英與王的判定次數由伺服器依出怪規則驗證（kmax、ef、ew）。
    pe: [[10, 1, 0, 0, 0, 0], [0, 0.3, 0.05, 0, 0, 0], [0, 0, 0.1, 0, 0, 0]], // 精英（2026-12-21：困難的白裝 2% 拿掉，符合 qr 的困難 綠～紫；綠、藍不變）
    // v16（Beta，副本節奏加速 2026-12-07）：一場變短、每小時場數變多（機器人估計 困難 ×1.6、地獄 ×1.2～1.3，真人預估 ×1.6～1.7），
    //   紫、紅的「每小時」產量會跟著場數變多。只調王與終局王的紫、紅（v15：王 困難紫 0.2／地獄紫 0.5；終局王 困難紫 0.5／地獄紫 1、紅 0.2），
    //   每次通關（含小瑪莉 1.16 轉）的紫約 ×0.7、紅約 ×0.68；討伐寶箱（小瑪莉）的機率是使用者指定，不動。白、綠、藍與精英不變（低階資源允許隨場數適度增加）。
    pk: [[0, 3, 0.5, 0, 0, 0], [0, 2, 1, 0.1, 0, 0], [0, 0, 2, 0.3, 0, 0]], // 王
    pl: [[0, 5, 1, 0, 0, 0], [0, 0, 3, 0.3, 0, 0], [0, 0, 5, 0.6, 0.1, 0]], // 終局王
    nofb: true,
    // lock：伺服器 run_start 檢查副本與難度的解鎖（要有前一個難度／前一章的通關紀錄 run_firsts；GM 不受限）。用戶端也照伺服器的紀錄判斷能不能出征
    lock: true,
    // 沒有自己職業限定裝備（衣服）的職業，可以借穿哪個職業的（和 game.js 的 CLASSES[k].wear 一致）
    wear: { archer: 'mage', swordsman: 'knight' },
    // 討伐寶箱（終局王）：每次打倒終局王，伺服器都重新產生一個 BOARD_N 格的獎勵盤面（makeBoard），跑燈停在哪一格就拿哪一格。
    // board[難度] = { g: [[品質, 最少格, 最多格, 每格機率%], …], m: [[道具, 數量, 權重], …] }
    //   g：每個品質放幾格（在最少～最多之間隨機）與每一格的機率。v1.0.3 起格數固定（最少 = 最多），每次轉動各品質的合計機率固定：
    //      普通 綠 3%、藍 0.5%；困難 藍 2%、紫 0.3%；地獄 藍 3%、紫 0.5%、紅 0.1%（使用者指定的是「各品質所有格子的合計」）。
    //      品質範圍和該難度的終局王相同；裝備格只放王與終局王掉落池裡的裝備（dg.wheel，下面自動填）。品質 > qmax 的列整列跳過（金裝封鎖中）。
    //   m：剩下的格子全部是道具，先每種放一格，其餘依權重隨機補滿（同一種道具可以佔好幾格）；道具格平分剩下的機率（依權重）。
    // 轉動次數：第 1 次免費；之後最多再轉 respin 次，每次花副本的 spin[難度] 金幣（從身上的金幣扣，不是這場撿到的）。
    //   每次轉動都用同一個盤面（王倒下時產生、固定不變），每格機率相同、各次獨立（同一格可以再中一次）。
    //   金幣價格由使用者訂定，所有副本統一依難度：普通 1000、困難 5000、地獄 10000。
    // 鑽石轉動（v1.0.1）：dia.on = 'tester'（只有測試玩家／GM）或 'all'（所有人）；開放時每場最多付費轉動 dia.n 次（第 2、3 次）。
    //   第 2 次可以選金幣（spin）或鑽石（spind[0]），第 3 次只能用鑽石（spind[1]）。價格由使用者訂定，所有副本統一依難度。
    // reroll：舊欄位，保留為 null。
    respin: 1,
    reroll: null,
    dia: { on: 'all', n: 2 },
    items: {}, // 下面自動填：k → { q, w 是否武器, sell 賣價 }；以及有金幣價值／可購買／免費的道具
    dg: {
        goblin: {
            pre: 'g_', all: [], nd: 3, // all：這個副本的全部裝備（下面依 pre 自動填）　nd：難度數
            // coin：伺服器結算時「這一場最多撿得到多少金幣」的倍率（上限 = coin × (100 + 2 × 戰鬥秒數)，見 schema.sql _run_finish）。
            //   2026-12-06 起一般怪的金幣每枚 2～8／4～16／8～32（game.js 難度表的 cv），上限倍率改成每枚的最大值（地獄機器人 15 分鐘實測約為上限的 55%）
            coin: [8, 16, 32], clear: [100, 200, 400], first: [300, 600, 1200],
            spin: [1000, 5000, 10000], // 討伐寶箱第 2 次轉動的金幣價格（各難度；所有副本統一）
            spind: [[5, 25, 50], [10, 50, 100]], // 鑽石轉動價格：[第 2 次, 第 3 次][難度]
            // 強化石：通關、首通加碼、精英掉 1 顆的機率、每隻王幾顆。
            //   v17 第一次下修（v16：sc [2, 3, 5]、se [0.25, 0.35, 0.45]、sb [1, 2, 3]）；v18 第二次（v17：sc [2, 2, 3]、se [0.2, 0.25, 0.3]、sb [1, 1, 1]）：
            //   真人 13.6 小時取得 873、用掉 435、同期有色裝備只有 12 件；高階強化受裝備數量限制，強化石不會被大量消耗。
            //   目標（符合門檻的機體）每小時 普通 20～25、困難 30～40、地獄 50～60：小瑪莉（不動）已佔 12／14／40 顆，所以王不再掉強化石、通關與精英降低。
            sc: [1, 2, 2], sf: 3, se: [0.2, 0.15, 0.06], sb: [0, 0, 0],
            // 伺服器驗證掉落判定次數（_elite_cap、_run_drop），必須和 src/game.js 的出怪規則一致（tools/test-pools.mjs 會比對）：
            //   kmax：每個難度一般王最多判定幾次（地獄終局多一隻）　ef：固定出現的精英 [秒, 隻數]（EVENTS 的 elite: true）
            //   ew：怪潮生怪速度 [起始秒, 每秒隻數]，最後一段之後每秒再加 ewg（waveAt）　en／ep：各難度的怪物數量倍率與每隻變精英的機率（GOBLIN_DIFFS 的 n／elite，90 秒起）
            // v16（2026-12-07 副本節奏加速）：終局王 10:00 → 6:00（lt），一般王 5:00 → 3:00（kt）；舊設定沒有 kt／lt／es 時伺服器照舊用 300／600／90 秒
            kmax: [1, 1, 2], kt: 180, lt: 360, ef: [[90, 1], [270, 3]], ew: [[0, 2.0], [36, 3.0], [72, 3.4], [108, 4.6], [162, 5.4], [216, 6.5], [288, 7.5], [330, 8.5]], ewg: 0,
            // p2（v19，v1.12.0）：新節奏的場次規則——伺服器在開場時記下這一場用哪一套（runs.pv：0 舊制 6:00／2 新節奏），之後的驗證各用各的時間軸，不放寬舊制。
            //   cv：用戶端快取版本 ≥ cv 的場次才是新節奏（舊版用戶端還在跑 6:00 的時間軸）。其餘欄位覆蓋上面同名的規則：
            //   時間＝原本 ÷ 1.2（kt 150、lt 300、es 45、ee 300、ef、ew 的起始秒），ep＝原本 × 1.2（game.js 的 PACE2；每場的精英數與舊制相同）。沒有 p2 的副本一律舊制
            p2: { cv: 144, kt: 150, lt: 300, es: 45, ee: 300, ef: [[75, 1], [225, 3]], ew: [[0, 2.0], [30, 3.0], [60, 3.4], [90, 4.6], [135, 5.4], [180, 6.5], [240, 7.5], [275, 8.5]], ep: [0, 0.00228, 0.00336] },
            en: [1, 1.5, 2], ep: [0, 0.0019, 0.0028], es: 54, ee: 360, // es～ee：隨機精英只在 0:54～6:00 出現（終局王戰不再多出精英）。整場約 普通 4／困難 9／地獄 14 隻
            // 精英：怪物主題的綠裝＋三件藍色飾品（獵手皮褲、狼牙項鍊、幸運兔腳戒）。權重只在同品質之間比較
            mobs: {
                slime: W({ g_ring1: 100, g_belt1: 40, g_ring2: 30, g_neck2: 10, g_legs2: 10 }),
                rabbit: W({ g_foot1: 100, g_ring2: 40, g_legs2: 20, g_neck2: 10 }),
                goblin: W({ g_head1: 100, g_belt1: 80, g_sword1: 50, g_staff1: 50, g_bow1: 50, g_blade1: 50, g_legs2: 30, g_ring2: 10, g_neck2: 10 }),
                archer: W({ g_hand1: 100, g_staff1: 40, g_bow1: 40, g_neck2: 40, g_legs2: 30, g_ring2: 10 }),
                warrior: W({ g_sword1: 100, g_blade1: 100, g_head1: 60, g_neck2: 20, g_legs2: 20, g_ring2: 10 })
            },
            // 哥布林王：綠裝（共用）＋王專屬的藍色武器與衣服＋王專屬紫裝（指環、戰吼腰帶、疾風綁腿）
            king: W({ g_sword1: 20, g_staff1: 20, g_bow1: 20, g_blade1: 20, g_head1: 15, g_hand1: 15, g_belt1: 15, g_foot1: 10, g_ring1: 10,
                g_sword2: 30, g_staff2: 30, g_bow2: 30, g_blade2: 30, g_body2k: 25, g_body2m: 25, g_ring3: 30, g_belt3: 25, g_foot3: 25 }),
            // 終局霸王：綠裝（共用）＋王專屬藍裝＋紫色武器＋紅裝（金裝封鎖中，保留在池裡等重新開放）
            lord: W({ g_sword1: 20, g_staff1: 20, g_bow1: 20, g_blade1: 20, g_head1: 15, g_hand1: 15, g_belt1: 15, g_foot1: 10, g_ring1: 10,
                g_sword2: 30, g_staff2: 30, g_bow2: 30, g_blade2: 30, g_body2k: 25, g_body2m: 25, g_sword3: 50, g_staff3: 50, g_bow3: 50, g_blade3: 50, g_sword4: 35, g_staff4: 35, g_bow4: 35, g_blade4: 35, g_head4: 30,
                g_hand5: 1, g_neck5: 1, g_legs5: 1, g_ring5: 1 }),
            board: [
                { g: [[1, 2, 2, 1.5], [2, 1, 1, 0.5]],
                    m: [['stone', 2, 26], ['purse', 1, 18], ['jobbook', 1, 12], ['stone', 3, 16], ['purse2', 1, 4], ['stone', 5, 12]] },
                { g: [[2, 2, 2, 1], [3, 1, 1, 0.3]],
                    m: [['stone', 3, 30], ['purse', 1, 20], ['jobbook', 1, 15], ['stone', 5, 14], ['purse2', 1, 9]] },
                { g: [[2, 2, 2, 1.5], [3, 1, 1, 0.5], [4, 1, 1, 0.1], [5, 0, 1, 0.3]],
                    m: [['stone', 5, 28], ['purse2', 1, 14], ['jobbook', 1, 14], ['stone', 8, 18], ['jobbook', 2, 6], ['stone', 12, 14]] }
            ]
        },
        crypt: {
            pre: 'c_', all: [], nd: 3, need: 'goblin', // need：要先通關（普通）哪個副本才能出征（伺服器 run_start 檢查）
            coin: [8, 16, 32], clear: [150, 300, 600], first: [450, 900, 1800],
            spin: [1000, 5000, 10000], spind: [[5, 25, 50], [10, 50, 100]],
            sc: [1, 3, 3], sf: 3, se: [0.2, 0.15, 0.06], sb: [0, 0, 0], // v18（v17：sc [2, 3, 4]、se [0.2, 0.3, 0.35]、sb [1, 1, 2]；v16：sc [3, 4, 6]、se [0.3, 0.4, 0.5]、sb [2, 3, 4]）：困難、地獄通關比哥布林多 1 顆（章節微幅加成）
            jm: 1.1, // 章節 JOB 倍率（第二章 1.1；每多一章 +0.1，不複利；沒有設定 = 1）：整場的 JOB（擊殺＋通關）都乘它
            kmax: [1, 1, 2], kt: 180, lt: 360, ef: [[90, 1], [270, 3]], ew: [[0, 2.2], [36, 3.0], [72, 3.6], [108, 4.6], [162, 5.4], [216, 6.4], [288, 7.4], [330, 8.4]], ewg: 0,
            p2: { cv: 144, kt: 150, lt: 300, es: 45, ee: 300, ef: [[75, 1], [225, 3]], ew: [[0, 2.2], [30, 3.0], [60, 3.6], [90, 4.6], [135, 5.4], [180, 6.4], [240, 7.4], [275, 8.4]], ep: [0, 0.00228, 0.00336] }, // v1.12.0 新節奏（和哥布林之夜同一套換算，見上）
            en: [1, 1.5, 2], ep: [0, 0.0019, 0.0028], es: 54, ee: 360,
            // 精英：怪物主題的綠裝＋三件藍色飾品（冥燈護符、縛魂戒、骷髏兵頭盔）
            mobs: {
                skel: W({ c_sword1: 100, c_blade1: 100, c_ring1: 80, c_legs1: 60, c_head2: 40, c_ring2: 10, c_neck2: 10 }),
                ghoul: W({ c_hand1: 100, c_belt1: 80, c_neck1: 50, c_neck2: 20, c_ring2: 20, c_head2: 20 }),
                necro: W({ c_staff1: 100, c_bow1: 100, c_neck1: 60, c_neck2: 40, c_ring2: 40, c_head2: 10 }),
                cguard: W({ c_sword1: 80, c_blade1: 80, c_legs1: 60, c_head2: 40, c_ring2: 10, c_neck2: 10 })
            },
            // 墓穴守衛長：綠裝（共用）＋王專屬藍裝＋王專屬紫裝（守衛長塔盔、幽魂步履）
            king: W({ c_sword1: 20, c_staff1: 20, c_bow1: 20, c_blade1: 20, c_legs1: 15, c_hand1: 15, c_belt1: 10, c_neck1: 10, c_ring1: 10,
                c_sword2: 30, c_staff2: 30, c_bow2: 30, c_blade2: 30, c_body2k: 25, c_body2m: 25, c_head3: 35, c_foot3: 30 }),
            // 亡骨巫妖王：綠裝（共用）＋王專屬藍裝＋紫色武器與魂匣碎片＋紅裝（金裝封鎖中）
            lord: W({ c_sword1: 20, c_staff1: 20, c_bow1: 20, c_blade1: 20, c_legs1: 15, c_hand1: 15, c_belt1: 10, c_neck1: 10, c_ring1: 10,
                c_sword2: 30, c_staff2: 30, c_bow2: 30, c_blade2: 30, c_body2k: 25, c_body2m: 25, c_sword3: 35, c_staff3: 35, c_bow3: 35, c_blade3: 35, c_neck3: 30, c_sword4: 35, c_staff4: 35, c_bow4: 35, c_blade4: 35, c_belt4: 30,
                c_head5: 1, c_hand5: 1, c_ring5: 1, c_body5k: 1, c_body5m: 1 }),
            board: [
                { g: [[1, 2, 2, 1.5], [2, 1, 1, 0.5]],
                    m: [['stone', 3, 26], ['purse', 1, 18], ['jobbook', 1, 12], ['stone', 4, 16], ['purse2', 1, 4], ['stone', 6, 12]] },
                { g: [[2, 2, 2, 1], [3, 1, 1, 0.3]],
                    m: [['stone', 4, 30], ['purse', 1, 20], ['jobbook', 1, 15], ['stone', 6, 14], ['purse2', 1, 9]] },
                { g: [[2, 2, 2, 1.5], [3, 1, 1, 0.5], [4, 1, 1, 0.1], [5, 0, 1, 0.3]],
                    m: [['stone', 6, 30], ['purse2', 1, 15], ['jobbook', 1, 15], ['stone', 10, 20], ['stone', 15, 14]] }
            ]
        }
    },
    // 存檔檢查（save_put）用的金幣價值：val = 這個道具值多少金幣（使用／購買時等值轉換）
    val: { purse: 200, purse2: 1000, nb_box: 200, potion: 20 }, // potion：已移除的舊道具，只用來換算舊存檔（每瓶 20 金幣）。更名卷軸 2026-12-18 起改賣鑽石（shop.dia），不再是可由用戶端用金幣換的有價道具
    stack: { stone: 99, purse: 99, purse2: 99, jobbook: 99, jobreset: 99, rename: 99, dye: 99, pot_r: 999, pot_o: 999, pot_w: 999 },
    // ───── 治癒藥水（2026-12 使用者指定的初步數值）：固定恢復量（不看最大生命），三種共用 cd 秒的使用冷卻。
    //   heal 每瓶恢復的生命　buy 商店價格（莉娜；伺服器 shop_buy 批量購買，一次最多 max 瓶）
    //   藥水是「受管制的道具」（不在 val 裡）：只能由 shop_buy 增加，save_put 不能憑空變多。
    //   消耗：戰鬥中用戶端只在本機扣數量、不送請求；結算（run_settle 的 p_pots）時伺服器從背包一次扣掉並記進經濟統計。
    //   list 的順序 = 恢復量由低到高（自動喝水同時符合多種時，優先用恢復量高的）。
    // 2026-12-25 創辦人（T-POTSRC）：副本、精英、BOSS、團本、世界 BOSS 不再產出藥水。伺服器用分站開關 game_config 'potdrop' 停擲（Beta 已停；正式站上線時一起停）；
    //   下面的 drop 只在開關還沒關的站使用，三套環境都停用之後和這份說明一起刪掉。藥水的取得管道：道具商店、GM 信件、活動兌換、新手階段禮包
    // drop：精英掉落的治癒藥水（和裝備、寶箱各自獨立；伺服器 _run_drop 擲骰）。[[藥水, 機率, 瓶數], …]，剩下的機率不掉（紅 35%、橙 20%、白 5%、不掉 40%）。
    //   撿到才放進這場的藥水庫存（自動喝水會用），沒喝完的結算時放進背包；沒撿到的不算
    pot: { cd: 1, max: 999, list: ['pot_r', 'pot_o', 'pot_w'], heal: { pot_r: 5, pot_o: 10, pot_w: 20 }, buy: { pot_r: 20, pot_o: 50, pot_w: 150 },
        drop: [['pot_r', 0.35, 3], ['pot_o', 0.2, 2], ['pot_w', 0.05, 1]] }, // gift（初心者禮包附送的藥水）T-I09 起停發：改由新手階段禮包（game_config 'nbpack'）分五階發放；沒有 gift 時伺服器不再放行舊補給（_save_guard）
    // ───── JOB 經驗（第 2 版，2026-12-05 使用者定案）：帳號玩家由伺服器結算（run_settle／use_jobbook），訪客在本機照同一份算。
    // 調整成長速度只改這裡，再重跑 gen-loot-sql.mjs 並執行 loot.sql（伺服器）＋更新網站（訪客與畫面上的數字）。
    //   rate  全域倍率（擊殺、通關、勇者手記都乘它；例如 1.5 = 快 50%）
    //   kill  每打倒一隻的經驗（一般怪／精英／王／終局王）　df 擊殺經驗的難度倍率（高難度怪多，每隻給少一點）
    //   cap   每場最多計入的一般怪數量　mps 每秒最多計入幾隻一般怪（伺服器依實際經過的時間裁切，實測約 5–12 隻／秒）
    //   clear 成功通關的額外獎勵（依難度；伺服器確認終局王真的倒下才給）　book 勇者手記一本的經驗
    //   curve 升級需求 need(Lv) = a + b×(Lv−1) + c×(Lv−1)²（取整到 10）　max 一轉上限　xv 存檔裡經驗的版本
    // 設計目標：單一職業 JOB 1→50 約 24 小時（JOB 10／20／30／40／50 ≈ 1／4／9／16／24 小時），模擬見 tools/job-sim.mjs。
    job: {
        rsc: [100, 20], // 洗點費用（第二次起）：固定 ＋ 每級；伺服器 job_reset 與畫面共用
        rate: 1,
        kill: { mob: 0.08, elite: 3, king: 30, lord: 60 }, // v17：一般怪 0.13 → 0.08（難度差距改由通關獎勵建立，拖王刷怪的收益變少）
        df: [1, 0.85, 0.6],
        cap: [5000, 7000, 10000],
        mps: [9, 13, 18],
        clear: [300, 600, 850], // v17（v16：400／600／800）：同一套高階裝備 普通：困難：地獄 每小時 ≈ 100：150：200%，JOB 1→50 逐步養成約 23 小時
        book: 300,
        curve: [60, 110, 0.75],
        max: 50,
        xv: 2,
        // ── 二轉（進階職業，v1.15.0）：{ 職業: { base 一轉職業, max 等級上限, mul 升級需求倍率 } }。
        //   每一級的需求 = 一轉同等級 × mul（Lv 50 以後沿用同一條公式繼續往上）：二轉 1→50 共 804,300、50→70 再 908,750，合計 1,713,050。
        //   advTest = true：測試中——gen-loot-sql.mjs 只把 adv 與二轉的節點表寫進測試設定（loot_beta），正式設定（loot）沒有，
        //   伺服器就不承認一般玩家的二轉（不給經驗、不能配點、不能出征）。公開時改成 false 並重新產生 loot.sql。
        adv: { paladin: { base: 'knight', max: 70, mul: 5 }, darkknight: { base: 'knight', max: 70, mul: 5 },
            archmage: { base: 'mage', max: 70, mul: 5 }, warlock: { base: 'mage', max: 70, mul: 5 }, cleric: { base: 'mage', max: 70, mul: 5 }, // 法師二轉（v1.16.0 Beta）
            sharpshooter: { base: 'archer', max: 70, mul: 5 }, bloodarcher: { base: 'archer', max: 70, mul: 5 }, // 弓手二轉（Beta）
            kensei: { base: 'swordsman', max: 70, mul: 5 }, asura: { base: 'swordsman', max: 70, mul: 5 } }, // 武士二轉（Beta）
        advTest: false
    },
    bag: 48, box: 60, // 背包格數、暫存箱上限
    // ───── 城鎮的倉庫與裝備商店（v1.0.3）。帳號玩家由伺服器處理（wh_move／shop_buy／shop_sell），訪客在本機照同一份規則。
    //   town.on  開放對象：'tester' = 只有測試玩家／GM，'all' = 所有玩家（公開時改這裡並重跑 gen-loot-sql.mjs、執行 loot.sql）
    //   wh       倉庫格數（同一個帳號的所有職業共用；可堆疊的道具每格一疊）
    //   shop.buy 商店販售的裝備與價格（下面依 SHOP_PRICE 自動填）：只賣白色基礎裝備。綠色以上只能在副本取得。
    //   shop.sell 班洛的收購價（SELL2，下面自動填）。shop_sell 用這份；公開前 items[k].sell 仍是舊價（SELL）。
    town: { on: 'all' }, // v1.0.3 正式公開（2026-12-06）
    wh: 96,
    shop: { buy: {}, sell: {}, dia: { rename: 500, dye: 500 } } // dia：道具商店用鑽石賣的道具（伺服器 shop_buy 扣鑽石；2026-12-18 使用者指定 更名卷軸 ◆ 500）
}
// 商店售價：[木製（1 階）, 皮革（2 階）]。依 2026-12 的金幣產出訂的：普通難度一場大約撿 300～600 金幣＋通關 100～150，
// 強化到安定值一件約 750～1050 金幣、討伐寶箱第 2 轉 1000 起。木製一整套（武器＋6 件防具）710、皮革一整套 2840——
// 新角色靠補給箱的 200 金幣就能先買武器，打兩三場湊齊木製；皮革要多打幾場，而這幾場裡精英與王本來就有 30% 會掉白裝，
// 所以商店是「補齊缺的部位、替別的職業買把武器」，不是比打副本更快的來源。賣回商店只有 50／200 金幣（SELL2），買進再賣出一定虧。
const SHOP_PRICE = { weapon: [150, 600], body: [120, 480], head: [100, 400], legs: [100, 400], hand: [80, 320], foot: [80, 320], belt: [80, 320] }
for (const k in GEAR) { const I = GEAR[k], pr = SHOP_PRICE[I.slot]; if (I.q === 0 && pr && /[12]$/.test(k)) CFG.shop.buy[k] = pr[+k.slice(-1) - 1] }
MISC.jobbook.v = CFG.job.book // 勇者手記的經驗以 CFG.job.book 為準
for (const k in GEAR) { const I = GEAR[k]; CFG.shop.sell[k] = sell2Of(k, I); CFG.items[k] = { q: I.q, w: I.slot === 'weapon' ? 1 : 0, sell: CFG.town.on === 'all' ? sell2Of(k, I) : SELL[I.q] }; if (I.cls) CFG.items[k].c = I.cls; if (I.adv) CFG.items[k].a = 1 } // a：只有二轉職業能穿（伺服器 _wear_ok 同一套規則）
Object.assign(CFG.items, { t_blade: { q: 2, w: 1, sell: 0 }, t_guard: { q: 2, w: 0, sell: 0 }, stone: { q: 1 }, jobbook: { q: 2 }, jobreset: { q: 3 }, purse: { q: 0 }, purse2: { q: 2 }, pot_r: { q: 0 }, pot_o: { q: 1 }, pot_w: { q: 2 } })
// ───── 招魂・魂魄・融合・收藏（2026-12-09，Beta；前身是「一般變身・變身卡・合成・收藏」，內部鍵名 tf／tc_／tfscroll 沿用）。伺服器函式在 schema.sql 的「招魂・魂魄・融合・收藏」；開關在 game_config 'tf'（正式站預設 off）。
//   forms    可以收服的魂魄（＝招魂池）：q 品質（0 白 1 綠 2 藍 3 紫 4 紅）、dg 出身副本（只是圖鑑的分類，不是取得來源）。第一次取得 → 帳號永久收服（tf_unlocks，計入圖鑑與收藏）；重複取得 → 魂魄庫（soul_bank，融合的材料）。
//            魂魄不是背包道具：不占背包與倉庫、不能擺攤。tc_<魂魄> 只是「廣播與顯示名稱用的虛擬道具」，不會出現在背包、信件或戰利品裡。
//            收服與魂魄庫依站別分開（Beta 取得的在正式站不存在，反之亦然）。
//            死亡騎士（dk）是傳奇事件專屬，不在這裡，也不會從招魂或融合取得。
//   scroll   招魂幡（出征時選了魂魄入體才消耗 1 張，由 tf_run_start 和開場在同一個交易裡扣除）；price 商店價（金幣回收）。
//   sum      招魂（伺服器 soul_summon）：n 普通招魂、h 高級招魂。cur 貨幣（gold 金幣／dia 鑽石）、cost 單次價格、n10 十次價格（沒有就不能十次）、
//            p[品質] 各品質的機率（%），同品質的魂魄機率均分。價格、貨幣與品質範圍由使用者指定（2026-12-09），不可自行更改；機率是初版，全部公開。
//   （沒有 drop）怪物、精英、BOSS、討伐寶箱與通關獎勵都不產出魂魄（2026-12-09 使用者決定，完整移除狩獵魂魄）。魂魄只能由普通招魂、高級招魂、魂魄融合與 GM 營運活動取得；
//            未來新增怪物可以加進招魂池（forms），但不代表牠會掉對應的魂魄。
//   fuse     融合：n 個同品質的魂魄（只用魂魄庫裡重複的，已永久收服的不會被消耗）→ 1 個魂魄；up[品質] 升到下一品質的機率（否則同品質隨機一個）、fee[品質] 手續費（金幣回收）。紅色不能再融合。
//            這裡的 up 是 v1.24.0 的舊值。v1.24.1 起以伺服器 game_config.tf.fz[站] 為準：up 20／12／11／10%、保底 無／20／20／20 次、一批最多 400 個（介面讀 tf_state 的 pv.c）。
//   sets     收藏組合：f 需要收服的魂魄、b 永久能力（hp 生命、atk 攻擊、def 防禦、aspd 攻速、spd 移動速度、crit 爆擊率；比例類用小數）。每組只算一次。
//   cap      收藏能力的總上限（之後新增副本與組合也不會超過）：收藏是橫向的長期目標，不取代裝備與職業養成。
const TFQ = { slime: 0, rabbit: 0, skel: 0, goblin: 1, archer: 1, ghoul: 1, warrior: 2, necro: 2, cguard: 2, gking: 3, warden: 3, glord: 4, lich: 4, gmage: 3, knell: 3, kfoot: 0, kxbow: 1, klance: 1, kshield: 2, kbanner: 2, kexec: 3, fking: 4, fraid: 0, fwolf: 1, fbomb: 1, fsham: 2, ftroll: 2, fhunt: 3, fgiant: 4 } // 只能往後加（圖示格序；第 13 格是招魂幡，第 13 個以後的魂魄往後挪一格）
const TFN = { slime: '史萊姆', rabbit: '疤兔', skel: '骷髏兵', goblin: '哥布林', archer: '哥布林弓手', ghoul: '食屍鬼', warrior: '哥布林戰士', necro: '亡靈術士', cguard: '墓穴守衛', gking: '哥布林王', warden: '墓穴守衛長', glord: '哥布林霸王', lich: '亡骨巫妖王', gmage: '哥布林法師', knell: '喪鐘守墓人', kfoot: '詛咒步兵', kxbow: '王城弩手', klance: '突擊槍兵', kshield: '皇家盾衛', kbanner: '詛咒旗手', kexec: '王城處刑人', fking: '墮落之王', fraid: '霜原掠奪者', fwolf: '霜牙狼人', fbomb: '熔岩投彈手', fsham: '霜咒薩滿', ftroll: '冰甲巨魔', fhunt: '凜冬獵首者', fgiant: '熔心巨人' }
const TFD = { slime: 'goblin', rabbit: 'goblin', goblin: 'goblin', archer: 'goblin', warrior: 'goblin', gking: 'goblin', glord: 'goblin', skel: 'crypt', ghoul: 'crypt', necro: 'crypt', cguard: 'crypt', warden: 'crypt', lich: 'crypt', gmage: 'goblin', knell: 'crypt', kfoot: 'castle', kxbow: 'castle', klance: 'castle', kshield: 'castle', kbanner: 'castle', kexec: 'castle', fking: 'castle', fraid: 'forge', fwolf: 'forge', fbomb: 'forge', fsham: 'forge', ftroll: 'forge', fhunt: 'forge', fgiant: 'forge' }
CFG.tf = {
    scroll: 'tfscroll', price: 500, max: 99, // 2026-12-18 使用者指定：◉ 500，改在道具商店販售（招魂師不再賣）
    sum: { n: { cur: 'gold', cost: 10000, p: [85, 14.5, 0.5] }, h: { cur: 'dia', cost: 100, n10: 1000, p: [65, 29, 5.7, 0.29, 0.01] } },
    forms: {},
    fuse: { n: 4, up: [0.20, 0.10, 0.05, 0.03], fee: [100, 300, 1000, 3000] },
    sets: {
        forest: { name: '森林的住民', f: ['slime', 'rabbit', 'goblin'], b: { hp: 10 } },
        legion: { name: '哥布林軍團', f: ['goblin', 'archer', 'warrior', 'gmage'], b: { atk: 2 } }, // 2026-12-13：退役的哥布林王換成哥布林法師
        crypt: { name: '亡骨墓穴', f: ['skel', 'ghoul', 'necro', 'cguard'], b: { def: 2 } },
        undead: { name: '不死族', f: ['skel', 'ghoul', 'necro', 'lich'], b: { crit: 0.01 } },
        elite: { name: '百戰精英', f: ['warrior', 'necro', 'cguard'], b: { aspd: 0.02 } },
        novice: { name: '初心收藏家', f: ['slime', 'rabbit', 'skel'], b: { spd: 0.02 } },
        hunter: { name: '遠征獵人', f: ['rabbit', 'archer', 'ghoul', 'cguard'], b: { hp: 10 } },
        boss: { name: '王者的證明', f: ['gmage', 'knell', 'glord', 'lich'], b: { atk: 3, hp: 20 } }, // 2026-12-13：前兩章的小王換成各自的專屬小王
        // 2026-12-13（第三章 Beta）：每個副本自己的小王與第三章的軍團。收藏加成仍受 cap 限制
        castle: { name: '王城軍團', f: ['kfoot', 'kxbow', 'klance', 'kshield', 'kbanner'], b: { def: 2 } },
        throne: { name: '王座的試煉', f: ['gmage', 'knell', 'kexec', 'fking'], b: { atk: 2, hp: 15 } },
        // 2026-12-22（第四章 Beta）：凜冬熔爐的部族與兩位王。收藏加成仍受 cap 限制
        forge: { name: '極北部族', f: ['fraid', 'fwolf', 'fbomb', 'fsham', 'ftroll'], b: { hp: 10 } },
        frost: { name: '凜冬的王座', f: ['kexec', 'fking', 'fhunt', 'fgiant'], b: { atk: 2, def: 1 } }
    },
    cap: { hp: 100, atk: 12, def: 8, aspd: 0.08, spd: 0.06, crit: 0.05 },
    // 魂魄的經驗加成（2026-12-13 使用者要求；v1.15.2 正式公開）：依入體魂魄的品質（白綠藍紫紅），整場副本有效（和其他能力一樣要消耗 1 張招魂幡）
    //   xp  戰鬥經驗 %（這一場的升級速度，用戶端；和裝備、BUFF 的經驗加成相加）
    //   jx  JOB 經驗 %（伺服器 _job_run 依 runs.tf 結算：擊殺＋通關的 JOB 經驗都乘上；勇者手記不算）
    //   幅度依取得難度：白、綠用金幣普通招魂就有；藍以上主要靠鑽石高級招魂與融合；紅色極稀有。
    //   紅色 JOB +15% ≈ 一轉 1→50 從約 24 小時縮短到約 21 小時，不改變養成曲線本身。
    //   （測試期間用過 xpTest：只寫進 loot_beta；v1.15.2 公開後移除）
    xp: [5, 8, 12, 16, 20],
    jx: [3, 5, 8, 12, 15],
    // 2026-12-13（第三章）：退役的舊版小王魂魄 → 取代牠的專屬小王魂魄（同為紫色）。退役的不在 forms（招魂、融合、入體、GM 發放都沒有），
    //   已經持有的由伺服器一次性轉換（schema.sql 的 _soul_retire）。TFQ／TFN 保留它們，只是為了圖示格序與舊紀錄的名稱
    old: { gking: 'gmage', warden: 'knell' }
}
for (const f in TFQ) {
    if (!CFG.tf.old[f]) CFG.tf.forms[f] = { q: TFQ[f], dg: TFD[f] }
    const ti = Object.keys(TFQ).indexOf(f)
    MISC['tc_' + f] = { name: '魂魄：' + TFN[f], tc: f, ti: ti < 13 ? ti : ti + 1, use: 'tfcard', q: TFQ[f], stack: 99, desc: '「' + TFN[f] + '」的魂魄。只能透過招魂師莫迪恩的招魂與魂魄融合取得（或營運活動發放）；第一次取得永久收服，重複取得的存進魂魄庫，可以拿來融合。' }
    CFG.items['tc_' + f] = { q: TFQ[f], tc: f }; CFG.stack['tc_' + f] = 99
}
MISC.tfscroll = { name: '招魂幡', ti: 13, use: 'tfscroll', q: 1, stack: 99, desc: '出征前選擇魂魄入體時消耗 1 張，效果持續整場副本。可以在莉娜的道具商店購買。' }
CFG.items.tfscroll = { q: 1 }; CFG.stack.tfscroll = 99
// ───── 招魂卷軸（2026-12-24 Beta，PLAN-010）：每張折抵一次招魂，在招魂師莫迪恩的祭壇自動優先使用；機率與保底累積和一般招魂相同。
//   受管制的道具（沒有賣價、不在 val 裡）：不能賣、不能擺攤、不能交易；只由信件與活動發放，不進任何副本的掉落表；存檔上少了會被伺服器補回（_bl_keep）。
//   伺服器：schema.sql 的 @soulpity（game_config 'tf'.ssc 指到這兩個代號）。Beta 站用 Beta 測試錢包裡的測試卷軸，不動背包。
MISC.sscn = { name: '普通招魂卷軸', img: 'items/sscn.png?v=1', use: 'ssc', q: 2, stack: 999, desc: '在招魂師莫迪恩的祭壇舉行普通招魂時，每張折抵一次（優先使用卷軸，不足的部分才收金幣）。機率與保底累積和一般招魂完全相同。帳號綁定：不能出售、擺攤或交易。' }
CFG.items.sscn = { q: 2 }; CFG.stack.sscn = 999
MISC.ssch = { name: '高級招魂卷軸', img: 'items/ssch.png?v=1', use: 'ssc', q: 3, stack: 999, desc: '在招魂師莫迪恩的祭壇舉行高級招魂時，每張折抵一次（優先使用卷軸，不足的部分才收鑽石）。機率與保底累積和一般招魂完全相同。帳號綁定：不能出售、擺攤或交易。' }
CFG.items.ssch = { q: 3 }; CFG.stack.ssch = 999
// ───── 冒險者月卡（自動狩獵，2026-12-19 Beta）。伺服器函式在 schema.sql 的「自動狩獵・冒險者月卡」；開關、天數與每日鑽石在 game_config 'hunt'。
//   受管制的道具（不在 val 裡）：只由信件發放，使用（mcard_use）由伺服器扣除並啟用；沒有賣價＝不能賣給商人、不能擺攤；存檔上少了會被伺服器補回（_bl_keep）。
MISC.mcard = { name: '冒險者月卡', img: 'items/mcard.png?v=2', use: 'mcard', q: 3, stack: 99, desc: '冒險者公會簽發的通行憑證。使用後 30 天內自動狩獵不限時間，每天登入另外贈送鑽石；已經有效時再使用一張，期限往後延長。尚未使用的月卡不會開始計算期限。不能交易、出售或丟棄。' }
CFG.items.mcard = { q: 3 }; CFG.stack.mcard = 99
// 封測用七日月卡：效果和冒險者月卡相同（不限時自動狩獵＋每日鑽石），只有 7 天；同樣受管制（只由信件發放、不能賣、不能擺攤、不能丟）
MISC.mcard7 = { name: '冒險者月卡（七日）', img: 'items/mcard7.png?v=1', use: 'mcard', q: 2, stack: 99, desc: '封測期間發放的七日通行憑證。使用後 7 天內自動狩獵不限時間，每天登入另外贈送鑽石；已經有效時再使用會延長 7 天。尚未使用的月卡不會開始計算期限。不能交易、出售或丟棄。' }
CFG.items.mcard7 = { q: 2 }; CFG.stack.mcard7 = 99
// ───── 血月古龍狩獵寶箱（2026-12-21，世界 BOSS 討伐成功的獎勵）。受管制的道具（同月卡）：只由伺服器放進背包（領獎、信件），開箱是伺服器函式 wb_chest_open，
//   沒有賣價＝不能賣、不能擺攤；存檔上少了會被補回（_bl_keep）。開出的內容與機率在伺服器 game_config 'wb'.chest，說明裡的機率由伺服器回傳（wb_info.chest），不寫死在這裡
MISC.wbchest = { name: '血月古龍狩獵寶箱', img: 'items/wbchest.png?v=1', use: 'wbchest', q: 4, stack: 99, desc: '討伐血月古龍的勇者帶回的戰利品箱，鱗片縫隙裡還透著血月的紅光。回到村莊才能開啟。不能交易、出售或丟棄。' }
CFG.items.wbchest = { q: 4 }; CFG.stack.wbchest = 99
// ───── 破碎精華・祝福強化石（v1.9.0，Beta）。伺服器函式在 schema.sql 的「破碎精華・祝福強化石」；開關在 game_config 'bless'（正式站預設 off）。
//   sh      破碎精華：一般強化失敗、裝備真的破碎時才產生，數量 = base[品質] × lv[破碎前的強化等級]（白綠藍紫紅；金裝尚未開放 = 0）。
//           回收永遠補不回裝備與強化成本；出售、丟棄、祝福強化失敗都不產生；沒有分解。
//   craft   合成祝福強化石（鐵匠，100% 成功）：強化石 st ＋ 破碎精華 sh ＋ 金幣 g → 1 顆；max 一次最多幾顆。
//   祝福強化：成功率、每次的石頭數量（換成祝福強化石）與金幣都和一般強化相同；失敗不破碎、不降級，材料照扣；安定區不能用。
//   兩種道具：可堆疊、可放倉庫、GM 信件、玩家攤位整包販售；不能賣給 NPC（沒有 sell），任何怪物／寶箱／通關都不掉落。
CFG.bless = { sh: { base: [2, 3, 5, 8, 12], lv: [0, 0, 0, 0, 0, 2, 3, 4, 5, 6, 8, 10, 13, 16, 20] }, craft: { st: 5, sh: 10, g: 500, max: 99 } }
MISC.shard = { name: '破碎精華', li: 96, use: 'mat', q: 2, stack: 999, desc: '強化失敗、裝備碎裂時留下的魔力結晶碎片。裝備品質越高、碎裂前的強化等級越高，留下的精華越多。帶到鐵匠葛倫那裡，和強化石、金幣一起合成祝福強化石。不能賣給商人，可以在玩家攤位交易。' }
MISC.bstone = { name: '祝福強化石', li: 97, use: 'mat', q: 3, stack: 99, desc: '以破碎精華與強化石淬鍊、刻上祝福符文的強化石。用來進行「祝福強化」：成功率、需要的數量與金幣都和一般強化相同，失敗時裝備不會碎裂、也不會降級，但祝福強化石與金幣照樣消耗。安定區內不需要使用。不能賣給商人，可以在玩家攤位交易。' }
CFG.items.shard = { q: 2 }; CFG.items.bstone = { q: 3 }; CFG.stack.shard = 999; CFG.stack.bstone = 99
// ───── 第三章〈失落的王城〉（2026-12-13 Beta）：以二轉戰力為基準的副本。
//   測試中（kn.test）：tools/gen-loot-sql.mjs 只把 dg.castle、王城裝備與新魂魄寫進測試設定（loot_beta），而且測試設定裡王城裝備賣價 0
//   （測試資產不換成真的金幣、不能擺攤）；正式設定（loot）完全沒有，一般玩家的伺服器規則不變。使用者確認公開時把 test 改成 false。
//   出怪時間軸與哥布林之夜／亡骨墓穴相同（6:00 原版、5:00 新節奏 p2），精英上限與事件精英相同；掉落另外有自己的品質機率（dg.pe／pk／pl，
//   伺服器 _run_drop 先看副本自己的表）：大約是「亡骨墓穴高一個難度」——普通 ≈ 墓穴困難、困難 ≈ 墓穴地獄、地獄的紫紅再多 5 成。
//   掉落分工：精英＝綠藍通用＋藍色二轉武器（少量紫色通用）；王城處刑人（小王）＝紫色通用、紫色二轉衣服、兩件紅色通用；
//   墮落之王（終局王）＝紫色二轉武器、九把二轉職業紅武與王冠碎片。紅色武器只從終局王與討伐寶箱來。
CFG.kn = { k: GEAR_K, tf: ['gmage', 'knell', 'kfoot', 'kxbow', 'klance', 'kshield', 'kbanner', 'kexec', 'fking'], test: false } // v1.16.0 正式公開
CFG.dg.castle = {
    pre: 'k_', all: [], nd: 3, need: 'crypt',
    // 2026-12-22 T-BOSS（創辦人：第三章金幣比前兩章少）：每枚金幣價值 ×1.3～1.35（用戶端 cv）、通關獎勵 250／800／1600、上限倍率跟著提高；
    //   v1.21.0 正式公開（原本 10／20／40、200／400／800）
    coin: [13, 26, 54], clear: [250, 800, 1600], first: [600, 1200, 2400],
    spin: [1000, 5000, 10000], spind: [[5, 25, 50], [10, 50, 100]],
    sc: [1, 3, 4], sf: 3, se: [0.2, 0.15, 0.08], sb: [0, 0, 0],
    // 第三章 JOB 倍率。v1.16.0 公開時 1.2（第二章 1.1 再 +0.1）；2026-12-13 Beta 改 1.5：王城的通關率低、藥水花費高，1.2 時每小時有效 JOB 只比墓穴多 4～11%，
    //   1.5 約多 20～38%（設計目標 25～35%；見 AI自我開發/副本收益與介面優化/）。2026-12-13 驗收通過、正式公開（?v=199）
    jm: 1.5,
    kmax: [1, 1, 2], kt: 180, lt: 360, ef: [[90, 1], [270, 3]], ew: [[0, 2.2], [36, 3.0], [72, 3.6], [108, 4.6], [162, 5.4], [216, 6.4], [288, 7.4], [330, 8.4]], ewg: 0,
    p2: { cv: 192, kt: 150, lt: 300, es: 45, ee: 300, ef: [[75, 1], [225, 3]], ew: [[0, 2.2], [30, 3.0], [60, 3.6], [90, 4.6], [135, 5.4], [180, 6.4], [240, 7.4], [275, 8.4]], ep: [0, 0.00228, 0.00336] },
    en: [1, 1.5, 2], ep: [0, 0.0019, 0.0028], es: 54, ee: 360,
    // 2026-12-21：統一成 qr 的品質範圍（普通 白～藍、困難 綠～紫、地獄 藍～紅）。原本普通的王會掉紫（0.1）、終局王掉紫紅（0.3／0.02），
    //   困難的王與終局王會掉紅（0.02／0.1）——超出範圍的拿掉（算沒掉），範圍內的機率、掉落池與地獄完全不變。
    pe: [[2, 0.3, 0.05, 0, 0, 0], [0, 0.2, 0.1, 0.01, 0, 0], [0, 0, 0.15, 0.02, 0, 0]],
    pk: [[0, 2, 1, 0, 0, 0], [0, 0, 2, 0.3, 0, 0], [0, 0, 3, 0.45, 0.05, 0]],
    pl: [[0, 2, 3, 0, 0, 0], [0, 0, 5, 0.6, 0, 0], [0, 0, 6, 0.9, 0.15, 0]],
    mobs: {
        kfoot: W({ k_head1: 100, k_foot1: 60, k_belt2: 20, k_legs2: 15, k_sword2: 8, k_blade2: 8 }),
        kxbow: W({ k_hand1: 100, k_head1: 30, k_neck2: 30, k_bow2: 10, k_staff2: 10 }),
        klance: W({ k_foot1: 100, k_hand1: 40, k_neck2: 20, k_legs2: 15, k_sword2: 8, k_blade2: 8, k_hand3: 10 }),
        kshield: W({ k_head1: 80, k_foot1: 30, k_legs2: 40, k_belt2: 30, k_sword2: 8, k_blade2: 8, k_head3: 10 }),
        kbanner: W({ k_neck2: 50, k_belt2: 40, k_hand1: 40, k_staff2: 10, k_bow2: 10, k_ring3: 10 })
    },
    king: W({ k_head1: 15, k_hand1: 15, k_foot1: 15, k_belt2: 20, k_legs2: 20, k_neck2: 20, k_sword2: 20, k_staff2: 20, k_bow2: 20, k_blade2: 20,
        k_head3: 30, k_ring3: 30, k_hand3: 30, k_body3k: 25, k_body3m: 25, k_ring4: 30, k_foot4: 30 }),
    lord: W({ k_head1: 15, k_hand1: 15, k_foot1: 15, k_belt2: 20, k_legs2: 20, k_neck2: 20, k_sword2: 25, k_staff2: 25, k_bow2: 25, k_blade2: 25,
        k_sword3: 30, k_staff3: 30, k_bow3: 30, k_blade3: 30, k_body3k: 15, k_body3m: 15,
        k_neck4: 30, k_pal4: 30, k_dk4: 30, k_am4: 30, k_wl4: 30, k_cl4: 30, k_ss4: 30, k_ba4: 30, k_ks4: 30, k_as4: 30 }),
    board: [
        { g: [[1, 2, 2, 1.5], [2, 1, 1, 1]], // 2026-12-21：普通的紫色格（0.2%）拿掉（qr 普通 白～藍）
            m: [['stone', 3, 26], ['purse', 1, 18], ['jobbook', 1, 14], ['stone', 5, 16], ['purse2', 1, 6], ['stone', 7, 12]] },
        { g: [[2, 2, 2, 1.5], [3, 1, 1, 0.5]], // 2026-12-21：困難的紅色格（0.1%）拿掉（qr 困難 綠～紫）
            m: [['stone', 5, 30], ['purse', 1, 18], ['jobbook', 1, 15], ['stone', 7, 14], ['purse2', 1, 10]] },
        { g: [[2, 2, 2, 1.5], [3, 1, 1, 0.8], [4, 1, 1, 0.2], [5, 0, 1, 0.3]],
            m: [['stone', 7, 30], ['purse2', 1, 15], ['jobbook', 1, 15], ['stone', 11, 20], ['stone', 16, 14]] }
    ]
}
// ───── 第四章〈凜冬熔爐〉（2026-12-22 Beta）：以二轉戰力為基準的第二個副本。
//   測試中（fn.test）：tools/gen-loot-sql.mjs 只把 dg.forge、凜冬熔爐裝備與新魂魄寫進測試設定（loot_beta），測試設定裡的凜冬熔爐裝備賣價 0
//   （測試資產不換成真的金幣、不能擺攤）；正式設定（loot）完全沒有，一般玩家的伺服器規則不變。創辦人確認公開時把 test 改成 false。
//   出怪時間軸、精英上限與事件精英和失落的王城相同（伺服器的出怪模型 ew／ef／p2 相同）；掉落的品質機率也和王城相同（延續第三章的做法，
//   不因自動狩獵降低）。掉落分工：精英＝綠藍通用＋藍色二轉武器（少量紫色通用）；凜冬獵首者（小王）＝紫色通用、紫色二轉衣服、兩件紅色通用；
//   熔心巨人（終局王）＝紫色二轉武器、九把二轉職業紅武與熔心碎片。紅色武器只從終局王與討伐寶箱來。
//   kmax：地獄沒有雙王（第三章的地獄是處刑人＋墮落之王），三個難度的小王都只有一隻。
//   sf1：首殺紀錄與全服廣播（伺服器 _run_finish 寫進 dg_sfirst；只有設定裡有 sf1 的副本才記錄）
CFG.fn = { k: GEAR_F, tf: ['fraid', 'fwolf', 'fbomb', 'fsham', 'ftroll', 'fhunt', 'fgiant'], dg: 'forge', test: false } // v1.21.0 正式公開
CFG.dg.forge = {
    pre: 'f_', all: [], nd: 3, need: 'castle', sf1: 1,
    // 2026-12-22 T-BOSS（越難越多金幣）：約第三章新數值的 1.2 倍（每枚金幣價值、通關、首次通關）
    coin: [16, 32, 66], clear: [300, 1000, 2000], first: [900, 1800, 3600],
    spin: [1000, 5000, 10000], spind: [[5, 25, 50], [10, 50, 100]],
    sc: [1, 3, 4], sf: 3, se: [0.2, 0.15, 0.08], sb: [0, 0, 0],
    // 第四章 JOB 倍率 1.7（第三章 1.5）：通關率與藥水花費要用 Beta 實測再評估（待辦）
    jm: 1.7,
    kmax: [1, 1, 1], kt: 180, lt: 360, ef: [[90, 1], [270, 3]], ew: [[0, 2.2], [36, 3.0], [72, 3.6], [108, 4.6], [162, 5.4], [216, 6.4], [288, 7.4], [330, 8.4]], ewg: 0,
    p2: { cv: 192, kt: 150, lt: 300, es: 45, ee: 300, ef: [[75, 1], [225, 3]], ew: [[0, 2.2], [30, 3.0], [60, 3.6], [90, 4.6], [135, 5.4], [180, 6.4], [240, 7.4], [275, 8.4]], ep: [0, 0.00228, 0.00336] },
    en: [1, 1.5, 2], ep: [0, 0.0019, 0.0028], es: 54, ee: 360,
    pe: [[2, 0.3, 0.05, 0, 0, 0], [0, 0.2, 0.1, 0.01, 0, 0], [0, 0, 0.15, 0.02, 0, 0]],
    pk: [[0, 2, 1, 0, 0, 0], [0, 0, 2, 0.3, 0, 0], [0, 0, 3, 0.45, 0.05, 0]],
    pl: [[0, 2, 3, 0, 0, 0], [0, 0, 5, 0.6, 0, 0], [0, 0, 6, 0.9, 0.15, 0]],
    mobs: {
        fraid: W({ f_head1: 100, f_foot1: 60, f_belt2: 20, f_legs2: 15, f_sword2: 8, f_blade2: 8 }),
        fwolf: W({ f_hand1: 100, f_foot1: 40, f_neck2: 20, f_legs2: 15, f_bow2: 8, f_blade2: 8, f_hand3: 10 }),
        fbomb: W({ f_hand1: 60, f_head1: 30, f_belt2: 40, f_staff2: 10, f_bow2: 10, f_ring3: 8 }),
        fsham: W({ f_neck2: 50, f_belt2: 30, f_hand1: 40, f_staff2: 10, f_bow2: 10, f_ring3: 10 }),
        ftroll: W({ f_head1: 80, f_foot1: 30, f_legs2: 40, f_belt2: 30, f_sword2: 8, f_blade2: 8, f_head3: 10 })
    },
    king: W({ f_head1: 15, f_hand1: 15, f_foot1: 15, f_belt2: 20, f_legs2: 20, f_neck2: 20, f_sword2: 20, f_staff2: 20, f_bow2: 20, f_blade2: 20,
        f_head3: 30, f_ring3: 30, f_hand3: 30, f_body3k: 25, f_body3m: 25, f_ring4: 30, f_foot4: 30 }),
    lord: W({ f_head1: 15, f_hand1: 15, f_foot1: 15, f_belt2: 20, f_legs2: 20, f_neck2: 20, f_sword2: 25, f_staff2: 25, f_bow2: 25, f_blade2: 25,
        f_sword3: 30, f_staff3: 30, f_bow3: 30, f_blade3: 30, f_body3k: 15, f_body3m: 15,
        f_neck4: 30, f_pal4: 30, f_dk4: 30, f_am4: 30, f_wl4: 30, f_cl4: 30, f_ss4: 30, f_ba4: 30, f_ks4: 30, f_as4: 30 }),
    board: [
        { g: [[1, 2, 2, 1.5], [2, 1, 1, 1]],
            m: [['stone', 3, 26], ['purse', 1, 18], ['jobbook', 1, 14], ['stone', 5, 16], ['purse2', 1, 6], ['stone', 7, 12]] },
        { g: [[2, 2, 2, 1.5], [3, 1, 1, 0.5]],
            m: [['stone', 5, 30], ['purse', 1, 18], ['jobbook', 1, 15], ['stone', 7, 14], ['purse2', 1, 10]] },
        { g: [[2, 2, 2, 1.5], [3, 1, 1, 0.8], [4, 1, 1, 0.2], [5, 0, 1, 0.3]],
            m: [['stone', 7, 30], ['purse2', 1, 15], ['jobbook', 1, 15], ['stone', 11, 20], ['stone', 16, 14]] }
    ]
}
// 各副本的魂魄來源：mobs 精英種類 → 卡片、king 一般王、lord 終局王
// 每個副本的裝備：自己的（pre 開頭）＋白色基礎裝備（w_，所有副本共用）
for (const id in CFG.dg) { const D = CFG.dg[id]; D.all = Object.keys(GEAR).filter((k) => k.startsWith(D.pre) || k.startsWith('w_')) }
// 討伐寶箱的裝備格：王與終局王掉落池裡的有色裝備（王專屬裝備的第二個取得管道）。依品質挑格子時只從這份清單抽
for (const id in CFG.dg) { const D = CFG.dg[id]; D.wheel = [...new Set([...D.king, ...D.lord].map((e) => e[0]))].filter((k) => GEAR[k] && GEAR[k].q > 0) }

// ───── v1.13.0 裝備池擴充（Beta）：新規則的掉落池 dg.<副本>.g2 = { mobs, king, lord, wheel }
//   伺服器 _run_drop：用戶端版本 ≥ gn.cv 的請求用 g2 的池子，舊版用戶端照舊用上面的池子（不會拿到不認得的裝備，也不必全服重啟）。
//   品質機率（pe／pk／pl、轉盤每格機率）完全不變，也沒有增加判定次數：只改「抽中某個品質之後，從哪些裝備裡抽、各佔多少權重」。
//   權重設計：同品質裡武器合計約 1/3（藍色武器供過於求），防具與飾品約 2/3；紅色武器與紅色防具各半。
//   BOSS 特色：哥布林（王與霸王）＝進攻取向的防具與飾品，亡骨墓穴（守衛長與巫妖王）＝生存與施法取向；各職業的武器與衣服兩邊都有。
//   gn.k：這一版新增的裝備（舊版用戶端讀檔會丟掉，伺服器 _keep_new 依 gn 放回暫存箱）。gn.cv 在 Beta 是 Beta 的快取版本，正式發布時改成正式版的快取版本。
CFG.v = 20 // v20（v1.13.0 Beta）：新增 41 件裝備與 g2 掉落池；舊版用戶端的掉落池、所有機率與獎勵都沒有改
CFG.gn = { cv: 146, k: GEAR_NEW } // v1.13.0 已正式發布（Beta 測試期間另加 test: true → 測試設定裡新裝備賣價 0，見 tools/gen-loot-sql.mjs）
const G2 = {
    goblin: {
        mobs: {
            slime: W({ g_ring1: 100, g_belt1: 40, g_neck1: 40, g_ring2: 30, g_neck2: 10, g_legs2: 10, g_belt2: 10 }),
            rabbit: W({ g_foot1: 100, g_legs1: 60, g_ring2: 40, g_legs2: 20, g_neck2: 10, g_foot2: 10 }),
            goblin: W({ g_head1: 100, g_belt1: 80, g_body1: 60, g_sword1: 50, g_staff1: 50, g_bow1: 50, g_blade1: 50, g_legs2: 30, g_ring2: 10, g_neck2: 10, g_head2: 10 }),
            archer: W({ g_hand1: 100, g_staff1: 40, g_bow1: 40, g_neck1: 40, g_neck2: 40, g_legs2: 30, g_ring2: 10, g_hand2: 10 }),
            warrior: W({ g_sword1: 100, g_blade1: 100, g_sword1b: 60, g_blade1b: 60, g_head1: 60, g_body1: 40, g_neck2: 20, g_legs2: 20, g_ring2: 10, g_head2: 10 })
        },
        green: { g_sword1: 15, g_staff1: 15, g_bow1: 15, g_blade1: 15, g_sword1b: 10, g_blade1b: 10, g_head1: 15, g_hand1: 15, g_belt1: 15, g_body1: 15, g_foot1: 10, g_ring1: 10, g_legs1: 10, g_neck1: 10 },
        blue: { g_sword2: 25, g_staff2: 25, g_bow2: 25, g_blade2: 25, g_body2k: 20, g_body2m: 20, g_body2a: 20, g_body2s: 20, g_hand2: 25, g_foot2: 25, g_belt2: 20, g_head2: 20, g_legs2: 15, g_neck2: 15, g_ring2: 15 },
        kp: { g_ring3: 30, g_belt3: 25, g_foot3: 25, g_head3: 30, g_hand3: 30, g_legs3: 30, g_neck3: 25 },
        lp: { g_sword3: 30, g_staff3: 30, g_bow3: 30, g_blade3: 30, g_body3k: 30, g_body3m: 30, g_neck3: 25, g_hand3: 25 },
        red: { g_sword4: 35, g_staff4: 35, g_bow4: 35, g_blade4: 35, g_head4: 30, g_hand4: 30, g_foot4: 30, g_ring4: 30 },
        gold: { g_hand5: 1, g_neck5: 1, g_legs5: 1, g_ring5: 1 }
    },
    crypt: {
        mobs: {
            skel: W({ c_sword1: 100, c_blade1: 100, c_ring1: 80, c_legs1: 60, c_body1: 40, c_head2: 40, c_ring2: 10, c_neck2: 10, c_legs2: 10 }),
            ghoul: W({ c_hand1: 100, c_belt1: 80, c_neck1: 50, c_foot1: 40, c_neck2: 20, c_ring2: 20, c_head2: 20, c_hand2: 10 }),
            necro: W({ c_staff1: 100, c_bow1: 100, c_staff1b: 60, c_bow1b: 60, c_neck1: 60, c_head1: 40, c_neck2: 40, c_ring2: 40, c_head2: 10, c_belt2: 10 }),
            cguard: W({ c_sword1: 80, c_blade1: 80, c_legs1: 60, c_body1: 40, c_foot1: 30, c_head2: 40, c_ring2: 10, c_neck2: 10, c_foot2: 10 })
        },
        green: { c_sword1: 15, c_staff1: 15, c_bow1: 15, c_blade1: 15, c_staff1b: 10, c_bow1b: 10, c_legs1: 15, c_hand1: 15, c_belt1: 10, c_neck1: 10, c_ring1: 10, c_body1: 15, c_head1: 10, c_foot1: 10 },
        blue: { c_sword2: 25, c_staff2: 25, c_bow2: 25, c_blade2: 25, c_body2k: 20, c_body2m: 20, c_body2a: 20, c_body2s: 20, c_hand2: 25, c_foot2: 25, c_belt2: 20, c_legs2: 20, c_neck2: 15, c_ring2: 15, c_head2: 15 },
        kp: { c_head3: 30, c_foot3: 25, c_hand3: 30, c_legs3: 30, c_foot3b: 25, c_belt3: 30, c_ring3: 25 },
        lp: { c_sword3: 30, c_staff3: 30, c_bow3: 30, c_blade3: 30, c_neck3: 30, c_body3k: 30, c_body3m: 30 },
        red: { c_sword4: 35, c_staff4: 35, c_bow4: 35, c_blade4: 35, c_belt4: 30, c_body4: 30, c_legs4: 30, c_neck4: 30 },
        gold: { c_head5: 1, c_hand5: 1, c_ring5: 1, c_body5k: 1, c_body5m: 1 }
    }
}
for (const id in G2) {
    const S = G2[id], g2 = { mobs: S.mobs, king: W({ ...S.green, ...S.blue, ...S.kp }), lord: W({ ...S.green, ...S.blue, ...S.lp, ...S.red, ...S.gold }) }
    g2.wheel = [...new Set([...g2.king, ...g2.lord].map((e) => e[0]))].filter((k) => GEAR[k] && GEAR[k].q > 0)
    CFG.dg[id].g2 = g2
}

// ───── 單場撿取金幣的上限（P0-16，2026-12-28）：伺服器 _gold_cap 用這份設定算「這段時間出現的怪全部打倒、金幣全部撿到」最多有多少，再加 z 個標準差。
//   數字要和 game.js 的出怪與掉落規則一致（難度表 cdrop／coin／cv／ech、killEnemy 的枚數與倍率、各副本 EVENTS 的隻數）：tools/test-p0-b-gold.mjs 會讀 game.js 比對，
//   並用伺服器的函式和模擬的「完美撿取」比較。改了出怪、金幣或裝備的金幣加成之後，重跑 gen-loot-sql.mjs（兩份）與這支測試。
//   p 一般怪掉金幣的機率、cd 難度倍率、co 精英與王的金幣倍率（coin）、cv 每枚基本值、ec／bc 精英／王掉幾枚、ch 戰地寶箱的金幣、ech 隨機精英掉寶箱的機率
//   ev [[秒數, 隻數（普通難度）], …]：固定事件的怪（各副本、各種事件取最多的）；lc 終局王登場後的出怪倍率（用戶端 0.35，另外加上巫妖王叫來的亡者；小王叫來的部下不掉金幣）
//   em 精英掉落請求沒送到伺服器的容許次數；z 運氣寬限（標準差）；hi 達到上限的幾成記一筆 gold_hi；gmax 裝備金幣加成的最高總和（自動算）
CFG.gp = { p: 0.042, cd: [1, 1.4, 1.8], co: [1, 2, 3], cv: 5, ec: 3, bc: 10, ch: 25, ech: [1, 0.4, 0.4],
    ev: [[30, 32], [104, 34], [195, 40], [270, 70]], lc: 0.4, em: 6, z: 4, hi: 0.85 }
// gv：一般怪每枚金幣的價值範圍（game.js 難度表的 cv）
Object.assign(CFG.dg.goblin, { gv: [[2, 8], [4, 16], [8, 32]] }); Object.assign(CFG.dg.crypt, { gv: [[2, 8], [4, 16], [8, 32]] })
Object.assign(CFG.dg.castle, { gv: [[3, 10], [5, 21], [11, 43]] }); Object.assign(CFG.dg.forge, { gv: [[4, 12], [6, 26], [13, 53]] })
{ // items.<裝備>.g：這件裝備的金幣加成 %；gmax：每個欄位取最高的一件（戒指兩格）
    const best = {}
    for (const k in GEAR) { const I = GEAR[k], g = ((I.ex && I.ex.gold) || 0) + ((I.st && I.st.gold) || 0); if (g > 0 && CFG.items[k]) { CFG.items[k].g = g; best[I.slot] = Math.max(best[I.slot] || 0, g) } }
    CFG.gp.gmax = Object.keys(best).reduce((a, s) => a + best[s] * (s === 'ring' ? 2 : 1), 0)
}
// 背包裡可以直接使用的道具（P0-14：伺服器 item_use 執行）：gold 換成幾金幣；give 打開得到 [[道具, 數量], …]
CFG.use = { purse: { gold: 200 }, purse2: { gold: 1000 }, nb_box: { give: [['purse', 1]] } }

// 擲骰（用戶端的訪客模式與本機測試用；伺服器的 _gear_pick／_board_make 是同一套演算法的 SQL 版）
const BOARD_N = 20 // 討伐寶箱的格數（外圈 6×6）
const dgCfg = (id) => { const D = CFG.dg[id]; return D && D.g2 ? { ...D, ...D.g2 } : D } // v1.13.0：這一版的用戶端一律用新規則的掉落池 g2（伺服器依用戶端版本決定，見 CFG.gn）
const at = (a, i) => a[Math.min(Math.max(i, 0), a.length - 1)]
const nDiff = (id) => (dgCfg(id) ? dgCfg(id).nd : 0) // 這個副本有幾個難度
function pickW(list, wOf, rnd) { let tot = 0; for (const e of list) tot += wOf(e); let r = rnd() * tot; for (const e of list) if ((r -= wOf(e)) < 0) return e; return list[list.length - 1] }
const qOf = (k) => (CFG.items[k] && CFG.items[k].q) || 0
// 這個職業穿得上嗎（cls 空白 = 不限）：通用、自己職業的、或借穿的職業（CFG.wear）
// v1.1.1：借穿只限武器以外（弓手不能拿法杖、武士不能拿騎士劍）；伺服器 _wear_ok 同一套規則
const clsBase = (cls) => (CFG.job.adv && CFG.job.adv[cls] ? CFG.job.adv[cls].base : cls) // 二轉沿用一轉職業的裝備（伺服器 _cls_base）
// 第三章起：c 可以是二轉職業本身（只有它能穿）；a = 1 的裝備只有二轉職業能穿（cls 是一轉職業時不行）
const wearOK = (k, cls) => { const I = CFG.items[k], c = I && I.c, b = clsBase(cls); return !cls || !c || ((c === cls || c === b || (!I.w && c === CFG.wear[b])) && (!I.a || b !== cls)) }
// 同品質的候選：白裝從整個副本的白裝裡抽（只留這個職業穿得上的，權重 1）；有色裝備只從這個來源的掉落池抽。
// CFG.nofb（v1.0.3 起）：池裡沒有這個品質就不掉——不再從整個副本補抽，王專屬裝備不會從精英身上掉出來。舊設定（沒有 nofb）維持舊行為
const candOf = (D, pool, q, cls) => {
    const ok = (k) => qOf(k) === q && (q > 0 || wearOK(k, cls))
    if (q === 0 && CFG.nofb) return D.all.filter(ok).map((k) => [k, 1])
    const c = pool.filter((e) => ok(e[0])); return c.length || CFG.nofb ? c : D.all.filter(ok).map((k) => [k, 1])
}
// 這個來源・難度的機率表：精英 pe、王 pk、終局王 pl（舊設定只有 pq：王與終局王共用）；還沒開放的品質一律 0（機率不轉給其他品質，直接算沒掉）
const boss = (src) => src === 'king' || src === 'lord'
// dg：副本（id 或設定）——有自己的品質機率表（第三章起 dg.pe／pk／pl）就用它的，沒有就用全域的表（伺服器 _run_drop 同一套規則）
const qOK = (q, diff) => { const r = CFG.qr && at(CFG.qr, diff); return q <= CFG.qmax && (!r || (q >= r[0] && q <= r[1])) } // 這個難度允許的品質（qr）且已開放（qmax）
const tblOf = (src, diff, dg) => { const D = typeof dg === 'string' ? CFG.dg[dg] : dg, o = (k) => (D && D[k]) || CFG[k]; return at(src === 'king' ? o('pk') || CFG.pq : src === 'lord' ? o('pl') || CFG.pq : o('pe'), diff).map((p, q) => (qOK(q, diff) ? p : 0)) }
// 擲一次：回傳掉到的裝備 key，沒掉回傳 null
function rollGear(D, pool, diff, rnd, src, cls) {
    const pq = tblOf(src, diff, D); let r = rnd() * 100, q = -1
    for (let i = 0; i < pq.length; i++) { if (r < pq[i]) { q = i; break } r -= pq[i] }
    if (q < 0) return null
    const cand = candOf(D, pool, q, cls); return cand.length ? pickW(cand, (e) => e[1], rnd)[0] : null
}
// src：怪物種類（精英）、'king'、'lord'。cls：這場的職業（白裝只掉穿得上的）。回傳 { items: [k…], stones }
function rollDrop(dg, diff, src, rnd = Math.random, cls = '') {
    const D = dgCfg(dg), out = { items: [], stones: 0 }; if (!D) return out
    const pool = boss(src) ? D[src] : D.mobs[src]; if (!pool) return out
    const k = rollGear(D, pool, diff, rnd, src, cls); if (k) out.items.push(k)
    if (boss(src)) out.stones = at(D.sb, diff)
    else if (rnd() < at(D.se, diff)) out.stones = 1
    return out
}
// ── 討伐寶箱：產生一個新的獎勵盤面。回傳 [[道具, 數量, 機率%], …]（BOARD_N 格，順時針；機率合計 100）
function makeBoard(dg, diff, cls = '', rnd = Math.random) {
    const D = dgCfg(dg), B = at(D.board, diff), cells = []
    const shuffle = (a) => { for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(rnd() * (i + 1)); [a[i], a[j]] = [a[j], a[i]] } return a }
    for (const [q, mn, mx, pct] of B.g) {
        if (!qOK(q, diff)) continue
        const cand = shuffle((q > 0 && D.wheel ? D.wheel : D.all).filter((k) => qOf(k) === q && (q > 0 || wearOK(k, cls)))); if (!cand.length) continue
        const n = mn + Math.floor(rnd() * (mx - mn + 1))
        for (let i = 0; i < n; i++) cells.push([cand[i % cand.length], 1, pct]) // 同一件盡量不重複
    }
    const left = 100 - cells.reduce((a, c) => a + c[2], 0), mis = []
    for (let j = 0; cells.length + mis.length < BOARD_N; j++) mis.push(j < B.m.length ? B.m[j] : pickW(B.m, (e) => e[2], rnd))
    const tw = mis.reduce((a, e) => a + e[2], 0)
    for (const [k, n, w] of mis) cells.push([k, n, +(left * w / tw).toFixed(4)])
    return shuffle(cells)
}
function rollBoard(board, rnd = Math.random) { return pickW(board.map((c, i) => [i, c[2]]), (e) => e[1], rnd)[0] }
// 盤面的品質摘要（顯示用）：{ gear: [各品質合計%], misc: { 道具: 合計% } }
function boardSum(board) {
    const gear = [0, 0, 0, 0, 0, 0], misc = {}
    for (const [k, n, p] of board) { if (GEAR[k]) gear[GEAR[k].q] += p; else misc[k + (n > 1 ? '×' + n : '')] = (misc[k + (n > 1 ? '×' + n : '')] || 0) + p }
    return { gear, misc }
}
// 某件裝備在這個副本・難度的掉落機率（顯示用）：[[來源, 機率], …]；src 'elite:<怪物>'／'king'／'lord'／'wheel'（討伐寶箱：平均每個盤面）
function gearOdds(dg, diff, k, cls = '') {
    const D = dgCfg(dg), out = [], q = qOf(k)
    if (q === 0 && !wearOK(k, cls)) return out
    const p1 = (pool, src) => { const pq = tblOf(src, diff, D); if (!pq[q]) return 0; const cand = candOf(D, pool, q, cls), e = cand.find((c) => c[0] === k); return e ? (pq[q] / 100) * (e[1] / cand.reduce((a, c) => a + c[1], 0)) : 0 }
    for (const m in D.mobs) { const p = p1(D.mobs[m], m); if (p > 0) out.push(['elite:' + m, p]) }
    for (const b of ['king', 'lord']) { const p = p1(D[b], b); if (p > 0) out.push([b, p]) }
    const g = qOK(q, diff) && at(D.board, diff).g.find((e) => e[0] === q)
    const wl = q > 0 && D.wheel ? D.wheel : D.all
    if (g && wl.includes(k)) { const nk = wl.filter((x) => qOf(x) === q && (q > 0 || wearOK(x, cls))).length; out.push(['wheel', ((g[1] + g[2]) / 2) * g[3] / 100 / nk]) }
    return out
}
// 這個難度掉得出來的品質（顯示用）：[最低, 最高]
function qRange(diff, src, dg) { const T = (src ? [src] : ['elite', 'king', 'lord']).map((s) => tblOf(s, diff, dg)), a = T[0].map((_, i) => (T.some((t) => t[i] > 0) ? i : -1)).filter((i) => i >= 0); return [a[0], a[a.length - 1]] }
// 王專屬：只在王／終局王的掉落池、不在任何精英池裡的有色裝備（討伐委託標★）
function bossOnly(dg, k) { const D = dgCfg(dg); return !!D && qOf(k) > 0 && D.wheel.includes(k) && !Object.values(D.mobs).some((p) => p.some((e) => e[0] === k)) }
// 每個副本的品質表與討伐寶箱是否都在 qr 範圍內：回傳違規清單 ['castle.pk[0] 紫 0.1', …]（空陣列＝符合）
function qrBad() {
    const out = [], NM = ['白', '綠', '藍', '紫', '紅', '金']
    for (const id in CFG.dg) {
        const D = CFG.dg[id]
        for (const t of ['pe', 'pk', 'pl']) { const T = D[t] || CFG[t]; for (let d = 0; d < D.nd; d++) at(T, d).forEach((p, q) => { if (p > 0 && q <= CFG.qmax && !qOK(q, d)) out.push(`${id}.${t}[${d}] ${NM[q]} ${p}`) }) }
        for (let d = 0; d < D.nd; d++) for (const g of at(D.board, d).g) if (g[3] > 0 && g[2] > 0 && g[0] <= CFG.qmax && !qOK(g[0], d)) out.push(`${id}.board[${d}] ${NM[g[0]]} ${g[3]}`)
    }
    return out
}
root.OL_LOOT = { qOK, qrBad, GEAR, GEAR_NEW, dgCfg, MISC, CFG, SELL, SELL2, SELL2_LEATHER, BOARD_N, rollDrop, makeBoard, rollBoard, boardSum, wearOK, gearOdds, qRange, bossOnly, tblOf, nDiff, at }
})(typeof window !== 'undefined' ? window : globalThis)
