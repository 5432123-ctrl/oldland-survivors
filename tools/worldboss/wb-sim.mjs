// 世界 BOSS「血月降臨」的伺服器端模擬（純邏輯，不碰網路與資料庫；wb-server.mjs 負責收發，tools/test-wb-sim.mjs 直接測這裡）。
// 伺服器決定：古龍的生命、階段、部位、出招、鎮龍弩、心臟、倒地救援、勝負、每個人的貢獻。
// 用戶端只送自己的狀態（位置、生命、對各部位的「累計」傷害…），伺服器在上限內採用；招式有沒有打中自己由各自的用戶端依預警判定（和全遊戲一樣）。
import fs from 'node:fs'
if (!globalThis.OL_WBDEF) { const here = (f) => new URL(f, import.meta.url); new Function(fs.readFileSync(fs.existsSync(here('./wbdef.js')) ? here('./wbdef.js') : here('../../src/wbdef.js'), 'utf8'))() } // VPS：四個檔案放同一層
const { D, ed, dir8, dirAng, gAng } = globalThis.OL_WBDEF
const ST = D.ST, TAU = Math.PI * 2
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
const turnTo = (a, b, m) => { let d = Math.atan2(Math.sin(b - a), Math.cos(b - a)); d = clamp(d, -m, m); return a + d } // 轉身：每拍最多轉 m 弧度

// 候選數值（PLAN-006：全部要用機器人與真人試玩再調；正式值放資料庫 game_config 'wb'.sim，服務啟動時蓋過這裡）
export const SIM_DEF = {
    // v2.1（2026-12-20 創辦人）：活動時段 20:00～21:00，古龍還活著就隨時可以進場。limit＝開戰後整個活動還剩多久（20:05:25 → 21:00）；
    //   難度不因時段變長而降低：每一次「討伐」仍是 wave 秒（15 分鐘）——時間到古龍退回崖邊、吸收血月之力把傷口癒合（生命與部位重置），休息 rest 秒後開始下一次討伐，
    //   要在一次討伐之內打完，所以還是約 20 名正常練度的玩家才打得完；人越晚越多，下一次討伐的生命照當時的人數重新計算
    gather: 300, intro: 25, limit: 3275, late: 3200, cap: 50, wave: 900, rest: 60,
    // 生命＝hp12 × 計入人數 ÷ 12（2026-12-22 創辦人：依實際參戰人數等比例）。hp12＝2026-12-20 21:00 公開測試服 12 名真人 899 秒討伐成功那一場的最大生命。
    //   計入人數：開戰時在場的人＋開戰後第一次打中古龍的人（中途加入不出手不算；加入時補上的生命按當下的生命比例，血條百分比不跳動）。
    //   離線、倒地、離場都不會讓生命變少；每一次新的討伐（古龍癒合後）才照當時在場的人重算。
    hp12: 20000000, // 12 人基準。真人紀錄（12-20 21:00，12 人 899／900 秒壓線過關）是 18,590,320；創辦人 2026-12-22 決定調到 1,500 萬，同等火力約 12 分鐘打完
    // 階段傷害倍率（[_, 第一, 第二, 第三階段]）：由低到高。合作機制的代價（血月審判）與戰場邊緣不跟著放大。
    phK: [1, 0.75, 1.15, 1.45],
    botDps: 2900, // 演練同伴（Beta 測試場）每位每秒的輸出：比真人紀錄的平均（約 1700）高一些，1 人＋35 位同伴大約 11～12 分鐘打完一次討伐（留餘裕，免得演練拖到第二輪）
    perHp: 1200000, hpN: 20, hpExp: 0.5, minN: 10, // 生命＝perHp × hpN × (max(minN, 人數) ÷ hpN)^hpExp：以 20 人為基準（2026-12-20 創辦人；第一場 7 人 246 秒就打倒 283 萬生命、平均每人每秒約 1640，改成 120 萬：20 人 2400 萬，要打掉一次討伐的大半時間）；人少不會無限降低（至少按 10 人算），人多也不等比例加血——多找戰友真的會比較好打
    partK: 0.2,                      // v3：三個可以打斷的部位（龍角＝頭、龍尾、胸甲＝身）。同一時間只有一處弱點，所有傷害都落在某一區，耐久改成總生命的 20%（三處都斷≈每一區都認真打過）
    ph2: 0.75, ph3: 0.5, heartAt: 0.15, heartDur: 20,
    vuK: 1.5, vuHead: 3, vuCrash: 12, airMelee: 0.25,
    air: 60, airWing: 0, ground2: 14, // 升空最久 60 秒（每斷一翼 −15 秒）；墜地／審判後在地面待 25 秒
    bzSec: 6, bzWin: 20, bzPer: 12,  // 鎮龍弩：每座 ceil(人數/12) 人、充能 6 秒；第一座充滿後 20 秒內四座都要充滿
    crashWing: 0.25,                 // 墜地：雙翼各受到自身耐久 25% 的傷害
    gcd: 0.4, gcd3: 0.8,             // 兩招之間的空檔（秒；第三階段 ×0.8）
    // v2（2026-12-20 創辦人體驗回饋）：古龍在戰場中央自由走動、八方向轉身追擊；招式依「目標在哪、人群在哪」決定，貼身、背後、遠處都有招——沒有站著不動就安全的位置
    spd: 200, spd3: 256, reach: 300, chase: 1.3, tgtMin: 4, tgtMax: 7, turn: 6.4, // 走路速度、爪擊距離、追多久就改用撲擊、換目標的間隔、轉身速度（弧度／秒）
    cd0: { breath: 4.5, quake: 8, roar: 5, tail: 1.5, wing: 2.5, pounce: 3.5, orb: 3, spin: 6, doom: 8 },
    cdk: { breath: 9.5, quake: 11.5, roar: 13, tail: 4, wing: 5.5, pounce: 5.5, orb: 4.5, spin: 13.5, doom: 14 },
    // v3（2027-01 血月古龍全面重整，創辦人：速度與施招頻率比單純加傷害更有壓力）：走路、轉身、旋轉噴火的轉速、出招頻率都是 v2.1 的 200%（冷卻與空檔減半；預警時間不縮，縮的是招式之間的待機與收招）。
    //   單一弱點：頭（1）、身（0）、尾（2）同一時間只開放一處（wk），打其他地方＝免疫、不計傷害；跟著招式切換（噴火後頭、甩尾與撲擊後尾、爪擊振翅震地後身），至少維持 hold 秒，切換時有 shift 秒全身無弱點。
    //   血月護鱗（全身保護）：月石共鳴進行中、升空（拉下來以前）、龍焰對抗中、轉階段與討伐之間。破解機制 → 頭部弱點 ×vuK。
    //   生命門檻（不能靠火力跳過機制）：第一階段至少完成一次月石共鳴才打得進第二階段的門檻；第二階段至少一次墜地；第三階段至少贏一次龍焰對抗才打得進心臟門檻（gate: 0 可以關）。
    wk: { hold: 7, shift: 1, max: 15 }, gate: 1, gatePad: 0.01,
    // 月石共鳴（第一階段的合作機制）：k 根月石柱亮起（k＝min(max, 在場人數)），每一根的圈裡要同時站 ceil(人數/per) 人、累積 sec 秒；dur 秒內全部完成 → 護鱗碎裂、古龍虛弱 vu 秒；
    //   失敗 → 血月衝擊（最大生命 fail%、血月侵蝕 +1），retry 秒後再來一次。first＝進第一階段幾秒後第一次、cd＝成功之後隔多久再來。
    rs: { first: 15, cd: 50, dur: 16, sec: 4, per: 12, max: 3, R: 115, vu: 8, fail: 35, retry: 14 },
    frost: 1,                        // 藥水霜化術：整場禁用回復藥水（伺服器不採計、不扣任何藥水；用戶端回報喝了藥水＝留下異常紀錄）
    wipe: 1.2,                       // 全滅：場上沒有任何一位站著的人（都在等復活）持續這麼久 → 這一次討伐失敗
    revInv: 3, revAt3: [0, 250],     // 復活後的保護秒數；第三階段營地在場外，改在場內南側復活
    trans: 6.5,                      // 轉階段：飛回崖邊（最多 2.5 秒）＋專屬演出
    // 傷害＝佔玩家最大生命的百分比（第二階段的基準值；用戶端 wbHurt：防禦最多減 30%）。2026-12-22 以前是固定數值（claw 62…），被防禦扣到只剩 15%，高裝玩家不用躲。
    //   噴火是連續判定（每 0.6 秒最多中一次）。judge＝血月審判沒躲進石柱（合作機制的代價，不隨階段放大、單獨不致死）。
    dmg: { claw: 22, tail: 20, wing: 16, pounce: 30, orb: 18, breath: 16, spin: 14, quake: 16, meteor: 18, dive: 34, roar: 6, judge: 75, edge: 5, doom: 999 },
    revSec: 30, revHp: 0.5,          // v3（創辦人裁定）：倒地 30 秒後自動復活、免費、次數不限；隊友救援與退回營地取消
    awaySec: 90, killRate: 3,        // 90 秒沒有任何行動＝暫離；眷屬擊殺每秒最多採計 3 隻
    burst: 2.5,                      // 傷害上限的緩衝：上限 × 經過時間 × 1.5 ＋ 上限 × burst（爆發技）
    // 第三階段「滅世龍焰」（龍焰對抗，2026-12-24 創辦人）：古龍蓄力 charge 秒後向全場噴出龍焰，所有站著的人連點／連按累積抵抗；
    //   門檻＝per × dur × 開始時「站著、不是暫離、用戶端支援」的人數（人多人少每個人的份量一樣）。每個人每秒最多採計 rate 下（緩衝 burst 下）——
    //   上限是一般人用手機單指就點得到的速度，所以巨集、連點器、按住不放的重複鍵都只等於「一個點得很快的人」，手機與電腦沒有差別；超出的不採計，快得不合理（每秒 flag 下以上）只留紀錄。
    //   成功：全員反擊，扣古龍最大生命的 hit、虛弱 vu 秒（全身 ×vuK、不出招）。失敗：所有站著的人受到最大生命 failMax%（抵抗進度越高越少，最低 failMin%）的灼燒，分 ticks 下、翻滾躲不掉。
    //   first＝進第三階段後幾秒第一次、cd＝之後每隔幾秒；minLeft＝這一次討伐剩不到幾秒就不再施放；bot＝演練同伴完成自己份量的比例。off: 1 可以直接關掉（改資料庫 'wb'.sim.v2.clash，不必部署）
    clash: { first: 12, cd: 65, charge: 3.2, dur: 8, grace: 0.6, per: 2.2, rate: 5, burst: 6, hit: 0.025, vu: 8, failMax: 110, failMin: 70, ticks: 5, flag: 16, bot: 0.99, minLeft: 30 },
    capK: 4, capFloor: 400, capMax: 20000 // 每人每秒傷害上限＝全場中位數 × capK（至少 capFloor、最多 capMax）：一個人再怎麼改封包也只能是一般玩家的幾倍
}

