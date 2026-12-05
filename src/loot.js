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
    g_sword1: { name: '粗鐵闊劍', li: 0, slot: 'weapon', cls: 'knight', q: 1, st: { atk: 14 }, desc: '哥布林戰士從商隊搶來的闊劍，刃口滿是缺角，但夠重。' },
    g_staff1: { name: '獸骨法杖', li: 1, slot: 'weapon', cls: 'mage', q: 1, st: { atk: 12 }, ex: { area: 4 }, desc: '杖頭綁著小獸的頭骨，哥布林薩滿學徒的入門法器。' },
    g_head1: { name: '哥布林皮盔', li: 2, slot: 'head', q: 1, st: { hp: 16, def: 1 }, desc: '釘了幾顆鐵釘的硬皮盔，尺寸意外地合人類的頭。' },
    g_foot1: { name: '疤兔毛靴', li: 3, slot: 'foot', q: 1, st: { hp: 10 }, ex: { spd: 5 }, desc: '用疤兔的毛皮滾邊，穿上後腳步輕得像在草上跳。' },
    g_ring1: { name: '史萊姆膠戒', li: 4, slot: 'ring', q: 1, st: { hp: 12 }, ex: { regen: 0.15 }, desc: '凝固的史萊姆核做成的戒面，傷口沾到會慢慢癒合。' },
    g_hand1: { name: '獵手護腕', li: 5, slot: 'hand', q: 1, st: { atk: 5 }, ex: { crit: 3 }, desc: '哥布林弓手的護腕，手腕穩了，下手自然準。' },
    g_belt1: { name: '掠奪者腰帶', li: 6, slot: 'belt', q: 1, st: { hp: 12 }, ex: { gold: 12 }, desc: '掛滿錢袋的腰帶，金幣好像會自己跳進來。' },
    g_sword2: { name: '血牙戰刃', li: 7, slot: 'weapon', cls: 'knight', q: 2, st: { atk: 17 }, ex: { crit: 5 }, desc: '鋸齒狀的彎刃，砍中要害時撕得特別深。' },
    g_staff2: { name: '薩滿圖騰杖', li: 8, slot: 'weapon', cls: 'mage', q: 2, st: { atk: 15 }, ex: { cdr: 5 }, desc: '刻著鬼臉的圖騰杖，羽毛隨咒語節奏顫動。' },
    g_body2k: { name: '戰士鎖甲', li: 9, slot: 'body', cls: 'knight', q: 2, st: { hp: 32, def: 2 }, desc: '哥布林戰士隊長的鎖子甲，環扣粗糙卻扎實。' },
    g_body2m: { name: '薩滿獸皮袍', li: 10, slot: 'body', cls: 'mage', q: 2, st: { hp: 22, def: 1 }, ex: { cdr: 4 }, desc: '毛領獸皮袍，內襯縫滿助咒的獸牙。' },
    g_legs2: { name: '獵手皮褲', li: 11, slot: 'legs', q: 2, st: { hp: 18 }, ex: { spd: 4 }, desc: '便於追獵的軟皮長褲。' },
    g_neck2: { name: '狼牙項鍊', li: 12, slot: 'neck', q: 2, st: { atk: 6 }, ex: { critd: 15 }, desc: '一串邊境野狼的獠牙，戴著它的人下手特別狠。' },
    g_ring2: { name: '幸運兔腳戒', li: 13, slot: 'ring', q: 2, st: { hp: 8 }, ex: { xp: 6, magnet: 20 }, desc: '繫著疤兔後腳的戒指，據說能帶來好運。' },
    g_sword3: { name: '狂戰士裂顱斧', li: 14, slot: 'weapon', cls: 'knight', q: 3, st: { atk: 20 }, ex: { boss: 12, sk_giant: 15 }, desc: '血月狂戰士的重斧，專為劈開大傢伙的腦袋而生。' },
    g_staff3: { name: '烈焰圖騰杖', li: 15, slot: 'weapon', cls: 'mage', q: 3, st: { atk: 18 }, ex: { sk_meteor: 15, burn: 12 }, desc: '杖頭的火焰從不熄滅，薩滿祭司用它點燃整片草原。' },
    g_ring3: { name: '哥布林王的指環', li: 16, slot: 'ring', q: 3, st: { atk: 8 }, ex: { gold: 15, boss: 8 }, desc: '哥布林王從手指上被拔下來的金戒，還留著牠的貪婪。' },
    g_belt3: { name: '戰吼腰帶', li: 17, slot: 'belt', q: 3, st: { hp: 24 }, ex: { fury: 15 }, desc: '獸角扣環的戰腰帶，繫上後胸口像有戰鼓在敲。' },
    g_foot3: { name: '疾風綁腿', li: 18, slot: 'foot', q: 3, st: { hp: 14 }, ex: { spd: 7, dash: 10 }, desc: '綁著風羽的輕綁腿，翻身閃躲快上一拍。' },
    g_sword4: { name: '霸王裂地劍', li: 19, slot: 'weapon', cls: 'knight', q: 4, st: { atk: 24 }, ex: { area: 10, sk_flame: 20 }, desc: '終焉・哥布林霸王的巨劍，劍身裂縫裡還流著熔岩般的怒火。' },
    g_staff4: { name: '血月祭司杖', li: 20, slot: 'weapon', cls: 'mage', q: 4, st: { atk: 22 }, ex: { cdr: 6, sk_chain: 20 }, desc: '杖頭的血色彎月會呼應雷雲，祭司用它召來血月。' },
    g_head4: { name: '哥布林王冠', li: 21, slot: 'head', q: 4, st: { hp: 30, def: 2 }, ex: { gold: 20, xp: 8 }, desc: '粗金打成、插著獠牙的王冠——王倒下之後，它就是你的了。' },
    g_hand5: { name: '霸王護手', li: 22, slot: 'hand', q: 5, st: { atk: 10 }, ex: { crit: 6 }, fx: 'king', desc: '霸王揮劍時戴的尖刺護手。斬下強敵的那一刻，它會燒起來。' },
    g_neck5: { name: '血月獠牙', li: 23, slot: 'neck', q: 5, st: { atk: 9 }, ex: { critd: 25 }, fx: 'rage', desc: '嵌在黃金裡的赤紅獠牙，主人流的血越多，它越亢奮。' },
    g_legs5: { name: '霸王脛甲', li: 24, slot: 'legs', q: 5, st: { hp: 36, def: 2 }, ex: { spd: 5 }, fx: 'stomp', desc: '鑲金的重脛甲，落地的每一步都讓大地發顫。' },
    g_ring5: { name: '霸王印戒', li: 25, slot: 'ring', q: 5, st: { atk: 8, hp: 15 }, fx: 'bolt', desc: '號令哥布林大軍的印戒，雷黃色的寶石裡困著一場風暴。' },
    // ───── 亡骨墓穴：不死與詛咒（生命、防禦、冷卻、冰凍、反傷）
    c_sword1: { name: '鏽蝕骨刃', li: 26, slot: 'weapon', cls: 'knight', q: 1, st: { atk: 15 }, desc: '磨尖的大腿骨配上生鏽的護手，骷髏兵的制式武器。' },
    c_staff1: { name: '朽骨法杖', li: 27, slot: 'weapon', cls: 'mage', q: 1, st: { atk: 13 }, ex: { area: 4 }, desc: '朽木杖身接著一截指骨，仍殘留著亡靈術的餘溫。' },
    c_belt1: { name: '裹屍布腰帶', li: 28, slot: 'belt', q: 1, st: { hp: 16 }, ex: { regen: 0.1 }, desc: '從古老裹屍布撕下的布條，纏在腰上竟有些安心。' },
    c_hand1: { name: '食屍鬼爪套', li: 29, slot: 'hand', q: 1, st: { atk: 5 }, ex: { lifek: 0.1 }, desc: '食屍鬼的利爪做成的手套，嚐到血就會長回力氣。' },
    c_legs1: { name: '墓土護脛', li: 30, slot: 'legs', q: 1, st: { hp: 18, def: 1 }, desc: '沾滿墓土的鐵護脛，沉，但擋得住啃咬。' },
    c_ring1: { name: '白骨指環', li: 31, slot: 'ring', q: 1, st: { hp: 6, def: 1 }, desc: '整塊白骨磨成的素戒，冰涼而堅硬。' },
    c_neck1: { name: '殘燭護符', li: 32, slot: 'neck', q: 1, st: { hp: 12 }, ex: { magnet: 15 }, desc: '一小截不滅的殘燭，替你照出黑暗裡散落的東西。' },
    c_sword2: { name: '守衛重劍', li: 33, slot: 'weapon', cls: 'knight', q: 2, st: { atk: 18 }, ex: { boss: 8 }, desc: '墓穴守衛守了千年的重劍，專斬闖入的強者。' },
    c_staff2: { name: '亡靈術士之杖', li: 34, slot: 'weapon', cls: 'mage', q: 2, st: { atk: 16 }, ex: { sk_poison: 15 }, desc: '杖頭骷髏的眼窩冒著綠光，瘴氣聞之而來。' },
    c_body2k: { name: '墓穴守衛胸甲', li: 35, slot: 'body', cls: 'knight', q: 2, st: { hp: 36, def: 3 }, desc: '厚重的殉葬鐵甲，上頭的鏽比鐵還硬。' },
    c_body2m: { name: '亡靈術士長袍', li: 36, slot: 'body', cls: 'mage', q: 2, st: { hp: 24, def: 1 }, ex: { area: 6 }, desc: '暗紫長袍，下襬繡著擴張咒域的符文。' },
    c_neck2: { name: '冥燈護符', li: 37, slot: 'neck', q: 2, st: { hp: 16 }, ex: { cdr: 5 }, desc: '一盞小小的冥燈，照著它念咒特別順口。' },
    c_ring2: { name: '縛魂戒', li: 38, slot: 'ring', q: 2, st: { atk: 5 }, ex: { chill: 12 }, desc: '纏著細鎖鏈的黑戒，被凍住的靈魂逃不出它的手心。' },
    c_head2: { name: '骷髏兵頭盔', li: 39, slot: 'head', q: 2, st: { hp: 22, def: 2 }, ex: { thorn: 3 }, desc: '帶刺的鐵盔，撞上來的東西會先痛。' },
    c_sword3: { name: '霜寒處刑劍', li: 40, slot: 'weapon', cls: 'knight', q: 3, st: { atk: 21 }, ex: { sk_kice: 15, chill: 12 }, desc: '結著千年寒霜的處刑大劍，凍住的脖子最好砍。' },
    c_staff3: { name: '冥魂法典杖', li: 41, slot: 'weapon', cls: 'mage', q: 3, st: { atk: 19 }, ex: { sk_hole: 15, sk_laser: 15 }, desc: '杖頭懸著一本自己翻頁的禁書，紫色魂火為它照明。' },
    c_head3: { name: '守衛長塔盔', li: 42, slot: 'head', q: 3, st: { hp: 30, def: 3 }, ex: { thorn: 6 }, desc: '墓穴守衛長的高塔盔，敲上去的東西都會被震回去。' },
    c_neck3: { name: '魂匣碎片', li: 43, slot: 'neck', q: 3, st: { atk: 8 }, ex: { fury: 12, cdr: 3 }, desc: '擊碎魂匣時留下的晶片，裡頭的魂力還在翻湧。' },
    c_foot3: { name: '幽魂步履', li: 44, slot: 'foot', q: 3, st: { hp: 14 }, ex: { spd: 5, dash: 12 }, desc: '半透明的靴子，穿上後連自己的腳步聲都聽不見。' },
    c_sword4: { name: '亡骨王劍', li: 45, slot: 'weapon', cls: 'knight', q: 4, st: { atk: 25 }, ex: { critd: 20 }, fx: 'corpse', desc: '以脊骨鑄成的王者之劍，死在它之下的亡骸會再炸開一次。' },
    c_staff4: { name: '巫妖王的冥魂杖', li: 46, slot: 'weapon', cls: 'mage', q: 4, st: { atk: 23 }, ex: { cdr: 8 }, fx: 'bone', desc: '骷髏手掌托著一團冥魂火，巫妖王用它號令萬骨。' },
    c_belt4: { name: '守衛長鎖鏈腰帶', li: 47, slot: 'belt', q: 4, st: { hp: 40, def: 2 }, fx: 'nova', desc: '骷髏扣環的重鎖鏈，受到衝擊時會噴出墓穴的寒氣。' },
    c_head5: { name: '巫妖王冠', li: 48, slot: 'head', q: 5, st: { hp: 34, def: 2 }, ex: { cdr: 6 }, fx: 'soul', desc: '黃金與白骨交纏的王冠，每一個倒下的敵人都會成為它的祭品。' },
    c_hand5: { name: '冥魂法手', li: 49, slot: 'hand', q: 5, st: { atk: 10 }, ex: { area: 8 }, fx: 'curse', desc: '燃著冥火的手套，被它碰過的敵人會從內側開始腐朽。' },
    c_body5k: { name: '亡骨君王鎧', li: 50, slot: 'body', cls: 'knight', q: 5, st: { hp: 48, def: 4 }, fx: 'undying', desc: '白骨與黃金鑄成的王鎧，穿著它的人，死神也得多敲一次門。' },
    c_body5m: { name: '亡骨君王袍', li: 51, slot: 'body', cls: 'mage', q: 5, st: { hp: 34, def: 2 }, ex: { cdr: 5 }, fx: 'undying', desc: '黑金王袍，織進了巫妖王一半的不死之力。' },
    c_ring5: { name: '永眠之戒', li: 52, slot: 'ring', q: 5, st: { hp: 20, def: 1 }, ex: { regen: 0.3 }, fx: 'sshield', desc: '戒面是一隻闔上的眼。它睡著的時候，會有魂魄替你擋刀。' }
}
// 新道具
const MISC = {
    purse2: { name: '大金幣袋', li: 53, use: 'gold', v: 1000, q: 2, stack: 99, desc: '塞得鼓鼓的大錢袋。使用後獲得 1000 金幣。' },
    jobbook: { name: '勇者手記', li: 54, use: 'jobxp', v: 300, q: 2, stack: 99, desc: '前人留下的討伐筆記。使用後，目前的職業獲得 300 JOB 經驗。' }
}
const SELL = [0, 20, 50, 120, 300, 800] // 各品質裝備賣給商人的價格
const W = (o) => Object.entries(o) // { key: 權重 } → [[key, 權重]]
// ───── 伺服器也會用到的設定（純資料，會原封不動存成 JSON）
const CFG = {
    v: 2,
    // 品質分布 qd[來源][難度] = [白, 綠, 藍, 紫, 紅, 金] 的權重：掉落時先抽品質，再從該來源的掉落池裡抽同品質的裝備
    //（掉落池沒有這個品質時，從整個副本同品質的裝備裡平均抽一件）。權重 0 = 這個難度不會掉這個品質。
    //   普通：綠～藍（以綠為主）　困難：綠～紫（以藍為主）　地獄：藍～金；紅、金只在地獄出現。討伐寶箱的轉盤每個難度各有一套格子，同樣遵守這個範圍。
    qd: {
        elite: [[0, 85, 15, 0, 0, 0], [0, 35, 55, 10, 0, 0], [0, 0, 70, 25, 4.5, 0.5]],
        king: [[0, 60, 40, 0, 0, 0], [0, 15, 60, 25, 0, 0], [0, 0, 50, 38, 10, 2]],
        lord: [[0, 35, 65, 0, 0, 0], [0, 5, 55, 40, 0, 0], [0, 0, 0, 70, 25, 5]]
    },
    items: {}, // 下面自動填：k → { q, w 是否武器, sell 賣價 }；以及有金幣價值／可購買／免費的道具
    dg: {
        goblin: {
            pre: 'g_', all: [], // all：這個副本的全部裝備（下面依 pre 自動填）
            gear: [1, 1.4, 1.8], coin: [1, 2, 3], clear: [100, 200, 400], first: [300, 600, 1200],
            sc: [2, 3, 5], sf: 3, se: [0.25, 0.35, 0.45], sb: [1, 2, 3], // 強化石：通關、首通加碼、精英掉 1 顆的機率、每隻王幾顆
            ep: 0.18, // 精英掉裝備的基礎機率（再乘 gear）
            er: [0.03, 0.12, 0.2], // 每秒最多可以回報幾隻精英（伺服器用來擋灌水）
            mobs: {
                slime: W({ g_ring1: 100, g_belt1: 40, g_ring2: 20 }),
                rabbit: W({ g_foot1: 100, g_ring2: 40, g_foot3: 10 }),
                goblin: W({ g_head1: 100, g_belt1: 80, g_sword1: 50, g_staff1: 50, g_legs2: 30, g_belt3: 8 }),
                archer: W({ g_hand1: 100, g_legs2: 40, g_neck2: 40, g_staff1: 40, g_staff2: 25, g_foot3: 10 }),
                warrior: W({ g_sword1: 100, g_head1: 60, g_sword2: 40, g_body2k: 35, g_body2m: 35, g_sword3: 8, g_staff3: 8, g_belt3: 8 })
            },
            // 王：必掉 n 件，另有 x（再乘 gear，最高 1）的機率多掉一件
            king: { n: 1, x: 0.3, pool: W({ g_sword2: 30, g_staff2: 30, g_body2k: 25, g_body2m: 25, g_neck2: 25, g_ring3: 16, g_sword3: 14, g_staff3: 14, g_belt3: 10, g_foot3: 10, g_head4: 5 }) },
            lord: { n: 1, x: 0.5, pool: W({ g_sword3: 20, g_staff3: 20, g_ring3: 16, g_belt3: 14, g_foot3: 14, g_sword4: 6, g_staff4: 6, g_head4: 5, g_hand5: 1.2, g_neck5: 1.2, g_legs5: 1.2, g_ring5: 1.2 }) },
            // 討伐寶箱的轉盤（每個難度一套）：[道具, 數量, 權重]，順序 = 外圈從左上角順時針
            wheel: [
                [['stone', 2, 14], ['g_sword1', 1, 6], ['purse', 1, 10], ['g_ring2', 1, 3], ['g_sword2', 1, 2], ['jobbook', 1, 6], ['g_staff1', 1, 6], ['stone', 3, 9], ['g_head1', 1, 6], ['g_body2k', 1, 2],
                    ['g_neck2', 1, 2], ['g_foot1', 1, 6], ['purse2', 1, 2], ['g_staff2', 1, 2], ['g_legs2', 1, 3], ['g_hand1', 1, 6], ['stone', 5, 4], ['g_belt1', 1, 6], ['g_body2m', 1, 2], ['g_ring1', 1, 6]],
                [['stone', 3, 14], ['g_sword2', 1, 5], ['purse', 1, 8], ['g_ring3', 1, 2], ['g_sword1', 1, 3], ['jobbook', 1, 8], ['g_staff2', 1, 5], ['stone', 5, 9], ['g_sword3', 1, 1.5], ['g_body2k', 1, 4],
                    ['g_neck2', 1, 5], ['g_belt3', 1, 2], ['purse2', 1, 4], ['g_staff3', 1, 1.5], ['g_legs2', 1, 4], ['g_foot3', 1, 2], ['stone', 8, 4], ['g_staff1', 1, 3], ['g_body2m', 1, 4], ['g_ring2', 1, 4]],
                [['stone', 5, 12], ['g_sword3', 1, 3], ['purse2', 1, 8], ['g_ring3', 1, 3], ['g_hand5', 1, 0.8], ['jobbook', 1, 8], ['g_staff3', 1, 3], ['stone', 8, 8], ['g_sword4', 1, 1.6], ['g_neck2', 1, 5],
                    ['g_neck5', 1, 0.8], ['g_belt3', 1, 3], ['jobbook', 2, 4], ['g_staff4', 1, 1.6], ['g_legs5', 1, 0.8], ['g_foot3', 1, 3], ['stone', 12, 4], ['g_head4', 1, 1.6], ['g_ring5', 1, 0.8], ['g_legs2', 1, 4]]
            ]
        },
        crypt: {
            pre: 'c_', all: [],
            gear: [1, 1.4, 1.8], coin: [1, 2, 3], clear: [150, 300, 600], first: [450, 900, 1800],
            sc: [3, 4, 6], sf: 3, se: [0.3, 0.4, 0.5], sb: [2, 3, 4],
            ep: 0.2, er: [0.04, 0.12, 0.2],
            mobs: {
                skel: W({ c_sword1: 100, c_ring1: 80, c_legs1: 60, c_head2: 30 }),
                ghoul: W({ c_hand1: 100, c_belt1: 80, c_neck1: 50, c_foot3: 8 }),
                necro: W({ c_staff1: 100, c_neck1: 60, c_staff2: 40, c_body2m: 30, c_neck2: 30, c_ring2: 30, c_staff3: 8 }),
                cguard: W({ c_sword1: 80, c_legs1: 60, c_sword2: 40, c_body2k: 35, c_head2: 35, c_sword3: 8, c_head3: 6 })
            },
            king: { n: 1, x: 0.3, pool: W({ c_sword2: 30, c_staff2: 30, c_body2k: 25, c_body2m: 25, c_head2: 20, c_neck2: 20, c_ring2: 20, c_head3: 16, c_sword3: 12, c_staff3: 12, c_neck3: 10, c_foot3: 10, c_belt4: 5 }) },
            lord: { n: 1, x: 0.5, pool: W({ c_sword3: 18, c_staff3: 18, c_neck3: 16, c_foot3: 14, c_head3: 12, c_sword4: 6, c_staff4: 6, c_belt4: 5, c_head5: 1.2, c_hand5: 1.2, c_ring5: 1.2, c_body5k: 1, c_body5m: 1 }) },
            wheel: [
                [['stone', 3, 14], ['c_sword1', 1, 6], ['purse', 1, 10], ['c_head2', 1, 3], ['c_sword2', 1, 2], ['jobbook', 1, 6], ['c_staff1', 1, 6], ['stone', 4, 9], ['c_belt1', 1, 6], ['c_body2k', 1, 2],
                    ['c_neck2', 1, 3], ['c_hand1', 1, 6], ['purse2', 1, 2], ['c_staff2', 1, 2], ['c_ring2', 1, 3], ['c_legs1', 1, 6], ['stone', 6, 4], ['c_neck1', 1, 6], ['c_body2m', 1, 2], ['c_ring1', 1, 6]],
                [['stone', 4, 14], ['c_sword2', 1, 5], ['purse', 1, 8], ['c_head3', 1, 2], ['c_sword1', 1, 3], ['jobbook', 1, 8], ['c_staff2', 1, 5], ['stone', 6, 9], ['c_sword3', 1, 1.5], ['c_body2k', 1, 4],
                    ['c_neck2', 1, 5], ['c_neck3', 1, 2], ['purse2', 1, 4], ['c_staff3', 1, 1.5], ['c_head2', 1, 4], ['c_foot3', 1, 2], ['stone', 10, 4], ['c_staff1', 1, 3], ['c_body2m', 1, 4], ['c_ring2', 1, 4]],
                [['stone', 6, 12], ['c_sword3', 1, 3], ['purse2', 1, 8], ['c_head3', 1, 3], ['c_head5', 1, 0.8], ['jobbook', 1, 8], ['c_staff3', 1, 3], ['stone', 10, 8], ['c_sword4', 1, 1.6], ['c_neck2', 1, 5],
                    ['c_hand5', 1, 0.8], ['c_neck3', 1, 3], ['jobbook', 2, 4], ['c_staff4', 1, 1.6], ['c_body5k', 1, 0.7], ['c_foot3', 1, 3], ['stone', 15, 4], ['c_belt4', 1, 1.6], ['c_body5m', 1, 0.7], ['c_ring5', 1, 0.8]]
            ]
        }
    },
    // 存檔檢查（save_put）用的金幣價值：val = 這個道具值多少金幣（使用／購買時等值轉換）
    val: { purse: 200, purse2: 1000, rename: 300, nb_box: 200, potion: 20 }, // potion：已移除的舊道具，只用來換算舊存檔（每瓶 20 金幣）
    stack: { stone: 99, purse: 99, purse2: 99, jobbook: 99, rename: 99 },
    bag: 48, box: 60 // 背包格數、暫存箱上限
}
for (const k in GEAR) { const I = GEAR[k]; CFG.items[k] = { q: I.q, w: I.slot === 'weapon' ? 1 : 0, sell: SELL[I.q] } }
Object.assign(CFG.items, { t_blade: { q: 2, w: 1, sell: 0 }, t_guard: { q: 2, w: 0, sell: 0 }, stone: { q: 1 }, jobbook: { q: 2 }, purse: { q: 0 }, purse2: { q: 2 } })
for (const id in CFG.dg) { const D = CFG.dg[id]; D.all = Object.keys(GEAR).filter((k) => k.startsWith(D.pre)) }

