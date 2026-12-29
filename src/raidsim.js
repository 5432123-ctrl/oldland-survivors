// 團本戰鬥模擬（共用、無畫面）：BOSS 的數值、階段、出招、合作機制、時限、倒地與勝負判定都只有這一份。
// 瀏覽器：window.OL_RAIDSIM（src/raid.js 使用）；Node：globalThis.OL_RAIDSIM（tools/raidsrv 的團本伺服器、測試與模擬使用）。
//   BOSSES            BOSS 資料
//   create(H)         建立一份模擬。H 由載入的一方提供：
//     H.rnd、H.clamp、H.dirOf   引擎的小工具
//     H.pos(s)                  某個位置的隊員現在的狀態 { x, y, on 連線中, near 還算在場, down 倒地, pick 選卡中, dc／dv／adc 累計傷害 }
//     H.dn()                    這一場已經用掉的倒地次數（重新建立戰況時延續）
//   bind(B)           指定要推進的那一場（B.S 戰況、B.D BOSS 資料、B.slots 位置、B.n0 開戰人數、B.t 時間、B.limit 時限、B.ents 小怪的凍結／減速）
// 戰況 S 是純資料，可以直接轉成 JSON：換人接手、伺服器重新啟動後都能從最後一份繼續。
(() => {
'use strict'
const TAU = Math.PI * 2
const ed = (ax, ay, bx, by) => Math.hypot(ax - bx, (ay - by) / 0.7) // 地面上的距離（畫面是壓扁的橢圓）
const smooth = (k) => k * k * (3 - 2 * k)
// ── BOSS 資料。新的團本 BOSS：在這裡加一筆（伺服器 game_config 'raid'.boss 要有同名的設定），戰鬥流程寫在 sim* 裡依 B.D 取數值
const BOSSES = {
    gobking: {
        name: '哥布林王', title: '王座討伐戰', tag: '2–4 人・限時 8 分鐘・三階段', rec: ['JOB 50・紫武 +8', '一轉 JOB 50、紫色武器 +8、紫色防具 +7'], chap: '第一章',
        lore: '邊境的哥布林王帶著牠的王座回來了。一個人砍不倒牠——牠會越打越巨大，只有彼此配合的隊伍能在時限內取下首級。',
        tips: ['藍圈「集合分攤」：全隊站進藍圈一起承擔', '鎖鏈「束縛」：靠近被鎖住的隊友替他解開', '紫圈「分散」：彼此拉開距離', '符文石：每人各站一塊，同時站滿才能打斷王的咆哮', '全隊共用 8 次倒地額度，用完就失敗；時限一到王會進入最終狂暴，全場秒殺'],
        R: 640, R3: 500, sc: [1, 1, 1.45, 2], phHp: [0, 0.78, 0.42],
        hp: [0, 86000, 172000, 258000, 344000], // 依開戰人數：每多一人多一份生命（選卡改成三批後總張數變少，生命同步下修約 12%）
        nAtk: [1, 1, 1, 0.9, 0.82], nMech: [1, 1, 1, 0.94, 0.88], // 依場上人數：王的出手與合作機制更頻繁（人多時每個人被點名的機會才不會變少）
        grace: 140, picks: [9, 0, 7, 6], safeOpen: 27, safeMax: 25, safeMin: 3.4, pzCap: 50, // 選卡：開場 9 張（最多 40 秒）、進入第二／三階段各 7／6 張（各最多 25 秒）；全員選完就提早繼續。安全時間（含開場整段選卡）不算進討伐時限，上限＝結算緩衝 − 40 秒（grace 140 → 100 秒）；grace 要和伺服器 raid 設定的 boss.gobking.grace 相同（伺服器不回傳這個值）
        spd: [0, 80, 90, 98], atkCd: [0, 3.3, 2.8, 2.4], dmg: [0, 40, 54, 70], touch: [0, 18, 26, 34],
        addHp: [520, 1900], addSpd: [68, 54],
        phName: ['集結', '第一階段・哥布林王', '第二階段・巨獸化', '第三階段・滅世巨王'],
        names: ['哥布林王', '哥布林王', '暴怒的哥布林王', '滅世・哥布林巨王'],
        mech: [[], ['stk'], ['chain', 'spread', 'stk'], ['rune', 'spread', 'chain', 'stk']], mechCd: [0, 20, 16, 14],
        core: ['', 'stk', 'chain', 'rune'], coreName: ['', '集合分攤', '解開鎖鏈', '符文石打斷咆哮'], gate3: 0.04, // 每個階段至少完成一次核心合作機制，王的生命才能低於門檻（第三階段：剩 4%）
        deaths: 8, revive: 0.3, // 全隊共用的倒地額度（第 8 次倒地＝討伐失敗）；所有起身方式都回到最大生命的 30%
        ot: { warn: 3, gap: 4.5, max: 14 } // 時限到：最終狂暴。全場紅色預警 warn 秒後秒殺，每 gap 秒一次；最多 max 秒（或全員倒下 2.5 秒）就結束——不能再擊殺王
    },
    // 第二章團本「永夜聖所・巫妖王」（2026-12-24 Beta）。核心機制＝魂燈：全隊輪流提一盞燈，燈光照到巫妖王才打得痛。
    // 不放大體型（sc 全程 1）；階段的壓力來自型態轉換（巫妖之軀 → 離魂的冥魂 → 永夜死神）、永夜（黑暗）、魂秤、冥河漲潮與四盞魂燈。
    // kit：這隻王的戰鬥流程走 LK（本檔後段「第二章團本」），共用的集結、選卡、階段轉換、倒地救援、最終狂暴與結算照舊。
    lichlord: {
        kit: 'lich', name: '巫妖王', title: '永夜聖所', tag: '2–4 人・限時 9 分鐘・三型態', rec: ['二轉・紫武 +9', '二轉 JOB 20、紫色武器 +9、紫色防具 +8'], chap: '第二章', set: 'raid2', ground: 'raid2Ground', spr: 'lich', hh: 192, hw: 187, loot: 'c_', lootName: '亡骨墓穴', bgm: 'boss', // hh／hw：入口宣傳圖用（巫妖王站立圖的高與寬 × 圖的縮放 1.05）
        lore: '亡骨墓穴最深處的聖所裡，巫妖王把自己的靈魂鎖進永夜。凡人的刀劍碰不到幽體——只有那盞被牠奪走的魂燈，能把牠照回現世。',
        tips: ['撿起魂燈：燈光照到巫妖王才能造成完整傷害；提燈的人會被魂火灼燒，燈會落地，換隊友接手', '每個型態都是不死之身：每破解一次機制，才能再削去一段生命', '噬魂：遊魂飄向巫妖王——用燈光淨化，或用身體擋下（會受傷）', '魂秤（第二型態）：「明」站進燈光、「暗」離開燈光，全員站對才能擊落冥魂；第二次起，中途明暗會對調', '第三型態：冥河會淹沒戰場的一角；提燈點亮祭壇的魂燈能鎮住冥河。亮著的祭壇要有隊友守在旁邊才不會熄——四盞同時亮起就能重創死神', '永夜降臨時，只有魂燈與點亮的祭壇旁是安全的', '全隊共用 8 次倒地額度，用完就失敗；時限一到巫妖王會吞沒整座聖所'],
        R: 620, R3: 620, sc: [1, 1, 1, 1], otSc: 1, r0: 30, phHp: [0, 0.75, 0.35],
        hp: [0, 125000, 250000, 375000, 500000], // 每位隊員 12.5 萬（2026-12-24 由 11 萬調整）。拉長高輸出隊伍的是「need」要破解的機制次數，不是血量：血量再加，強隊只多幾秒，中段隊伍卻要多打半分鐘以上（tools/sim-raid.mjs）
        nAtk: [1, 1, 1, 0.92, 0.85], nMech: [1, 1, 1, 0.95, 0.9],
        grace: 140, picks: [9, 0, 7, 6], safeOpen: 27, safeMax: 25, safeMin: 4.2, pzCap: 50,
        spd: [0, 62, 104, 112], atkCd: [0, 3.4, 3, 2.6], dmg: [0, 54, 66, 80], touch: [0, 0, 0, 0],
        addHp: [0, 0], addSpd: [0, 0],
        phName: ['集結', '第一型態・巫妖之軀', '第二型態・離魂', '第三型態・永夜死神'],
        names: ['巫妖王', '巫妖王', '離魂・冥魂', '永夜死神'],
        mech: [[], ['orb'], ['scale', 'orb'], ['night', 'scale', 'orb']], mechCd: [0, 21, 17, 15],
        core: ['', 'orb', 'scale', 'lamp'], coreName: ['', '攔下遊魂', '魂秤', '同時點亮四盞魂燈'], gate3: 0.1, need: [0, 2, 2, 4], // need：每個型態要破解幾次核心機制，每次解開一段生命；第三型態＝同時點亮的魂燈盞數（四盞全亮才能擊殺）
        deaths: 8, revive: 0.3, ot: { warn: 3, gap: 4.5, max: 14 },
        armK: 0.3, // 沒被燈光照到（幽體）：傷害 ×0.5×0.3
        LR: 200, LR0: 140, burn: 18, lcd: 10, BR: 150, brLife: [0, 30, 30, 22, 14], brAt: 0.72, // brLife：祭壇的魂燈點亮後燒多久（依在場人數；旁邊有人守著就不會減少）——人越多越需要分頭守燈 // 魂燈：提著時的光照半徑／放在地上的半徑；提 burn 秒後落地，同一人 lcd 秒內不能再提。祭壇魂燈：光照半徑、點亮持續秒數、位置（戰場半徑的比例）
        txt: { ph1: '戰鬥開始！撿起魂燈——燈光照到巫妖王才打得痛', ph2: '巫妖王的靈魂離體了——聖所陷入永夜，跟緊魂燈！', ph3: '永夜死神現身——冥河開始上漲，點亮四盞魂燈！', ot: '時限已到——永夜吞沒了聖所！無法再擊殺', otName: '永夜吞噬', lose: '沒有在時限內擊敗巫妖王，永夜吞沒了聖所。' }
    }
}
const BOSS_ORDER = ['gobking', 'lichlord']
// ── 合作機制的強化（正式開服優化 P1-05）：所有改動都集中在這張表，用戶端與團本伺服器讀同一份。
//    整隻王退回修改前：把那隻王的設定改成 null；單項退回：刪掉那一個欄位（每一項互相獨立）。BOSS 的生命、傷害、倒地額度都不在這裡，也沒有改。
//    人數一律看「場上人數」（含倒地與暫離 60 秒內的隊員）；隊友都離開、場上真的只剩一個人時照原本的規則（哥布林王本來就需要兩個人才能通關）。
//      need   依開戰人數（1～4 人）：每個階段要完成幾次核心機制，血條跟著分段；完成一次才能再削一段——火力跳不過。沒寫＝BOSS 資料原本的次數
//      seq    每個階段依序要完成哪些機制（次數比清單少時只取後面幾個；沒寫＝整個階段都是 core 那一種）
//      mercy  失敗幾次抵一次成功（每個階段仍然至少要成功一次；沒寫＝2）
//      min    場上至少幾位站著，機制才會開始、才算成功：剩一個人站著時王先不放核心機制，要先救人（可以寫成依場上人數的清單）
//      post   場上幾人以上時，解鎖鏈還要另一位隊員同時站住「鎖樁」（post 人：被鎖的、解鎖的、站樁的各一位）
//      over   分散時最多容許幾對隊友重疊；超過就算失敗、王狂暴 +1（沒寫＝1 對）
//      win    某個機制的時限（秒；沒寫＝集合分攤 4.5、鎖鏈 9）：分工的步驟變多，時間跟著給夠
//      gap    解開鎖鏈、分散成功後，王露出破綻（虛弱）幾秒——原本只有集合分攤與符文石有
//      calm   完成一次核心機制，王的狂暴退幾層（失敗可以挽回）
//      tips   入口「討伐規則」多顯示的說明（跟著設定一起退回）
//      hold   依場上人數：點亮第四盞魂燈的那一刻，另外要有幾位隊友各守著一盞亮著的祭壇（不夠就停在快點亮的狀態，等人到位）
//             兩人隊也要一位守、一位點（P1-05E）。巫妖王的 min 對兩人隊是 0：隊友倒下時機制照常開始，和修改前相同
//      brLife 依場上人數：祭壇的魂燈沒人守時燒幾秒（沒寫＝BOSS 資料原本的秒數）。隊友離開時照較少人的秒數，不會比開場時更短
//      少人不能比較容易（P1-05E）：機制要全員做對，人越少越容易同時做對 → 哥布林王兩人隊第二階段多解一次鎖鏈（不能加在第一階段：集合分攤兩人各扣一半生命，連放三次會直接倒下）； 巫妖王二、三人隊的第一、二型態多破解一次、魂燈燒得比原本短
//      glow   魂燈的明暗：破解一次機制亮一階、失敗一次暗一階（換型態回到平穩）。k＝被燈光照到、不是虛弱時的傷害倍率［黯淡, 平穩, 熾亮］，r＝提著燈的光照半徑
//      soul   離魂：魂秤站錯、永夜沒躲進光裡的人，魂魄會飄到 far 外；找回之前對王的傷害 ×k。自己或隊友碰到魂魄（r 內）就回來，dur 秒後也會自己回來
//      orb    噬魂最多容許漏掉幾個遊魂（沒寫＝六個以上時 1 個）
//      ward   守燈的收穫：站在亮著的祭壇旁每秒回復 heal 的生命；每多亮一盞，死神的出手間隔延長 slow。全場沒有一盞亮著時冥河漲得更快（間隔 ×dry）
//      mechCd 機制的間隔（秒，依型態；沒寫＝BOSS 資料原本的間隔）
//      rush   第三型態打不動時，隔幾秒就再放一個機制（沒寫＝2 秒）：要留人守燈，間隔太短會一直把守燈的人拉走
const COOP = {
    gobking: { need: [null, [0, 2, 2, 1], [0, 2, 3, 1], [0, 2, 2, 2], [0, 2, 2, 2]], seq: [[], ['stk', 'spread'], ['chain', 'spread'], ['chain', 'rune']], mercy: 2, min: 2, post: 3, over: 1, calm: 2, win: { chain: 12, stk: 5.5 }, gap: { chain: 5, spread: 5 },
        tips: ['王的生命分段鎖住：完成合作機制才能再往下打，王的狂暴也會消退', '三人以上時，解鎖鏈要兩個人分工：一人站到隊友身邊、另一人同時站住鎖樁；兩人隊不用，但第二階段要多解一次', '解開鎖鏈、全員分散成功後，王會露出破綻，趁機全力攻擊', '只剩一個人站著時，王不會放下一次機制——先救起隊友'] },
    lichlord: { need: [null, null, [0, 3, 3, 4], [0, 3, 3, 4], [0, 2, 2, 4]], mercy: 3, min: [0, 0, 0, 2, 2], calm: 1, orb: 0, hold: [0, 0, 1, 2, 3], brLife: [0, 30, 18, 14, 14], rush: 3,
        glow: { k: [0.25, 0.5, 0.65], r: [140, 200, 230] }, soul: { k: 0.35, dur: 14, r: 52, far: 250 }, ward: { heal: 0.015, slow: 0.07, dry: 0.7 },
        tips: ['每破解一次機制，魂燈會更亮、照得更遠、傷害更高；失敗則會變暗，再破解一次就能恢復', '魂秤站錯、永夜沒躲進光裡的人會「離魂」，傷害大減——自己或隊友碰到飄走的魂魄就能找回', '守在亮著的祭壇旁會慢慢回復生命；亮著的燈越多，死神出手越慢', '點亮第四盞魂燈時，其他隊友要各守一盞亮著的祭壇', '兩人與三人隊的第一、二型態各要破解三次機制，四人隊兩次', '三人以上的隊伍只剩一個人站著時，王不會放下一次機制——先救起隊友'] }
}
const POST_R = 60, POST_D = 280 // 鎖樁：站位半徑、離被鎖住的隊友多遠（不能同一個人兼顧）
for (const k of BOSS_ORDER) BOSSES[k].cp = COOP[k]
const needArr = (D, n0) => (D.cp && D.cp.need && D.cp.need[Math.max(1, Math.min(4, n0 | 0))]) || D.need || null // 這一場每個階段的核心機制次數（沒有＝1 次）
const brSec = (D, n) => ((D.cp && D.cp.brLife) || D.brLife)[Math.max(1, Math.min(4, n | 0))] // 祭壇的魂燈沒人守時燒幾秒
function setCoop(k, v) { BOSSES[k].cp = v === undefined ? COOP[k] : v && COOP[k] ? { ...COOP[k], ...v } : v } // 只給本機測試與模擬：null＝修改前的規則、物件＝覆寫、不給＝還原

function create(H) {
    const { rnd, clamp, dirOf, pos } = H
    let B = null // 現在推進的那一場
    const alive = () => B.slots.filter((s) => { const o = pos(s); return o.on && !o.down })
    const inArena = (x, y, pad) => { const R0 = B.D.R - (pad || 0), d = Math.hypot(x, y / 0.7); return d > R0 ? [x * R0 / d, y * R0 / d] : [x, y] }

    // ───────────────────────── 戰鬥：主控端的模擬 ─────────────────────────
    function simNew() {
        const D = B.D, mx = D.hp[clamp(B.n0, 1, 4)]
        const Tb = Math.max(B.t + 8, 13) // 原本的集結時間；開場選卡最多再加 safeOpen 秒（多出來的不算進時限）
        const S0 = { ep: 1, h: B.me, q: 0, t: B.t, Tb, T0: Tb + D.safeOpen, z0: B.t0 > 6 ? B.t : 0, pz: 0, sf: 0, s0: 0, ph: 0, ok: 0, gt: 0, mc: [0, 0, 0, 0], mf: [0, 0, 0, 0], hp: mx, mx, x: 0, y: -150, d: 0, sc: 1, R: D.R, en: 0, arm: 0, vu: 0,
            a: { k: 'idle', t: 0 }, an: 0, ak: 0, ap: 0, tg: -1, cd: { atk: 3, mech: 7, tgt: 0, add: 30, bomb: 6, ok: 0 }, mi: 0, m: null, ad: [], ai: 1, pl: {}, ev: [], ei: 1, res: null, why: '', wp: 0,
            dn: H.dn ? H.dn() : 0, ot: 0, okT: 0 }; if (D.kit) LK.init(S0); return S0 // dn：全隊累計倒地次數（全隊重開也延續這台裝置記得的次數）；ot：進入最終狂暴的時間
    }
    const ev = (...a) => { const S = B.S; S.ev.push([S.ei++, +S.t.toFixed(2), ...a]) }
    const tele = (sh, x, y, Rr, life, dmg, o) => ev('tg', sh, Math.round(x), Math.round(y), Math.round(Rr), +life.toFixed(2), Math.round(dmg), o || 0)
    const pickNot = (list, no) => { const c = list.filter((s) => s !== no); return c.length ? c[(Math.random() * c.length) | 0] : list[0] }
    const nOn = () => clamp(B.slots.filter((s) => s === B.me || pos(s).near).length, 1, 4) // 場上的人數：暫離（背景、斷線）60 秒內仍然算——不能靠切背景讓王的出手變慢
    function addSpawn(ty, x, y) {
        const S = B.S, D = B.D; if (S.ad.length >= 10) return
        const hp = Math.round(D.addHp[ty] * (0.55 + 0.45 * B.n0)), [ax, ay] = inArena(x, y, 30)
        S.ad.push([S.ai++, ty, Math.round(ax), Math.round(ay), hp, hp])
    }
    function addWave(nG, nW) {
        const S = B.S
        for (let i = 0; i < nG + nW; i++) { const a = rnd(0, TAU), rr = S.R * 0.88; addSpawn(i < nW ? 1 : 0, Math.cos(a) * rr, Math.sin(a) * rr * 0.7) }
    }
    // ── 核心合作機制的進度（S.cs 成功次數、S.cf 失敗次數；換階段歸零）。D.need[階段]＝要破解幾次（沒寫＝1 次）。
    //    每破解一次，王的生命才能再往下打一段（floorOf）；失敗兩次抵一次成功，但至少要成功一次——不熟的隊伍不會永遠卡住。
    const cpOf = (k) => (B.D.cp ? B.D.cp[k] : undefined) // 合作機制設定（沒有＝修改前的規則）
    const needOf = (S) => { const a = needArr(B.D, B.n0); return (a && a[S.ph]) || 1 }
    const coreN = (S) => { const n = needOf(S), c = S.cs || 0, h = Math.floor((S.cf || 0) / (cpOf('mercy') || 2)); return Math.min(n, c ? c + h : Math.min(h, n - 1)) }
    const floorOf = (S) => { const D = B.D, n = needOf(S), a = S.ph > 1 ? D.phHp[S.ph - 1] : 1, b = S.ph < 3 ? D.phHp[S.ph] : D.gate3; return a - (a - b) * (Math.min(coreN(S), n - 1) + 1) / n }
    const coreK = (S) => { const q = cpOf('seq'), a = q && q[S.ph]; return a && a.length ? a[clamp(a.length - needOf(S) + coreN(S), 0, a.length - 1)] : B.D.core[S.ph] } // 這個階段現在要完成的核心機制
    const minOf = () => { const v = cpOf('min'); return (Array.isArray(v) ? v[Math.min(4, nOn())] : v) || 0 }, few = (al) => { const n = minOf(); return n > 0 && al.length < Math.min(n, nOn()) } // 站著的人不夠：要先救人
    function core(k, ok) {
        const S = B.S; if (S.ok && cpOf('seq')) return
        if (coreK(S) !== k) return
        if (ok) { S.cs = (S.cs || 0) + 1; S.en = Math.max(0, S.en - (cpOf('calm') || 0)) } else S.cf = (S.cf || 0) + 1
        if (S.cs > 0 && coreN(S) >= needOf(S)) S.ok = 1
    }
    const MNAME = { stk: '集合分攤', spread: '分散', chain: '解開鎖鏈', rune: '符文石打斷咆哮' }
    const coreTx = (S) => ((cpOf('seq') && MNAME[coreK(S)]) || B.D.coreName[S.ph]) + (needOf(S) > 1 ? ` ${coreN(S)}/${needOf(S)}` : '')
    const GC = 3 // 開場與階段轉換結束前的倒數秒數
    // 王受到的傷害倍率：全團本唯一的判定點（主控端扣血、每個人畫面上的傷害數字都用它）。
    // 虛弱 ×1.6（原本就有）；不是虛弱的時候一律 ×0.5（團本 1.20）——王甲 ×0.2 之上再減半。所有職業、技能、持續傷害、召喚物都走同一個累計傷害，不分來源。
    const NOWEAK = 0.5
    //   巫妖王多兩個倍率（COOP.lichlord）：燈光照到時看魂燈的明暗（glow）；魂魄離體的那位隊員（s）另外乘 soul.k。
    const bossK = (vu, arm, s) => {
        const k = B && B.D.nw != null ? B.D.nw : NOWEAK, S = B && B.S, g = B && cpOf('glow'), lost = s != null && S && S.sl && S.sl[s] ? cpOf('soul').k : 1
        return lost * (arm ? (B && B.D.armK != null ? B.D.armK : 0.2) * k : vu ? 1.6 : g ? g.k[((S && S.lg) || 0) + 1] * k / NOWEAK : k) // D.nw：只給本機測試比較「調整前（1）」用，設定檔沒有這個值
    }
    function endSim(res, w) { const S = B.S; if (S.res) return; S.res = res; S.why = w; S.te = S.t; S.m = null; S.arm = 0; ev('end', res, w) }
    function sim(dt) {
        const S = B.S, D = B.D
        S.t = B.t; S.q++
        const P = (s) => S.pl[s] || (S.pl[s] = { on: 0, dn: 0, rv: 0, dc: -1, ac: {}, dd: 0, mp: 0, dt: 0, ra: -9 })
        if (B.vuWas && !S.vu) B.vuEnd = S.t; B.vuWas = !!S.vu // 虛弱剛結束的時間：隊友在虛弱最後一刻打的傷害，封包晚一點到也照虛弱算（最多 1.5 秒）
        const live = new Set(S.ad.map((a) => a[0]))
        for (const s of B.slots) {
            const o = pos(s), p = P(s); p.on = o.on ? 1 : 0
            if (o.on && o.down && !p.dn) { p.dz = (p.dz || 0) + 1; if (S.ph > 0 && !S.res && !S.ot) { S.dn = (S.dn || 0) + 1; ev('dn', s, S.dn) } } // 全隊共用的倒地額度：每倒下一次算一次（階段轉換、起身、斷線、換主控都不會重置）
            p.dn = o.down ? 1 : 0
            if (!o.on) continue
            if (p.dc < 0 || S.ph === 0 || o.dc < p.dc) { p.dc = o.dc; p.dv = o.dv || 0 } // 還沒開打／對方重新進場（累計值歸零）：只對齊，不算傷害
            else if (o.dc > p.dc) {
                const d = o.dc - p.dc; p.dc = o.dc
                // 這段傷害裡有多少是在「虛弱」時打的：以出手的人畫面上的狀態為準（和他看到的傷害數字一致），封包延遲不會把虛弱的傷害算成減半；
                // 主控端只接受虛弱中、或虛弱剛結束 1.5 秒內送到的；舊版用戶端沒有這個欄位：照主控端現在的狀態
                let w = o.dv == null ? (S.vu && !S.arm ? d : 0) : clamp(o.dv - (p.dv || 0), 0, d)
                if (o.dv != null) p.dv = Math.max(p.dv || 0, o.dv)
                if (!S.vu && !(S.t - (B.vuEnd == null ? -99 : B.vuEnd) < 1.5)) w = 0
                if (!S.res && !S.sf && !S.ot) { S.hp -= w * bossK(1, 0, s) + (d - w) * bossK(0, S.arm, s); p.dd += d } // 安全時間、最終狂暴：王不會受傷
            }
            for (const a of S.ad) { const c = +(o.adc && o.adc[a[0]]) || 0, v = p.ac[a[0]] || 0; if (c > v) { p.ac[a[0]] = c; a[4] -= c - v; p.dd += (c - v) * 0.5 } }
            for (const k in p.ac) if (!live.has(+k)) delete p.ac[k]
        }
        // 核心機制還沒完成：生命停在這個階段的門檻（王甲），並且很快再放一次核心機制——只靠輸出跳不過任何一個階段
        // 機制做完了也一樣停在門檻：進下一個階段之前，生命不會低於這個階段的下限（高輸出隊伍在虛弱時一次打穿整個階段的問題，2026-12-24）
        if (S.ph >= 1 && !S.res) {
            const fl = S.mx * floorOf(S)
            if (S.hp <= fl && (S.ph < 3 || !S.ok)) S.hp = fl
            if (!S.ok && S.hp <= fl) { S.gt = 1; const w = (D.core[S.ph] === 'lamp' && (cpOf('hold') || [])[nOn()] && cpOf('rush')) || 2; if (!S.m && S.cd.mech > w) S.cd.mech = w; if (needArr(D, B.n0) && S.ph < 3 && S.a.k === 'stun' && S.a.dur - S.a.t > 0.8) S.a.dur = S.a.t + 0.8 } // 這一段已經削完：王提早站起來放下一次機制，不讓玩家對著打不動的王空等
             else S.gt = 0
        }
        S.ev = S.ev.filter((v) => S.t - v[1] < 3)
        for (let i = S.ad.length - 1; i >= 0; i--) if (S.ad[i][4] <= 0) { const a = S.ad[i]; ev('adx', a[0], Math.round(a[2]), Math.round(a[3]), a[1]); S.ad.splice(i, 1) }
        if (S.res) return
        const al = alive()
        const busy = () => B.slots.some((s) => { const o = pos(s); return o.on && o.pick }) // 還有人在選卡
        if (S.ph === 0) { // 集結＋開場選卡：全員選完就提早開戰（至少等到原本的集結時間前 3 秒）
            if (S.T0 - S.t > 3 && S.t >= S.Tb - 3 && !busy() && !(B.wait && B.wait())) S.T0 = S.t + 3 // B.wait：伺服器主持時還有隊員在載入就不提早開戰（最晚仍是 T0）
            if (S.t >= S.T0) { S.pz = clamp(S.t - (S.z0 || 0), 0, D.pzCap); S.ph = 1; S.a = { k: 'roar', t: 0, dur: 2.2, s0: 1, s1: 1 }; ev('ph', 1); S.cd.mech = 6 }
            return
        }
        if (S.sf) { // 階段轉換的安全時間：王在變身、不行動也不受傷；全員選完（或時間到）才繼續
            const a = S.a; a.t += dt; S.an = 4; S.ak = 7; S.ap = clamp(a.t / a.dur, 0, 1); S.sc = a.s0 + (a.s1 - a.s0) * smooth(clamp(a.t / (a.dur * 0.8), 0, 1))
            const el = S.t - S.s0
            if (!S.gc && el >= D.safeMin && (S.t >= S.sf || !busy())) S.gc = S.t + GC // 全員選完（或時間到）：3、2、1 倒數後才繼續
            if (S.gc && S.t >= S.gc) {
                S.gc = 0; S.pz = Math.min(D.pzCap, S.pz + el); S.sf = 0; S.sc = a.s1; S.a = { k: 'move', t: 0 }; S.cd.atk = 2.6; S.cd.mech = 4.5; S.cd.bomb = 7; S.cd.tgt = 0
                ev('go', S.ph)
                if (D.kit) LK.go(S); else { tele(0, S.x, S.y, 250, 2.2, D.dmg[S.ph] * 1.4); if (S.ph === 2) addWave(B.n0 + 1, 0); else addWave(B.n0, 2) }
            }
            return
        }
        if (!S.ot && S.t - S.pz >= B.limit) otStart() // 有效討伐時間用完：不直接失敗，王進入最終狂暴
        if (S.ot) return otTick(dt, al)
        for (const s of al) { const q = P(s), o = pos(s); if (q.lx !== undefined) q.mv = (q.mv || 0) + Math.min(40, Math.hypot(o.x - q.lx, o.y - q.ly)); q.lx = o.x; q.ly = o.y } // 走位量：判斷有沒有實際參與
        if (!al.length) { S.wp += dt; if (S.wp > 2.5) return endSim('fail', 'wipe') } else S.wp = 0
        if (S.hp <= 0) { S.hp = 0; return endSim('win', '') }
        if ((S.dn || 0) >= D.deaths) return endSim('fail', 'dead') // 全隊倒地額度用完
        // 倒地與救援：隊友站在身邊 3 秒救起；沒人救的話 25 秒後自己爬起來（只要還有隊友站著）
        for (const s of B.slots) {
            const p = S.pl[s]; if (!p.on) continue
            if (!p.dn) { p.rv = 0; p.dt = 0; continue }
            p.dt += dt
            const o = pos(s), near = al.filter((a) => { const q = pos(a); return ed(q.x, q.y, o.x, o.y) < 64 })
            p.rv = near.length ? Math.min(1, p.rv + dt / 3) : Math.max(0, p.rv - dt * 0.5)
            if ((p.rv >= 1 || p.dt >= 25) && al.length && S.t - p.ra > 2) { p.ra = S.t; if (p.rv >= 1) for (const a of near) S.pl[a].mp += 0.5; p.rv = 0; ev('rev', s) }
        }
        if (S.ph < 3 && S.ok && al.length && S.hp <= S.mx * D.phHp[S.ph]) return phaseUp() // 到了門檻、核心機制也完成：不管王正在做什麼都立刻轉換（虛弱、出招中也一樣——不讓玩家對著打不動的王輸出）
        if (D.kit) return LK.sim(dt, al) // 有自己戰鬥流程的王（第二章起）：以下是哥布林王的流程
        if (S.ph === 3 && S.R > D.R3) S.R = Math.max(D.R3, S.R - dt * 7)
        if (S.ph === 3) { S.cd.add -= dt; if (S.cd.add <= 0) { S.cd.add = 34; if (S.ad.length < 5) addWave(B.n0, 0) } }
        if (S.ph >= 2 && S.a.k !== 'roar' && S.a.k !== 'stun' && S.a.k !== 'slam') { // 落石：每個人腳下一個紅圈，逼大家持續走位
            S.cd.bomb -= dt
            if (S.cd.bomb <= 0) {
                S.cd.bomb = (S.ph === 3 ? 6 : 8.5) * rnd(0.85, 1.15)
                const ts = S.a.k === 'cast' ? al.slice().sort(() => Math.random() - 0.5).slice(0, Math.max(1, al.length - 1)) : al
                for (const s of ts) { const o = pos(s); tele(0, o.x, o.y, 84, 1.5, D.dmg[S.ph] * 0.75, { kind: 'env' }) }
            }
        }
        bossAct(dt, al); mechTick(dt, al)
        // 小怪：追最近的隊員
        for (const a of S.ad) {
            let best = null, bd = 1e9
            for (const s of al) { const o = pos(s), d = Math.hypot(o.x - a[2], o.y - a[3]); if (d < bd) { bd = d; best = o } }
            const en = B.ents.get(a[0]), k = en && en.freeze > 0 ? 0 : en && en.slow > 0 ? 0.45 : 1
            if (best && bd > 16) { const v = D.addSpd[a[1]] * k * dt; a[2] += (best.x - a[2]) / bd * v; a[3] += (best.y - a[3]) / bd * v }
        }
    }
    // 最終狂暴：時限到了，王停止一般行動，原地咆哮並反覆施放全場秒殺（無視防禦、護盾、減傷與無敵）。不能再擊殺王、不能救人；
    //   全員倒下 2.5 秒或狂暴滿 ot.max 秒就以「時限」失敗結束——起身、斷線重連都延長不了
    function otStart() {
        const S = B.S, D = B.D
        S.ot = S.t; S.m = null; S.arm = 0; S.vu = 0; S.gt = 0; S.wp = 0; S.hp = Math.max(1, S.hp)
        S.a = { k: 'roar', t: 0, dur: 2.4, s0: S.sc, s1: S.sc * (D.otSc || 1.18) }; S.cd.ok = 0.3; S.okT = 0; if (D.kit) LK.clear(S)
        for (const a of S.ad) ev('adx', a[0], Math.round(a[2]), Math.round(a[3]), a[1]); S.ad = []
        ev('ot')
    }
    function otTick(dt, al) {
        const S = B.S, O = B.D.ot, a = S.a
        a.t += dt; S.an = 4; S.ak = 7
        if (a.k === 'roar') { S.ap = clamp(a.t / a.dur, 0, 1); S.sc = a.s0 + (a.s1 - a.s0) * smooth(clamp(a.t / (a.dur * 0.8), 0, 1)); if (a.t >= a.dur) S.a = { k: 'rage', t: 0, s1: a.s1 } }
        else { S.ap = (a.t * 0.8) % 1; S.sc = a.s1 * (1 + 0.03 * Math.sin(a.t * 9)) }
        S.cd.ok -= dt
        if (S.cd.ok <= 0 && !S.okT && al.length) { S.cd.ok = O.gap; S.okT = S.t + O.warn; ev('okw', O.warn) }
        if (S.okT && S.t >= S.okT) { S.okT = 0; ev('okl') }
        if (!al.length) { S.wp += dt; if (S.wp > 2.5) return endSim('fail', 'time') } else S.wp = 0
        if (S.t - S.ot >= O.max) return endSim('fail', 'time')
    }
    function phaseUp() {
        const S = B.S, D = B.D
        S.ok = 0; S.gt = 0; S.cs = 0; S.cf = 0
        S.ph++; S.a = { k: 'roar', t: 0, dur: 3.2, s0: S.sc, s1: D.sc[S.ph] }; S.mi = 0; S.m = null; S.arm = 0; S.vu = 0
        S.sf = S.t + D.safeMax; S.s0 = S.t; S.gc = 0 // 進入安全時間：清掉小怪、救起倒地的人，變身演出與選卡結束後才繼續（見 sim 的 S.sf）
        for (const a of S.ad) ev('adx', a[0], Math.round(a[2]), Math.round(a[3]), a[1]); S.ad = []
        for (const s of B.slots) { const p = S.pl[s]; if (p && p.on && p.dn) { p.ra = S.t; p.rv = 0; p.dt = 0; ev('rev', s) } }
        if (D.kit) LK.phase(S)
        ev('ph', S.ph)
    }
    function bossAct(dt, al) {
        const S = B.S, D = B.D, a = S.a; a.t += dt
        S.cd.tgt -= dt
        if (!al.includes(S.tg) || S.cd.tgt <= 0) { const no = S.m && S.m.k === 'chain' ? S.m.s : -1, c = al.filter((s) => s !== S.tg && s !== no); S.tg = c.length ? c[(Math.random() * c.length) | 0] : al.length ? al[0] : -1; S.cd.tgt = 7 }
        const T = S.tg >= 0 ? pos(S.tg) : null
        const face = (x, y) => { if (Math.abs(x) + Math.abs(y) > 1) S.d = dirOf(x, y) }
        if (a.k === 'idle') { S.an = 0; S.ak = 0 }
        else if (a.k === 'roar') {
            S.an = 4; S.ak = 7; S.ap = a.t / a.dur; S.sc = a.s0 + (a.s1 - a.s0) * smooth(clamp(a.t / (a.dur * 0.8), 0, 1))
            if (a.t >= a.dur) { S.sc = a.s1; S.a = { k: 'move', t: 0 }; S.cd.atk = 1.2 }
        } else if (a.k === 'move') {
            S.an = 0; S.ak = 0
            if (!T) return
            const dx = T.x - S.x, dy = T.y - S.y, d = Math.hypot(dx, dy) || 1, sp = D.spd[S.ph] * (1 + 0.05 * S.en)
            if (d > 80 * Math.sqrt(S.sc)) { S.x += dx / d * sp * dt; S.y += dy / d * sp * dt }
            face(dx, dy); S.cd.atk -= dt; S.cd.mech -= dt
            if (S.cd.mech <= 0 && !S.m) return mechStart(al)
            if (S.cd.atk <= 0) atkStart(T)
        } else if (a.k === 'wind') {
            S.an = 1; S.ap = clamp(a.t / a.dur, 0, 1)
            if (a.kind === 'leap') { const k = smooth(clamp((a.t - a.dur * 0.3) / (a.dur * 0.7), 0, 1)); S.x = a.x0 + (a.ex - a.x0) * k; S.y = a.y0 + (a.ey - a.y0) * k }
            if (a.t >= a.dur) S.a = { k: 'rec', t: 0, dur: a.rec, kind: a.kind, x0: S.x, y0: S.y, ex: a.ex, ey: a.ey }
        } else if (a.k === 'rec') {
            S.an = 2; S.ap = clamp(a.t / a.dur, 0, 1)
            if (a.kind === 'charge') { const k = clamp(a.t / 0.32, 0, 1); S.x = a.x0 + (a.ex - a.x0) * k; S.y = a.y0 + (a.ey - a.y0) * k }
            if (a.t >= a.dur) { S.a = { k: 'move', t: 0 }; S.cd.atk = D.atkCd[S.ph] * D.nAtk[nOn()] * (1 - 0.06 * S.en) * rnd(0.85, 1.15) }
        } else if (a.k === 'slam') { // 集合分攤：王躍上半空，落在藍圈上
            S.an = 1; S.ak = 4; S.ap = clamp(a.t / a.dur, 0, 1)
            if (S.m) { const k = smooth(clamp((a.t - 0.5) / (a.dur - 1), 0, 1)); S.x = a.x0 + (S.m.x - a.x0) * k; S.y = a.y0 + (S.m.y - a.y0) * k }
        } else if (a.k === 'cast') { // 王之咆哮：回到場中央詠唱
            S.an = 4; S.ak = 5; const k = smooth(clamp(a.t / 1.1, 0, 1)); S.x = a.x0 * (1 - k); S.y = a.y0 * (1 - k); S.ap = S.m ? clamp((S.t - S.m.t0) / (S.m.t1 - S.m.t0), 0, 1) : 1
        } else if (a.k === 'stun') {
            S.an = 3; S.ak = 6; S.ap = clamp(a.t / a.dur, 0, 1)
            if (a.t >= a.dur) { S.vu = 0; S.a = { k: 'move', t: 0 }; S.cd.atk = 1 }
        }
    }
    function atkStart(T) {
        const S = B.S, D = B.D, dx = T.x - S.x, dy = T.y - S.y, d = Math.hypot(dx, dy), dm = D.dmg[S.ph] * (1 + 0.1 * S.en), sc = S.sc, r = Math.random()
        let kind
        if (S.ph === 3 && r < 0.22) kind = 'nova'
        else if (d < 190 * Math.sqrt(sc)) kind = r < 0.7 ? 'sweep' : 'leap'
        else if (d > 330) kind = r < 0.6 ? 'charge' : 'leap'
        else kind = r < 0.4 ? 'sweep' : r < 0.7 ? 'leap' : 'charge'
        const wk = 1 - 0.04 * S.en
        if (kind === 'sweep') { const w = 0.9 * wk, Rr = 195 * Math.pow(sc, 0.6); tele(1, S.x, S.y, Rr, w, dm * 0.95, { a: +Math.atan2(dy / 0.7, dx).toFixed(3), w: 0.95 }); S.a = { k: 'wind', kind, t: 0, dur: w, rec: 0.8 }; S.ak = 1 }
        else if (kind === 'leap') { const w = 1.15 * wk, [tx, ty] = inArena(T.x, T.y, 40); tele(0, tx, ty, 150 * Math.pow(sc, 0.6), w, dm * 1.5); S.a = { k: 'wind', kind, t: 0, dur: w, rec: 1, x0: S.x, y0: S.y, ex: tx, ey: ty }; S.ak = 3 }
        else if (kind === 'charge') { const w = 1.05 * wk, an = Math.atan2(dy, dx), [ex, ey] = inArena(S.x + Math.cos(an) * 540, S.y + Math.sin(an) * 540, 50), len = Math.hypot(ex - S.x, ey - S.y); tele(2, S.x, S.y, 0, w, dm * 1.3, { a: +an.toFixed(3), w: Math.round(50 * Math.sqrt(sc)), len: Math.round(len) }); S.a = { k: 'wind', kind, t: 0, dur: w, rec: 0.9, ex, ey }; S.ak = 2 }
        else { const w = 1.6, a0 = rnd(0, TAU); for (let i = 0; i < 8; i++) tele(2, S.x, S.y, 0, w, dm * 1.1, { a: +(a0 + i * TAU / 8).toFixed(3), w: 30, len: 780 }); S.a = { k: 'wind', kind, t: 0, dur: w, rec: 1 }; S.ak = 1 }
        S.d = dirOf(dx, dy)
        if (kind !== 'nova') { const ot = alive().filter((s) => s !== S.tg); if (ot.length >= 2) { const o = pos(ot[(Math.random() * ot.length) | 0]); tele(0, o.x, o.y, 92, 1.5, dm * 0.8, { kind: 'env' }) } } // 人數縮放：三人以上多一個副目標落點
    }
    function mechStart(al) {
        const S = B.S, D = B.D, list = D.mech[S.ph]
        if (few(al)) { S.cd.mech = 2; return } // 只剩一個人站著：先救人，機制等站著的人夠了才開始
        S.cd.mech = (cpOf('mechCd') || D.mechCd)[S.ph] * D.nMech[nOn()]
        if (!list.length || !al.length) return
        let k = list[S.mi % list.length]; S.mi++
        if (!S.ok && coreK(S)) k = coreK(S) // 這個階段的核心機制還沒完成：先放它
        if (k === 'chain' && al.length < 2) k = 'spread'
        if (k === 'stk' && al.length < 2 && S.ok) k = 'spread'
        const id = S.ei, win = (n) => (cpOf('win') || {})[k] || n // 完成這個機制的時限（秒）
        if (k === 'stk') { const s = pickNot(al, S.tg), o = pos(s), w = win(4.5); S.m = { k, id, s, t0: S.t, t1: S.t + w, R: 112, x: o.x, y: o.y }; S.a = { k: 'slam', t: 0, dur: w, x0: S.x, y0: S.y } }
        else if (k === 'chain') { const s = pickNot(al, S.tg), o = pos(s); S.m = { k, id, s, t0: S.t, t1: S.t + win(9), pr: 0, x: Math.round(o.x), y: Math.round(o.y) }; if (cpOf('post') && nOn() >= cpOf('post') && al.length >= 3) S.m.st = postAt(S.m.x, S.m.y); for (let i = 0; i < 2; i++) addSpawn(0, S.x + rnd(-60, 60), S.y + rnd(-40, 40)) }
        else if (k === 'spread') S.m = { k, id, t0: S.t, t1: S.t + 4.2, R: 105 }
        else if (k === 'rune') {
            const n = al.length, a0 = rnd(0, TAU), pl = []
            for (let i = 0; i < n; i++) { const an = a0 + i * TAU / n, rr = S.R * 0.6; pl.push([Math.round(Math.cos(an) * rr), Math.round(Math.sin(an) * rr * 0.7), 0]) }
            S.m = { k, id, t0: S.t, t1: S.t + 12, pl, hd: 0 }; S.arm = 1; S.a = { k: 'cast', t: 0, x0: S.x, y0: S.y }; S.cd.bomb = 3.5
        }
        ev('m', k, S.m.s == null ? -1 : S.m.s)
    }
    // 鎖樁的位置：離被鎖住的隊友 POST_D、在火圈裡，挑離王最遠的方向（去站樁的人要放下輸出）
    function postAt(x, y) {
        const S = B.S; let b = null, bd = -1
        for (let i = 0; i < 12; i++) { const a = i * TAU / 12, px = x + Math.cos(a) * POST_D, py = y + Math.sin(a) * POST_D * 0.7; if (Math.hypot(px, py / 0.7) > S.R - 80) continue; const d = ed(px, py, S.x, S.y); if (d > bd) { bd = d; b = [Math.round(px), Math.round(py), 0] } }
        return b || [0, 0, 0]
    }
    function mechTick(dt, al) {
        const S = B.S, m = S.m; if (!m) return
        const cnt = (a) => { if (!S[a]) S[a] = [0, 0, 0, 0]; S[a][S.ph] = (S[a][S.ph] || 0) + 1 } // 結算紀錄用：各階段合作機制成功／失敗次數
        const en = (n) => { S.en = Math.min(8, S.en + n); cnt('mf') }
        const good = (k) => { ev('good', k); cnt('mc'); core(k, 1) }
        const open = (k) => { const d = (cpOf('gap') || {})[k]; if (d) { S.vu = 1; S.arm = 0; S.a = { k: 'stun', t: 0, dur: d } } } // 破綻：原本沒有回報的機制，成功後王也會露出一小段虛弱
        if (m.k === 'stk') {
            const o = pos(m.s); if (o.on && !o.down) { m.x = Math.round(o.x); m.y = Math.round(o.y) }
            if (S.t < m.t1) return
            const ins = al.filter((s) => { const q = pos(s); return ed(q.x, q.y, m.x, m.y) < m.R })
            const need = al.length >= 3 ? al.length - 1 : al.length, ok = ins.length >= need && ins.length >= Math.min(2, al.length) && !few(ins)
            const pct = ins.length <= 1 ? (al.length <= 1 ? 0.4 : 0.65) : ins.length === 2 ? 0.5 : ins.length === 3 ? 0.34 : 0.26
            ev('stk', m.x, m.y, m.R, ins, pct, ok ? 1 : 0)
            S.x = m.x; S.y = m.y; S.m = null
            if (ok) { for (const s of ins) S.pl[s].mp++; good('stk'); S.vu = 1; S.a = { k: 'stun', t: 0, dur: 3.5 } } else { en(1); core('stk', 0); S.a = { k: 'rec', t: 0, dur: 1.2 } }
        } else if (m.k === 'chain') {
            const o = pos(m.s)
            if (!o.on || o.down) { ev('chx', m.s, 0); en(1); core('chain', 0); S.m = null; return }
            const res = al.filter((s) => { if (s === m.s) return false; const q = pos(s); return ed(q.x, q.y, m.x, m.y) < 82 })
            if (m.st) { // 鎖樁：解鎖的人和站樁的人要同時就位（站著的隊友不到兩位時不需要）
                const h = al.find((s) => { if (s === m.s) return false; const q = pos(s); return ed(q.x, q.y, m.st[0], m.st[1]) < POST_R }); m.st[2] = h === undefined ? 0 : h + 1
                if (al.length < 3) m.st = null
            }
            if (res.length && (!m.st || m.st[2])) m.pr = Math.min(1, m.pr + dt * (0.42 + 0.2 * (res.length - 1)))
            if (m.pr >= 1) { ev('chx', m.s, 1); for (const s of res) S.pl[s].mp++; if (m.st && m.st[2]) S.pl[m.st[2] - 1].mp++; S.pl[m.s].mp += 0.5; good('chain'); S.m = null; open('chain') }
            else if (S.t >= m.t1) { ev('chx', m.s, 0); en(1); core('chain', 0); S.m = null }
        } else if (m.k === 'spread') {
            if (S.t < m.t1) return
            let bad = 0
            for (let i = 0; i < al.length; i++) for (let j = i + 1; j < al.length; j++) { const a = pos(al[i]), b = pos(al[j]); if (ed(a.x, a.y, b.x, b.y) < m.R) bad++ }
            ev('spx', m.R); S.m = null
            if (!bad && al.length >= 2) { for (const s of al) S.pl[s].mp++; good('spread'); open('spread') } else if (bad > (cpOf('over') ?? 1)) { en(1); core('spread', 0) }
        } else if (m.k === 'rune') {
            { const n = few(al) ? Math.min(minOf(), nOn()) : al.length; if (al.length && m.pl.length > n) m.pl.length = n } // 有人倒下：少一塊符文石（剩下的人還是打斷得了）
            let all = m.pl.length > 0
            const used = new Set()
            for (const pl of m.pl) { let oc = -1; for (const s of al) { if (used.has(s)) continue; const q = pos(s); if (ed(q.x, q.y, pl[0], pl[1]) < 54) { oc = s; break } } pl[2] = oc + 1; if (oc < 0) all = false; else used.add(oc) }
            m.hd = all ? m.hd + dt : Math.max(0, m.hd - dt * 1.5)
            if (m.hd >= 1.4) { ev('rnx', 1); for (const pl of m.pl) if (pl[2] && S.pl[pl[2] - 1]) S.pl[pl[2] - 1].mp++; good('rune'); S.arm = 0; S.vu = 1; S.a = { k: 'stun', t: 0, dur: 8 }; S.m = null }
            else if (S.t >= m.t1) { ev('rnx', 0); S.arm = 0; en(2); core('rune', 0); S.a = { k: 'rec', t: 0, dur: 1.5 }; S.m = null }
        }
    }

    // ───────────────────────── 第二章團本：永夜聖所・巫妖王 ─────────────────────────
    const LK = (() => {
        const brPos = (i) => { const D = B.D, a = Math.PI / 4 + i * Math.PI / 2, r = D.R * D.brAt; return [Math.cos(a) * r, Math.sin(a) * r * 0.7] }
        const qOf = (x, y) => Math.floor((((Math.atan2(y / 0.7, x) % TAU) + TAU) % TAU) / (Math.PI / 2)) & 3 // 戰場的四個角（0 右下、1 左下、2 左上、3 右上；祭壇在每一角的中間）
        const lr = (S) => (S.L[0] < 0 ? B.D.LR0 : cpOf('glow') ? cpOf('glow').r[(S.lg || 0) + 1] : B.D.LR) // 魂燈的光照半徑：提著時看明暗
        const inLight = (S, x, y, pad) => {
            if (ed(x, y, S.L[1], S.L[2]) < lr(S) + (pad || 0)) return true
            if (S.ph === 3) for (let i = 0; i < 4; i++) if (S.br[i] > S.t) { const b = brPos(i); if (ed(x, y, b[0], b[1]) < B.D.BR + (pad || 0)) return true }
            return false
        }
        const cnt = (a) => { const S = B.S; if (!S[a]) S[a] = [0, 0, 0, 0]; S[a][S.ph] = (S[a][S.ph] || 0) + 1 }
        const glow = (d) => { const S = B.S, o = S.lg || 0; if (cpOf('glow') && (S.lg = clamp(o + d, -1, 1)) !== o) ev('lg', S.lg) } // 魂燈亮一階／暗一階
        const bad = (n, k) => { const S = B.S; S.en = Math.min(8, S.en + n); cnt('mf'); core(k, 0); glow(-1) }
        const good = (k) => { ev('good', k); cnt('mc'); core(k, 1); glow(1) }
        // 離魂：魂魄飄到一段距離外（場內、不在冥河裡），自己或隊友碰到就回來
        function reap(ss) {
            const c = cpOf('soul'), S = B.S; if (!c) return
            if (!S.sl) S.sl = {}
            for (const s of ss) {
                const o = pos(s), a0 = rnd(0, TAU); let b = null
                for (let i = 0; i < 12 && !b; i++) { const a = a0 + i * TAU / 12, x = o.x + Math.cos(a) * c.far, y = o.y + Math.sin(a) * c.far * 0.7; if (Math.hypot(x, y / 0.7) < B.D.R - 60 && !S.fl.some((f) => f[0] === qOf(x, y))) b = [x, y] }
                if (!b) b = inArena(o.x * 0.5, o.y * 0.5, 60)
                S.sl[s] = [Math.round(b[0]), Math.round(b[1]), +(S.t + c.dur).toFixed(2)]; ev('sl', s)
            }
        }
        function souls(al) {
            const S = B.S, c = cpOf('soul'); if (!c || !S.sl) return
            for (const k in S.sl) {
                const s = +k, q = S.sl[k], by = al.find((a) => { const o = pos(a); return ed(o.x, o.y, q[0], q[1]) < c.r })
                if (by === undefined && S.t < q[2] && al.includes(s)) continue
                delete S.sl[k]; if (by !== undefined) { if (by !== s) P(by).mp += 0.5; ev('slx', s, by) }
            }
        }
        const nLit = (S) => S.br.reduce((n, u) => n + (u > S.t ? 1 : 0), 0) // 亮著幾盞祭壇
        const later = (dly, ...a) => B.S.dq.push([+(B.S.t + dly).toFixed(2), ...a]) // 稍後才出現的預警（連段的第二下：第一下判定完才畫出來，不會把整片地面塗紅）
        const P = (s) => B.S.pl[s] || { mp: 0 }

        // ── 主控端
        function init(S) { S.fm = 1; S.y = -170; S.L = [-1, 0, 120, 0]; S.Lc = {}; S.br = [0, 0, 0, 0]; S.bq = [0, 0, 0, 0]; S.fl = []; S.so = []; S.oi = 1; S.dq = []; S.sl = {}; S.lg = 0; S.hk = 0; S.hx = 0; S.hy = 0; S.lit = 0; S.par = 0; S.lk = ''; S.cd.env = 9; S.cd.fl = 7 }
        function clear(S) { S.so = []; S.dq = []; S.fl = []; S.m = null; S.sl = {} }
        function phase(S) { // 進入下一個型態（安全時間開始）
            S.bo = null; S.so = []; S.dq = []; S.fl = []; S.L[3] = 0; S.sl = {}; S.lg = 0
            if (S.ph === 2) { S.fm = 2; S.hk = 1; S.hx = Math.round(S.x); S.hy = Math.round(S.y); S.y -= 6 } // 靈魂離體：軀殼留在原地
            else if (S.ph === 3) S.hk = 2 // 軀殼崩解、被冥魂吞沒
        }
        function go(S) { // 安全時間結束
            const D = B.D
            if (S.ph === 3) { S.hk = 0; ev('hkx', S.hx, S.hy) }
            tele(0, S.x, S.y, 230, 2.2, D.dmg[S.ph] * 1.4, { fx: 'lnova', fs: 1.6 })
            S.cd.env = 8; S.cd.fl = 6; S.cd.atk = 3; S.cd.mech = 6
        }
        function drop(S, burnt) { const s = S.L[0], q = inArena(S.L[1], S.L[2], 40); S.L[0] = -1; S.L[3] = 0; S.L[1] = Math.round(q[0]); S.L[2] = Math.round(q[1]); S.Lc[s] = +(S.t + (burnt ? B.D.lcd : 2)).toFixed(2); ev('ld', s, burnt ? 1 : 0) }
        // 要點亮最後一盞時，還差幾位隊友守在亮著的祭壇（0＝可以點亮）。只剩提燈的人站著時至少要等一位隊友
        function lampWant(S, al) {
            const h = cpOf('hold'), n = nOn(), lit = [0, 1, 2, 3].filter((i) => S.br[i] > S.t); if (!h || !h[n] || lit.length < 3 || n < 2 || B.slots.filter((s) => pos(s).on).length < 2) return 0 // 隊友都斷線或在背景：不用等，不會卡在最後一盞
            const need = Math.max(1, Math.min(h[n], al.length - 1)), used = new Set()
            for (const i of lit) { const b = brPos(i), s = al.find((q) => { if (q === S.L[0] || used.has(q)) return false; const o = pos(q); return ed(o.x, o.y, b[0], b[1]) < B.D.BR }); if (s !== undefined) used.add(s) }
            return Math.max(0, need - used.size)
        }
        function lamp(dt, al) {
            const S = B.S, D = B.D, L = S.L; if (S.bw) S.bw = 0
            if (L[0] >= 0) { const o = pos(L[0]); if (!o.on || o.down) drop(S, 0); else { L[1] = o.x; L[2] = o.y; L[3] += dt / D.burn; if (L[3] >= 1) drop(S, 1) } }
            if (L[0] < 0) { // 沒有人提：最靠近的人撿起來（剛被灼傷的人要等）
                let best = -1, bd = 42
                for (const s of al) { if ((S.Lc[s] || 0) > S.t) continue; const o = pos(s), d = ed(o.x, o.y, L[1], L[2]); if (d < bd) { bd = d; best = s } }
                if (best >= 0) { L[0] = best; L[3] = 0; ev('lp', best) }
            }
            if (S.ph === 3 && !S.vu) for (let i = 0; i < 4; i++) if (S.br[i] > S.t) { // 守燈：點亮的祭壇旁有人站著，燈就不會熄（提燈的人去點下一盞，隊友留下來守）
                const b = brPos(i); if (al.some((s) => { const o = pos(s); return ed(o.x, o.y, b[0], b[1]) < D.BR })) S.br[i] = +(S.br[i] + dt).toFixed(3)
            }
            if (S.ph === 3 && !S.vu) for (let i = 0; i < 4; i++) { // 祭壇的魂燈：提著燈站在旁邊 1.2 秒點亮
                if (S.br[i] > S.t) continue
                const b = brPos(i)
                if (L[0] >= 0 && ed(L[1], L[2], b[0], b[1]) < 66) {
                    S.bq[i] += dt / 1.2
                    if (S.bq[i] >= 1 && (S.bw = lampWant(S, al))) S.bq[i] = 0.99 // 第四盞：守燈的隊友還不夠，停在快點亮的狀態
                    if (S.bq[i] >= 1) {
                        S.bq[i] = 0; S.br[i] = +(S.t + brSec(D, nOn())).toFixed(2); P(L[0]).mp += 0.5; S.fl = S.fl.filter((f) => f[0] !== i)
                        const n = S.br.filter((u) => u > S.t).length; S.cs = Math.max(S.cs || 0, Math.min(3, n)); ev('bl', i, L[0], n) // 同時亮著的盞數越多，不死之身解開越多
                        if (n >= 4) { // 四盞同時亮著：死神被重創
                            for (const s of al) P(s).mp++
                            good('lamp'); ev('lamp'); S.fl = []; S.so = []; S.dq = []; S.m = null; S.br = S.br.map(() => +(S.t + 9).toFixed(2)); S.vu = 1; S.a = { k: 'stun', t: 0, dur: 9 }
                        }
                    }
                } else S.bq[i] = Math.max(0, S.bq[i] - dt)
            }
        }
        function sim(dt, al) {
            const S = B.S, D = B.D
            lamp(dt, al); souls(al)
            S.lit = inLight(S, S.x, S.y, 26) ? 1 : 0
            S.arm = S.lit || S.vu ? 0 : 1
            for (let i = S.dq.length - 1; i >= 0; i--) if (S.t >= S.dq[i][0]) { const q = S.dq.splice(i, 1)[0]; tele(q[1], q[2], q[3], q[4], q[5], q[6], q[7]) }
            env(dt, al); act(dt, al); mech(dt, al)
        }
        function env(dt, al) { // 環境威脅：第二型態＝軀殼的骸鳴（棋陣）；第三型態＝冥河漲潮＋追魂彈
            const S = B.S, D = B.D
            if (S.ph < 2 || S.a.k === 'stun') return
            S.cd.env -= dt
            if (S.cd.env <= 0) {
                if (S.ph === 2) { S.cd.env = 13 * rnd(0.9, 1.1); S.par ^= 1; tele(6, 0, 0, 0, 2.6, D.dmg[2], { s: { n: 8, cw: 160, par: S.par }, kind: 'env' }); ev('hkp') }
                else { S.cd.env = 7.5 * rnd(0.85, 1.15); for (const s of al) { const o = pos(s); tele(0, o.x, o.y, 82, 1.5, D.dmg[3] * 0.75, { kind: 'env', fx: 'lspike', fs: 0.55 }) } }
            }
            if (S.ph === 3) {
                S.fl = S.fl.filter((f) => S.t < f[2])
                S.cd.fl -= dt
                if (S.cd.fl <= 0 && !(S.m && S.m.k === 'night')) { // 永夜詠唱中不淹新的角落：躲進光裡和躲開冥河不會同時逼上來
                    S.cd.fl = 13 * rnd(0.9, 1.1) * (cpOf('ward') && !nLit(S) ? cpOf('ward').dry : 1)
                    const c = [0, 1, 2, 3].filter((i) => !(S.br[i] > S.t) && !S.fl.some((f) => f[0] === i))
                    if (c.length && S.fl.length < 2) { const i = c[(Math.random() * c.length) | 0]; S.fl.push([i, +(S.t + 3.6).toFixed(2), +(S.t + 25.6).toFixed(2)]); ev('fw', i) }
                }
            }
        }
        function act(dt, al) {
            const S = B.S, D = B.D, a = S.a; a.t += dt
            S.cd.tgt -= dt
            if (!al.includes(S.tg) || S.cd.tgt <= 0) { const c = al.filter((s) => s !== S.tg); S.tg = c.length ? c[(Math.random() * c.length) | 0] : al.length ? al[0] : -1; S.cd.tgt = 8 }
            const T = S.tg >= 0 ? pos(S.tg) : null
            if (a.k === 'idle') { S.an = 0; S.ak = 0 }
            else if (a.k === 'roar') { S.an = 4; S.ak = 7; S.ap = a.t / a.dur; if (a.t >= a.dur) { S.a = { k: 'move', t: 0 }; S.cd.atk = 1.6 } }
            else if (a.k === 'move') {
                S.an = 0; S.ak = 0
                if (!T) return
                const dx = T.x - S.x, dy = T.y - S.y, d = Math.hypot(dx, dy) || 1, sp = D.spd[S.ph] * (1 + 0.05 * S.en), keep = S.fm === 1 ? 190 : 96 // 巫妖之軀是施法者：保持距離；冥魂貼身
                if (d > keep) { S.x += dx / d * sp * dt; S.y += dy / d * sp * dt }
                if (Math.abs(dx) + Math.abs(dy) > 1) S.d = dirOf(dx, dy)
                S.cd.atk -= dt; S.cd.mech -= dt
                if (S.cd.mech <= 0 && !S.m) return mstart(al)
                if (S.cd.atk <= 0) atk(T, al)
            }
            else if (a.k === 'wind') { S.an = 1; S.ak = 1; S.ap = clamp(a.t / a.dur, 0, 1); if (a.t >= a.dur) S.a = { k: 'rec', t: 0, dur: a.rec } }
            else if (a.k === 'rec') { S.an = 2; S.ap = clamp(a.t / a.dur, 0, 1); if (a.t >= a.dur) { S.a = { k: 'move', t: 0 }; S.cd.atk = D.atkCd[S.ph] * D.nAtk[nOn()] * (1 - 0.06 * S.en) * rnd(0.85, 1.15) * (S.ph === 3 && cpOf('ward') ? 1 + cpOf('ward').slow * nLit(S) : 1) } }
            else if (a.k === 'chan') { S.an = 4; S.ak = 10; S.ap = S.m ? clamp((S.t - S.m.t0) / (S.m.t1 - S.m.t0), 0, 1) : 1; if (!S.m) S.a = { k: 'rec', t: 0, dur: 0.6 } }
            else if (a.k === 'blink') { // 冥魂遁入黑暗，在預警圈的位置現身
                S.an = 4; S.ak = 11; S.ap = clamp(a.t / a.dur, 0, 1)
                if (!a.done && a.t >= a.dur * 0.55) { a.done = 1; S.x = a.ex; S.y = a.ey }
                if (a.t >= a.dur) S.a = { k: 'rec', t: 0, dur: 0.7 }
            }
            else if (a.k === 'stun') { S.an = 3; S.ak = 6; S.ap = clamp(a.t / a.dur, 0, 1); if (a.t >= a.dur) { S.vu = 0; S.a = { k: 'move', t: 0 }; S.cd.atk = 1.2 } }
        }
        function atk(T, al) {
            const S = B.S, D = B.D, dx = T.x - S.x, dy = T.y - S.y, d = Math.hypot(dx, dy), dm = D.dmg[S.ph] * (1 + 0.1 * S.en), wk = 1 - 0.035 * S.en
            const pool = S.ph === 1 ? ['ring', 'bolt', 'band'] : S.ph === 2 ? ['scy', 'ring2', 'bolt', 'blink'] : ['scy', 'ring2', 'bolt', 'blink', 'scy']
            let c = pool.filter((k) => k !== S.lk); if (d > 300 && S.fm === 2 && S.lk !== 'blink' && Math.random() < 0.5) c = ['blink']
            const kind = c[(Math.random() * c.length) | 0]; S.lk = kind
            S.d = dirOf(dx, dy)
            if (kind === 'ring') { // 骨環：貼近王或退到外圈
                const w = 1.6 * wk; tele(5, S.x, S.y, 330, w, dm * 1.2, { s: { ri: 118 }, fx: 'lnova', fs: 1.5 }); S.a = { k: 'wind', t: 0, dur: w, rec: 0.9 }
            } else if (kind === 'ring2') { // 冥環：先炸身邊（退開），緊接著炸外圈（再貼回來）
                const w = 1.35 * wk; tele(0, S.x, S.y, 178, w, dm * 1.15, { fx: 'lnova', fs: 0.9 }); later(w + 0.05, 5, Math.round(S.x), Math.round(S.y), 400, 1.25, Math.round(dm * 1.15), { s: { ri: 178 } }); S.a = { k: 'wind', t: 0, dur: w, rec: 1.5 }
            } else if (kind === 'band') { // 冥河裂隙：從王往目標方向的一整條寬帶
                const w = 1.45 * wk, an = Math.atan2(dy, dx); tele(2, S.x - Math.cos(an) * 60, S.y - Math.sin(an) * 60, 0, w, dm * 1.3, { a: +an.toFixed(3), w: 92, len: 1100 }); S.a = { k: 'wind', t: 0, dur: w, rec: 0.9 }
            } else if (kind === 'bolt') { // 追魂連珠：每個人腳下連續三發，停下來就會被打中
                const ts = S.ph === 1 ? al.slice().sort(() => Math.random() - 0.5).slice(0, Math.max(1, al.length - 1)) : al
                for (const s of ts) { const o = pos(s); tele(0, o.x, o.y, 78, 1.15, dm * 0.7, { kind: 'env', fx: 'lspike', fs: 0.55 }) }
                S.bo = [ts, 2, +(S.t + 0.62).toFixed(2)]
                S.a = { k: 'wind', t: 0, dur: 1.1, rec: 1.3 }
            } else if (kind === 'scy') { // 鐮刃：先斬前方大半圈，緊接著斬後方——兩側的窄縫或「先後換位」才躲得掉
                const w = 1.05 * wk, an = Math.atan2(dy / 0.7, dx)
                tele(1, S.x, S.y, 250, w, dm * 1.15, { a: +an.toFixed(3), w: 1.3 }); later(w + 0.05, 1, Math.round(S.x), Math.round(S.y), 250, 0.95, Math.round(dm * 1.15), { a: +(an + Math.PI).toFixed(3), w: 1.3 })
                S.a = { k: 'wind', t: 0, dur: w, rec: 1.25 }
            } else { // blink：遁到離牠最遠的人身上
                let far = T, fd = d; for (const s of al) { const o = pos(s), q = Math.hypot(o.x - S.x, o.y - S.y); if (q > fd) { fd = q; far = o } }
                const [ex, ey] = inArena(far.x, far.y, 60), w = 1.6 * wk
                tele(0, ex, ey, 150, w, dm * 1.4, { fx: 'lnova', fs: 0.8 }); S.a = { k: 'blink', t: 0, dur: w, ex: Math.round(ex), ey: Math.round(ey) }
            }
        }
        function mstart(al) {
            const S = B.S, D = B.D, list = D.mech[S.ph]
            if (few(al)) { S.cd.mech = 2; return } // 只剩一個人站著：先救人
            S.cd.mech = (cpOf('mechCd') || D.mechCd)[S.ph] * D.nMech[nOn()]
            if (!list.length || !al.length) return
            let k = list[S.mi % list.length]; S.mi++
            const cr = D.core[S.ph]; if (!S.ok && cr && cr !== 'lamp' && (S.gt || !S.cs)) k = cr // 這個型態的核心機制還沒完成：先放它（第三型態的核心是四盞魂燈，不是王放的）
            const t0 = S.t
            if (k === 'orb') {
                const n = Math.min(8, al.length + 2 + (S.ph > 1 ? 1 : 0)), a0 = rnd(0, TAU)
                for (let i = 0; i < n; i++) { const an = a0 + i * TAU / n + rnd(-0.15, 0.15), rr = D.R * 0.9; S.so.push([S.oi++, Math.round(Math.cos(an) * rr), Math.round(Math.sin(an) * rr * 0.7)]) }
                S.m = { k, t0, t1: t0 + 15, n, miss: 0, v: S.cs ? 68 : 56 } // 第二波起遊魂飄得更快
            } else if (k === 'scale') {
                const mk = {}, ord = al.slice().sort(() => Math.random() - 0.5), car = S.L[0]; let i = 0
                if (al.includes(car)) mk[car] = 1 // 提燈的人一定是「明」
                for (const s of ord) { if (mk[s]) continue; mk[s] = i % 2 ? 1 : 2; i++ }
                const fl = S.cs || S.ph === 3 ? 1 : 0 // 破解過一次之後：魂秤中途會翻轉一次（提燈的人不變），要跟著換位置
                S.m = { k, t0, t1: t0 + (fl ? 9.5 : 6.5), mk, fl: fl ? +(t0 + 4.5).toFixed(2) : 0 }
            } else S.m = { k: 'night', t0, t1: t0 + 5.5 }
            S.a = { k: 'chan', t: 0 }
            ev('m', k, -1)
        }
        function mech(dt, al) {
            const S = B.S, D = B.D, m = S.m
            if (S.bo && S.t >= S.bo[2]) { // 追魂連珠的後兩發
                const b = S.bo; for (const s of b[0]) { const o = pos(s); if (o.on && !o.down) tele(0, o.x, o.y, 78, 1.05, D.dmg[S.ph] * 0.7, { kind: 'env', fx: 'lspike', fs: 0.55 }) }
                b[1]--; b[2] = +(S.t + 0.62).toFixed(2); if (b[1] <= 0) S.bo = null
            }
            if (!m) return
            if (m.k === 'orb') {
                const L = S.L
                for (let i = S.so.length - 1; i >= 0; i--) {
                    const o = S.so[i], dx = S.x - o[1], dy = S.y - o[2], d = Math.hypot(dx, dy) || 1, v = (m.v || 56) * dt
                    o[1] += dx / d * v; o[2] += dy / d * v
                    const dB = ed(o[1], o[2], S.x, S.y)
                    let r = -1, who = -1
                    if (dB < 46) r = 0
                    else if (dB > 150 && L[0] >= 0 && ed(o[1], o[2], L[1], L[2]) < lr(S)) { r = 1; who = L[0]; P(who).mp += 0.34 }
                    else for (const s of al) { const q = pos(s); if (ed(q.x, q.y, o[1], o[2]) < 34) { r = 2; who = s; P(s).mp += 0.5; break } }
                    if (r < 0) continue
                    if (r === 0) { m.miss++; S.hp = Math.min(S.mx, S.hp + S.mx * 0.012) }
                    ev('ob', o[0], r, Math.round(o[1]), Math.round(o[2]), who); S.so.splice(i, 1)
                }
                if (!S.so.length || S.t >= m.t1) {
                    m.miss += S.so.length; S.so = []; S.m = null
                    const ok = m.miss <= (cpOf('orb') ?? (m.n >= 6 ? 1 : 0))
                    ev('obx', ok ? 1 : 0, m.miss)
                    if (ok) { good('orb'); S.vu = 1; S.a = { k: 'stun', t: 0, dur: 5 } } else { bad(1, 'orb'); S.a = { k: 'rec', t: 0, dur: 1 } }
                }
            } else if (m.k === 'scale') {
                if (m.fl && S.t >= m.fl) { m.fl = 0; for (const k in m.mk) if (+k !== S.L[0]) m.mk[k] = m.mk[k] === 1 ? 2 : 1; ev('scf') } // 現在提燈的人躲不開燈光：不翻
                if (S.t < m.t1) return
                const wrong = []
                for (const k in m.mk) { const s = +k, o = pos(s); if (!o.on || o.down) continue; if ((m.mk[k] === 1) !== inLight(S, o.x, o.y, 0)) wrong.push(s); else P(s).mp++ }
                const ok = !wrong.length && al.length > 0
                ev('scx', wrong, ok ? 1 : 0); S.m = null; reap(wrong)
                if (ok) { good('scale'); S.vu = 1; S.a = { k: 'stun', t: 0, dur: 6.5 } } else { bad(1, 'scale'); S.a = { k: 'rec', t: 0, dur: 1 } }
            } else if (m.k === 'night') {
                if (S.t < m.t1) return
                const hit = al.filter((s) => { const o = pos(s); return !inLight(S, o.x, o.y, 0) })
                ev('ngx', hit); S.m = null; reap(hit); S.a = { k: 'rec', t: 0, dur: 0.9 }
                if (!hit.length && al.length) { for (const s of al) P(s).mp += 0.5; good('night') } else bad(1, 'night')
            }
        }
        return { init, clear, phase, go, sim, brPos, qOf, lr, inLight, nLit }
    })()

    function actives(S) { // 有實際參與的隊員：有在走位，而且輸出達到平均的兩成，或合作機制完成數達到隊上最高者的一半
        let tot = 0, n = 0, mpx = 0; for (const s of B.slots) { const q = S.pl[s]; if (q) { tot += q.dd; n++; mpx = Math.max(mpx, q.mp) } }
        const avg = tot / Math.max(1, n)
        return B.slots.filter((s) => { const q = S.pl[s]; return q && (q.mv || 0) >= 400 && ((q.dd > 0 && q.dd >= 0.2 * avg) || (q.mp >= 3 && q.mp >= 0.5 * mpx)) })
    }
    // 結算紀錄：這一場的戰鬥統計（給 GM 分析；由團本伺服器主持時就是伺服器算的結果）
    function stat(S) {
        const pl = {}; for (const s of B.slots) { const q = S.pl[s]; if (q) pl[s] = [Math.round(q.dd || 0), Math.round((q.mp || 0) * 2) / 2, q.dz || 0, Math.round(q.mv || 0)] }
        const mcf = (a) => [1, 2, 3].map((i) => (a && a[i]) || 0)
        return { v: 1, h: S.h, ep: S.ep, n: B.n0, ph: S.ph, hp: Math.max(0, Math.round(S.hp)), mx: S.mx, en: S.en, why: S.why || '', mc: mcf(S.mc), mf: mcf(S.mf), pl,
            pz: Math.round(S.pz || 0), ft: Math.round(Math.max(0, (S.te || B.t) - (S.pz || 0))), dn: S.dn || 0, ot: S.ot ? 1 : 0 } // pz＝安全時間（選卡、變身）合計秒數、ft＝扣掉安全時間與集結的實際戰鬥秒數
    }

    return { bind: (b) => { B = b }, simNew, sim, bossK, coreTx, short: () => few(alive()), inArena, alive, nOn, GC, LK, actives, stat }
}
const root = typeof window !== 'undefined' ? window : globalThis
root.OL_RAIDSIM = { BOSSES, BOSS_ORDER, COOP, needArr, brSec, setCoop, POST_R, create, ed, smooth }
})()