const POTS = ['pot_r', 'pot_o', 'pot_w']
export class WbSim {
    constructor(cfg = {}, rand = Math.random) {
        // 資料庫的 'wb'.sim 是給第一版（v1.20.0）調的：v2 只採用排程與測試相關的欄位，v2 自己的數值放在 sim.v2（之後在資料庫調）
        const keep = {}; for (const k of ['gather', 'intro', 'limit', 'late', 'cap', 'bots', 'botDps']) if (cfg[k] != null) keep[k] = cfg[k]
        const v2 = cfg.v2 && typeof cfg.v2 === 'object' ? cfg.v2 : (cfg.mv === 2 ? cfg : {}) // mv：存檔點裡已經是 v2 的完整設定
        this.C = { ...SIM_DEF, ...v2, ...keep, mv: 2, dmg: { ...SIM_DEF.dmg, ...(v2.dmg || {}) }, cd0: { ...SIM_DEF.cd0, ...(v2.cd0 || {}) }, cdk: { ...SIM_DEF.cdk, ...(v2.cdk || {}) }, clash: { ...SIM_DEF.clash, ...(v2.clash || {}) }, wk: { ...SIM_DEF.wk, ...(v2.wk || {}) }, rs: { ...SIM_DEF.rs, ...(v2.rs || {}) } }
        this.rnd = rand
        this.st = ST.GATHER; this.t = -(this.C.gather + this.C.intro) // t：開戰後的秒數（集結與登場演出期間是負的）
        this.hp = 1; this.mx = 1; this.ph = 0; this.mode = 'g'      // mode：g 地面　a 半空　c 墜地暈眩　j 血月審判
        this.pt = [0, 1, 1, 1, 0]; this.ptMx = 0                    // 部位耐久（比例）：1 龍角（頭）2 龍尾 3 胸甲（身）（0＝已斷）
        this.wk = 0; this.wkT = 0; this.wkSh = 0                    // 目前的弱點（0 身 1 頭 2 尾）、至少維持到幾秒、切換中（全身無弱點）到幾秒
        this.rs = null; this.rsN = 0; this.rsOk = 0; this.rsBad = 0 // 月石共鳴
        this.W = { rs: 0, cr: 0, cl: 0 }                            // 這一次討伐已經破解過的機制（生命門檻用）
        this.sch = []; this.wipeT = 0; this.wipes = 0
        this.tel = { seal: 0, open: [0, 0, 0, 0, 0], zd: [0, 0, 0, 0, 0], imm: [0, 0, 0, 0, 0], gate: 0, ph: [0, 0, 0, 0], dth: [0, 0, 0, 0], erD: [0, 0, 0, 0, 0, 0, 0], judge: 0, deadT: 0 } // 營運紀錄（見 result().tel）
        this.bz = [0, 0, 0, 0]; this.bzW = 0; this.bzN = 1
        this.vu = -2; this.vuT = 0                                  // 虛弱：vu＝目標代號（−1 全身）、vuT＝到幾秒為止
        this.heartT = 0; this.heartDone = false
        this.modeT = 0; this.gcdT = 3; this.cd = { ...this.C.cd0, met: 0, dive: 6, clash: 1e9, rs: this.C.rs.first }
        this.cl = null; this.clN = 0; this.clOk = 0; this.clBad = 0 // 龍焰對抗：進行中的那一次、編號、成功與失敗次數
        // 古龍本身：位置、畫面角度（y 向下）、動作與開始時間、目前的目標
        this.b = { x: D.boss[0], y: D.boss[1], a: Math.PI / 2, act: 0, at: 0, busy: 0, tgt: -1, tgtT: 0, chaseT: 0, z: 0 }
        this.pl = new Map(); this.ev = []; this.ei = 0; this.q = 0
        this.last = null; this.res = null; this.endT = 0; this.brk = []; this.phT = [0, 0, 0, 0]; this.flags = []
        this.nCurve = []; this.curveT = 0
        this.wave = 1; this.waveT0 = 0; this.wWarn = 0 // 第幾次討伐、這一次從開戰後第幾秒開始
    }
    // ── 存檔點（服務重啟後接回同一場）：全部是純資料；時間戳記是服務的單調時鐘，載入時平移到新的時鐘
    dump() { const o = {}; for (const k of Object.keys(this)) if (k !== 'rnd' && k !== 'pl') o[k] = this[k]; o.pl = [...this.pl.values()]; return o }
    static load(o, wall, rand = Math.random) {
        const s = new WbSim(o.C, rand), d = wall - (o.wall || 0)
        for (const k of Object.keys(o)) if (k !== 'pl') s[k] = o[k]
        s.pl = new Map(o.pl.map((p) => [p.s, p])); s.wall = wall
        s.C = { ...s.C, clash: { ...SIM_DEF.clash, ...(s.C.clash || {}) }, wk: { ...SIM_DEF.wk, ...(s.C.wk || {}) }, rs: { ...SIM_DEF.rs, ...(s.C.rs || {}) } } // 舊版服務留下的存檔點沒有這些設定
        for (const p of s.pl.values()) { p.seen = wall; p.actAt = (p.actAt || 0) + d; if (p.capT != null) p.capT = wall } // 重啟那幾秒不算離線、也不補算傷害額度
        return s
    }
    // ── 事件：[編號, 時間, 種類, …]，跟著快照送 4 秒（封包掉幾份也收得到）
    emit(kind, ...a) { const v = [++this.ei, +this.t.toFixed(2), kind, ...a]; this.ev.push(v); return v }
    tg(shape, x, y, R, life, dmg, o) { return this.emit('tg', shape, Math.round(x), Math.round(y), Math.round(R), life, dmg, o || 0) }

    join(slot, info) { // info：{ name, cls, base, skin, lv, cap, party }
        let p = this.pl.get(slot)
        if (!p) {
            p = { s: slot, x: D.CAMP[0], y: D.CAMP[1], d: 0, fl: 0, hp: 100, sq: -1, ep: 0, seen: -1e9, actAt: -1e9, dc: [0, 0, 0, 0, 0], kc: 0, capT: null, dead: false, dnAt: 0, away: false, imm: 0, er: 0, erMx: 0, heal: 0, rsS: 0, deadT: 0, dth: [0, 0, 0, 0],
                dmg: 0, raw: 0, part: 0, heart: 0, bzS: 0, res: 0, kills: 0, act: 0, downs: 0, over: 0, at: this.t, late: false }
            this.pl.set(slot, p)
            if (this.st === ST.FIGHT) p.late = true // 中途加入：第一次打中古龍時才計入生命（count）
        }
        Object.assign(p, { name: info.name || '', cls: info.cls || 'knight', melee: !!D.MELEE[info.cls], skin: info.skin || '', lv: info.lv | 0, cap: p.cap || this.capNow || this.C.capMax / 2, party: info.party || 0, uid: info.uid })
        this.roDirty = true
        return p
    }
    get n() { let n = 0; for (const p of this.pl.values()) if (this.on(p)) n++; return n }
    on(p) { return this.wall - p.seen < 8 }          // 8 秒內有收到封包
    alive(p) { return this.on(p) && !p.dead && !p.away }