// 擲骰（用戶端的訪客模式與本機測試用；伺服器的 run_drop 是同一套演算法的 SQL 版）
const dgCfg = (id) => CFG.dg[id]
const at = (a, i) => a[Math.min(Math.max(i, 0), a.length - 1)]
const nDiff = (id) => (dgCfg(id) ? dgCfg(id).gear.length : 0) // 這個副本有幾個難度
function pickW(list, wOf, rnd) { let tot = 0; for (const e of list) tot += wOf(e); let r = rnd() * tot; for (const e of list) if ((r -= wOf(e)) < 0) return e; return list[list.length - 1] }
const qOf = (k) => (CFG.items[k] && CFG.items[k].q) || 0
const qdOf = (kind, diff) => at(CFG.qd[kind], diff)
// 先依品質分布抽品質，再從掉落池抽同品質的一件（池裡沒有就從整個副本同品質的裝備平均抽）
function pickGear(D, pool, kind, diff, rnd) {
    const qd = qdOf(kind, diff), q = pickW(qd.map((w, i) => [i, w]), (e) => e[1], rnd)[0]
    let cand = pool.filter((e) => qOf(e[0]) === q)
    if (!cand.length) cand = D.all.filter((k) => qOf(k) === q).map((k) => [k, 1])
    if (!cand.length) cand = pool
    return pickW(cand, (e) => e[1], rnd)[0]
}
// src：怪物種類（精英）、'king'、'lord'。回傳 { items: [k…], stones }
function rollDrop(dg, diff, src, rnd = Math.random) {
    const D = dgCfg(dg), out = { items: [], stones: 0 }; if (!D) return out
    const g = at(D.gear, diff)
    if (src === 'king' || src === 'lord') {
        const B = D[src]
        for (let i = 0; i < B.n; i++) out.items.push(pickGear(D, B.pool, src, diff, rnd))
        if (rnd() < Math.min(1, B.x * g)) out.items.push(pickGear(D, B.pool, src, diff, rnd))
        out.stones = at(D.sb, diff)
    } else {
        const pool = D.mobs[src]; if (!pool) return out
        if (rnd() < D.ep * g) out.items.push(pickGear(D, pool, 'elite', diff, rnd))
        if (rnd() < at(D.se, diff)) out.stones = 1
    }
    return out
}
// 討伐寶箱轉盤：這個難度的格子、停在第幾格、每一格的機率（顯示用）
const wheelOf = (dg, diff) => at(dgCfg(dg).wheel, diff)
function rollWheel(dg, diff, rnd = Math.random) { return pickW(wheelOf(dg, diff).map((c, i) => [i, c[2]]), (e) => e[1], rnd)[0] }
function wheelOdds(dg, diff) { const ws = wheelOf(dg, diff).map((c) => c[2]), tot = ws.reduce((a, b) => a + b, 0); return ws.map((x) => x / tot) }
// 某件裝備在這個副本・難度的掉落機率（顯示用）：[[來源, 機率], …]；src 'elite:<怪物>'／'king'／'lord'／'wheel'
function gearOdds(dg, diff, k) {
    const D = dgCfg(dg), out = [], q = qOf(k), g = at(D.gear, diff)
    const pq = (pool, kind) => { // 抽一次抽中 k 的機率
        const qd = qdOf(kind, diff), tq = qd.reduce((a, b) => a + b, 0); if (!qd[q]) return 0
        let cand = pool.filter((e) => qOf(e[0]) === q); if (!cand.length) cand = D.all.filter((x) => qOf(x) === q).map((x) => [x, 1])
        const e = cand.find((c) => c[0] === k); if (!e) return 0
        return (qd[q] / tq) * (e[1] / cand.reduce((a, c) => a + c[1], 0))
    }
    for (const m in D.mobs) { const p = pq(D.mobs[m], 'elite') * D.ep * g; if (p > 0) out.push(['elite:' + m, p]) }
    for (const b of ['king', 'lord']) { const B = D[b], p = pq(B.pool, b), x = Math.min(1, B.x * g); if (p > 0) out.push([b, 1 - (1 - p) ** B.n * (1 - x * p)]) }
    const odds = wheelOdds(dg, diff); let w = 0; wheelOf(dg, diff).forEach((c, i) => { if (c[0] === k) w += odds[i] }); if (w > 0) out.push(['wheel', w])
    return out
}
// 這個難度掉得出來的品質（顯示用）：[最低, 最高]
function qRange(diff) { const s = new Set(); for (const kind in CFG.qd) qdOf(kind, diff).forEach((w, i) => { if (w > 0) s.add(i) }); const a = [...s].sort(); return [a[0], a[a.length - 1]] }root.OL_LOOT = { GEAR, MISC, CFG, SELL, rollDrop, rollWheel, wheelOdds, wheelOf, gearOdds, qRange, nDiff, at }
})(typeof window !== 'undefined' ? window : globalThis)
