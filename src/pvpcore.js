// OLDLAND 競技場（非同步 PVP）戰鬥核心 —— 用戶端（即時戰鬥、回放）、驗證服務（戰後重演）、模擬工具共用同一份。
//   原則：
//   1. 確定性：固定 30 Hz、種子亂數；只用 + - * / 與 Math.sqrt（IEEE 754 逐位元一致），三角函數用自己的多項式，
//      不用 Math.sin／cos／atan2／pow／hypot（不同瀏覽器引擎的結果可能差最後一位，iPhone 與伺服器就會對不起來）。
//   2. 沒有畫面、DOM、時間與網路：輸入＝開場快照（伺服器給的雙方配置）＋種子＋進攻方每一格的操作，輸出＝勝負與事件。
//   3. PVP 的數值是獨立的一套（PVP_BAL）：不改任何 PVE 公式；角色的攻擊力、防禦、生命、暴擊、技能精通照原本的養成算出來，
//      再用 PVP 自己的係數換算成對人的傷害、治療與生命。調整 PVP 平衡只動這個檔案或伺服器的 pvp.bal，副本、團本、世界 BOSS 完全不受影響。
//   4. 防守方與進攻方用同一套自動施放；防守方的走位由這裡的 AI 決定——AI 只看得到「現在」的戰場（而且有反應時間與失誤），
//      沒有額外傷害、沒有無限閃避、冷卻與移動速度和玩家完全相同。
; (function (root) {
    'use strict'
    const V = 2 // 核心版本：戰鬥規則有任何會改變結果的修改就加一（回放檔與驗證服務都記這個數字）
    const HZ = 30, DT = 1 / HZ
    const PI = 3.141592653589793, TAU = PI * 2

    // ───────────── 確定性數學 ─────────────
    function dsin(a) { // 泰勒級數（先折回 [-π, π]）
        a = a - TAU * Math.floor((a + PI) / TAU)
        if (a > PI / 2) a = PI - a; else if (a < -PI / 2) a = -PI - a
        const x2 = a * a
        return a * (1 - x2 / 6 * (1 - x2 / 20 * (1 - x2 / 42 * (1 - x2 / 72 * (1 - x2 / 110 * (1 - x2 / 156))))))
    }
    const dcos = (a) => dsin(a + PI / 2)
    const DIRX = [], DIRY = []
    for (let i = 0; i < 16; i++) { DIRX.push(dcos(TAU * i / 16)); DIRY.push(dsin(TAU * i / 16)) }
    function mkRng(seed) { // mulberry32：只有整數運算
        let a = (seed >>> 0) || 1
        return function () { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
    }
    // x 的 (e8÷8) 次方：只用開根號組合（0.5＋0.25＋0.125），各平台逐位元一致
    function dpow(x, e8) { e8 = e8 | 0; if (e8 >= 8) return x; let r = 1; const a = Math.sqrt(x); if (e8 & 4) r *= a; const b = Math.sqrt(a); if (e8 & 2) r *= b; if (e8 & 1) r *= Math.sqrt(b); return r }
    const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
    const R2 = (v) => Math.round(v * 100) / 100

    // ───────────── 職業資料（和 src/game.js 的 CLASSES／CLS_DR／JOB_MASTERY 同一份數字；tools/test-pvp-stats 逐項比對） ─────────────
    const CLS = {
        knight: { hp: 120, dash: 2.2, start: 'sword', ult: 'whirl' }, mage: { hp: 80, dash: 2.6, start: 'orb', ult: 'overload' },
        archer: { hp: 100, dash: 1.8, start: 'bow', ult: 'arrowStorm' }, swordsman: { hp: 110, dash: 1.9, start: 'blade', ult: 'bladeStorm' },
        paladin: { base: 'knight', hp: 135, dash: 2.2, start: 'pblade', ult: 'divine' }, darkknight: { base: 'knight', hp: 115, dash: 2.0, start: 'dblade', ult: 'bloodmoon' },
        archmage: { base: 'mage', hp: 80, dash: 2.6, start: 'aorb', ult: 'cataclysm' }, warlock: { base: 'mage', hp: 85, dash: 2.6, start: 'wbolt', ult: 'hellgate' }, cleric: { base: 'mage', hp: 95, dash: 2.6, start: 'cbolt', ult: 'advent' },
        sharpshooter: { base: 'archer', hp: 95, dash: 1.8, start: 'sbow', ult: 'starfall' }, bloodarcher: { base: 'archer', hp: 110, dash: 1.8, start: 'bbow', ult: 'crimson' },
        kensei: { base: 'swordsman', hp: 110, dash: 1.7, start: 'kblade', ult: 'mushin' }, asura: { base: 'swordsman', hp: 115, dash: 1.9, start: 'rblade', ult: 'mugen' }
    }
    const CLSK = ['knight', 'mage', 'archer', 'swordsman', 'paladin', 'darkknight', 'archmage', 'warlock', 'cleric', 'sharpshooter', 'bloodarcher', 'kensei', 'asura']
    const bcOf = (k) => (CLS[k] && CLS[k].base) || k
    const CLS_DR = { knight: 0.15, mage: 0.1, archer: 0.1, swordsman: 0.1, paladin: 0.18, darkknight: 0.12, archmage: 0.1, warlock: 0.1, cleric: 0.12, sharpshooter: 0.1, bloodarcher: 0.1, kensei: 0.1, asura: 0.1 }
    const JOB_MASTERY = { mage: [0.01, 0], archer: [0.006, 0.004], swordsman: [0.005, 0.005], paladin: [0.003, 0, 0.003], darkknight: [0.004, 0], archmage: [0.003, 0], warlock: [0.003, 0], cleric: [0.002, 0, 0.003], sharpshooter: [0.003, 0.002], bloodarcher: [0.003, 0, 0.002], kensei: [0.003, 0.002], asura: [0.003, 0, 0.002] }
    const SLOTS = ['head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2']
    const ENH_BASE = { atk: 1, def: 1, hp: 1 }
    const ENH_INC_W = [3, 3, 4, 5, 5, 5, 10, 10, 10, 15, 15, 15, 15, 15, 20], ENH_INC_A = [4, 4, 4, 4, 4, 8, 8, 10, 10, 14, 15, 15, 15, 15, 20]
    const enhPct = (I, e) => { let s = 0; const t = I.slot === 'weapon' ? ENH_INC_W : ENH_INC_A; for (let i = 0; i < Math.min(e | 0, 15); i++) s += t[i]; return s }
    // 高階強化覺醒（+10／+12／+15）：只取數值型的能力；傳奇效果（+15 的觸發技）在 PVP 不生效
    const AW_Q = [0.6, 0.75, 0.9, 1, 1.15, 1.25]
    const AW_T1 = { 10: 1, 11: 1.25, 12: 1.4, 13: 1.6, 14: 1.8, 15: 2 }, AW_T2 = { 12: 1, 13: 1.25, 14: 1.5, 15: 1.8 }
    const AW_WV = { as: { 10: 8, 11: 10, 12: 11, 13: 13, 14: 15, 15: 18 }, ba: { 10: 15, 11: 20, 12: 22, 13: 26, 14: 30, 15: 35 }, critd: { 12: 20, 13: 25, 14: 30, 15: 40 }, fury: { 12: 15, 13: 18, 14: 22, 15: 25 }, echo: { 12: 12, 13: 14, 14: 16, 15: 18 } }
    const AW_A = { head: [['hpP', 3], ['slam', 4]], body: [['hpP', 4], ['dr', 2]], legs: [['hpP', 3], ['touch', 5]], foot: [['spd', 3], ['dash', 6]], belt: [['regen', 0.25], ['lifek', 0.15]], hand: [['crit', 2], ['critd', 8]], neck: [['dmg', 2.5], ['cdr', 3]], ring: [['dmg', 1.5], ['boss', 5]] }
    const AW_CAP = { as: 25, ba: 40, critd: 80, fury: 30, echo: 22, hpP: 30, slam: 18, touch: 18, dr: 8, spd: 12, dash: 20, regen: 1.5, lifek: 0.6, crit: 8, dmg: 15, cdr: 10, boss: 20 }

    // ───────────── PVP 專屬平衡參數（伺服器 game_config 'pvp'.bal 可以逐項覆寫；開場快照會帶著當時的值） ─────────────
    const PVP_BAL = {
        hp0: 80, hpX: 10.5, // 最大生命 =（生命 − hp0）× hpX（PVE 的生命是對怪物設計的：對人直接用會一招結束）
        hpRef: 220, hpE8: 5, // 生命的壓縮：以 hpRef 為基準取 (hpE8÷8) 次方（8＝不壓縮）。裝備越好生命越多，但差距比 PVE 小
        pw0: 2.5, // 攻擊力倍率的起點（墊高新手的傷害：白裝對白裝不會打到時間結束）
        pwE8: 5, // 攻擊力倍率取 (pwE8÷8) 次方（5＝0.625 次方）：戰力差距仍然有感，但不會差一個階層就秒殺
        dmgX: 0.8, // 對人的傷害係數
        basicX: 0.55, heavyX: 2.2, chipX: 0.65, // 傷害的重心：普攻 ×、重擊（起手 ≥ 0.3 秒、基礎傷害 ≥ 16：看得到預警、躲得掉）×、其餘小招與持續範圍 ×
        eyeK: 0.5, // 劍豪心眼對重擊的減傷（PVE 是完全看破；對人完全擋掉重擊太強）
        hitCap: 0.28, // 單一一擊最多打掉對方最大生命的這個比例（不會一招結束）
        pdMin: 16, pdCdr: 0.5, pdDur: 3, pdDmg: 0.2, pdEn: 8, // 完美閃避：在無敵的瞬間躲掉一記重擊（基礎傷害 ≥ pdMin 的技能）→ 閃避冷卻退還 pdCdr、pdDur 秒內傷害 +pdDmg、獲得能量。雙方規則相同
        armK: 90, // 固定防禦：受到的傷害 × armK ÷ (armK + 防禦)
        drK: 0.6, // 百分比減傷 ×（坦型職業在 PVE 的減傷對人太厚）
        healX: 0.55, // 治療係數
        healDecay: 0.75, // 治療衰減：從 healT0 秒起線性衰減，到時間上限時只剩 (1 − healDecay)
        healT0: 12,
        lsCap: 0.9, // 吸血每秒上限（最大生命的 %）
        rampT: 32, rampK: 0.045, // 第 rampT 秒起雙方傷害每秒 +rampK（決戰時刻：避免拖到時間結束）
        critCap: 0.6,
        dashX: 1.45, // 閃避冷卻 ×
        iframe: 0.3,
        meleeSpd: 1.12, // 近戰職業的移動速度 ×（追得上風箏）
        lungeCd: 5.5, lungeD: 150, // 近戰突進：距離 110～270 時自動向前突進一段（不是無敵）
        slowCap: 0.45,
        open: 0.9, // 開場保護：前 open 秒不能出手（雙方各自就位）
        cd0: [0.35, 0.8], // 開場時每招技能已經冷卻的比例範圍（不會一開場全部同時丟出來）
        enDeal: 150, enTake: 120, enTime: 1.1, // 能量：造成／受到的傷害佔對方／自己最大生命的比例 × 係數，再加每秒自然累積
        ultX: 1, // 能量技傷害 ×
        shieldX: 0.6, // 護盾量 ×
        dotX: 0.8,
        R: 470, RY: 0.74, // 競技場：橢圓，半徑 R（上下壓扁 RY）
        pillars: [[-196, -96, 30], [196, -96, 30], [-196, 96, 30], [196, 96, 30]], // 石柱 [x, y, 半徑]：擋路、擋投射物
        start: 215, // 開場時雙方離中心的距離
        tmax: 60,
        cx: {}, // PVP 職業係數 { 職業: [傷害 ×, 生命 ×] }：只在競技場生效，用模擬工具校正出來的（見 CX）
        ai: { react: 10, miss: 0.3, look: 0.25 } // 防守 AI：反應時間（格）、漏看機率、預判秒數
    }

    // PVP 職業係數 [傷害 ×, 生命 ×]：tools/sim-pvp.mjs --tune 以六個裝備階層的全職業對戰校正（目標：每個職業的總勝率 45%～55%）
    const CX = {"knight":[0.93,0.96],"mage":[0.93,0.99],"archer":[1.21,1.1],"swordsman":[1.1,1.03],"paladin":[0.73,0.86],"darkknight":[0.73,0.87],"archmage":[1.26,1.12],"warlock":[1.16,1.09],"cleric":[1.3,1.15],"sharpshooter":[1.24,1.11],"bloodarcher":[0.97,1],"kensei":[0.73,0.83],"asura":[0.84,0.92]}
    // 相剋修正 { 攻擊方職業: { 受擊方職業: 傷害 × } }：只收斂過於懸殊的組合（目標：任何組合的勝率都在 25%～75% 之間；相剋仍然存在）。
    //   tools/pvp/pvp-lab.mjs --mx 自動校正，每一格限制在 0.78～1.28
    const MX = {"mage":{"archer":0.85,"warlock":0.87,"cleric":0.78,"bloodarcher":0.93,"asura":0.93,"sharpshooter":1.13},"archer":{"mage":1.16,"swordsman":0.92,"paladin":0.93,"cleric":0.94,"asura":0.87,"warlock":1.28,"sharpshooter":1.21,"bloodarcher":0.93,"kensei":1.25},"swordsman":{"archer":1.08,"darkknight":0.93,"warlock":1.05,"sharpshooter":0.83,"paladin":1.02,"cleric":1.03},"knight":{"darkknight":0.93,"sharpshooter":0.93,"cleric":1.13,"bloodarcher":1.03},"darkknight":{"knight":1.07,"swordsman":1.07,"asura":1.12},"sharpshooter":{"knight":1.07,"swordsman":1.17,"mage":0.87,"archer":0.81,"cleric":0.83,"bloodarcher":0.87,"kensei":1.15},"warlock":{"mage":1.13,"swordsman":0.93,"archer":0.78,"cleric":0.86},"cleric":{"mage":1.28,"archer":1.01,"archmage":1.11,"warlock":1.14,"knight":0.87,"swordsman":0.95,"paladin":0.91,"asura":0.92,"sharpshooter":1.17},"bloodarcher":{"mage":1.07,"sharpshooter":1.15,"knight":0.96,"archer":1.05,"asura":0.93,"kensei":1.08},"asura":{"mage":1.07,"archer":1.05,"cleric":1.08,"bloodarcher":1.08,"paladin":0.88,"darkknight":0.88,"kensei":0.86},"paladin":{"archer":1.07,"swordsman":0.95,"cleric":1.09,"asura":1.12},"archmage":{"cleric":0.89},"kensei":{"archer":0.78,"sharpshooter":0.85,"bloodarcher":0.92,"asura":1.14}}
    // ───────────── 技能表（PVP 版本）─────────────
    //   每一招沿用 PVE 的定位與基礎倍率，改寫成對人的形狀：出手前有 wind 秒的起手（對手看得到預警、可以走位或閃避）。
    //   t：arc 扇形斬擊｜ring 以自己為中心的範圍｜beam 直線｜blast 指定地點的延遲爆破｜shot 投射物｜zap 鎖定目標的瞬發（只能靠距離或無敵閃）｜zone 地面持續範圍｜buff 自身強化
    //   d 基礎傷害（× 攻擊力倍率）、cd 冷卻秒、R 半徑、ha 半角（弧度）、len／w 直線長度與半寬、rng 自動施放的距離、v 彈速、r 彈體半徑、hm 追蹤力、n 發數、sp 散射角、
    //   slow [比例, 秒]、dot [每 0.5 秒基礎傷害, 秒]、vul [受傷加成, 秒]、heal 回復最大生命 %、cost 付出目前生命 %、ls 吸血比例、
    //   seq [每第幾次, 倍率]、bn [連發數, 間隔]、mv 向前位移、em [間隔, 子技能]（持續期間自動發射）、fin 結束時的收招、clr 清除範圍內敵方投射物
    const SK = {
        // 騎士
        sword: { t: 'arc', cd: 1.0, d: 19, R: 102, ha: 1.25, wind: 0.2, basic: 1 },
        flame: { t: 'ring', cd: 3.8, d: 20, R: 108, wind: 0.32, dot: [3, 3] },
        giant: { t: 'beam', cd: 5.2, d: 45, len: 300, w: 34, wind: 0.4 },
        kice: { t: 'arc', cd: 3, d: 16, R: 135, ha: 0.75, wind: 0.24, slow: [0.35, 1.6] },
        gold: { t: 'buff', cd: 20, dur: 8, dx: 1.3 },
        guard: { t: 'buff', cd: 12, dur: 5, tx: 0.85 },
        judge: { t: 'blast', cd: 5.5, d: 34, R: 72, wind: 0.75, rng: 330 },
        whirl: { t: 'buff', ult: 1, dur: 5, tx: 0.7, aura: [0.24, 5.5, 128], fin: { t: 'ring', d: 26, R: 150, wind: 0.2 } },
        // 法師
        orb: { t: 'shot', cd: 0.95, d: 10, v: 410, r: 10, hm: 3.4, rng: 340, life: 1.5, basic: 1 },
        chain: { t: 'zap', cd: 2.1, d: 22, rng: 250, wind: 0.3 },
        meteor: { t: 'blast', cd: 3.3, d: 30, R: 82, wind: 0.7, rng: 310 },
        ice: { t: 'beam', cd: 2.6, d: 12, len: 250, w: 28, wind: 0.32, slow: [0.4, 1.6] },
        poison: { t: 'zone', cd: 4.6, d: 4, R: 88, dur: 4, tk: 0.5, rng: 290, at: 1, wind: 0.4 },
        laser: { t: 'beam', cd: 3.6, d: 26, len: 330, w: 20, wind: 0.45 },
        hole: { t: 'zone', cd: 9, d: 6, R: 98, dur: 3, tk: 0.4, rng: 290, at: 1, wind: 0.5, slow: [0.35, 0.5] },
        overload: { t: 'buff', ult: 1, dur: 7, hx: 1.6, em: [0.62, { t: 'blast', d: 13, R: 54, wind: 0.55, rng: 400 }] },
        // 弓手
        bow: { t: 'shot', cd: 0.8, d: 11, v: 540, r: 8, rng: 350, life: 0.8, basic: 1 },
        multi: { t: 'shot', cd: 3.2, d: 9, v: 480, r: 8, n: 5, sp: 0.5, rng: 250, life: 0.7 },
        rain: { t: 'zone', cd: 5, d: 6, R: 92, dur: 3, tk: 0.4, rng: 330, at: 1, wind: 0.55 },
        bomb: { t: 'shot', cd: 3.4, d: 24, v: 400, r: 10, rng: 330, life: 1.0, ex: 72 },
        snipe: { t: 'beam', cd: 5, d: 42, len: 460, w: 15, wind: 0.62 },
        frost: { t: 'shot', cd: 3.6, d: 14, v: 500, r: 9, rng: 340, life: 0.85, slow: [0.4, 1.7] },
        gale: { t: 'shot', cd: 6.5, d: 7, v: 210, r: 30, rng: 300, life: 2.0, mt: 0.3, pc: 1 },
        arrowStorm: { t: 'buff', ult: 1, dur: 5, spd: 1.15, crit: 0.2, em: [0.13, { t: 'shot', d: 5.5, v: 580, r: 8, rng: 420, life: 0.8, sp: 0.16, n: 1, jit: 1 }] },
        // 武士
        blade: { t: 'arc', cd: 0.85, d: 8, R: 92, ha: 1.0, wind: 0.13, bn: [2, 0.13], basic: 1 },
        wave: { t: 'shot', cd: 2.6, d: 16, v: 430, r: 22, rng: 290, life: 0.75 },
        thrust: { t: 'beam', cd: 3.6, d: 22, len: 235, w: 24, wind: 0.22, mv: 150 },
        iai: { t: 'arc', cd: 4.6, d: 34, R: 150, ha: 1.05, wind: 0.48 },
        parry: { t: 'buff', cd: 10, dur: 1.3, par: { t: 'arc', d: 30, R: 115, ha: 3.2, wind: 0.05 }, rngB: 170 },
        dance: { t: 'buff', cd: 14, dur: 6, ax: 1.4 },
        sever: { t: 'ring', cd: 6, d: 40, R: 95, wind: 0.42 },
        bladeStorm: { t: 'buff', ult: 1, dur: 3.5, tx: 0.6, spd: 1.15, aura: [0.14, 3.6, 122], fin: { t: 'ring', d: 30, R: 155, wind: 0.18 } },
        // 聖騎士
        pblade: { t: 'arc', cd: 1.0, d: 13, R: 106, ha: 1.25, wind: 0.2, seq: [3, 1.6], basic: 1 },
        hsword: { t: 'shot', cd: 2.8, d: 22, v: 390, r: 26, rng: 300, life: 0.85, vul: [0.06, 4] },
        aegis: { t: 'buff', cd: 16, dur: 6, sh: 0.1, fin: { t: 'ring', d: 18, R: 132, wind: 0.15 } },
        sanct: { t: 'zone', cd: 11, d: 3.5, R: 132, dur: 6, tk: 0.5, slow: [0.25, 0.6], hin: 0.5, zx: 0.92, rngS: 170 },
        lance: { t: 'blast', cd: 7, d: 52, R: 62, wind: 0.85, rng: 340 },
        divine: { t: 'buff', ult: 1, dur: 6, tx: 0.8, rg: 1, aura: [0.3, 4, 170], fin: { t: 'blast', d: 44, R: 92, wind: 0.6, rng: 460 } },
        // 闇騎士
        dblade: { t: 'arc', cd: 1.12, d: 18, R: 116, ha: 1.3, wind: 0.24, seq: [5, 2.2, 3], basic: 1 },
        rend: { t: 'arc', cd: 3.2, d: 30, R: 150, ha: 1.1, wind: 0.3, cost: 4, dot: [5, 4] },
        grasp: { t: 'zone', cd: 9, d: 7, R: 92, dur: 2.4, tk: 0.4, rng: 280, at: 1, wind: 0.45, slow: [0.45, 0.5], fin: { t: 'blast', d: 20, R: 92, wind: 0.01 } },
        reap: { t: 'ring', cd: 5, d: 26, R: 122, wind: 0.3, heal: 3, healHit: 1 },
        doom: { t: 'blast', cd: 9, d: 78, R: 62, wind: 0.75, rng: 320, cost: 10, self: { dur: 5, dx: 1.1, ls: 0.12 } },
        bloodmoon: { t: 'buff', ult: 1, dur: 7, ax: 1.35, dx: 1.25, drain: 2, fin: { t: 'ring', d: 46, R: 250, wind: 0.35 } },
        // 魔導士
        aorb: { t: 'shot', cd: 0.9, d: 10.5, v: 410, r: 10, hm: 3.4, rng: 340, life: 1.5, elem: 1, basic: 1 },
        atorn: { t: 'zone', cd: 5.5, d: 3.6, R: 82, dur: 3.5, tk: 0.4, rng: 290, at: 1, wind: 0.4, slow: [0.25, 0.5], fin: { t: 'blast', d: 18, R: 90, wind: 0.01 } },
        azero: { t: 'ring', cd: 9, d: 30, R: 152, wind: 0.48, slow: [0.5, 2] },
        athun: { t: 'zone', cd: 8, d: 11, R: 100, dur: 4, tk: 0.42, rng: 300, at: 1, wind: 0.5 },
        astar: { t: 'blast', cd: 13, d: 105, R: 118, wind: 0.95, rng: 340 },
        cataclysm: { t: 'buff', ult: 1, dur: 7, hx: 1.5, em: [0.52, { t: 'blast', d: 15, R: 60, wind: 0.55, rng: 420 }], fin: { t: 'blast', d: 48, R: 130, wind: 0.7, rng: 460 } },
        // 咒術師
        wbolt: { t: 'shot', cd: 1.0, d: 9, v: 400, r: 10, hm: 3.4, rng: 330, life: 1.6, hex: 1, basic: 1 },
        wplague: { t: 'zone', cd: 4.5, d: 5, R: 92, dur: 3, tk: 0.5, rng: 290, at: 1, wind: 0.4, hex: 1 },
        wsoul: { t: 'buff', cd: 10, dur: 8, em: [0.75, { t: 'shot', d: 5.5, v: 300, r: 11, hm: 3, rng: 380, life: 1.6, hex: 1 }] },
        wmark: { t: 'zap', cd: 9, d: 8, rng: 300, wind: 0.4, vul: [0.12, 6], hexN: 3 },
        writual: { t: 'zone', cd: 14, d: 3, R: 122, dur: 6, tk: 1, slow: [0.3, 1], drainH: 1, hex: 1, rngS: 160 },
        hellgate: { t: 'buff', ult: 1, dur: 7, hexX: 2, em: [0.27, { t: 'shot', d: 6, v: 310, r: 11, hm: 3, rng: 440, life: 1.6, hex: 1 }], fin: { t: 'zap', d: 44, rng: 600, wind: 0.5 } },
        // 聖靈使
        cbolt: { t: 'shot', cd: 0.85, d: 11.5, v: 420, r: 9, hm: 3.2, rng: 345, life: 1.4, seqH: [4, 1.5], basic: 1 },
        cspirit: { t: 'buff', cd: 12, dur: 10, rg: 0.4, em: [0.85, { t: 'shot', d: 5, v: 380, r: 9, hm: 2, rng: 360, life: 1.1 }] },
        chymn: { t: 'buff', cd: 14, dur: 7, dx: 1.12, rg: 0.6 },
        cnova: { t: 'ring', cd: 7, d: 18, R: 138, wind: 0.4, heal: 3, healHit: 0.5 },
        clotus: { t: 'zone', cd: 13, d: 6, R: 102, dur: 6, tk: 0.5, hin: 1, rng: 280, at: 1, wind: 0.4, lotus: 1 },
        advent: { t: 'buff', ult: 1, dur: 7, tx: 0.75, rg: 2, em: [0.5, { t: 'blast', d: 14, R: 56, wind: 0.55, rng: 420 }], fin: { t: 'ring', d: 44, R: 160, wind: 0.5 } },
        // 神射手
        sbow: { t: 'shot', cd: 0.55, d: 5, v: 600, r: 8, rng: 360, life: 0.75, seq: [6, 2.2, 0, 1], tempo: 1, basic: 1 },
        sric: { t: 'shot', cd: 3.2, d: 14, v: 520, r: 9, rng: 340, life: 0.8, re: 1.15 },
        sseek: { t: 'shot', cd: 5.5, d: 6.5, v: 300, r: 9, hm: 3.2, n: 8, sp: 2.4, back: 1, rng: 360, life: 2.0 },
        sphantom: { t: 'buff', cd: 11, dur: 4, em: [0.3, { t: 'shot', d: 4, v: 580, r: 8, rng: 380, life: 0.8, sp: 0.2, jit: 1 }] },
        sdead: { t: 'beam', cd: 12, d: 60, len: 470, w: 14, wind: 0.9, fc: 1 },
        starfall: { t: 'buff', ult: 1, dur: 7, ax: 1.3, em: [0.46, { t: 'blast', d: 14, R: 56, wind: 0.55, rng: 440 }], fin: { t: 'beam', d: 58, len: 520, w: 26, wind: 0.6 } },
        // 血弓使
        bbow: { t: 'shot', cd: 0.75, d: 11, v: 520, r: 8, rng: 345, life: 0.8, seq: [4, 2.6, 2], thorn: 1, basic: 1 },
        brecall: { t: 'zap', cd: 4.5, d: 9, rng: 300, wind: 0.35, perThorn: 1, heal: 1 },
        bsac: { t: 'shot', cd: 7, d: 8.5, v: 330, r: 9, hm: 3, n: 10, bn: [10, 0.06], sp: 1.2, rng: 350, life: 1.8, cost: 6 },
        bchain: { t: 'zap', cd: 9, d: 6, rng: 280, wind: 0.4, slow: [0.3, 3.5], dot: [6, 4], ls: 0.3 },
        bcomet: { t: 'beam', cd: 13, d: 70, len: 430, w: 30, wind: 0.72, cost: 10 },
        crimson: { t: 'buff', ult: 1, dur: 7, free: 1, ls: 0.1, em: [0.42, { t: 'blast', d: 10, R: 52, wind: 0.55, rng: 440, thorn: 1 }], fin: { t: 'zap', d: 12, rng: 600, wind: 0.5, perThorn: 1 } },
        // 劍豪
        kblade: { t: 'arc', cd: 0.5, d: 5.5, R: 96, ha: 1.0, wind: 0.11, seqShot: [3, { t: 'shot', d: 10, v: 500, r: 20, rng: 300, life: 0.6 }], basic: 1 },
        kflow: { t: 'buff', cd: 10, dur: 2.5, tx: 0.7, clr: 112, aura: [0.3, 8, 112], rngB: 200 },
        kswallow: { t: 'shot', cd: 4, d: 14, v: 430, r: 18, rng: 290, life: 0.62, ret: 1 },
        kghost: { t: 'blast', cd: 12, d: 34, R: 112, wind: 1.6, self0: 1, rngS: 220 },
        kiron: { t: 'beam', cd: 9, d: 30, len: 300, w: 22, wind: 0.32, fc: 1, eyeX: 0.25 },
        mushin: { t: 'buff', ult: 1, dur: 7, ax: 1.3, clr: 150, eyeR: 1, fin: { t: 'beam', d: 54, len: 520, w: 60, wind: 0.45, fc: 1 } },
        // 修羅
        rblade: { t: 'arc', cd: 0.52, d: 7.5, R: 110, ha: 1.4, wind: 0.14, seq: [4, 1.6], intent: 1, basic: 1 },
        rroar: { t: 'ring', cd: 9, d: 20, R: 132, wind: 0.28, slow: [0.4, 1], gain: 25 },
        rsix: { t: 'arc', cd: 5, d: 10, R: 118, ha: 1.5, wind: 0.1, bn: [6, 0.1], last: 2.2 },
        rfield: { t: 'zone', cd: 14, d: 3, R: 142, dur: 6, tk: 0.5, zv: 0.1, rngS: 180 },
        rdemon: { t: 'arc', cd: 10, d: 50, R: 205, ha: 0.55, wind: 0.48, intX: 1 },
        mugen: { t: 'buff', ult: 1, dur: 7, tx: 0.88, dx: 1.25, lockI: 1, fin: { t: 'ring', d: 54, R: 225, wind: 0.5 } }
    }
    for (const k in SK) { SK[k].k = k; for (const s of ['fin', 'par']) if (SK[k][s]) SK[k][s].k = k; if (SK[k].em) SK[k].em[1].k = k; if (SK[k].seqShot) SK[k].seqShot[1].k = k }
    const KIT_BASE = { knight: ['flame', 'kice', 'guard', 'giant', 'gold', 'judge'], mage: ['chain', 'ice', 'meteor', 'poison', 'laser', 'hole'], archer: ['multi', 'rain', 'bomb', 'snipe', 'frost', 'gale'], swordsman: ['wave', 'thrust', 'iai', 'parry', 'dance', 'sever'] }
    const KIT_ADV = { paladin: ['hsword', 'aegis', 'sanct', 'lance'], darkknight: ['rend', 'grasp', 'reap', 'doom'], archmage: ['atorn', 'azero', 'athun', 'astar'], warlock: ['wplague', 'wsoul', 'wmark', 'writual'], cleric: ['cspirit', 'chymn', 'cnova', 'clotus'], sharpshooter: ['sric', 'sseek', 'sphantom', 'sdead'], bloodarcher: ['brecall', 'bsac', 'bchain', 'bcomet'], kensei: ['kflow', 'kswallow', 'kghost', 'kiron'], asura: ['rroar', 'rsix', 'rfield', 'rdemon'] }
    const MELEE = { knight: 1, swordsman: 1 }
    // 防守 AI 的職業性格：band 想維持的距離、orb 繞行傾向、agg 逼近傾向、flee 殘血時拉開的傾向、wall 怕牆的程度
    const AIP = {
        knight: { band: [0, 78], orb: 0.25, agg: 1, flee: 0 }, paladin: { band: [0, 82], orb: 0.2, agg: 0.9, flee: 0, hold: 1 }, darkknight: { band: [0, 86], orb: 0.3, agg: 1.2, flee: -0.4 },
        swordsman: { band: [0, 70], orb: 0.55, agg: 1.1, flee: 0.15 }, kensei: { band: [0, 72], orb: 0.75, agg: 1.15, flee: 0.1 }, asura: { band: [0, 84], orb: 0.4, agg: 1.3, flee: -0.3 },
        mage: { band: [215, 285], orb: 0.6, agg: 0.3, flee: 0.7 }, archmage: { band: [225, 295], orb: 0.5, agg: 0.3, flee: 0.7 }, warlock: { band: [185, 260], orb: 0.7, agg: 0.4, flee: 0.5 }, cleric: { band: [170, 250], orb: 0.5, agg: 0.4, flee: 0.5, hold: 1 },
        archer: { band: [240, 320], orb: 0.85, agg: 0.3, flee: 0.8 }, sharpshooter: { band: [260, 335], orb: 1.0, agg: 0.25, flee: 0.9 }, bloodarcher: { band: [200, 290], orb: 0.7, agg: 0.5, flee: 0.3 }
    }

    // ───────────── 角色數值：開場快照 → 戰鬥數值（和副本出征時同一套算法，不含任何單場 BUFF 與卡片） ─────────────
    // aq：高階強化覺醒需要的最低品質（2027-01-02）。開場資料帶 aq 才有；沒有 aq 的場次和以前完全一樣（核心版本不變，舊回放照常重演）
    function statsOf(b, aq) {
        const L = root.OL_LOOT, GEAR = (L && L.GEAR) || {}
        const cls = Object.prototype.hasOwnProperty.call(CLS, b.c) ? b.c : 'knight', C = CLS[cls], bc = bcOf(cls)
        const g = {}, add = (k, v) => { g[k] = R2((g[k] || 0) + v) }
        const A = {}; for (const k in AW_CAP) A[k] = 0
        let fset = 0, dset = 0
        for (const s of SLOTS) {
            const it = b.eq && b.eq[s]; if (!it) continue
            const I = GEAR[it[0]]; if (!I || !I.slot) continue
            const e = clamp(it[1] | 0, 0, 15), f = 1 + enhPct(I, e) / 100
            for (const k in I.st || {}) add(k, ENH_BASE[k] ? R2(I.st[k] * f) : I.st[k])
            for (const k in I.ex || {}) add(k, I.ex[k])
            if (it[0].indexOf('f_') === 0) fset++; else if (it[0].indexOf('dr_') === 0) dset++
            if (e >= 10 && I.set !== 'novice' && !I.noEnh && (I.q || 0) >= (aq | 0)) {
                const q = AW_Q[I.q || 0]
                if (I.slot === 'weapon') { for (const k in AW_WV) { const v = AW_WV[k][e]; if (v) A[k] += v * q } }
                else { const t = AW_A[I.slot]; if (t) { A[t[0][0]] += t[0][1] * AW_T1[e] * q; if (e >= 12) A[t[1][0]] += t[1][1] * AW_T2[e] * q } }
            }
        }
        for (const k in AW_CAP) A[k] = Math.min(AW_CAP[k], A[k])
        if (dset >= 4) add('dmg', 5) // 血月古龍套裝 4 件（6 件只對首領有效，競技場沒有）
        // 魂魄收藏的永久能力
        const TF = L && L.CFG && L.CFG.tf, tb = { hp: 0, atk: 0, def: 0, aspd: 0, spd: 0, crit: 0 }
        if (TF && TF.sets && Array.isArray(b.un)) { for (const id in TF.sets) { const S = TF.sets[id]; if (S.f.every((f) => b.un.indexOf(f) >= 0)) for (const k in S.b) tb[k] += S.b[k] } for (const k in tb) if (TF.cap && TF.cap[k] != null) tb[k] = Math.min(tb[k], TF.cap[k]) }
        add('hp', tb.hp); add('atk', tb.atk); add('def', tb.def); add('crit', tb.crit * 100); add('spd', tb.spd * 100)
        // 技能樹：節點沿轉職路線疊加
        const jn = {}, lv = {}; let load = []
        for (const k of (C.base ? [C.base, cls] : [cls])) { const r = b.job && b.job[k]; if (!r) continue; for (const id in r.n || {}) jn[id] = r.n[id] | 0; lv[k] = r.lv | 0; if (Array.isArray(r.load)) load = r.load.slice(0, 4) }
        const J = (id) => jn[id] || 0
        const m = JOB_MASTERY[cls], mb = C.base ? JOB_MASTERY[C.base] : null
        const advHp = (1 + 0.04 * J('pp_vit') + 0.03 * (J('dp_blood') + J('ar_vit') + J('wl_vit') + J('ss_vit') + J('bl_vit') + J('ks_vit') + J('as_vit')) + 0.04 * J('cl_vit')) * (1 + 0.01 * J('pp_oath')) * (1 + (m && m[2] ? m[2] * (lv[cls] || 0) : 0))
        const hp = Math.round((C.hp + (g.hp || 0)) * (1 + 0.04 * J('kp_vit')) * advHp * (1 + A.hpP / 100) * (fset >= 4 ? 1.04 : 1) * (dset >= 2 ? 1.04 : 1))
        const advPerm = 0.01 * (J('pp_oath') + J('ar_way') + J('wl_way') + J('ss_way') + J('ks_way')) + 0.012 * (J('dp_abyss') + J('bl_way') + J('as_way')) + 0.008 * J('cl_way')
        const atk = 18 + (g.atk || 0)
        const perm = 1 + ((g.dmg || 0) + A.dmg) / 100 + (m ? m[0] * (lv[cls] || 0) : 0) + (C.base ? advPerm + (mb ? mb[0] * (lv[C.base] || 0) : 0) : 0)
        const S = {
            cls, bc, hp, atk, might: atk / 18 * perm,
            aspd: 1 + (m ? m[1] * (lv[cls] || 0) : 0) + (mb ? mb[1] * (lv[C.base] || 0) : 0) + tb.aspd + (g.aspd || 0) / 100 + A.as / 100,
            cd: (1 - (g.cdr || 0) / 100) * (1 - A.cdr / 100),
            area: 1 + (g.area || 0) / 100,
            speed: 150 * (1 + ((g.spd || 0) + A.spd) / 100),
            armor: g.def || 0,
            dr: Math.min(0.5, ((g.dr || 0) + A.dr) / 100 + (CLS_DR[cls] || 0) + 0.02 * J('pp_ward')),
            crit: ((g.crit || 0) + A.crit) / 100 + (bc === 'swordsman' ? 0.1 : 0) + 0.02 * J('ap_eye') + (cls === 'sharpshooter' ? 0.08 : 0),
            critd: 1.5 + ((g.critd || 0) + A.critd) / 100 + 0.06 * J('sp_edge'),
            regen: (g.regen || 0) + A.regen,
            fury: 1 + ((g.fury || 0) + A.fury) / 100 + 0.06 * J('kp_fury'),
            dashCd: C.dash * (1 - 0.08 * (J('mp_blink') || J('kp_roll') || J('ap_roll') || J('sp_step'))) * (1 - 0.05 * J('dp_step')) * (1 - (g.dash || 0) / 100) * (1 - A.dash / 100),
            ba: (1 + A.ba / 100) * (bc === 'knight' ? 1 + 0.08 * J('kp_sword') : 1),
            lv: lv[cls] || 1, jn, g, load
        }
        // 出征配置：普攻＋最多 4 招已學會的技能＋能量技（和副本相同：沒有設定就帶已學會的前 4 招）
        const pool = (KIT_ADV[cls] || []).concat(KIT_BASE[bc])
        const known = (k) => { const bi = KIT_BASE[bc].indexOf(k); return jn[k] > 0 || (bi >= 0 && bi < 3) } // 學會了沒（一轉的前三招一開始就會）
        let ld = load.filter((k, i) => pool.indexOf(k) >= 0 && known(k) && load.indexOf(k) === i)
        if (!ld.length) ld = pool.filter(known).slice(0, 4)
        S.kit = [C.start].concat(ld.slice(0, 4)); S.ult = C.ult
        // 技能倍率：精通（_m 每級 6%、極意 _n 每級 4%）、裝備的指定技能加成（sk_），分歧／專精／奧義節點在 PVP 以固定的傷害加成近似（a b c d 每級 3%，連動 x 與終極 z 各 8%）
        S.jm = (k) => (1 + 0.06 * J(k + '_m') + 0.04 * J(k + '_n')) * (1 + (g['sk_' + k] || 0) / 100) * (1 + 0.03 * (J(k + '_a') + J(k + '_b') + J(k + '_c') + J(k + '_d')) + 0.08 * (Math.min(1, J(k + '_x')) + Math.min(1, J(k + '_z'))))
        // 裝備總分（只給介面與模擬分組用，不進戰鬥公式）
        S.pw = Math.round(S.might * 100 + hp * 0.6 + S.armor * 8 + S.dr * 300 + S.crit * 200)
        return S
    }

    // ───────────── 戰鬥模擬 ─────────────
    const EV = { CAST: 1, HIT: 2, HEAL: 3, PNEW: 4, PEND: 5, ZNEW: 6, ZEND: 7, BUFF: 8, DODGE: 9, ULT: 10, KO: 11, END: 12, MISS: 13, BLOCK: 14, BOOM: 15, TICK: 16, POS: 17 }
    function Sim(init, seed, opt) {
        opt = opt || {}
        const B = this.B = Object.assign({}, PVP_BAL, init.bal || {}); B.cx = Object.assign({}, CX, (init.bal && init.bal.cx) || {}); B.ai = Object.assign({}, PVP_BAL.ai, (init.bal && init.bal.ai) || {}); B.mx = (init.bal && init.bal.mx) || MX
        if (init.tmax) B.tmax = init.tmax
        this.rng = mkRng(seed % 4294967296); this.rai = mkRng((Math.floor(seed / 4294967296) ^ 0x9e3779b9) >>> 0 || 7)
        this.tick = 0; this.t = 0; this.done = false; this.res = null; this.ev = []; this.proj = []; this.zones = []; this.pid = 0
        this.aiA = !!opt.aiA; this.hash = 2166136261
        // 魂魄附體（PLAN-011，2026-12-24）：只有這一場的開場資料帶 sc（伺服器依站別開關決定）才生效；沒有 sc 的場次和以前完全一樣（所以核心版本不變，舊回放照常重演）。
        //   sc = { r: { 品質: 靈魂追擊比例 }, reso: 能量技後共鳴期間的倍率, resoT: 共鳴秒數 }。雙方都適用（防守方是對手存檔選的出征魂魄），競技場不消耗招魂幡。
        this.SC = init.sc && typeof init.sc === 'object' && init.sc.r && typeof init.sc.r === 'object' ? init.sc : null
        this.AQ = init.aq | 0
        this.f = [this.mk(0, init.a), this.mk(1, init.d)]
        this.f[0].x = -B.start; this.f[1].x = B.start; this.f[0].ux = 1; this.f[1].ux = -1
        if (opt.pilot) this.f[0].aip = Object.assign({}, B.ai, opt.pilot) // 模擬工具：進攻方用另一組走位參數（扮演不同水準的玩家）；正式戰鬥不會用到
        for (const f of this.f) for (let i = 0; i < f.ab.length; i++) f.cds[i] = f.ab[i].cd0 * (1 - (B.cd0[0] + this.rng() * (B.cd0[1] - B.cd0[0]))) * (f.ab[i].a.basic ? 0.4 : 1)
    }
    Sim.prototype.mk = function (side, b) {
        const S = statsOf(b, this.AQ), B = this.B
        const f = {
            side, S, cls: S.cls, bc: S.bc, name: b.n || '', x: 0, y: 0, ux: 1, uy: 0, mvx: 0, mvy: 0, moving: false,
            maxHp: Math.round(B.hpRef * dpow(Math.max(60, S.hp - B.hp0) / B.hpRef, B.hpE8) * B.hpX), hp: 0, dgT: 0, pdT: 0, pdOk: false, inv: 0, sh: 0, shT: 0, en: 0, ultT: 0, dead: false,
            dashT: 0, dashCd: 0, dvx: 0, dvy: 0, blink: S.bc === 'mage', lungeCd: 2, lungeT: 0,
            slowT: 0, slowK: 0, dots: [], vulT: 0, vulK: 0, buffs: [], pend: [], gcd: 0, atkT: 0, hurtT: 0,
            cnt: {}, eye: S.cls === 'kensei' ? 2 : 0, eyeT: 0, msh: S.bc === 'mage' ? 1 : 0, mshT: 0, bless: S.cls === 'paladin' ? 1 : 0,
            hex: 0, hexT: 0, thorn: 0, thornT: 0, tempo: 0, tempoT: 0, intent: 0, intentT: 0, elem: 0, lsB: 0, paid: 0,
            dmg: 0, healed: 0, ab: [], cds: [], ai: { side: 1, flipT: 1, last: 0, seen: {} }, spdBuff: 1
        }
        const cx = B.cx[S.cls] || [1, 1]
        f.pm = dpow(S.might + B.pw0, B.pwE8) * cx[0]; f.maxHp = Math.round(f.maxHp * cx[1])
        f.hp = f.maxHp
        const mkAb = (k, ult) => { const a = SK[k]; return { a, k, ult: !!ult, cd0: a.cd ? (a.basic ? a.cd / Math.max(0.5, S.aspd) : a.cd * S.cd) : 0, x: (a.basic ? S.ba : 1) * S.jm(k) * (ult ? B.ultX : 1) } }
        for (const k of S.kit) if (SK[k]) f.ab.push(mkAb(k))
        f.ult = SK[S.ult] ? mkAb(S.ult, true) : null
        f.dashCdMax = S.dashCd * B.dashX
        f.soul = ''; f.sq = 0; f.rsT = 0
        if (this.SC && typeof b.soul === 'string' && Array.isArray(b.un) && b.un.indexOf(b.soul) >= 0) { // 出征的魂魄：要是自己收服的；只有設定裡有比例的品質（紫、紅）會附體
            const L = root.OL_LOOT, TF = L && L.CFG && L.CFG.tf, F = TF && TF.forms && Object.prototype.hasOwnProperty.call(TF.forms, b.soul) ? TF.forms[b.soul] : null
            const r = F ? +this.SC.r[F.q] : 0
            if (r > 0 && r <= 1) { f.soul = b.soul; f.sq = R2(r) }
        }
        f.speed = S.speed * (MELEE[S.bc] ? B.meleeSpd : 1)
        return f
    }
    const P = Sim.prototype
    P.emit = function () { this.ev.push(Array.prototype.slice.call(arguments)) }
    P.dist = function (a, b) { const dx = b.x - a.x, dy = b.y - a.y; return Math.sqrt(dx * dx + dy * dy) }
    P.clampPos = function (f) {
        const B = this.B, ex = f.x / B.R, ey = f.y / (B.R * B.RY), q = ex * ex + ey * ey
        if (q > 1) { const s = 1 / Math.sqrt(q); f.x *= s; f.y *= s }
        for (const p of B.pillars) { const dx = f.x - p[0], dy = f.y - p[1], d = Math.sqrt(dx * dx + dy * dy), m = p[2] + 14; if (d < m) { if (d < 0.01) { f.x = p[0] + m } else { f.x = p[0] + dx / d * m; f.y = p[1] + dy / d * m } } }
    }
    P.inPillar = function (x, y, r) { for (const p of this.B.pillars) { const dx = x - p[0], dy = y - p[1]; if (dx * dx + dy * dy < (p[2] + r) * (p[2] + r)) return true } return false }
    P.outside = function (x, y) { const B = this.B, ex = x / (B.R + 40), ey = y / ((B.R + 40) * B.RY); return ex * ex + ey * ey > 1 }

    // 治療（所有回復都走這裡）：PVP 係數 × 隨時間衰減；聖靈使溢出的治療轉成護盾
    P.heal = function (f, pct, flat) {
        if (f.dead) return 0
        const B = this.B, dec = this.t <= B.healT0 ? 1 : 1 - B.healDecay * Math.min(1, (this.t - B.healT0) / Math.max(1, B.tmax - B.healT0))
        let v = (f.maxHp * (pct || 0) / 100 + (flat || 0)) * B.healX * dec
        if (v <= 0) return 0
        const h = Math.min(v, f.maxHp - f.hp); f.hp += h; f.healed += h
        if (f.cls === 'cleric' && v > h) { f.sh = Math.min(f.maxHp * 0.08, f.sh + (v - h) * 0.6); f.shT = 6 }
        if (h >= 1) this.emit(EV.HEAL, f.side, Math.round(h))
        return h
    }
    P.addEn = function (f, v) { if (f.ultT > 0 || !f.ult || f.dead) return; f.en = Math.min(100, f.en + v * f.S.fury) }
    // 傷害：att 攻擊方、vic 受擊方、ab 技能（解析後的）、mult 這一擊的倍率、fl 旗標（dot：持續傷害，不暴擊、不觸發反應）
    P.hurt = function (att, vic, ab, mult, fl) {
        if (vic.dead || this.done) return 0
        const B = this.B, a = ab.a, dot = fl === 'dot'
        let eyeK = 1
        if (vic.dashT > 0 || vic.inv > 0) {
            if (!dot) {
                this.emit(EV.MISS, vic.side)
                if (vic.dgT > 0 && vic.pdOk && !a.basic && a.d * mult >= B.pdMin) { vic.pdOk = false; vic.dashCd *= 1 - B.pdCdr; vic.pdT = B.pdDur; this.addEn(vic, B.pdEn); this.emit(EV.BLOCK, vic.side, 6) }
            }
            return 0
        }
        if (!dot) {
            const par = vic.buffs.find((b) => b.a.par)
            if (par) { par.t = 0; this.emit(EV.BLOCK, vic.side, 1); this.addEn(vic, 8); this.cast(vic, { a: par.a.par, k: par.a.k, x: par.x, cd0: 0 }, true); return 0 }
            if (vic.eye > 0) { // 劍豪心眼：重擊只能卸掉一部分（eyeK）並反擊；一般攻擊在 2 點時完全看破
                const heavy = a.d * mult >= 24
                if (heavy || vic.eye >= 2) {
                    vic.eye--; if (vic.eyeT <= 0) vic.eyeT = 7; this.emit(EV.BLOCK, vic.side, 2); this.addEn(vic, 6)
                    if (this.dist(att, vic) < 130) this.hurt(vic, att, { a: { d: 12, k: 'kblade' }, k: 'kblade', x: 1 }, 1, 'ctr')
                    if (!heavy) { vic.inv = 0.25; return 0 }
                    eyeK = B.eyeK
                }
            }
        }
        let crit = false, d = a.d * mult * ab.x * att.pm * B.dmgX
        if (!dot) {
            let cc = att.S.crit; for (const b of att.buffs) if (b.a.crit) cc += b.a.crit
            if (a.fc || fl === 'fc' || this.rng() < Math.min(B.critCap, cc)) { crit = true; d *= att.S.critd }
            d *= 0.92 + this.rng() * 0.16
            d *= a.basic ? B.basicX : (a.wind >= 0.3 && a.d >= 16) ? B.heavyX : B.chipX
        } else d *= B.dotX
        for (const b of att.buffs) if (b.a.dx) d *= b.a.dx
        if (att.pdT > 0) d *= 1 + B.pdDmg
        { const m = B.mx[att.cls]; if (m && m[vic.cls]) d *= m[vic.cls] }
        if (att.cls === 'darkknight') d *= 1 + 0.35 * Math.min(1, (1 - att.hp / att.maxHp) / 0.7) // 血怒
        if (att.cls === 'bloodarcher') d *= 1 + 0.2 * Math.min(1, att.paid / (att.maxHp * 0.2)) // 血債
        if (att.cls === 'warlock' && vic.hex > 0) d *= 1 + 0.03 * vic.hex
        if (vic.vulT > 0) d *= 1 + vic.vulK
        if (att.zv > 0 && vic.inZv) d *= 1 + att.zv
        if (this.t > B.rampT) d *= 1 + B.rampK * (this.t - B.rampT)
        let tk = (1 - Math.min(0.5, vic.S.dr * B.drK)) * B.armK / (B.armK + vic.S.armor)
        for (const b of vic.buffs) if (b.a.tx) tk *= b.a.tx
        if (vic.inZx) tk *= vic.inZx
        if (vic.cls === 'asura' && vic.intent >= 100) tk *= 0.88
        d = Math.max(1, Math.min(d * tk * eyeK, vic.maxHp * B.hitCap))
        if (vic.msh > 0 && !dot) { vic.msh = 0; vic.mshT = 12; const ab2 = Math.min(d, vic.maxHp * 0.07 * B.shieldX / 0.6); d -= ab2; this.emit(EV.BLOCK, vic.side, 3); if (d < 1) return 0 } // 法師魔力護盾：每 12 秒擋掉一擊的一部分
        if (vic.sh > 0) { const s = Math.min(vic.sh, d); vic.sh -= s; d -= s; vic.shHit = (vic.shHit || 0) + s; if (d < 1) { this.emit(EV.HIT, vic.side, 0, 4, a.k || ''); return 0 } }
        d = Math.round(d); vic.hp -= d; att.dmg += d; vic.hurtT = 0.2
        this.emit(EV.HIT, vic.side, d, (crit ? 1 : 0) | (dot ? 2 : 0), a.k || '')
        this.addEn(att, d / vic.maxHp * B.enDeal); this.addEn(vic, d / vic.maxHp * B.enTake)
        // 吸血（闇騎士噬血、血弓使取回血債、技能自帶的 ls）：同一個每秒額度
        let ls = (att.cls === 'darkknight' ? 0.08 : att.cls === 'bloodarcher' ? 0.06 : 0) + (a.ls || 0); for (const b of att.buffs) if (b.a.ls) ls += b.a.ls
        if (ls > 0 && att.lsB > 0) { const h = Math.min(d * ls, att.lsB); att.lsB -= h; const got = this.heal(att, 0, h / (B.healX || 1)); if (att.cls === 'bloodarcher') att.paid = Math.max(0, att.paid - got) }
        if (!dot) {
            if (a.slow) { const k = Math.min(B.slowCap, a.slow[0]); if (k >= vic.slowK || vic.slowT <= 0) vic.slowK = k; vic.slowT = Math.max(vic.slowT, Math.min(2.5, a.slow[1])) }
            if (a.dot) vic.dots.push({ ab, d: a.dot[0], t: a.dot[1], tk: 0.5, src: att.side })
            if (a.vul) { vic.vulK = Math.max(vic.vulT > 0 ? vic.vulK : 0, a.vul[0]); vic.vulT = a.vul[1] }
            if (a.hex || a.hexN) { vic.hex = Math.min(5, vic.hex + (a.hexN || 1)); vic.hexT = 6 }
            if (a.thorn) { vic.thorn = Math.min(5, vic.thorn + 1); vic.thornT = 8 }
            if (a.elem) { att.elem = (att.elem + 1) % 3; if (att.elem === 1) vic.dots.push({ ab, d: 2.5, t: 2, tk: 0.5, src: att.side }); else if (att.elem === 2) { vic.slowK = Math.max(vic.slowK, 0.25); vic.slowT = Math.max(vic.slowT, 1) } }
            if (a.healHit) this.heal(att, a.healHit)
            if (a.intent || att.cls === 'asura') { att.intent = Math.min(100, att.intent + 6); att.intentT = 2 }
            if (a.gain) att.intent = Math.min(100, att.intent + a.gain)
            if (a.tempo) { att.tempo = Math.min(10, att.tempo + 1); att.tempoT = 1.2 }
        }
        if (!dot && a.basic && att.sq > 0 && vic.hp > 0) { // 靈魂追擊：普攻命中時，魂魄追加一段傷害（這一擊實際傷害 × 比例；能量技後的共鳴期間加倍）。不另外累積能量、不觸發吸血
            const sd = Math.max(1, Math.round(d * att.sq * (att.rsT > 0 ? Math.min(4, Math.max(1, +this.SC.reso || 1)) : 1)))
            vic.hp -= sd; att.dmg += sd; this.emit(EV.HIT, vic.side, sd, 8, 'soul')
        }
        if (vic.hp <= 0) {
            if (vic.bless) { vic.bless = 0; vic.hp = 1; this.heal(vic, 20); this.emit(EV.BLOCK, vic.side, 5) } // 聖騎士聖佑（一場一次）
            else { vic.hp = 0; vic.dead = true; this.emit(EV.KO, vic.side) }
        } else if (vic.bless && vic.hp < vic.maxHp * 0.35) { vic.bless = 0; this.heal(vic, 20); this.emit(EV.BLOCK, vic.side, 5) }
        return d
    }
    // 出手：鎖定方向與落點，wind 秒後生效（對手看得到預警）
    P.cast = function (f, ab, free) {
        const a = ab.a, e = this.f[1 - f.side], B = this.B
        let dx = e.x - f.x, dy = e.y - f.y, d = Math.sqrt(dx * dx + dy * dy) || 1
        let tx = e.x, ty = e.y
        if (a.t === 'shot' && a.v && !a.hm) { const lead = Math.min(0.6, d / a.v) * 0.55; tx += e.mvx * lead; ty += e.mvy * lead; dx = tx - f.x; dy = ty - f.y; d = Math.sqrt(dx * dx + dy * dy) || 1 }
        const ux = dx / d, uy = dy / d
        if (!free) { f.ux = ux; f.uy = uy; f.atkT = 0.32 }
        if (a.cost && !f.buffs.some((b) => b.a.free)) { const c = Math.max(0, Math.min(Math.floor(f.hp * a.cost / 100), Math.floor(f.hp) - 1)); f.hp -= c; f.paid += c; this.addEn(f, 4) }
        const n = (f.cnt[a.k] = (f.cnt[a.k] || 0) + 1)
        let mult = 1, fc = false
        if (a.seq && n % a.seq[0] === 0) { mult = a.seq[1]; if (a.seq[2] && !f.buffs.some((b) => b.a.free)) { const c = Math.max(0, Math.min(Math.floor(f.hp * a.seq[2] / 100), Math.floor(f.hp) - 1)); f.hp -= c; f.paid += c } if (a.seq[3]) fc = true }
        if (a.intX) mult *= 1 + f.intent / 100
        if (a.eyeX) mult *= 1 + a.eyeX * f.eye
        if (a.perThorn) { mult *= Math.max(1, e.thorn); e.thorn = 0 }
        if (f.cls === 'asura' && f.buffs.some((b) => b.a.lockI) && a.basic) mult *= 1.5
        const R = (a.R || 0) * f.S.area
        const w = { ab, t: a.wind || 0, mult, fc, ux, uy, x: a.t === 'blast' && !a.self0 ? tx : f.x, y: a.t === 'blast' && !a.self0 ? ty : f.y, R, n: a.bn ? a.bn[0] : 1, bi: 0, id: ++this.pid, age: 0 }
        if ((a.t === 'blast' && !a.self0) || (a.t === 'zone' && a.at)) { const ld = Math.min(0.8, (a.wind || 0) * 0.75); w.x = e.x + e.mvx * ld; w.y = e.y + e.mvy * ld }
        if (a.lotus && f.hp < f.maxHp * 0.6) { w.x = f.x; w.y = f.y }
        if (false) { w.x = a.lotus && f.hp < f.maxHp * 0.6 ? f.x : e.x; w.y = a.lotus && f.hp < f.maxHp * 0.6 ? f.y : e.y }
        if (a.t === 'blast' && a.rng) { const ddx = w.x - f.x, ddy = w.y - f.y, dd = Math.sqrt(ddx * ddx + ddy * ddy); if (dd > a.rng) { w.x = f.x + ddx / dd * a.rng; w.y = f.y + ddy / dd * a.rng } }
        if (a.mv) { f.lungeT = 0.16; f.dvx = ux * a.mv / 0.16; f.dvy = uy * a.mv / 0.16 }
        f.pend.push(w)
        this.emit(EV.CAST, f.side, a.k, a.t, Math.round(w.x), Math.round(w.y), Math.round(ux * 1000), Math.round(uy * 1000), Math.round(R || a.len || 0), Math.round((a.wind || 0) * HZ), a.w || Math.round((a.ha || 0) * 100), mult > 1 ? 1 : 0)
        if (a.seqShot && n % a.seqShot[0] === 0) this.cast(f, { a: a.seqShot[1], k: a.k, x: ab.x, cd0: 0 }, true)
        if (a.seqH && n % a.seqH[0] === 0) this.heal(f, a.seqH[1])
        if (a.heal && a.t !== 'ring') this.heal(f, a.heal)
        if (a.self) f.buffs.push({ a: a.self, t: a.self.dur, x: ab.x, em: 0, au: 0 })
    }
    P.resolve = function (f, w) {
        const a = w.ab.a, e = this.f[1 - f.side]
        const hit = (m) => this.hurt(f, e, w.ab, w.mult * (m || 1), w.fc ? 'fc' : '')
        if (a.t === 'arc') {
            const dx = e.x - f.x, dy = e.y - f.y, d = Math.sqrt(dx * dx + dy * dy)
            const last = a.last && w.bi === w.n - 1 ? a.last : 1
            if (d <= w.R + 16 && (d < 20 || (dx * w.ux + dy * w.uy) / d >= dcos(Math.min(PI, a.ha)))) hit(last)
        } else if (a.t === 'ring') {
            if (this.dist(f, e) <= w.R + 16) { hit(); } if (a.heal) this.heal(f, a.heal)
            this.emit(EV.BOOM, f.side, a.k, Math.round(f.x), Math.round(f.y), Math.round(w.R))
        } else if (a.t === 'beam') {
            const dx = e.x - f.x, dy = e.y - f.y, al = dx * w.ux + dy * w.uy, pr = Math.abs(dx * w.uy - dy * w.ux)
            if (al >= -10 && al <= a.len && pr <= a.w + 16) hit()
        } else if (a.t === 'blast') {
            const dx = e.x - w.x, dy = e.y - w.y
            if (dx * dx + dy * dy <= (w.R + 14) * (w.R + 14)) hit()
            this.emit(EV.BOOM, f.side, a.k, Math.round(w.x), Math.round(w.y), Math.round(w.R))
        } else if (a.t === 'zap') {
            if (this.dist(f, e) <= a.rng + 30) hit()
        } else if (a.t === 'shot') {
            const n = a.bn ? 1 : a.n || 1
            for (let i = 0; i < n; i++) {
                let ux = w.ux, uy = w.uy
                let off = n > 1 ? (i / (n - 1) - 0.5) * (a.sp || 0) : 0
                if (a.bn) off = ((w.bi * 7) % 10 / 9 - 0.5) * (a.sp || 0)
                if (a.jit) off = (this.rng() - 0.5) * (a.sp || 0)
                if (a.back) off += PI
                if (off) { const c = dcos(off), s = dsin(off); const nx = ux * c - uy * s; uy = ux * s + uy * c; ux = nx }
                const p = { id: ++this.pid, side: f.side, ab: w.ab, mult: w.mult, fc: w.fc, x: f.x + ux * 18, y: f.y + uy * 18 - 0, vx: ux * a.v, vy: uy * a.v, r: a.r, life: a.life || 1, hm: a.hm || 0, ht: 0, age: 0, ret: a.ret ? 1 : 0, life0: a.life || 1, re: a.re || 0 }
                this.proj.push(p); this.emit(EV.PNEW, p.id, f.side, a.k, Math.round(p.x), Math.round(p.y), Math.round(p.vx), Math.round(p.vy), a.r)
            }
        } else if (a.t === 'zone') {
            const z = { id: ++this.pid, side: f.side, ab: w.ab, x: a.at || a.lotus ? w.x : f.x, y: a.at || a.lotus ? w.y : f.y, R: w.R, t: a.dur, tk: a.tk * 0.5, age: 0 }
            this.zones.push(z); this.emit(EV.ZNEW, z.id, f.side, a.k, Math.round(z.x), Math.round(z.y), Math.round(z.R), Math.round(a.dur * HZ))
        } else if (a.t === 'buff') {
            f.buffs.push({ a, t: a.dur, x: w.ab.x, em: a.em ? a.em[0] * 0.5 : 0, au: a.aura ? a.aura[0] : 0 })
            if (a.sh) { f.sh = f.maxHp * a.sh * (this.B.shieldX / 0.6); f.shT = a.dur; f.shHit = 0 }
            if (a.lockI) f.intent = 100
            this.emit(EV.BUFF, f.side, a.k, Math.round(a.dur * HZ))
        }
    }
    P.want = function (f, ab) {
        const a = ab.a, e = this.f[1 - f.side], d = this.dist(f, e), ar = f.S.area
        if (a.t === 'arc') return d <= a.R * ar + 10
        if (a.t === 'ring') return d <= a.R * ar + 6
        if (a.t === 'beam') return d <= a.len - 24
        if (a.t === 'buff') return a.rngB ? d <= a.rngB : a.ult ? d <= 420 : d <= 400
        if (a.t === 'zone' && !a.at && !a.lotus) return d <= (a.rngS || a.R * ar + 20)
        if (a.self0) return d <= a.rngS
        return d <= (a.rng || 300)
    }
    P.stepFighter = function (f, inp) {
        const B = this.B, e = this.f[1 - f.side]
        if (f.dead) return
        // 計時
        f.gcd -= DT; f.atkT -= DT; f.hurtT -= DT; f.dashCd -= DT; f.lungeCd -= DT; if (f.rsT > 0) f.rsT -= DT; if (f.inv > 0) f.inv -= DT; if (f.dgT > 0) f.dgT -= DT; if (f.pdT > 0) f.pdT -= DT
        if (f.slowT > 0) { f.slowT -= DT; if (f.slowT <= 0) f.slowK = 0 }
        if (f.vulT > 0) f.vulT -= DT
        if (f.hexT > 0) { f.hexT -= DT; if (f.hexT <= 0) f.hex = 0 }
        if (f.thornT > 0) { f.thornT -= DT; if (f.thornT <= 0) f.thorn = 0 }
        if (f.tempoT > 0) { f.tempoT -= DT; if (f.tempoT <= 0) f.tempo = 0 }
        if (f.intentT > 0) f.intentT -= DT; else if (f.intent > 0 && !f.buffs.some((b) => b.a.lockI)) f.intent = Math.max(0, f.intent - 12 * DT)
        if (f.mshT > 0) { f.mshT -= DT; if (f.mshT <= 0 && f.bc === 'mage') f.msh = 1 }
        if (f.cls === 'kensei' && f.eye < 2) { f.eyeT -= DT * (f.buffs.some((b) => b.a.eyeR) ? 3 : 1); if (f.eyeT <= 0) { f.eye++; f.eyeT = f.eye < 2 ? 7 : 0 } }
        if (f.shT > 0) { f.shT -= DT; if (f.shT <= 0) f.sh = 0 }
        f.lsB = Math.min(f.maxHp * B.lsCap / 100, f.lsB + f.maxHp * B.lsCap / 100 * DT)
        if (f.paid > 0) f.paid = Math.max(0, f.paid - f.maxHp * 0.01 * DT)
        if (f.S.regen > 0) this.healQuiet(f, f.S.regen * B.hpX * 0.25 * DT)
        this.addEn(f, B.enTime * DT)
        // 持續傷害
        for (let i = f.dots.length - 1; i >= 0; i--) { const o = f.dots[i]; o.t -= DT; o.tk -= DT; if (o.tk <= 0) { o.tk += 0.5; this.hurt(this.f[o.src], f, { a: { d: o.d, k: o.ab.a.k }, k: o.ab.k, x: o.ab.x }, 1, 'dot') } if (o.t <= 0) f.dots.splice(i, 1) }
        if (f.hex > 0 && this.tick % 15 === 0) { const w = this.f[1 - f.side]; this.hurt(w, f, { a: { d: 0.8 * f.hex * (w.buffs.some((b) => b.a.hexX) ? 2 : 1), k: 'wbolt' }, k: 'wbolt', x: 1 }, 1, 'dot') }
        if (f.dead) return
        // 強化效果
        f.spdBuff = 1
        for (let i = f.buffs.length - 1; i >= 0; i--) {
            const b = f.buffs[i], a = b.a; b.t -= DT
            if (a.spd) f.spdBuff *= a.spd
            if (a.rg) this.healQuiet(f, f.maxHp * a.rg / 100 * DT, true)
            if (a.drain) { const c = Math.min(f.hp - 1, f.maxHp * a.drain / 100 * DT); if (c > 0) { f.hp -= c; f.paid += c } }
            if (a.em) { b.em -= DT; if (b.em <= 0) { b.em += a.em[0]; if (this.dist(f, e) <= (a.em[1].rng || 400)) this.cast(f, { a: a.em[1], k: a.k, x: b.x, cd0: 0 }, true) } }
            if (a.aura) { b.au -= DT; if (b.au <= 0) { b.au += a.aura[0]; if (this.dist(f, e) <= a.aura[2] * f.S.area + 16) this.hurt(f, e, { a: { d: a.aura[1], k: a.k }, k: a.k, x: b.x }, 1, '') } }
            if (a.clr) { for (const p of this.proj) if (p.side !== f.side) { const dx = p.x - f.x, dy = p.y - f.y; if (dx * dx + dy * dy < a.clr * a.clr) p.life = 0 } }
            if (b.t <= 0 || (a.sh && f.sh <= 0)) {
                f.buffs.splice(i, 1)
                if (a.ult) f.ultT = 0
                if (a.fin && !f.dead) { const m = a.sh ? 1 + Math.min(1.5, (f.shHit || 0) / (f.maxHp * 0.1)) : a.drain ? 1 + Math.min(1, f.paid / (f.maxHp * 0.15)) : 1; this.cast(f, { a: Object.assign({ fc: a.fin.fc }, a.fin), k: a.k, x: b.x * m, cd0: 0 }, true) }
            }
        }
        // 移動
        let mx = 0, my = 0
        const code = inp & 31, dodge = (inp & 32) !== 0
        if (code >= 1 && code <= 16) { mx = DIRX[code - 1]; my = DIRY[code - 1] }
        if (dodge && f.dashCd <= 0 && f.dashT <= 0) {
            let ddx = mx, ddy = my; if (!code) { ddx = f.ux; ddy = f.uy }
            f.dashCd = f.dashCdMax; const x0 = f.x, y0 = f.y
            if (f.blink) { f.x += ddx * 175; f.y += ddy * 175; this.clampPos(f); f.inv = 0.25; f.dgT = 0.25 } else { f.dashT = B.iframe; f.dvx = ddx * 430; f.dvy = ddy * 430; f.dgT = B.iframe }
            f.pdOk = true
            if (f.bc === 'archer') f.buffs.push({ a: { ax: 1.5, dur: 2 }, t: 2, x: 1, em: 0, au: 0 })
            this.emit(EV.DODGE, f.side, Math.round(x0), Math.round(y0), Math.round(ddx * 1000), Math.round(ddy * 1000), f.blink ? 1 : 0)
        }
        if (f.dashT > 0) { f.dashT -= DT; f.x += f.dvx * DT; f.y += f.dvy * DT; f.mvx = f.dvx; f.mvy = f.dvy; f.moving = true }
        else if (f.lungeT > 0) { f.lungeT -= DT; f.x += f.dvx * DT; f.y += f.dvy * DT; f.mvx = f.dvx; f.mvy = f.dvy; f.moving = true }
        else {
            const sp = f.speed * f.spdBuff * (1 - f.slowK)
            f.mvx = mx * sp; f.mvy = my * sp; f.x += f.mvx * DT; f.y += f.mvy * DT; f.moving = code > 0
            if (code > 0 && f.atkT <= 0) { f.ux = mx; f.uy = my }
        }
        this.clampPos(f)
        // 近戰突進（追擊風箏的遠程）
        if (MELEE[f.bc] && f.lungeCd <= 0 && f.dashT <= 0 && this.t > B.open) { const d = this.dist(f, e); if (d > 110 && d < 270 && code > 0) { const dx = (e.x - f.x) / d, dy = (e.y - f.y) / d; if (mx * dx + my * dy > 0.6) { f.lungeCd = B.lungeCd; f.lungeT = 0.2; f.dvx = dx * B.lungeD / 0.2; f.dvy = dy * B.lungeD / 0.2 } } }
        // 待生效的出手
        for (let i = 0; i < f.pend.length; i++) {
            const w = f.pend[i]; w.t -= DT; w.age++
            if (w.t <= 0) {
                this.resolve(f, w); w.bi++
                if (w.bi < w.n && w.ab.a.bn) { w.t = w.ab.a.bn[1]; if (w.ab.a.t === 'arc') { const dx = e.x - f.x, dy = e.y - f.y, d = Math.sqrt(dx * dx + dy * dy) || 1; w.ux = dx / d; w.uy = dy / d } } else { f.pend.splice(i, 1); i-- }
            }
        }
        if (f.dead || e.dead || this.t < B.open) return
        // 自動施放：能量技 → 技能 → 普攻
        let rate = 1, arate = 1
        for (const b of f.buffs) { if (b.a.hx) rate *= b.a.hx; if (b.a.ax) arate *= b.a.ax }
        if (f.cls === 'sharpshooter') arate *= 1 + 0.025 * f.tempo
        if (f.cls === 'asura') arate *= 1 + 0.0015 * f.intent
        for (let i = 0; i < f.ab.length; i++) f.cds[i] -= DT * (f.ab[i].a.basic ? arate : rate)
        if (f.ult && f.en >= 100 && f.ultT <= 0 && this.want(f, f.ult)) { f.en = 0; f.ultT = f.ult.a.dur; if (f.sq > 0) f.rsT = Math.min(20, Math.max(0, +this.SC.resoT || 0)); this.emit(EV.ULT, f.side, f.ult.k); this.cast(f, f.ult); f.gcd = 0.3; return }
        if (f.gcd > 0 || f.dashT > 0) return
        for (let i = f.ab.length - 1; i >= 0; i--) {
            const ab = f.ab[i]
            if (f.cds[i] > 0 || !this.want(f, ab)) continue
            f.cds[i] = ab.cd0; f.gcd = ab.a.basic ? 0.06 : 0.22
            this.cast(f, ab); break
        }
    }
    P.healQuiet = function (f, v, scaled) { if (f.dead || v <= 0) return; const B = this.B; if (scaled) { const dec = this.t <= B.healT0 ? 1 : 1 - B.healDecay * Math.min(1, (this.t - B.healT0) / Math.max(1, B.tmax - B.healT0)); v *= B.healX * dec } const h = Math.min(v, f.maxHp - f.hp); f.hp += h; f.healed += h }
    P.stepWorld = function () {
        // 投射物
        for (let i = this.proj.length - 1; i >= 0; i--) {
            const p = this.proj[i], a = p.ab.a, e = this.f[1 - p.side], o = this.f[p.side]
            p.life -= DT; p.age++; if (p.ht > 0) p.ht -= DT
            if (p.ret && p.life < p.life0 * 0.5 && p.ret === 1) { p.ret = 2; p.hitOnce = false } // 燕返：折返
            const tg = p.ret === 2 ? o : e
            if (p.hm || p.ret === 2) { const sp = Math.sqrt(p.vx * p.vx + p.vy * p.vy) || 1, dx = tg.x - p.x, dy = tg.y - p.y, d = Math.sqrt(dx * dx + dy * dy) || 1, k = Math.min(1, (p.ret === 2 ? 9 : p.hm) * DT); let nx = p.vx / sp * (1 - k) + dx / d * k, ny = p.vy / sp * (1 - k) + dy / d * k; const nl = Math.sqrt(nx * nx + ny * ny) || 1; p.vx = nx / nl * sp; p.vy = ny / nl * sp }
            p.x += p.vx * DT; p.y += p.vy * DT
            let end = p.life <= 0 || this.outside(p.x, p.y) || (!a.pc && this.inPillar(p.x, p.y, p.r * 0.5))
            if (!end && !e.dead) {
                const dx = e.x - p.x, dy = e.y - p.y, rr = p.r + 16
                if (dx * dx + dy * dy <= rr * rr && p.ht <= 0 && !(p.hitOnce && !a.mt)) {
                    if (a.ex) { this.emit(EV.BOOM, p.side, a.k, Math.round(p.x), Math.round(p.y), a.ex); this.hurt(o, e, p.ab, p.mult, p.fc ? 'fc' : ''); end = true }
                    else { this.hurt(o, e, p.ab, p.mult * (p.re && p.hitOnce ? p.re : 1), p.fc ? 'fc' : ''); if (a.mt) p.ht = a.mt; else if (p.ret) p.hitOnce = true; else if (p.re && !p.bounced) { p.bounced = true; p.hitOnce = false; p.ht = 0.35; p.vx = -p.vx; p.vy = -p.vy; p.hm = 6; p.life = Math.max(p.life, 0.7); p.mult *= p.re } else end = true }
                }
            }
            if (!end && a.ex && p.life <= DT) { const dx = e.x - p.x, dy = e.y - p.y; this.emit(EV.BOOM, p.side, a.k, Math.round(p.x), Math.round(p.y), a.ex); if (dx * dx + dy * dy <= (a.ex + 14) * (a.ex + 14)) this.hurt(o, e, p.ab, p.mult * 0.7, ''); end = true }
            if (p.ret === 2) { const dx = o.x - p.x, dy = o.y - p.y; if (dx * dx + dy * dy < 400) end = true }
            if (end) { this.proj.splice(i, 1); this.emit(EV.PEND, p.id, Math.round(p.x), Math.round(p.y)) }
        }
        // 地面範圍
        for (const f of this.f) { f.inZx = 0; f.inZv = false; f.zv = 0 }
        for (let i = this.zones.length - 1; i >= 0; i--) {
            const z = this.zones[i], a = z.ab.a, o = this.f[z.side], e = this.f[1 - z.side]
            z.t -= DT; z.tk -= DT; z.age++
            const din = (g) => { const dx = g.x - z.x, dy = g.y - z.y; return dx * dx + dy * dy <= (z.R + 12) * (z.R + 12) }
            const ein = din(e), oin = din(o)
            if (oin && a.zx) o.inZx = a.zx
            if (ein && a.zv) { e.inZv = true; o.zv = a.zv }
            if (oin && a.zv) o.intentT = 0.5
            if (z.tk <= 0) {
                z.tk += a.tk
                if (ein) { this.hurt(o, e, z.ab, 1, ''); if (a.drainH) this.heal(o, a.drainH) }
                if (oin && a.hin) this.heal(o, a.hin)
            }
            if (z.t <= 0) { this.zones.splice(i, 1); this.emit(EV.ZEND, z.id); if (a.fin) { const dx = e.x - z.x, dy = e.y - z.y; this.emit(EV.BOOM, z.side, a.k, Math.round(z.x), Math.round(z.y), Math.round(z.R)); if (dx * dx + dy * dy <= (z.R + 14) * (z.R + 14)) this.hurt(o, e, { a: Object.assign({ k: a.k }, a.fin), k: a.k, x: z.ab.x }, 1, '') } }
        }
    }
    // 一格：inp＝進攻方這一格的操作（0 不動、1–16 方向、+32 閃避）。防守方（與模擬工具裡的進攻方）由 AI 決定
    P.step = function (inp) {
        if (this.done) return
        this.ev = []
        const a = this.f[0], d = this.f[1]
        const ia = this.aiA ? this.aiMove(a, d) : (inp | 0) & 63, id = this.aiMove(d, a)
        // 先後手每格交換，避免固定一方先出手
        if (this.tick & 1) { this.stepFighter(a, ia); this.stepFighter(d, id) } else { this.stepFighter(d, id); this.stepFighter(a, ia) }
        this.stepWorld()
        this.tick++; this.t = this.tick * DT
        let h = this.hash
        for (const f of this.f) { h ^= Math.round(f.x * 8) & 0xffff; h = Math.imul(h, 16777619); h ^= Math.round(f.y * 8) & 0xffff; h = Math.imul(h, 16777619); h ^= Math.round(f.hp) & 0xffffff; h = Math.imul(h, 16777619) }
        this.hash = h >>> 0
        const B = this.B
        if (a.dead || d.dead || this.t >= B.tmax) {
            const pa = a.hp / a.maxHp, pd = d.hp / d.maxHp
            const w = d.dead && !a.dead ? 1 : a.dead ? 0 : pa > pd ? 1 : 0 // 同歸於盡、時間到而生命比例相同：防守方勝
            this.done = true
            this.res = { w, t: this.tick, why: a.dead || d.dead ? 'ko' : 'time', ha: Math.round(pa * 1000), hd: Math.round(pd * 1000), da: a.dmg, dd: d.dmg, la: Math.round(a.healed), ld: Math.round(d.healed), h: this.hash.toString(16), v: V }
            this.emit(EV.END, w, a.dead || d.dead ? 1 : 0)
        }
    }

    // ───────────── 走位 AI（防守方；模擬工具也用它扮演進攻方）─────────────
    //   只讀現在的位置與「已經出現 react 格以上」的預警、投射物；每個威脅在出現時擲一次骰，有 miss 的機率完全沒注意到。
    P.aiMove = function (f, e) {
        if (f.dead) return 0
        const B = this.B, A = f.aip || B.ai, pr = AIP[f.cls] || AIP.knight, ai = f.ai, rnd = this.rai
        const dx = e.x - f.x, dy = e.y - f.y, dist = Math.sqrt(dx * dx + dy * dy) || 1
        ai.flipT -= DT; if (ai.flipT <= 0) { ai.flipT = 1.2 + rnd() * 2.4; if (rnd() < 0.55) ai.side = -ai.side }
        const seen = (id, age) => { let s = ai.seen[id]; if (s === undefined) s = ai.seen[id] = rnd() < A.miss ? 0 : 1; return s && age >= A.react }
        // 威脅清單：對手待生效的出手、對手的地面範圍、飛過來的投射物
        const th = []
        for (const w of e.pend) { const a = w.ab.a; if (a.t === 'buff' || a.t === 'zone' || a.t === 'shot' || !seen(w.id, w.age)) continue; th.push({ k: a.t, w, t: w.t, x: a.t === 'blast' ? w.x : e.x, y: a.t === 'blast' ? w.y : e.y, R: a.t === 'zap' ? 0 : w.R, a, dng: a.d * w.mult }) }
        for (const z of this.zones) if (z.side !== f.side && seen(z.id, z.age)) th.push({ k: 'zone', x: z.x, y: z.y, R: z.R, t: 0, a: z.ab.a, dng: z.ab.a.d * 2 })
        const pj = []
        for (const p of this.proj) if (p.side !== f.side && seen(p.id, p.age)) pj.push(p)
        const hpF = f.hp / f.maxHp, hpE = e.hp / e.maxHp
        let lo = pr.band[0], hi = pr.band[1]
        const ranged = !MELEE[f.bc]
        if (ranged && hpF < hpE - 0.2) { lo += 40 * pr.flee; hi += 50 * pr.flee } // 殘血拉遠
        if (!ranged && pr.flee > 0 && hpF < 0.25 && hpE > 0.5 && f.dashCd > 0.5) { lo = 150; hi = 230 } // 近戰殘血暫時脫離等冷卻
        if (pr.flee < 0 && hpF < 0.5) { hi = Math.max(40, hi - 20) } // 狂戰型：越殘越貼
        if (f.ultT > 0 && !ranged) hi = Math.min(hi, 60)
        const mid = (lo + hi) / 2, look = A.look, sp = f.speed * f.spdBuff * (1 - f.slowK)
        // 自己的地面範圍（聖域、聖蓮、修羅場）：站在裡面比較好
        let own = null; if (pr.hold || f.cls === 'asura') for (const z of this.zones) if (z.side === f.side && (z.ab.a.hin || z.ab.a.zx || z.ab.a.zv)) own = z
        const danger = (x, y, tt) => {
            let s = 0
            for (const h of th) {
                if (h.t > tt + 0.12) continue
                if (h.k === 'arc') { const ax = x - e.x, ay = y - e.y, d = Math.sqrt(ax * ax + ay * ay) || 1; if (d <= h.R + 22 && (ax * h.w.ux + ay * h.w.uy) / d >= dcos(Math.min(PI, h.a.ha)) - 0.12) s += h.dng }
                else if (h.k === 'beam') { const ax = x - e.x, ay = y - e.y, al = ax * h.w.ux + ay * h.w.uy, pp = Math.abs(ax * h.w.uy - ay * h.w.ux); if (al > -16 && al < h.a.len + 10 && pp < h.a.w + 24) s += h.dng }
                else if (h.k === 'zap') { const ax = x - e.x, ay = y - e.y; if (ax * ax + ay * ay <= (h.a.rng + 30) * (h.a.rng + 30)) s += h.dng * 0.25 }
                else { const ax = x - h.x, ay = y - h.y; if (ax * ax + ay * ay <= (h.R + 22) * (h.R + 22)) s += h.dng }
            }
            for (const p of pj) { const px = p.x + p.vx * tt, py = p.y + p.vy * tt, ax = x - px, ay = y - py, rr = p.r + 30; if (ax * ax + ay * ay < rr * rr) s += p.ab.a.d * p.mult }
            return s
        }
        let best = 0, bs = -1e9
        const here = danger(f.x, f.y, look)
        for (let c = 0; c <= 16; c++) {
            const mx = c ? DIRX[c - 1] : 0, my = c ? DIRY[c - 1] : 0
            const nx = f.x + mx * sp * look, ny = f.y + my * sp * look
            const ex = e.x + e.mvx * look * 0.5, ey = e.y + e.mvy * look * 0.5
            const ddx = ex - nx, ddy = ey - ny, nd = Math.sqrt(ddx * ddx + ddy * ddy)
            let s = 0
            s -= (nd < lo ? (lo - nd) * (ranged ? 1.5 : 0.4) : nd > hi ? (nd - hi) * pr.agg : Math.abs(nd - mid) * 0.05)
            if (c) { const tx = -dy / dist * ai.side, ty = dx / dist * ai.side; s += (mx * tx + my * ty) * 22 * pr.orb }
            s -= danger(nx, ny, look) * 9
            const wx = nx / B.R, wy = ny / (B.R * B.RY), wq = wx * wx + wy * wy; if (wq > 0.72) s -= (wq - 0.72) * 260
            if (this.inPillar(nx, ny, 20)) s -= 60
            if (own) { const ox = nx - own.x, oy = ny - own.y; if (ox * ox + oy * oy < own.R * own.R * 0.8) s += 26 }
            if (c === ai.last) s += 7
            if (!c && !ranged && nd > hi) s -= 20
            if (s > bs) { bs = s; best = c }
        }
        ai.last = best
        let out = best
        // 閃避的時機：眼前的招式快要打到、而且走不出去；法師被貼臉時閃現拉開；近戰用閃避切入
        if (f.dashCd <= 0 && f.dashT <= 0 && this.t > B.open) {
            const soon = danger(f.x, f.y, 0.16)
            const bx = best ? DIRX[best - 1] : 0, by = best ? DIRY[best - 1] : 0
            const esc = danger(f.x + bx * sp * 0.16, f.y + by * sp * 0.16, 0.16)
            let go = false
            if (soon >= 14 && esc >= soon * 0.6) go = true
            else if (soon >= 30) go = true
            else if (ranged && dist < 95 && rnd() < 0.2) go = true
            else if (!ranged && dist > 190 && dist < 300 && f.lungeCd > 1 && rnd() < 0.03) go = true
            if (go) { if (!out) out = 1 + ((this.tick * 5 + f.side * 3) % 16); if (f.blink && ranged) { const ax = -dx / dist, ay = -dy / dist; let bi = 0, bv = -9; for (let c = 0; c < 16; c++) { const nx = f.x + DIRX[c] * 175, ny = f.y + DIRY[c] * 175, wx = nx / B.R, wy = ny / (B.R * B.RY); const v = DIRX[c] * ax + DIRY[c] * ay - (wx * wx + wy * wy > 0.85 ? 2 : 0) - danger(nx, ny, 0.2) * 0.1; if (v > bv) { bv = v; bi = c } } out = bi + 1 } out |= 32 }
        }
        return out
    }

    // ───────────── 操作序列的編碼（上傳給伺服器重演）：字母＝方向（A 不動、B–Q 十六方向；小寫＝這一格同時按下閃避），後面的數字＝連續幾格 ─────────────
    function encInp(codes) {
        let s = '', i = 0
        while (i < codes.length) { const c = codes[i]; let n = 1; if (!(c & 32)) while (i + n < codes.length && codes[i + n] === c) n++; s += String.fromCharCode(((c & 32) ? 97 : 65) + (c & 31)) + (n > 1 ? n : ''); i += n }
        return s
    }
    function decInp(s, maxTicks) { // 回傳 null＝格式不合法
        if (typeof s !== 'string' || s.length > 20000) return null
        const out = []; let i = 0
        while (i < s.length) {
            const ch = s.charCodeAt(i++); let c
            if (ch >= 65 && ch <= 81) c = ch - 65; else if (ch >= 97 && ch <= 113) c = (ch - 97) | 32; else return null
            let n = 0, dg = 0; while (i < s.length) { const d = s.charCodeAt(i); if (d < 48 || d > 57) break; n = n * 10 + (d - 48); i++; if (++dg > 5) return null }
            if (!dg) n = 1; if (n < 1) return null
            if ((c & 32) && n > 1) return null
            for (let k = 0; k < n; k++) { out.push(c); if (out.length > maxTicks) return null }
        }
        return out
    }

    // ───────────── 回放紀錄：每 3 格一張畫面（10 Hz）＋全部事件。播放只讀這份紀錄，不重新計算勝負 ─────────────
    function Rec(sim, init) {
        this.s = sim; this.fr = []; this.ev = []
        // 回放是公開的、可以下載：只放畫面需要的東西。裝備清單與強化等級不放（eq 留空物件，舊版的格式檢查仍然通過）。
        const pub = (b, f) => ({ n: String(b.n || '').slice(0, 24), c: f.cls, sk: b.sk || '', dy: b.dy || 0, lv: f.S.lv, eq: {}, rk: b.rk | 0, hp: f.maxHp, kit: f.S.kit, ult: f.S.ult, so: f.soul || '' }) // so：附體的魂魄（畫面用；沒有＝空字串）
        this.head = { v: 1, core: V, hz: HZ, every: 3, bal: { R: sim.B.R, RY: sim.B.RY, pillars: sim.B.pillars, tmax: sim.B.tmax }, a: pub(init.a, sim.f[0]), d: pub(init.d, sim.f[1]) }
        this.snap()
    }
    Rec.prototype.snap = function () {
        const s = this.s, row = []
        for (const f of s.f) row.push(Math.round(f.x), Math.round(f.y), Math.round(f.ux * 100), Math.round(f.uy * 100), (f.moving ? 1 : 0) | (f.dashT > 0 ? 2 : 0) | (f.atkT > 0 ? 4 : 0) | (f.dead ? 8 : 0) | (f.ultT > 0 ? 16 : 0) | (f.slowT > 0 ? 32 : 0) | (f.sh > 0 ? 64 : 0), Math.max(0, Math.round(f.hp)), Math.round(f.en), f.cls === 'kensei' ? f.eye : f.cls === 'asura' ? Math.round(f.intent) : f.thorn + f.hex)
        for (const p of s.proj) row.push(p.id, Math.round(p.x), Math.round(p.y))
        this.fr.push(row)
    }
    // 畫面每 3 格一張，中間用直線補；閃現、閃避衝刺、突進這種「一格移動很遠」的瞬間直線補不出來，另外逐格記下精確位置（POS 事件，只存在回放裡）
    Rec.prototype.tick = function () {
        const s = this.s, own = s.ev.length ? [s.tick, s.ev.slice()] : null
        if (own) this.ev.push(own)
        if (!this.px) { this.px = [s.f[0].x, s.f[0].y, s.f[1].x, s.f[1].y]; this.hot = [0, 0]; this.hist = [] }
        const put = (tick, e) => { // 把 POS 放進那一格的事件裡（那一格還沒有事件就補一筆，維持時間順序）
            let j = this.ev.length - 1; while (j >= 0 && this.ev[j][0] > tick) j--
            if (j >= 0 && this.ev[j][0] === tick) this.ev[j][1].push(e); else this.ev.splice(j + 1, 0, [tick, [e]])
        }
        for (let i = 0; i < 2; i++) {
            const f = s.f[i], dx = f.x - this.px[i * 2], dy = f.y - this.px[i * 2 + 1], fast = dx * dx + dy * dy > 81
            if (fast && !this.hot[i]) { this.hot[i] = 1; for (const h of this.hist) put(h[0], [EV.POS, i, h[1 + i * 2], h[2 + i * 2]]) } // 這一段開始之前的那一兩格也補上
            if (this.hot[i] && s.tick % 3 !== 0) put(s.tick, [EV.POS, i, Math.round(f.x), Math.round(f.y)])
            this.px[i * 2] = f.x; this.px[i * 2 + 1] = f.y
            if (s.tick % 3 === 0) this.hot[i] = fast ? 1 : 0
        }
        if (s.tick % 3 === 0) this.hist = []; else this.hist.push([s.tick, Math.round(s.f[0].x), Math.round(s.f[0].y), Math.round(s.f[1].x), Math.round(s.f[1].y)])
        if (s.tick % 3 === 0 || s.done) this.snap()
    }
    Rec.prototype.out = function () { return Object.assign({}, this.head, { res: this.s.res, fr: this.fr, ev: this.ev }) }
    // 匯入的回放檔一律先過這裡：只接受數字、短字串與固定的欄位，任何不合格式的內容都拒絕（不執行檔案裡的任何東西）
    function checkReplay(o) {
        const isI = (v, a, b) => typeof v === 'number' && v === Math.floor(v) && v >= a && v <= b
        const isS = (v, n) => typeof v === 'string' && v.length <= n
        const own = (o, k) => typeof k === 'string' && Object.prototype.hasOwnProperty.call(o, k)
        if (!o || typeof o !== 'object' || o.v !== 1) return 'ver'
        if (!isI(o.core, 1, 9999) || o.hz !== HZ || o.every !== 3) return 'ver'
        if (!o.bal || !isI(o.bal.R, 100, 2000) || typeof o.bal.RY !== 'number' || !Array.isArray(o.bal.pillars) || o.bal.pillars.length > 16 || !isI(o.bal.tmax, 5, 600)) return 'fmt'
        for (const p of o.bal.pillars) if (!Array.isArray(p) || p.length !== 3 || !p.every((v) => typeof v === 'number' && Math.abs(v) < 5000)) return 'fmt'
        for (const k of ['a', 'd']) {
            const s = o[k]; if (!s || !isS(s.n, 24) || !own(CLS, s.c) || !isS(s.sk || '', 12) || !(typeof s.dy === 'number' || typeof s.dy === 'string') || !isI(s.lv, 0, 999) || !isI(s.hp, 1, 1e8) || !isI(s.rk, 0, 1e7)) return 'fmt'
            if (s.so != null && !(isS(s.so, 16) && /^[a-z0-9_]*$/.test(s.so))) return 'fmt'
            if (!Array.isArray(s.kit) || s.kit.length > 6 || !s.kit.every((x) => own(SK, x)) || !own(SK, s.ult)) return 'fmt'
            if (!s.eq || typeof s.eq !== 'object') return 'fmt'
            for (const q in s.eq) { const it = s.eq[q]; if (SLOTS.indexOf(q) < 0 || !Array.isArray(it) || !isS(it[0], 24) || !isI(it[1] | 0, 0, 15)) return 'fmt' }
        }
        const r = o.res; if (!r || (r.w !== 0 && r.w !== 1) || !isI(r.t, 1, 600 * HZ) || !isI(r.ha, 0, 1000) || !isI(r.hd, 0, 1000) || !isS(r.why, 8)) return 'fmt'
        if (!Array.isArray(o.fr) || o.fr.length < 2 || o.fr.length > 600 * HZ / 3 + 4) return 'fmt'
        for (const row of o.fr) { if (!Array.isArray(row) || row.length < 16 || row.length > 16 + 3 * 80 || (row.length - 16) % 3) return 'fmt'; for (const v of row) if (!isI(v, -1e8, 1e8)) return 'fmt' }
        if (!Array.isArray(o.ev) || o.ev.length > 600 * HZ) return 'fmt'
        for (const t of o.ev) {
            if (!Array.isArray(t) || t.length !== 2 || !isI(t[0], 0, 600 * HZ) || !Array.isArray(t[1]) || t[1].length > 200) return 'fmt'
            for (const e of t[1]) { if (!Array.isArray(e) || e.length > 14 || !isI(e[0], 1, 32)) return 'fmt'; for (const v of e) if (!(typeof v === 'number' && Math.abs(v) < 1e9) && !(typeof v === 'string' && v.length <= 16 && /^[a-zA-Z0-9]*$/.test(v))) return 'fmt' }
        }
        return ''
    }
    // 整場重演（驗證服務與模擬工具用）：inp＝操作陣列（aiA 時不用）。回傳 { res, rep }
    function run(init, seed, inp, opt) {
        opt = opt || {}
        const s = new Sim(init, seed, opt), rec = opt.rec === false ? null : new Rec(s, init)
        let i = 0
        while (!s.done) { s.step(inp && i < inp.length ? inp[i] : 0); i++; if (rec) rec.tick(); if (opt.onTick) opt.onTick(s) }
        return { res: s.res, rep: rec ? rec.out() : null, sim: s }
    }
    root.OL_PVP = { CX, MX, V, HZ, DT, EV, SK, CLS, CLSK, AIP, PVP_BAL, MELEE, KIT_BASE, KIT_ADV, statsOf, Sim, Rec, run, encInp, decInp, checkReplay, DIRX, DIRY, dsin, dcos, bcOf }
})(typeof globalThis !== 'undefined' ? globalThis : window)