    // 玩家封包：[序號, x, y, 方向, 旗標, 生命%, [對各部位的累計傷害 ×5], 眷屬累計擊殺, 施放代號]
    //   旗標：1 移動中　2 攻擊中　4 倒地　8 選卡中　16 暫離（切到背景）　32 要求退回營地
    input(slot, a, wall) {
        const p = this.pl.get(slot); if (!p || !Array.isArray(a)) return false
        const sq = +a[0] || 0; if (!(sq > p.sq)) return false; p.sq = sq
        const ep = a[9] | 0 // 這次載入的代號：重新整理頁面後累計值從頭算 → 第一份只當起點、不計傷害
        if (ep !== p.ep) { const pb = p.potB || (p.potB = {}); for (const k in p.potC || {}) pb[k] = (pb[k] || 0) + p.potC[k]; p.potC = {}; p.ep = ep; p.capT = null; p.ic = null; if (Array.isArray(a[6])) for (let i = 0; i < 5; i++) p.dc[i] = Math.max(0, Math.floor(+a[6][i] || 0)); p.kc = Math.max(0, a[7] | 0) }
        const x = clamp(+a[1] || 0, -D.R - 40, D.R + 40), y = clamp(+a[2] || 0, -D.R * D.YS - 60, D.R * D.YS + 60), fl = a[4] | 0
        const moved = Math.abs(x - p.x) + Math.abs(y - p.y) > 2 || (fl & 3)
        const dtIn = p.capT == null ? 0 : clamp(wall - p.capT, 0, 3); p.capT = wall
        if (this.C.frost) { if (a[10] && typeof a[10] === 'object' && !p.potFl) for (const k of POTS) if ((a[10][k] | 0) > 0) { p.potFl = true; this.flags.push({ slot, uid: p.uid, kind: 'pot_frost', t: Math.round(this.t) }); break } } // 藥水霜化：整場禁用藥水，回報的數量一律不採計（結算不扣任何藥水）；還回報喝了＝改過的用戶端，留紀錄
        else if (a[10] && typeof a[10] === 'object') { const pc = p.potC || (p.potC = {}); for (const k of POTS) { const v = Math.min(999, Math.max(0, a[10][k] | 0)); if (v > (pc[k] || 0)) pc[k] = v } } // 這次載入以來喝掉的藥水（累計值）：結算時由資料庫從背包扣
        p.x = x; p.y = y; p.d = (a[3] | 0) & 7; p.fl = fl; p.hp = clamp(a[5] | 0, 0, 100); p.seen = wall
        if (moved) p.actAt = wall
        p.away = !!(fl & 16) || wall - p.actAt > this.C.awaySec
        if (Array.isArray(a[12])) { p.er = clamp(a[12][0] | 0, 0, 9); if (p.er > p.erMx) p.erMx = p.er; p.heal = Math.max(p.heal, Math.min(1e9, Math.floor(+a[12][2] || 0))); if (Array.isArray(a[12][3])) { const ic = p.ic || (p.ic = [0, 0, 0]); for (let i = 0; i < 3; i++) { const c = Math.min(1e12, Math.floor(+a[12][3][i] || 0)), d = c - ic[i]; if (d > 0 && this.st === ST.FIGHT) { p.imm += d; this.tel.imm[i] += d } ic[i] = Math.max(0, c) } } } // [血月侵蝕層數, 倒地原因, 這次載入以來的治療量]：只做紀錄與顯示
        p.ck = Array.isArray(a[11]) // 用戶端支援龍焰對抗（舊版頁面不送這一格：不計入門檻，也不會讓大家白白失敗）
        if (this.st !== ST.FIGHT) { if (Array.isArray(a[6])) for (let i = 0; i < 5; i++) p.dc[i] = Math.max(p.dc[i], Math.floor(+a[6][i] || 0)); p.kc = Math.max(p.kc, a[7] | 0); return true } // 開戰前的數字只當起點
        // 倒地由自己的裝置回報；站起來只由伺服器決定（倒地 revSec 秒後自動復活）——重新整理頁面、斷線重連、任何復活效果都不能提前站起來
        const dead = !!(fl & 4)
        if (dead && !p.dead && this.mode !== 'w' && this.t - (p.rvAt ?? -9) > 2.5) {
            const why = clamp(Array.isArray(a[12]) ? a[12][1] | 0 : 0, 0, 3) // 0 不明 1 血月侵蝕 2 即死招式 3 生命歸零
            p.dead = true; p.dnAt = this.t; p.downs++; p.dth[why]++; this.tel.dth[why]++; this.tel.erD[clamp(p.er, 0, 6)]++; this.emit('dn', slot, why)
        }
        // 傷害：累計值的差額，在上限內採用（封包掉了不會少算，重送不會多算）
        if (Array.isArray(a[6]) && !p.dead) {
            let budget = p.cap * (dtIn * 1.5) + (p.bud || 0); const bmax = p.cap * this.C.burst; budget = Math.min(budget, bmax + p.cap * dtIn * 1.5)
            let used = 0
            for (let i = 0; i < 5; i++) {
                const c = Math.floor(+a[6][i] || 0); let d = c - p.dc[i]; if (!(d > 0)) continue
                p.dc[i] = c
                if (i === 3) continue // v3 沒有這個部位（舊版頁面的右翼）：不計
                const room = Math.max(0, budget - used); if (d > room) { p.over += d - room; d = room }
                if (d > 0) { used += d; p.raw += d; this.hit(p, i, d) }
            }
            p.bud = Math.min(bmax, Math.max(0, budget - used))
            if (p.over > p.cap * 20 && !p.flagged) { p.flagged = true; this.flags.push({ slot, uid: p.uid, kind: 'dmg_over', over: Math.round(p.over), cap: p.cap, t: Math.round(this.t) }) }
        }
        if (this.cl && p.ck) this.clashIn(p, a[11])
        { const k = a[7] | 0; if (k > p.kc) { p.killB = Math.min(30, (p.killB ?? 10) + dtIn * this.C.killRate); const d = Math.min(k - p.kc, Math.floor(p.killB)); p.killB -= d; p.kills += d; p.kc = k } }
        if (a[8]) this.emit('fx', slot, a[8] | 0) // 施放代號（目前：1＝能量技）→ 其他人畫簡化特效
        return true
    }
    // 伺服器套用倍率後扣血。i：0 身體 1 角 2 左翼 3 右翼 4 心臟
    hit(p, i, d) {
        if (this.hp <= 0 || this.st !== ST.FIGHT || this.mode === 'w') return // 討伐之間的休息：古龍在崖邊吸收血月之力，打不到
        if (i !== 0 && i !== 1 && i !== 2 && i !== 4) return
        if (!p.cnt) this.count(p) // 出手就計入生命（打在免疫的地方也算：不能靠「只打免疫處」壓低生命）
        const w = this.wkNow()
        if (w !== i) { p.imm += d; this.tel.imm[i] += d; return } // 不是現在的弱點（或全身保護中）：免疫
        let k = 1
        if (this.vuT > this.t || i === 4) k *= this.C.vuK // 破解機制後的虛弱、心臟
        if (i === 0 && this.pt[3] <= 0) k *= 1.1        // 胸甲碎了：身體弱點多受 10%
        d *= k
        // 生命門檻：這個階段的機制還沒破解過，就打不進下一個階段
        const fl = this.floorHp(); if (this.hp - d < fl) { const cut = Math.max(0, this.hp - fl); this.tel.gate += d - cut; d = cut; if (this.t - (this.gtAt ?? -9) > 4) { this.gtAt = this.t; this.emit('gate', this.ph) } if (!(d > 0)) return }
        p.dmg += d; this.tel.zd[i] += d
        p.thr = (p.thr || 0) + d
        if (i === 4) p.heart += d
        else { const j = i === 0 ? 3 : i; if (this.pt[j] > 0) { p.part += d; this.partHit(j, d) } }
        this.hp -= d; this.last = p.s
    }
    // 現在打得到的那一處：0 身 1 頭 2 尾 4 心臟；−1＝全身保護（血月護鱗）
    wkNow() {
        const m = this.mode
        if (this.st !== ST.FIGHT || m === 'w' || m === 'r' || m === 'a' || m === 'j' || m === 'k') return -1
        if (this.heartT > this.t) return 4
        if (m === 'c' || m === 's') return 1
        if (this.rs || this.wkSh > this.t) return -1
        return this.wk
    }
    setWk(z, force) { // 換弱點：至少維持 hold 秒；切換的 shift 秒內全身沒有弱點（畫面上看得到護鱗流動到新的位置）
        if (z === this.wk || (!force && this.t < this.wkT)) return
        const K = this.C.wk; this.wk = z; this.wkT = this.t + K.hold; this.wkSh = this.t + K.shift; this.emit('wk', z, K.shift)
    }
    floorHp() {
        const C = this.C; if (!C.gate) return -1e18
        if (this.ph === 1 && !this.W.rs && !C.rs.off) return this.mx * (C.ph2 + C.gatePad)
        if (this.ph === 2 && !this.W.cr) return this.mx * (C.ph3 + C.gatePad)
        if (this.ph === 3 && !this.W.cl && !C.clash.off) return this.mx * (C.heartAt + C.gatePad)
        return -1e18
    }
    partHit(i, d) {
        if (this.pt[i] <= 0) return
        this.pt[i] -= d / this.ptMx
        if (this.pt[i] <= 0) { this.pt[i] = 0; this.brk.push(i); this.emit('brk', i); if (this.mode === 'g' && this.t >= this.b.busy) this.act('hurt', 1.1) }
    }
    revive(p, by = -3) { // by：−3 倒地 30 秒自動復活　−2 討伐之間全員站起來
        const at = this.ph === 3 ? this.C.revAt3 : D.CAMP, x = Math.round(at[0] + ((p.s * 37) % 9 - 4) * 26), y = at[1]
        if (p.dead) { p.deadT += this.t - p.dnAt; this.tel.deadT += this.t - p.dnAt }
        p.dead = false; p.rvAt = this.t; p.x = x; p.y = y
        this.emit('rev', p.s, by, x, y, this.C.revHp, this.C.revInv)
    }

    potsOf(p) { if (this.C.frost) return undefined; const o = {}; let any = false; for (const k of POTS) { const v = ((p.potB || {})[k] || 0) + ((p.potC || {})[k] || 0); if (v > 0) { o[k] = v; any = true } } return any ? o : undefined }
    hpFor(n) { return Math.round(this.C.hp12 * Math.max(1, n) / 12) }
    dm(k) { return Math.max(1, Math.round(this.C.dmg[k] * (this.C.phK[this.ph] || 1))) } // 這一招在目前階段的傷害
    // 把一位玩家計入生命：最大生命多一人份，現有生命按當下的比例補（百分比不變）
    count(p) { if (p.cnt) return; p.cnt = true; this.nHp = (this.nHp || 0) + 1; const nm = this.hpFor(this.nHp); if (nm > this.mx) { const f = this.mx > 0 ? Math.max(0, this.hp) / this.mx : 1; this.hp += (nm - this.mx) * f; this.mx = nm; this.ptMx = this.mx * this.C.partK } }
    start() { // 集結結束：依在場人數決定生命，進入登場演出
        this.nHp = 0; for (const p of this.pl.values()) { p.cnt = this.on(p); if (p.cnt) this.nHp++ }
        this.mx = this.hp = this.hpFor(this.nHp); this.ptMx = this.mx * this.C.partK; this.n0 = this.n
        this.st = ST.INTRO; this.t = -this.C.intro; this.emit('intro', this.C.intro)
    }
    step(dt, wall) {
        this.wall = wall
        if (this.st === ST.GATHER) { this.t += dt; if (this.t >= -this.C.intro) this.start(); return }
        if (this.st === ST.INTRO) { this.t += dt; if (this.t >= 0) { this.t = 0; this.st = ST.FIGHT; this.setPh(1); this.gcdT = 2.5 } return }
        if (this.st !== ST.FIGHT) { this.endT += dt; return }
        this.t += dt
        if ((this.capT2 = (this.capT2 || 0) - dt) <= 0) this.recap()
        if ((this.thrT = (this.thrT || 0) - dt) <= 0) { this.thrT = 1; for (const p of this.pl.values()) if (p.thr) p.thr *= 0.85 } // 仇恨每秒消退 15%
        if ((this.curveT -= dt) <= 0) { this.curveT = 15; this.nCurve.push([Math.round(this.t), this.n]) }
        for (let i = this.ev.length - 1; i >= 0; i--) if (this.t - this.ev[i][1] > 4) this.ev.splice(i, 1)
        const C = this.C
        // 在場與有行動的時間、倒地救援
        for (const p of this.pl.values()) {
            if (!this.on(p)) continue
            if (!p.away && !p.dead) p.act += dt
            if (p.dead && this.t - p.dnAt >= C.revSec) this.revive(p)
        }
        if (this.hp <= 0) return this.finish('win')
        if (this.t >= C.limit) return this.finish('fail')
        if (this.mode === 'w') { this.modeT += dt; return this.restTick() }
        // 全滅：有人倒地、而且沒有任何一位站著的人（暫離的不算站著；剛斷線 20 秒內、沒倒地的人先當作還在——轉接站閃斷不會誤判）
        { let dd = 0, al = 0; for (const p of this.pl.values()) { if (p.dead) { if (this.on(p)) dd++ } else if (this.on(p) ? !p.away : this.wall - p.seen < 20) al++ }
            if (dd > 0 && al === 0) { if ((this.wipeT += dt) >= C.wipe) return this.wipe() } else this.wipeT = 0 }
        { const w = this.wkNow(); if (w < 0) this.tel.seal += dt; else this.tel.open[w] += dt; this.tel.ph[this.ph] += dt }
        for (let i = this.sch.length - 1; i >= 0; i--) if (this.t >= this.sch[i].t) { const q = this.sch.splice(i, 1)[0]; this.schRun(q) }
        const wt = this.t - this.waveT0
        if (!this.wWarn && wt >= C.wave - 60) { this.wWarn = 1; this.emit('wwarn', 60) }
        if (wt >= C.wave) return this.waveEnd()
        // 階段
        const f = this.hp / this.mx
        if (this.ph === 1 && f <= C.ph2) this.setPh(2)
        if (this.ph === 2 && f <= C.ph3) this.setPh(3)
        if (this.ph === 3 && !this.heartDone && f <= C.heartAt && this.mode !== 'k') { this.heartDone = true; this.heartT = this.t + C.heartDur; this.emit('heart', C.heartDur) }
        this.modeT += dt
        if (this.mode === 'r') this.retTick()
        else if (this.mode === 'a') this.air(dt)
        else if (this.mode === 'c') { if (this.modeT >= C.vuCrash) { this.setMode('g'); this.act('roar', 1.4) } }
        else if (this.mode === 'j') this.judgeTick()
        else if (this.mode === 'k') this.clashTick()
        else if (this.mode === 's') { if (this.modeT >= (this.stDur || C.clash.vu)) { this.setMode('g'); this.act('roar', 1.4) } } // 反擊後的虛弱結束
        else this.ground(dt)
        this.brTick()
    }
    // ── 一次討伐結束（時間到還沒打倒）：還來得及再打一次完整的討伐 → 古龍退回崖邊、傷口癒合、休息後重來；來不及 → 活動失敗
    wipe() { this.wipes++; this.wipeT = 0; this.emit('wipe', this.wipes); return this.waveEnd() } // 全滅＝這一次討伐失敗：時間還夠就等古龍癒合後重來，不夠就整場失敗
    schRun(q) {
        if (q.k === 'spin2' && this.mode === 'g') { // 第三階段的旋轉噴火：第一圈結束後反方向再轉一圈
            const b = this.b
            this.emit('br', Math.round(b.x), Math.round(b.y), q.R, +q.a0.toFixed(3), +q.a1.toFixed(3), q.warn, q.dur, this.dm('spin'), 0.2, 0.26, 1, 1)
            this.brS = { t0: this.t + q.warn, dur: q.dur, a0: q.a0, a1: q.a1 }
        }
    }
    waveEnd() {
        const C = this.C, b = this.b
        if (this.t + C.rest + C.wave > C.limit + 1) return this.finish('fail')
        this.rs = null; this.sch = []; this.wipeT = 0
        if (this.mode === 'a' || this.mode === 'j') this.emit('land', 0)
        this.mode = 'w'; this.modeT = 0; this.jump = null; this.brS = null; this.b.z = 0; this.cl = null
        this.wFrom = [b.x, b.y]; this.wHp0 = Math.max(0, this.hp); this.vu = -2; this.vuT = 0; this.vuAt = 0; this.heartT = 0; this.diveT = 0; this.wRoar = 0
        this.bz = [0, 0, 0, 0]; this.bzW = 0
        this.act('fly', 2.2); this.emit('wv', this.wave + 1, C.rest)
        for (const p of this.pl.values()) if (p.dead) this.revive(p, -2) // 退潮：倒地的人全部站起來
    }
    restTick() {
        const C = this.C, b = this.b, u = Math.min(1, this.modeT / 2.2), k = u * u * (3 - 2 * u)
        b.x = this.wFrom[0] + (D.boss[0] - this.wFrom[0]) * k; b.y = this.wFrom[1] + (D.boss[1] - this.wFrom[1]) * k
        if (u >= 1 && b.act === D.ACT.indexOf('fly')) { b.a = Math.PI / 2; this.act('roar', 3) }
        if (this.modeT >= C.rest - 4 && !this.wRoar) { this.wRoar = 1; b.a = Math.PI / 2; this.act('roar', 4) }
        // 生命在休息時慢慢回滿（新的上限照現在的人數計算）
        if (!this.wMx) { this.nHp = 0; for (const p of this.pl.values()) { p.cnt = this.on(p); if (p.cnt) this.nHp++ } this.wMx = this.hpFor(this.nHp); this.mx = this.wMx; this.ptMx = this.mx * C.partK } // 不在場的人之後回來，第一次出手時再計入
        this.hp = this.wHp0 + (this.mx - this.wHp0) * Math.min(1, this.modeT / (C.rest * 0.8))
        if (this.modeT < C.rest) return
        // 下一次討伐開始：全部重置（部位、階段、戰場邊緣），古龍重新自由移動
        this.wave++; this.waveT0 = this.t; this.wWarn = 0; this.wMx = 0
        this.hp = this.mx; this.pt = [0, 1, 1, 1, 0]; this.brk = []; this.heartDone = false; this.crashN = this.crashN | 0
        this.cd = { ...C.cd0, met: 0, dive: 6, clash: 1e9, rs: C.rs.first }; this.gcdT = 2.5; b.tgtT = 0; b.busy = 0; this.W = { rs: 0, cr: 0, cl: 0 }; this.wk = 0; this.wkT = 0; this.wkSh = 0
        if (this.ph === 3) this.emit('shrink', D.R)
        this.ph = 1; this.phT[1] = Math.round(this.t); this.emit('ph', 1)
        this.mode = 'g'; this.modeT = 0; this.act('idle', 1, 0)
        this.emit('wvs', this.wave)
    }
    recap() { // 每 5 秒：用全場「開戰以來平均每秒傷害」的中位數重算每個人的上限（前 20 秒資料太少，用 capMax 的一半）
        this.capT2 = 5
        const C = this.C, v = []
        for (const p of this.pl.values()) if (p.act > 10 && p.raw > 0) v.push(p.raw / p.act)
        v.sort((a, b) => a - b)
        const med = v.length >= 3 && this.t > 20 ? v[Math.floor((v.length - 1) / 2)] : C.capMax / 2 / C.capK
        const cap = clamp(med * C.capK, C.capFloor, C.capMax)
        this.capNow = cap
        for (const p of this.pl.values()) p.cap = cap
    }
    // ── 古龍的動作與移動 ─────────────────────────────────────────
    act(name, dur, busy) { const b = this.b; b.act = D.ACT.indexOf(name); b.at = this.t; b.dur = dur; b.busy = this.t + (busy ?? dur) }
    face(x, y) { this.b.a = dirAng(dir8(Math.atan2(y - this.b.y, x - this.b.x))) } // 出招前轉向目標：鎖在 8 方向（畫面與判定一致）
    bound() { return this.ph === 3 ? D.BB3 : D.BB }
    clampB(x, y, out) { // 古龍能站的位置：場內（out：從崖邊走進場內的那段不限範圍），而且不壓在障礙物上
        const R = this.bound(), d = Math.hypot(x, y / D.YS); if (d > R && !out) { x *= R / d; y *= R / d }
        for (const o of D.OBS) { const dx = x - o[0], dy = (y - o[1]) / D.YS, dd = Math.hypot(dx, dy), m = o[2] + D.BR + 70; if (dd < m && dd > 0.01) { x = o[0] + dx / dd * m; y = o[1] + dy / dd * m * D.YS } }
        return [x, y]
    }
    setPh(ph) {
        this.ph = ph; this.phT[ph] = Math.round(this.t); this.emit('ph', ph)
        if (ph === 3) { this.bz = [0, 0, 0, 0]; this.bzW = 0; this.emit('shrink', D.R3); this.cd.clash = this.C.clash.first; this.cd.doom = this.C.cd0.doom }
        if (ph >= 2) { this.cd.rs = 1e9; this.rs = null }
        if (ph >= 2) this.trans(ph)
    }
    // 轉階段：古龍不管在哪（地面、半空、審判中）都先飛回北側崖邊，在那裡演出（升空咆哮／狂月），之後重新開始自由移動
    trans(ph) {
        const b = this.b, far = ed(b.x, b.y, D.boss[0], D.boss[1]), fly = clamp(far / 420, 0.6, 2.5)
        if (this.mode === 'a' || this.mode === 'j') this.emit('land', 0)
        this.mode = 'r'; this.modeT = 0; this.trT = fly; this.trPh = ph; this.trFrom = [b.x, b.y]
        this.vu = -2; this.vuT = 0; this.diveT = 0; this.brS = null; this.vuAt = 0; this.sch = []; this.jump = null
        this.act('fly', fly); this.emit('tr', ph, +fly.toFixed(2), this.C.trans) // 用戶端：飛回 → 降落 → 演出
    }
    retTick() {
        const b = this.b, C = this.C, u = clamp(this.modeT / this.trT, 0, 1), k = u * u * (3 - 2 * u)
        b.x = this.trFrom[0] + (D.boss[0] - this.trFrom[0]) * k; b.y = this.trFrom[1] + (D.boss[1] - this.trFrom[1]) * k
        if (u < 1) { if (Math.abs(D.boss[0] - this.trFrom[0]) + Math.abs(D.boss[1] - this.trFrom[1]) > 4) b.a = Math.atan2(D.boss[1] - this.trFrom[1], D.boss[0] - this.trFrom[0]); return }
        if (b.act === D.ACT.indexOf('fly')) { b.a = Math.PI / 2; this.act('roar', C.trans - this.trT) }
        if (this.modeT >= C.trans) {
            this.mode = 'g'; this.modeT = 0; this.gcdT = 1.2; b.tgtT = 0
            if (this.trPh === 2) this.modeT = C.ground2 - 7 // 第二階段：落地後 7 秒升空
            if (this.trPh === 3) this.gcdT = 2
        }
    }
    setMode(m) { this.mode = m; this.modeT = 0; if (m === 'g') this.gcdT = Math.max(this.gcdT, 2) }
    targets() { const a = []; for (const p of this.pl.values()) if (this.alive(p)) a.push(p); return a }
    pick(a) { return a[Math.floor(this.rnd() * a.length)] }
    // 目標：仇恨最高的人（造成傷害越多越高、會隨時間消退）佔五成半、離牠最遠的人兩成，其餘隨機——輸出最高的人要學會被追，其他人也不能放心
    aim(T) {
        const b = this.b, cur = this.pl.get(b.tgt)
        if (cur && this.alive(cur) && this.t < b.tgtT) return cur
        let best = null; for (const p of T) if (!best || (p.thr || 0) > (best.thr || 0)) best = p
        let far = null, fd = 0; for (const q of T) { const d = ed(q.x, q.y, this.b.x, this.b.y); if (d > fd) { fd = d; far = q } }
        const r = this.rnd(), p = r < 0.55 && best ? best : r < 0.75 && far ? far : this.pick(T) // 兩成追離牠最遠的人：躲在營地或角落的人也會被找上
        b.tgt = p.s; b.tgtT = this.t + this.C.tgtMin + this.rnd() * (this.C.tgtMax - this.C.tgtMin); b.chaseT = 0
        return p
    }
    // ── 地面：追擊、轉身、依位置選招
    ground(dt) {
        const C = this.C, b = this.b, k3 = this.ph === 3 ? C.gcd3 : 1, T = this.targets()
        for (const k in this.cd) this.cd[k] -= dt
        if (this.ph === 2 && this.modeT >= C.ground2 && this.t >= b.busy) { this.takeoff(); return }
        if (!T.length) { if (b.act !== 0) this.act('idle', 1, 0); return }
        if (this.rs) this.rsTick(dt, T)
        if (this.t < b.busy) return
        if (this.ph === 3 && this.cd.clash <= 0 && this.clashStart(T)) return
        if (this.ph === 1 && !this.rs && this.cd.rs <= 0 && !C.rs.off) this.rsStart(T)
        if (this.t - this.wkT > C.wk.max - C.wk.hold) this.setWk((this.wk + 1) % 3) // 同一處開太久：輪到下一處
        let p = this.aim(T); const d = ed(p.x, p.y, b.x, b.y)
        if ((this.gcdT -= dt) > 0) { this.walk(p, d, dt, true); return }
        // 位置分析：貼身的人數、在背後的人數（地面座標，相對古龍的朝向）
        const ga = gAng(b.a), fx = Math.cos(ga), fy = Math.sin(ga)
        let close = 0, behind = 0; const far = []
        for (const q of T) { const dx = q.x - b.x, dy = (q.y - b.y) / D.YS, dd = Math.hypot(dx, dy); if (dd < 330) close++; if (dd > 560) far.push(q); if (dd < 420 && dd > 1 && (dx * fx + dy * fy) / dd < -0.25) behind++ }
        const many = Math.max(3, T.length * 0.25)
        let k = null
        if (this.ph === 3 && this.cd.roar <= 0) k = 'roar'
        else if (this.ph === 3 && this.cd.doom <= 0) k = 'doom'
        else if (this.ph >= 2 && this.cd.spin <= 0 && T.length >= 3 && close + far.length < T.length) k = 'spin' // 旋轉噴火：第二階段起，人散在四周時
        else if (close >= many && this.cd.wing <= 0) k = 'wing'
        else if (behind >= Math.max(2, T.length * 0.15) && this.cd.tail <= 0) k = 'tail'
        else if (this.cd.breath <= 0 && d < 900) k = 'breath'
        else if (this.cd.quake <= 0) k = 'quake'
        else if (far.length && this.cd.orb <= 0 && this.rnd() < 0.7) { k = 'orb'; p = this.pick(far) } // 躲在遠處輸出的人：血焰彈
        else if (d <= C.reach) k = 'claw'
        else if (b.chaseT >= C.chase && this.cd.pounce <= 0) k = 'pounce'
        else if (d > 560 && this.cd.pounce <= 0 && this.rnd() < 0.5) k = 'pounce'
        if (!k) { this.walk(p, d, dt, false); return }
        b.chaseT = 0
        this.cast(k, p, k3)
    }
    walk(p, d, dt, idleOk) {
        const C = this.C, b = this.b
        if (d <= C.reach * 0.8) { if (b.act !== 0) this.act('idle', 1, 0); const want = Math.atan2(p.y - b.y, p.x - b.x); b.a = turnTo(b.a, want, C.turn * dt); return }
        const want = Math.atan2(p.y - b.y, p.x - b.x); b.a = turnTo(b.a, want, C.turn * dt)
        const ga = gAng(b.a), sp = (this.ph === 3 ? C.spd3 : C.spd) * dt, nx = b.x + Math.cos(ga) * sp, ny = b.y + Math.sin(ga) * sp * D.YS
        const R = this.bound(), d0 = Math.hypot(b.x, b.y / D.YS), d1 = Math.hypot(nx, ny / D.YS)
        if (d1 > R && d1 >= d0) { if (b.act !== 0) this.act('idle', 1, 0); b.chaseT += dt; return } // 走到邊界：停下來（從崖邊走進場內的那段允許在範圍外）
        [b.x, b.y] = this.clampB(nx, ny, d1 > R)
        if (b.act !== 1) this.act('walk', 1, 0)
        if (!idleOk) b.chaseT += dt
    }
    cast(k, p, k3) {
        const C = this.C, b = this.b, bx = b.x, by = b.y, w3 = this.ph === 3 ? 0.82 : 1
        this.cd[k] = C.cdk[k] * (k === 'roar' ? 1 : k3)
        this.gcdT = C.gcd * k3
        if (k === 'claw') {
            this.face(p.x, p.y); const ga = gAng(b.a), warn = 1.0 * w3
            this.tg(1, bx, by, 330, warn, this.dm('claw'), { a: +ga.toFixed(3), w: 0.85, n: 'claw' }); this.act('claw', warn + 0.15)
            if (this.ph >= 2) { this.tg(1, bx, by, 330, warn + 0.75, this.dm('claw'), { a: +ga.toFixed(3), w: 0.85, n: 'claw2' }); b.busy += 0.75 }
            this.setWk(0) // 第二階段起：連續兩爪
        } else if (k === 'tail') {
            const ga = gAng(b.a) + Math.PI, warn = 1.1 * w3
            this.tg(1, bx, by, this.pt[2] > 0 ? 420 : 330, warn, this.dm('tail'), { a: +ga.toFixed(3), w: 1.25, n: 'tail', er: 1 }); this.act('tail', warn + 0.2); this.setWk(2) // 尾巴斷了：範圍變小
        } else if (k === 'wing') {
            const warn = 1.3 * w3
            this.tg(0, bx, by, 340, warn, this.dm('wing'), { n: 'wing', kb: 190 }); this.act('wing', warn + 0.2); this.setWk(0) // 振翅：以古龍為中心的大圈＋把人吹開——貼著打的人要先退
        } else if (k === 'pounce') {
            this.face(p.x, p.y); const warn = 1.5 * w3, [tx, ty] = this.clampB(p.x, p.y)
            this.tg(0, tx, ty, 230, warn, this.dm('pounce'), { n: 'pounce', fx: Math.round(bx), fy: Math.round(by), er: 1 }); this.act('pounce', warn + 0.2); this.setWk(2)
            this.jump = { x0: bx, y0: by, x1: tx, y1: ty, t0: this.t + warn * 0.35, t1: this.t + warn }
        } else if (k === 'breath') {
            // 血焰吐息：朝目標的方向，從一側掃到另一側。角斷了範圍變小。結束後頭部低垂 → 打頭 ×1.5
            this.face(p.x, p.y); const ga = gAng(b.a)
            this.gcdT = 0.4; const dir = this.rnd() < 0.5 ? 1 : -1, horn = this.pt[1] > 0, half = horn ? 0.95 : 0.7, R = horn ? 980 : 780, warn = 1.8, dur = 1.2 // v3：蓄力 2.3 → 1.8 秒、掃射 2.4 → 1.2 秒（轉速 200%）
            const a0 = ga - dir * half, a1 = ga + dir * half
            this.emit('br', Math.round(bx), Math.round(by), R, +a0.toFixed(3), +a1.toFixed(3), warn, dur, this.dm('breath'), 0.2, 0.3, 0, 1); this.act('breath', warn + dur + 0.3)
            this.brS = { t0: this.t + warn, dur, a0, a1 } // 掃射時身體跟著火焰轉（嘴、朝向、火焰、判定一致）
            this.setWk(1) // 噴完頭低垂：弱點換到頭
        } else if (k === 'spin') {
            // 旋轉噴火：蓄力（嘴邊聚火、地上顯示整圈範圍與旋轉方向）→ 原地轉一整圈噴火。躲法：跑出範圍、跟在火焰後面、或翻滾穿過去。角斷了範圍變小
            this.face(p.x, p.y); const ga = gAng(b.a), dir = this.rnd() < 0.5 ? 1 : -1, R = this.pt[1] > 0 ? 820 : 680, warn = this.ph === 3 ? 1.6 : 1.9, dur = 2.4 // v3：一圈 4.8 → 2.4 秒（轉速 200%）；蓄力預警不縮
            this.gcdT = 0.4
            this.emit('br', Math.round(bx), Math.round(by), R, +ga.toFixed(3), +(ga + dir * TAU).toFixed(3), warn, dur, this.dm('spin'), 0.2, 0.26, 1, 1)
            this.brS = { t0: this.t + warn, dur, a0: ga, a1: ga + dir * TAU }
            let tot = warn + dur
            if (this.ph === 3) { const w2 = 0.9; this.sch.push({ t: this.t + tot + 0.1, k: 'spin2', R, a0: ga + dir * TAU, a1: ga, warn: w2, dur }); tot += 0.1 + w2 + dur } // 第三階段：反方向再轉一圈（短預警＋方向箭頭反轉）
            this.act('breath', tot + 0.3)
            this.setWk(1)
        } else if (k === 'quake') {
            // 震地：以古龍為中心三圈依序擴散——第一圈就是牠腳下，貼身不再安全
            this.act('claw', 1.4); b.busy = this.t + 2.3
            for (let i = 0; i < 3; i++) this.emit('ring', Math.round(bx), Math.round(by), i * 270, 270, 1.2 + i * 0.5, this.dm('quake'), 1)
            this.setWk(0)
        } else if (k === 'orb') {
            // 血焰彈：朝遠處的人連吐三發，落點是「那個人＋前後」，要橫向跑開
            this.face(p.x, p.y); this.act('breath', 1.4); this.setWk(1)
            const n = 3 + (this.ph >= 2 ? 1 : 0); for (let i = 0; i < n; i++) { const q = i ? this.pick(this.targets()) : p, dd = ed(q.x, q.y, bx, by); if (dd < 400 && i) continue; this.tg(0, q.x + (this.rnd() - 0.5) * 90, q.y + (this.rnd() - 0.5) * 60, 135, 1.3 + i * 0.2, this.dm('orb'), { n: 'orb', fx: Math.round(bx), fy: Math.round(by), er: 1 }) }
        } else if (k === 'roar') {
            this.act('roar', 2.6); this.emit('roar', 2.0, this.dm('roar'), 2)
        } else if (k === 'doom') {
            // 血月墜殺（第三階段，即死）：鎖定幾個人腳下，紫黑色的月影落下——被砸中直接倒地（翻滾的無敵躲得掉），不是扣血
            this.act('roar', 1.5); const T = this.targets(), n = clamp(Math.ceil(T.length / 8), 1, 5), used = new Set()
            for (let i = 0; i < n; i++) { const q = i ? this.pick(T) : p; if (used.has(q.s)) continue; used.add(q.s); this.tg(0, q.x, q.y, 165, 1.7, this.C.dmg.doom, { n: 'doom', le: 1 }) }
        }
    }
    // ── 第一階段：月石共鳴。數值與規則見 SIM_DEF.rs
    rsStart(T) {
        const K = this.C.rs, n = T.length; if (!n) return
        const k = clamp(n, 1, Math.min(K.max, D.PIL.length)), idx = D.PIL.map((_, i) => i)
        for (let i = idx.length - 1; i > 0; i--) { const j = Math.floor(this.rnd() * (i + 1)); [idx[i], idx[j]] = [idx[j], idx[i]] }
        this.rs = { id: ++this.rsN, at: this.t, t1: this.t + K.dur, need: Math.max(1, Math.ceil(n / K.per)), p: idx.slice(0, k).map((i) => [i, 0]) }
        this.cd.rs = K.cd
        this.emit('rs', this.rs.id, K.dur, this.rs.need, this.rs.p.map((q) => q[0]), K.sec, K.R)
    }
    rsTick(dt, T) {
        const L = this.rs, K = this.C.rs; let done = 0
        for (const q of L.p) {
            if (q[1] >= 1) { done++; continue }
            const z = D.PIL[q[0]], who = []; for (const p of T) if (ed(p.x, p.y, z[0], z[1] + D.RSY) < K.R) who.push(p)
            if (who.length >= L.need) { q[1] = Math.min(1, q[1] + dt / K.sec); for (const p of who) p.rsS += dt; if (q[1] >= 1) { done++; this.emit('rsf', L.id, q[0]) } }
            else q[1] = Math.max(0, q[1] - dt * 0.08)
        }
        if (done >= L.p.length) {
            this.rs = null; this.rsOk++; this.W.rs = 1; this.sch = []; this.brS = null; this.jump = null; this.b.z = 0; [this.b.x, this.b.y] = this.clampB(this.b.x, this.b.y)
            this.mode = 's'; this.modeT = 0; this.stDur = K.vu; this.vu = 1; this.vuT = this.t + K.vu; this.act('hurt', K.vu)
            this.emit('rsr', L.id, 1, K.vu)
        } else if (this.t >= L.t1) {
            this.rs = null; this.rsBad++; this.cd.rs = K.retry
            this.emit('rsr', L.id, 0, K.fail)
        }
    }
    // ── 第三階段：滅世龍焰（龍焰對抗）。數值與規則見 SIM_DEF.clash
    clashStart(T) {
        const K = this.C.clash, b = this.b
        if (!K || K.off || this.heartT > this.t || this.C.wave - (this.t - this.waveT0) < K.minLeft) { this.cd.clash = 5; return false }
        let n = 0; for (const p of T) if (p.ck) n++
        if (!n) { this.cd.clash = 15; return false } // 場上沒有支援的用戶端（全是舊版頁面）：不施放
        this.cl = { id: ++this.clN, ph: 0, at: this.t, t0: this.t + K.charge, dur: K.dur, n, need: Math.max(1, Math.ceil(K.per * K.dur * n)), prog: 0 }
        this.mode = 'k'; this.modeT = 0; this.jump = null; this.brS = null; this.vuAt = 0; this.sch = []; this.cd.clash = K.cd; b.z = 0; b.a = Math.PI / 2
        this.act('roar', K.charge)
        this.emit('cl', this.cl.id, K.charge, K.dur, this.cl.need, n) // 用戶端：蓄力演出 → 對抗介面
        return true
    }
    // 玩家送來的 [第幾次對抗, 這一次的累計點擊數]：只收差額，而且每秒最多採計 rate 下（緩衝 burst）；倒地、暫離、蓄力中、時間到之後都不採計
    clashIn(p, c) {
        const L = this.cl, K = this.C.clash
        if (!L || L.ph !== 1 || p.dead || p.away || (c[0] | 0) !== L.id) return
        if (p.ckId !== L.id) { p.ckId = L.id; p.ckN = 0; p.ckB = K.burst; p.ckC = 0; p.ckRaw = 0; p.ckT = this.t }
        const n = Math.min(1e6, Math.max(0, Math.floor(+c[1] || 0))), d = n - p.ckN; if (!(d > 0)) return
        p.ckN = n; p.ckRaw += d
        p.ckB = Math.min(K.burst, p.ckB + Math.max(0, this.t - p.ckT) * K.rate); p.ckT = this.t
        const use = Math.min(d, Math.floor(p.ckB)); if (use <= 0) return
        p.ckB -= use; p.ckC += use; p.clS = (p.clS || 0) + use; L.prog += use
    }
    clashTick() {
        const L = this.cl, K = this.C.clash
        if (!L) { this.setMode('g'); return }
        if (L.ph === 0) { if (this.t >= L.t0) { L.ph = 1; this.act('breath', L.dur + K.grace) } return }
        if (L.prog >= L.need) return this.clashEnd(true)
        if (this.t >= L.t0 + L.dur + K.grace) this.clashEnd(false)
    }
    clashEnd(ok) {
        const L = this.cl, K = this.C.clash, who = []
        for (const p of this.pl.values()) {
            if (p.ckId !== L.id) continue
            if (p.ckC > 0) who.push(p)
            if (p.ckRaw > K.flag * (L.dur + K.grace) && !p.ckFl) { p.ckFl = true; this.flags.push({ slot: p.s, uid: p.uid, kind: 'clash_fast', raw: p.ckRaw, used: p.ckC, t: Math.round(this.t) }) } // 快得不像人：只留紀錄（採計的仍然只有上限內的）
        }
        who.sort((a, b) => b.ckC - a.ckC)
        const top = who.slice(0, 3).map((p) => [p.s, p.ckC])
        this.cl = null
        if (ok) {
            const d = Math.round(this.mx * K.hit)
            this.clOk++; this.hp = Math.max(this.hp - d, Math.min(this.hp, this.mx * 0.01)); if (who.length) this.last = who[0].s
            this.mode = 's'; this.modeT = 0; this.stDur = K.vu; this.vu = 1; this.vuT = this.t + K.vu; this.act('hurt', K.vu); this.W.cl = 1
            this.emit('clr', L.id, 1, d, K.vu, top, L.prog, L.need)
        } else {
            const pct = Math.round(K.failMax - (K.failMax - K.failMin) * clamp(L.prog / L.need, 0, 1))
            this.clBad++; this.mode = 'g'; this.modeT = 0; this.gcdT = 3; this.act('roar', 2.2)
            this.emit('clr', L.id, 0, pct, K.ticks, top, L.prog, L.need)
        }
    }
    brTick() { // 吐息／旋轉噴火進行中：古龍的朝向＝火焰現在的方向（地面角度換回畫面角度）
        const S = this.brS; if (!S) return
        const u = (this.t - S.t0) / S.dur; if (u > 1) { this.brS = null; return } if (u < 0) return
        const g = S.a0 + (S.a1 - S.a0) * u; this.b.a = Math.atan2(Math.sin(g) * D.YS, Math.cos(g))
    }
    post() { // 每拍：吐息後的破綻；撲擊的位移
                const J = this.jump
        if (J) { const u = clamp((this.t - J.t0) / (J.t1 - J.t0), 0, 1); if (this.t >= J.t0) { this.b.x = J.x0 + (J.x1 - J.x0) * u; this.b.y = J.y0 + (J.y1 - J.y0) * u; this.b.z = Math.sin(u * Math.PI) } if (u >= 1) { this.jump = null; this.b.z = 0 } }
    }
    // ── 第二階段：升空。隕石與俯衝；四座鎮龍弩在時限內都充滿 → 墜地（暈眩＋虛弱）；一直拉不下來 → 血月審判
    takeoff() {
        this.setMode('a'); this.bz = [0, 0, 0, 0]; this.bzW = 0; this.cd.met = 2; this.cd.dive = 5; this.sch = []
        this.airMax = this.C.air
        this.bzN = Math.max(1, Math.ceil(this.targets().length / this.C.bzPer))
        this.bzK = clamp(this.targets().length, 1, 4) // 人很少的場次（不到 4 人）：要充滿的座數＝人數，一個人也拉得下來
        this.act('fly', 99, 0); this.airC = [this.b.x, this.b.y]
        this.emit('fly', this.airMax, this.bzN)
    }
    air(dt) {
        const C = this.C, T = this.targets(), b = this.b
        // 半空中：在戰場上空盤旋（影子跟著移動）
        const u = this.modeT * 2, tx = Math.sin(u * 0.35) * 300, ty = -150 + Math.sin(u * 0.7) * 110, k = Math.min(1, dt * 1.6) // v3：盤旋速度 200%
        b.x += (tx - b.x) * k; b.y += (ty - b.y) * k; b.a = turnTo(b.a, Math.atan2(ty - b.y + Math.cos(u * 0.7) * 40, tx - b.x + Math.cos(u * 0.35) * 60), 4 * dt)
        this.cd.met -= dt; this.cd.dive -= dt
        if (this.cd.met <= 0 && T.length) {
            this.cd.met = 0.8
            const n = clamp(Math.ceil(T.length / 6), 2, 8)
            for (let i = 0; i < n; i++) { const p = this.pick(T); this.tg(0, p.x + (this.rnd() - 0.5) * 160, p.y + (this.rnd() - 0.5) * 110, 105, 1.5, this.dm('meteor'), { n: 'met' }) }
        }
        if (this.cd.dive <= 0 && T.length) {
            this.cd.dive = 5.5
            const p = this.pick(T), a = (this.rnd() < 0.5 ? 0 : Math.PI) + (this.rnd() - 0.5) * 0.9, L = D.R * 2.3, x0 = p.x - Math.cos(a) * L / 2, y0 = p.y - Math.sin(a) * L / 2 * D.YS // 俯衝：大致橫向掃過戰場
            this.tg(2, x0, y0, 0, 2, this.dm('dive'), { a: +a.toFixed(3), len: L, w: 120, n: 'dive', le: 1 }) // v3：俯衝＝即死招式（預警 2 秒不縮；翻滾的無敵躲得掉）; this.diveAt = this.t + 2; this.diveT = this.t + 3.6 // 俯衝通過的 1.6 秒內近戰也打得到
        }
        // 鎮龍弩
        const need = this.bzN
        for (let i = 0; i < 4; i++) {
            if (this.bz[i] >= 1) continue
            let c = 0; const who = []
            for (const p of T) if (ed(p.x, p.y, D.BZ[i][0], D.BZ[i][1]) < D.BZR) { c++; who.push(p) }
            if (c >= need) { this.bz[i] = Math.min(1, this.bz[i] + dt / C.bzSec); for (const p of who) p.bzS += dt; if (this.bz[i] >= 1) { this.emit('bzf', i); if (!this.bzW) this.bzW = this.t + C.bzWin } }
            else this.bz[i] = Math.max(0, this.bz[i] - dt * 0.05)
        }
        if (this.bz.filter((v) => v >= 1).length >= (this.bzK || 4)) return this.crash()
        if (this.bzW && this.t >= this.bzW) { this.bz = [0, 0, 0, 0]; this.bzW = 0; this.emit('bzx') } // 沒趕上：鎖鏈鬆脫，全部重來
        if (this.modeT >= this.airMax) { this.setMode('j'); this.bz = [0, 0, 0, 0]; this.bzW = 0; this.jFrom = [b.x, b.y]; this.tel.judge++; this.emit('judge', 4, C.dmg.judge, 1) }
    }
    judgeTick() { // 審判：飛到崖邊上空蓄力（月石柱的影子才對得上）；結束後在崖邊落地
        const b = this.b, u = clamp(this.modeT / 2.5, 0, 1), k = u * u * (3 - 2 * u)
        b.x = this.jFrom[0] + (D.boss[0] - this.jFrom[0]) * k; b.y = this.jFrom[1] + (D.boss[1] - this.jFrom[1]) * k; if (u >= 1) b.a = Math.PI / 2
        if (this.modeT >= 7) { this.setMode('g'); this.modeT = this.C.ground2 - 8; this.emit('land', 0); this.act('roar', 1.6) } // 沒拉下來：護鱗還在，落地 8 秒後再升空
    }
    crash() {
        const b = this.b; [b.x, b.y] = this.clampB(b.x, b.y)
        this.setMode('c'); this.bz = [0, 0, 0, 0]; this.bzW = 0; this.crashN = (this.crashN || 0) + 1; this.W.cr = 1
        this.vu = 1; this.vuT = this.t + this.C.vuCrash; this.emit('crash', this.C.vuCrash); this.act('hurt', this.C.vuCrash)
    }
    finish(res) {
        this.st = res === 'win' ? ST.WIN : ST.FAIL; this.hp = Math.max(0, this.hp); this.res = res; this.endAt = this.t
        this.cl = null; this.act(res === 'win' ? 'dead' : 'fly', 99); if (res === 'win') this.b.a = Math.PI / 2
        this.emit('end', res, this.last == null ? -1 : this.last)
    }

    // ── 快照（送給所有人的同一份）。pl：每人 [位置代號, x, y, 方向＋旗標×8, 生命%]
    snapshot() {
        this.post()
        const pl = []
        for (const p of this.pl.values()) { if (!this.on(p)) continue; pl.push(p.s, Math.round(p.x), Math.round(p.y), p.d | ((p.fl & 3) << 3) | (p.dead ? 32 : 0) | (p.away ? 64 : 0), p.dead ? Math.round(clamp((this.t - p.dnAt) / this.C.revSec, 0, 1) * 100) : p.hp) }
        const s = {
            q: ++this.q, st: this.st, t: +this.t.toFixed(2), hp: Math.max(0, Math.round(this.hp)), mx: Math.round(this.mx), ph: this.ph, m: this.mode, mt: +this.modeT.toFixed(1),
            pt: [Math.round(this.pt[1] * 1000), Math.round(this.pt[2] * 1000), Math.round(this.pt[3] * 1000)], pl, ev: this.ev,
            b: [Math.round(this.b.x), Math.round(this.b.y), dir8(this.b.a), this.b.act, +(this.t - this.b.at).toFixed(2), +((this.b.dur || 0)).toFixed(2), this.b.tgt] // 古龍：位置、8 方向、動作、動作已經進行幾秒、動作長度、目標
        }
        if (this.mode === 'a') { s.bz = this.bz.map((v) => Math.round(v * 100)); s.bw = this.bzW ? +(this.bzW - this.t).toFixed(1) : 0; s.bn = this.bzN; s.bk = this.bzK || 4; s.am = this.airMax }
        s.lm = this.C.limit; s.wv = [this.wave, +this.waveT0.toFixed(1), this.C.wave] // 整個活動的時限；第幾次討伐、從第幾秒開始、每次多久
        if (this.cl) { // 龍焰對抗：[編號, 0 蓄力／1 對抗, 剩幾秒, 進度, 門檻, 人數]；cp＝每個人被採計的次數 [位置, 次數, …]
            const L = this.cl; s.cl = [L.id, L.ph, +Math.max(0, (L.ph ? L.t0 + L.dur : L.t0) - this.t).toFixed(1), L.prog, L.need, L.n]
            if (L.ph) { s.cp = []; for (const p of this.pl.values()) if (p.ckId === L.id && p.ckC > 0) s.cp.push(p.s, p.ckC) }
        }
        if (this.vuT > this.t) s.vu = [this.vu, +(this.vuT - this.t).toFixed(1)]
        s.wk = [this.wkNow(), this.wk, +Math.max(0, this.wkSh - this.t).toFixed(1)] // [現在打得到的地方（−1＝全身保護）, 弱點在哪, 切換還剩幾秒]
        if (this.rs) { const L = this.rs; s.rs = [L.id, +Math.max(0, L.t1 - this.t).toFixed(1), L.need, L.p.map((q) => [q[0], Math.round(q[1] * 100)])] }
        if (this.st === ST.FIGHT && this.floorHp() > 0 && this.hp - this.floorHp() < this.mx * 0.004) s.gt = 1 // 卡在生命門檻：要先破解這個階段的機制
        s.fr = this.C.frost ? 1 : 0; s.rv = this.C.revSec
        if (this.heartT > this.t) s.ht = +(this.heartT - this.t).toFixed(1)
        return s
    }
    roster() { const a = []; for (const p of this.pl.values()) a.push([p.s, p.name, p.cls, p.skin, p.lv, p.party]); return a }

    // ── 結算：貢獻分數與等級（PLAN-006〈6.8〉）。輸出以全場平均為 1、上限 3；機制、救援、守護不看裝備
    result() {
        const C = this.C, dur = Math.max(1, this.endAt ?? this.t), all = [...this.pl.values()]
        const need = Math.min(180, dur * 0.6)
        const cand = all.filter((p) => p.act >= need)
        const mean = (f) => { const v = cand.map(f); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0 }
        const mD = mean((p) => p.dmg) || 1
        const rows = all.map((p) => {
            const sD = Math.min(3, p.dmg / mD), sM = Math.min(3, p.bzS / 8 + p.rsS / 8 + (p.part + p.heart) / mD + (p.clS || 0) / (C.clash.per * C.clash.dur)), sR = Math.max(0, 1.5 - p.downs * 0.5), sG = Math.min(1, p.kills / 60), sP = Math.min(1, p.act / dur)
            const any = p.dmg > 0 || p.bzS > 0 || p.rsS > 0 || p.kills > 0 || p.clS > 0
            return { slot: p.s, uid: p.uid, name: p.name, ok: p.act >= need && any, sc: +(sD + sM + sR + sG + sP).toFixed(3), sD, sM, sR, dmg: Math.round(p.dmg), part: Math.round(p.part), heart: Math.round(p.heart), bz: +p.bzS.toFixed(1), rs: +p.rsS.toFixed(1), res: 0, imm: Math.round(p.imm), er: p.erMx, dth: p.dth, deadT: Math.round(p.deadT), heal: p.heal, cls: p.cls, lv: p.lv, cl: p.clS | 0, kills: p.kills, act: Math.round(p.act), downs: p.downs, late: p.late, over: Math.round(p.over), pots: this.potsOf(p) }
        })
        const ok = rows.filter((r) => r.ok).sort((a, b) => b.sc - a.sc)
        const top = (f, min) => { let b = null; for (const r of ok) if (f(r) > min && (!b || f(r) > f(b))) b = r; return b ? b.slot : -1 }
        // 不倒者（titles.res）：全程參戰、倒地最少（最多一次；同樣次數取貢獻高的）——v3 取消隊友救援
        const titles = { dmg: top((r) => r.dmg, 0), mech: top((r) => r.sM, 0), res: (() => { let b = null; for (const r of ok) if (r.act >= dur * 0.8 && r.dmg > 0 && (!b || r.downs < b.downs)) b = r; return b && b.downs <= 1 ? b.slot : -1 })(), last: this.res === 'win' && this.last != null ? this.last : -1 }
        const med = ok.length ? ok[Math.floor((ok.length - 1) / 2)].sc : 0, heroN = Math.ceil(ok.length * 0.2)
        ok.forEach((r, i) => { r.tier = i < heroN || r.slot === titles.dmg || r.slot === titles.mech || r.slot === titles.res ? 3 : r.sc >= med ? 2 : 1 })
        for (const r of rows) if (!r.ok) r.tier = 0
        return { res: this.res, wave: this.wave, t: Math.round(dur), n0: this.n0 | 0, n: all.length, hp: Math.round(this.hp), mx: Math.round(this.mx), ph: this.ph, phT: this.phT, brk: this.brk.slice(), crash: this.crashN | 0, clash: [this.clOk | 0, this.clBad | 0], titles, rows, curve: this.nCurve, flags: this.flags, wipes: this.wipes | 0, rsn: [this.rsOk | 0, this.rsBad | 0], tel: this.telOut(rows) }
    }
    // 營運紀錄（不含玩家名稱；跟著結果存進 wb_events.result）
    telOut(rows) {
        const T = this.tel, R = (v) => Math.round(v), q = (v, f) => v.length ? v[Math.min(v.length - 1, Math.floor((v.length - 1) * f))] : 0
        const act = rows.filter((r) => r.act > 30), dps = act.map((r) => R(r.dmg / Math.max(1, r.act - r.deadT))).sort((a, b) => a - b), lv = act.map((r) => r.lv | 0).sort((a, b) => a - b)
        const cls = {}; for (const r of act) { const c = cls[r.cls] || (cls[r.cls] = { n: 0, dmg: 0, imm: 0, heal: 0, mech: 0, downs: 0 }); c.n++; c.dmg += r.dmg; c.imm += r.imm; c.heal += r.heal; c.mech += R(r.bz + r.rs + r.cl / 10); c.downs += r.downs }
        const erMax = [0, 0, 0, 0, 0, 0, 0]; for (const r of act) erMax[clamp(r.er | 0, 0, 6)]++
        return { v: 3, ph: T.ph.slice(1).map(R), seal: R(T.seal), open: T.open.map(R), zd: T.zd.map(R), imm: T.imm.map(R), gate: R(T.gate),
            mech: { rs: [this.rsOk | 0, this.rsBad | 0], bz: [this.crashN | 0, T.judge | 0], cl: [this.clOk | 0, this.clBad | 0] },
            dth: { n: T.dth.reduce((a, b) => a + b, 0), er: T.dth[1], le: T.dth[2], hp: T.dth[3], unk: T.dth[0] }, erAtDeath: T.erD, erMax, wipes: this.wipes | 0,
            deadT: R(T.deadT), actT: R(act.reduce((a, r) => a + r.act, 0)), dps: [q(dps, 0.1), q(dps, 0.5), q(dps, 0.9), dps.length ? dps[dps.length - 1] : 0], lv: [lv[0] | 0, q(lv, 0.5), lv.length ? lv[lv.length - 1] : 0], cls, frost: this.flags.filter((f) => f.kind === 'pot_frost').length }
    }
}
