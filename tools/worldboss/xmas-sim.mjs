// 聖誕節限定世界 BOSS「黑化聖誕老人——煤心・尼古拉斯」的伺服器端模擬（純邏輯，不碰網路與資料庫）。
// 對外介面和 wb-sim.mjs 的 WbSim 完全相同（wb-server.mjs 依場次設定的 boss 選用），同步、簽章、名單、反作弊都沿用；戰鬥本身是另一套：
//   三個階段（壞孩子名單 → 平安夜的鐘聲 → 永夜煤心）、禮物轟炸、雪橇衝鋒的車道、鎖鏈鈴鐺橫掃、點名、把人包成冰封禮物（隊友靠近解救）、
//   煤炭雨的棋盤，以及需要全場合作的「永夜煤暴／平安夜鐘聲」（四座鐘各要夠多人同時站上去敲響）。
// 伺服器決定：生命、階段、出招、鐘、誰被冰封與解救、倒地救援、勝負、每個人的貢獻。尼古拉斯從頭到尾都打得到：不鎖血、不無敵、傷害沒有上限倍率以外的限制。
// 用戶端只送自己的狀態（位置、生命、累計傷害…），伺服器在上限內採用；招式有沒有打中自己由各自的用戶端依預警判定（形狀定義在 src/xmasdef.js，兩邊同一份）。
import fs from 'node:fs'
{
    const here = (f) => new URL(f, import.meta.url), load = (n) => new Function(fs.readFileSync(fs.existsSync(here('./' + n)) ? here('./' + n) : here('../../src/' + n), 'utf8'))() // VPS：檔案放同一層
    if (!globalThis.OL_WBDEF) load('wbdef.js')
    if (!globalThis.OL_XMASDEF) load('xmasdef.js')
}
const { D, ed, dir8, dirAng, gAng } = globalThis.OL_WBDEF
const { X } = globalThis.OL_XMASDEF
const ST = D.ST, TAU = Math.PI * 2
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)
const turnTo = (a, b, m) => { let d = Math.atan2(Math.sin(b - a), Math.cos(b - a)); d = clamp(d, -m, m); return a + d }
const ACT = (n) => X.ACT.indexOf(n)

// 候選數值（最終由創辦人驗收；正式值可以放資料庫 xmas 設定的 boss.sim：xPerHp、x: { … } 會蓋過這裡）
export const XSIM_DEF = {
    gather: 300, intro: 25, limit: 900, late: 600, cap: 50, // 一場＝集結 5 分鐘＋登場＋15 分鐘內單次討伐（沒有古龍 v2 的多輪）
    // 生命＝perHp × hpN × (max(minN, 人數) ÷ hpN)^hpExp（和古龍同一條式子；hpN／hpExp／minN 跟著場次設定）。
    //   基準：約 20 名正常裝備的玩家（實測平均每人每秒約 1640）認真打 8～11 分鐘 → 20 人 1800 萬
    // 2026-12-22 創辦人：生命＝hp12 × 計入人數 ÷ 12（和古龍同一個人數原則；計入規則見 wb-sim.mjs）。hp12＝1080 萬（每人 90 萬，沿用原本 20 人 1800 萬的每人份）：
    //   真人實測平均每人每秒約 1700，加上敲鐘成功的易傷，預估 8～10 分鐘；完全不敲鐘約 10～11 分鐘（時限 15 分鐘）。資料庫可用 boss.sim.xHp12 覆蓋。
    hp12: 10800000,
    phK: [1, 0.6, 1, 1.3], // 階段傷害倍率（[_, 第一, 第二, 第三階段]）：由低到高。永夜煤暴（敲鐘失敗的代價）與拆禮物不跟著放大
    perHp: 900000, hpN: 20, hpExp: 0.5, minN: 10,
    ph2: 0.7, ph3: 0.35,
    spd: 120, spd3: 144, reach: 250, chase: 2.8, tgtMin: 6, tgtMax: 10, turn: 3.4,
    gcd: 1.6, gcd3k: 0.75,           // 兩招之間的空檔（第三階段 ×0.75）
    cd0: { sweep: 6, gift: 7, list: 13, wrap: 9, lane: 5, chk: 7, leap: 5 },
    cdk: { sweep: 9, gift: 16, list: 20, wrap: 27, lane: 31, chk: 25, leap: 10 },
    trans: 6.5,                      // 轉階段：回到舞台中央（最多 2 秒）＋演出
    // 永夜煤暴／平安夜鐘聲：第二階段起每 stormEvery 秒一次。詠唱 stormDur 秒內，每座鐘要 max(1, ceil(人數 ÷ bellPer)) 人同時站滿 bellSec 秒才敲響；
    //   敲響的鐘撐起聖光（擋下煤暴）；全部敲響（人數不到 4 人時＝人數座）→ 煤暴被震散、尼古拉斯跪地暈眩 stunDur 秒、受到的傷害 ×vuK。
    //   沒有全部敲響：聖光以外的人受到 dmg.storm，他進入「煤心狂怒」enrDur 秒（出招間隔 ×enrK）——有代價，但不會滅團卡關
    stormFirst: 5, stormEvery: 72, stormLead: 1.3, stormDur: 15, bellSec: 3, bellPer: 10, stunDur: 10, vuK: 2, enrDur: 20, enrK: 0.72,
    markSec: 3.0, wrapSec: 2.6, wrapR: 95, thawSec: 2, thawR: 84, thawAuto: 7, thawSolo: 3.5,
    // 傷害＝佔玩家最大生命的百分比（第二階段的基準值；和古龍同一套 wbHurt）。storm＝敲鐘失敗的煤暴、thaw＝沒人來拆的冰封禮物，不隨階段放大。
    dmg: { slam: 24, sweep: 18, sweep2: 18, gift: 20, coal: 20, lane: 32, chk: 20, leap: 30, storm: 70, thaw: 10 },
    revSec: 3, revR: 72, revHp: 0.3, campAfter: 12,
    awaySec: 90, killRate: 3,
    burst: 2.5, capK: 4, capFloor: 400, capMax: 20000, // 每人每秒傷害上限＝全場中位數 × capK（和古龍同一套）
    botDps: 1500                     // 演練同伴（Beta 測試場）每位每秒的輸出：接近一位真實玩家，1 人＋24 位同伴大約打 9～10 分鐘
}
const POTS = ['pot_r', 'pot_o', 'pot_w']

export class XmasSim {
    constructor(cfg = {}, rand = Math.random) {
        // 場次設定是「古龍的 sim 設定 ∪ 聖誕的排程」：只採用排程與人數曲線的欄位，古龍的 perHp 等數值一律不看；聖誕自己的數值放 xPerHp 與 x: { … }
        const keep = {}; for (const k of ['gather', 'intro', 'limit', 'late', 'cap', 'bots', 'minN', 'hpN', 'hpExp']) if (cfg[k] != null) keep[k] = cfg[k]
        const x = cfg.xm === 1 ? cfg : (cfg.x && typeof cfg.x === 'object' ? cfg.x : {}) // xm：存檔點裡已經是完整設定
        this.C = { ...XSIM_DEF, ...x, ...(cfg.xm === 1 ? {} : keep), xm: 1, boss: 'xmas', dmg: { ...XSIM_DEF.dmg, ...(x.dmg || {}) }, cd0: { ...XSIM_DEF.cd0, ...(x.cd0 || {}) }, cdk: { ...XSIM_DEF.cdk, ...(x.cdk || {}) } }
        if (cfg.xm !== 1 && +cfg.xHp12 > 0) this.C.hp12 = +cfg.xHp12; else if (cfg.xm !== 1 && +cfg.xPerHp > 0) this.C.hp12 = +cfg.xPerHp * 12 // xPerHp：每人份（Beta 測試場調小血量用）
        if (cfg.xm !== 1 && +cfg.xBotDps > 0) this.C.botDps = +cfg.xBotDps
        this.rnd = rand
        this.st = ST.GATHER; this.t = -(this.C.gather + this.C.intro)
        this.hp = 1; this.mx = 1; this.ph = 0; this.mode = 'g'  // mode：g 一般　r 轉階段　s 永夜煤暴詠唱中　c 被鐘聲震暈
        this.modeT = 0; this.gcdT = 3; this.patT = 0; this.cd = { ...this.C.cd0 }
        this.bl = [0, 0, 0, 0]; this.bn = 1; this.bk = 4; this.stormT = 1e9; this.stormN = 0; this.stormOk = 0
        this.vuT = -1e9; this.enrT = -1e9; this.phWant = 0
        this.b = { x: X.HOME[0], y: X.HOME[1], a: Math.PI / 2, act: 0, at: 0, dur: 1, busy: 0, tgt: -1, tgtT: 0, chaseT: 0 }
        this.pl = new Map(); this.ev = []; this.ei = 0; this.q = 0; this.pend = []
        this.last = null; this.res = null; this.endT = 0; this.phT = [0, 0, 0, 0]; this.flags = []
        this.nCurve = []; this.curveT = 0
    }
    // ── 存檔點（服務重啟後接回同一場）：全部是純資料
    dump() { const o = {}; for (const k of Object.keys(this)) if (k !== 'rnd' && k !== 'pl') o[k] = this[k]; o.pl = [...this.pl.values()]; return o }
    static load(o, wall, rand = Math.random) {
        const s = new XmasSim(o.C, rand), d = wall - (o.wall || 0)
        for (const k of Object.keys(o)) if (k !== 'pl') s[k] = o[k]
        s.pl = new Map(o.pl.map((p) => [p.s, p])); s.wall = wall
        for (const p of s.pl.values()) { p.seen = wall; p.actAt = (p.actAt || 0) + d; if (p.capT != null) p.capT = wall }
        return s
    }
    emit(kind, ...a) { const v = [++this.ei, +this.t.toFixed(2), kind, ...a]; this.ev.push(v); return v }
    tg(shape, x, y, R, life, dmg, o) { return this.emit('tg', shape, Math.round(x), Math.round(y), Math.round(R), +life.toFixed(2), dmg, o || 0) }
    later(sec, k, a) { this.pend.push({ at: this.t + sec, k, a: a || null }) }

    join(slot, info) {
        let p = this.pl.get(slot)
        if (!p) {
            p = { s: slot, x: X.CAMP[0], y: X.CAMP[1], d: 0, fl: 0, hp: 100, sq: -1, ep: 0, seen: -1e9, actAt: -1e9, dc: [0, 0, 0, 0, 0], kc: 0, capT: null, dead: false, dnAt: 0, rv: 0, rvBy: -1, away: false,
                fz: false, fzT: 0, th: 0, dmg: 0, raw: 0, bzS: 0, bell: 0, res: 0, kills: 0, act: 0, downs: 0, froze: 0, over: 0, at: this.t, late: false }
            this.pl.set(slot, p)
            if (this.st === ST.FIGHT) p.late = true // 中途加入：第一次打中他時才計入生命（count）
        }
        Object.assign(p, { name: info.name || '', cls: info.cls || 'knight', skin: info.skin || '', lv: info.lv | 0, cap: p.cap || this.capNow || this.C.capMax / 2, party: info.party || 0, uid: info.uid })
        return p
    }
    get n() { let n = 0; for (const p of this.pl.values()) if (this.on(p)) n++; return n }
    on(p) { return this.wall - p.seen < 8 }
    alive(p) { return this.on(p) && !p.dead && !p.away }
    free(p) { return this.alive(p) && !p.fz }      // 站著、沒有被冰封：會被當成目標、能敲鐘、能救人

    // 玩家封包（和古龍同一個格式）：[序號, x, y, 方向, 旗標, 生命%, [累計傷害…], 小怪累計擊殺, 施放代號, 這次載入的代號, 藥水]
    //   旗標：1 移動中　2 攻擊中　4 倒地　16 暫離　32 要求退回營地
    input(slot, a, wall) {
        const p = this.pl.get(slot); if (!p || !Array.isArray(a)) return false
        const sq = +a[0] || 0; if (!(sq > p.sq)) return false; p.sq = sq
        const sum = (v) => { let s = 0; if (Array.isArray(v)) for (let i = 0; i < 5; i++) s += Math.max(0, Math.floor(+v[i] || 0)); return s } // 只有一個目標（尼古拉斯）：五格加總
        const ep = a[9] | 0
        if (ep !== p.ep) { const pb = p.potB || (p.potB = {}); for (const k in p.potC || {}) pb[k] = (pb[k] || 0) + p.potC[k]; p.potC = {}; p.ep = ep; p.capT = null; p.dc = [sum(a[6]), 0, 0, 0, 0]; p.kc = Math.max(0, a[7] | 0) } // 重新整理頁面：累計值從頭算，第一份只當起點
        const x = clamp(+a[1] || 0, -X.R - 40, X.R + 40), y = clamp(+a[2] || 0, -X.R * D.YS - 60, X.R * D.YS + 60), fl = a[4] | 0
        const moved = Math.abs(x - p.x) + Math.abs(y - p.y) > 2 || (fl & 3)
        const dtIn = p.capT == null ? 0 : clamp(wall - p.capT, 0, 3); p.capT = wall
        if (a[10] && typeof a[10] === 'object') { const pc = p.potC || (p.potC = {}); for (const k of POTS) { const v = Math.min(999, Math.max(0, a[10][k] | 0)); if (v > (pc[k] || 0)) pc[k] = v } }
        if (!p.fz) { p.x = x; p.y = y } // 冰封中：位置釘在原地（用戶端也動不了）
        p.d = (a[3] | 0) & 7; p.fl = fl; p.hp = clamp(a[5] | 0, 0, 100); p.seen = wall
        if (moved) p.actAt = wall
        p.away = !!(fl & 16) || wall - p.actAt > this.C.awaySec
        if (this.st !== ST.FIGHT) { p.dc[0] = Math.max(p.dc[0], sum(a[6])); p.kc = Math.max(p.kc, a[7] | 0); return true } // 開戰前的數字只當起點
        const dead = !!(fl & 4)
        if (dead && !p.dead && !p.fz && this.t - (p.rvAt ?? -9) > 2) { p.dead = true; p.dnAt = this.t; p.rv = 0; p.downs++; this.emit('dn', slot) }
        else if (!dead && p.dead) p.dead = false
        if (p.dead && (fl & 32) && this.t - p.dnAt >= this.C.campAfter) this.revive(p, -1)
        // 傷害：累計值的差額，在上限內採用（封包掉了不會少算，重送不會多算）；倒地、冰封中的不採計
        if (Array.isArray(a[6])) {
            const c = sum(a[6]); let d = c - p.dc[0]
            if (d > 0) {
                p.dc[0] = c
                if (!p.dead && !p.fz) {
                    const bmax = p.cap * this.C.burst; let budget = Math.min(p.cap * (dtIn * 1.5) + (p.bud || 0), bmax + p.cap * dtIn * 1.5)
                    if (d > budget) { p.over += d - budget; d = budget }
                    if (d > 0) { p.raw += d; this.hit(p, d) }
                    p.bud = Math.min(bmax, Math.max(0, budget - d))
                    if (p.over > p.cap * 20 && !p.flagged) { p.flagged = true; this.flags.push({ slot, uid: p.uid, kind: 'dmg_over', over: Math.round(p.over), cap: p.cap, t: Math.round(this.t) }) }
                }
            }
        }
        { const k = a[7] | 0; if (k > p.kc) { p.killB = Math.min(30, (p.killB ?? 10) + dtIn * this.C.killRate); const d = Math.min(k - p.kc, Math.floor(p.killB)); p.killB -= d; p.kills += d; p.kc = k } }
        if (a[8]) this.emit('fx', slot, a[8] | 0)
        return true
    }
    hit(p, d) {
        if (this.hp <= 0 || this.st !== ST.FIGHT) return
        if (this.vuT > this.t) d *= this.C.vuK // 被鐘聲震暈：易傷
        if (!p.cnt) this.count(p)
        p.dmg += d; p.thr = (p.thr || 0) + d
        this.hp -= d; this.last = p.s
    }
    revive(p, by) {
        p.dead = false; p.rv = 0; p.rvAt = this.t
        if (by >= 0) this.credit(by)
        this.emit('rev', p.s, by, by < 0 ? 1 : 0)
    }
    credit(by) { const r = this.pl.get(by); if (r && this.t - (r.resAt ?? -99) >= 4) { r.res++; r.resAt = this.t } } // 救援的貢獻：同一個人每 4 秒最多算一次
    potsOf(p) { const o = {}; let any = false; for (const k of POTS) { const v = ((p.potB || {})[k] || 0) + ((p.potC || {})[k] || 0); if (v > 0) { o[k] = v; any = true } } return any ? o : undefined }
    hpFor(n) { return Math.round(this.C.hp12 * Math.max(1, n) / 12) }
    dm(k) { return Math.max(1, Math.round(this.C.dmg[k] * (this.C.phK[this.ph] || 1))) }
    count(p) { if (p.cnt) return; p.cnt = true; this.nHp = (this.nHp || 0) + 1; const nm = this.hpFor(this.nHp); if (nm > this.mx) { const f = this.mx > 0 ? Math.max(0, this.hp) / this.mx : 1; this.hp += (nm - this.mx) * f; this.mx = nm } }
    start() {
        this.nHp = 0; for (const p of this.pl.values()) { p.cnt = this.on(p); if (p.cnt) this.nHp++ }
        this.mx = this.hp = this.hpFor(this.nHp); this.n0 = this.n
        this.st = ST.INTRO; this.t = -this.C.intro; this.emit('intro', this.C.intro)
    }
    step(dt, wall) {
        this.wall = wall
        if (this.st === ST.GATHER) { this.t += dt; if (this.t >= -this.C.intro) this.start(); return }
        if (this.st === ST.INTRO) { this.t += dt; if (this.t >= 0) { this.t = 0; this.st = ST.FIGHT; this.ph = 1; this.phT[1] = 0; this.emit('ph', 1); this.gcdT = 2.5 } return }
        if (this.st !== ST.FIGHT) { this.endT += dt; return }
        this.t += dt
        if ((this.capT2 = (this.capT2 || 0) - dt) <= 0) this.recap()
        if ((this.thrT = (this.thrT || 0) - dt) <= 0) { this.thrT = 1; for (const p of this.pl.values()) if (p.thr) p.thr *= 0.85 }
        if ((this.curveT -= dt) <= 0) { this.curveT = 15; this.nCurve.push([Math.round(this.t), this.n]) }
        for (let i = this.ev.length - 1; i >= 0; i--) if (this.t - this.ev[i][1] > 4) this.ev.splice(i, 1)
        const C = this.C
        // 在場與有行動的時間、倒地救援、冰封解救
        let nFree = 0; for (const p of this.pl.values()) if (this.free(p)) nFree++
        for (const p of this.pl.values()) {
            if (!this.on(p)) continue
            if (!p.away && !p.dead) p.act += dt
            if (p.dead) {
                let by = -1
                for (const o of this.pl.values()) if (o !== p && this.free(o) && ed(o.x, o.y, p.x, p.y) < C.revR) { by = o.s; break }
                if (by >= 0) { p.rv += dt; p.rvBy = by; if (p.rv >= C.revSec) this.revive(p, by) } else p.rv = Math.max(0, p.rv - dt * 2)
            } else if (p.fz) {
                p.fzT += dt
                let by = -1
                for (const o of this.pl.values()) if (o !== p && this.free(o) && ed(o.x, o.y, p.x, p.y) < C.thawR) { by = o.s; break }
                if (by >= 0) { p.th += dt; if (p.th >= C.thawSec) this.thaw(p, by) } else p.th = Math.max(0, p.th - dt)
                if (p.fz && p.fzT >= (nFree < 1 ? C.thawSolo : C.thawAuto)) this.thaw(p, -1) // 沒有人來：自己掙脫，但會受傷
            }
        }
        if (this.hp <= 0) return this.finish('win')
        if (this.t >= C.limit) return this.finish('fail')
        for (let i = this.pend.length - 1; i >= 0; i--) if (this.t >= this.pend[i].at) { const q = this.pend.splice(i, 1)[0]; this.due(q) }
        // 階段：生命到了就記下來，等他手上的招式（或煤暴、暈眩）結束才轉——不會把正在進行的機制吃掉，也不鎖血
        const f = this.hp / this.mx
        if (this.ph === 1 && f <= C.ph2) this.phWant = 2
        if (this.ph === 2 && f <= C.ph3) this.phWant = 3
        this.modeT += dt
        if (this.mode === 'r') this.retTick()
        else if (this.mode === 's') this.stormTick(dt)
        else if (this.mode === 'c') { if (this.modeT >= C.stunDur) { this.mode = 'g'; this.modeT = 0; this.gcdT = 1.6; this.act('cast', 1.3) } }
        else this.ground(dt)
        this.post()
    }
    recap() {
        this.capT2 = 5
        const C = this.C, v = []
        for (const p of this.pl.values()) if (p.act > 10 && p.raw > 0) v.push(p.raw / p.act)
        v.sort((a, b) => a - b)
        const med = v.length >= 3 && this.t > 20 ? v[Math.floor((v.length - 1) / 2)] : C.capMax / 2 / C.capK
        const cap = clamp(med * C.capK, C.capFloor, C.capMax)
        this.capNow = cap
        for (const p of this.pl.values()) p.cap = cap
    }
    // ── 動作與移動
    act(name, dur, busy) { const b = this.b; b.act = ACT(name); b.at = this.t; b.dur = dur; b.busy = this.t + (busy ?? dur) }
    face(x, y) { this.b.a = dirAng(dir8(Math.atan2(y - this.b.y, x - this.b.x))) } // 出招前轉向目標：鎖在 8 方向（畫面與判定一致）
    clampB(x, y) {
        const R = X.BB, d = Math.hypot(x, y / D.YS); if (d > R) { x *= R / d; y *= R / d }
        for (const o of X.OBS) { const dx = x - o[0], dy = (y - o[1]) / D.YS, dd = Math.hypot(dx, dy), m = o[2] + X.BR + 60; if (dd < m && dd > 0.01) { x = o[0] + dx / dd * m; y = o[1] + dy / dd * m * D.YS } }
        return [x, y]
    }
    jumpTo(x, y, t0, t1) { this.jump = { x0: this.b.x, y0: this.b.y, x1: x, y1: y, t0: this.t + t0, t1: this.t + t1 } }
    post() { const J = this.jump; if (!J) return; const u = clamp((this.t - J.t0) / (J.t1 - J.t0), 0, 1); if (this.t >= J.t0) { this.b.x = J.x0 + (J.x1 - J.x0) * u; this.b.y = J.y0 + (J.y1 - J.y0) * u } if (u >= 1) this.jump = null }
    // 轉階段：走回舞台中央，在那裡演出（第二階段：煤袋裂開、鐘聲響起；第三階段：永夜降臨），之後重新追人
    trans(ph) {
        const b = this.b, far = ed(b.x, b.y, X.HOME[0], X.HOME[1]), mv = clamp(far / 420, 0.5, 2)
        this.ph = ph; this.phT[ph] = Math.round(this.t); this.phWant = 0; this.emit('ph', ph)
        this.mode = 'r'; this.modeT = 0; this.trT = mv; this.trPh = ph
        this.act('leap', mv); this.jumpTo(X.HOME[0], X.HOME[1], 0, mv); this.emit('tr', ph, +mv.toFixed(2), this.C.trans)
    }
    retTick() {
        const b = this.b, C = this.C
        if (this.modeT < this.trT) return
        if (b.act === ACT('leap')) { b.a = Math.PI / 2; this.act('cast', C.trans - this.trT) }
        if (this.modeT >= C.trans) {
            this.mode = 'g'; this.modeT = 0; this.gcdT = 1.4; b.tgtT = 0; this.patT = this.t + 1
            if (this.trPh === 2) this.stormT = C.stormFirst             // 第二階段：一開始就是第一次永夜煤暴（教大家敲鐘）
            if (this.trPh === 3) { this.stormT = Math.max(this.stormT, 18); this.cd.chk = 3; this.cd.lane = Math.max(this.cd.lane, 12) }
        }
    }
    targets() { const a = []; for (const p of this.pl.values()) if (this.free(p)) a.push(p); return a }
    pick(a) { return a[Math.floor(this.rnd() * a.length)] }
    // 點名類的招式輪流找人：最久沒被點到的優先（同樣久的隨機）——每個人隔一陣子一定會輪到，沒有「躲著就永遠沒事」的位置
    pickOld(a, n) { const v = a.map((p) => [p.mkT ?? -1e9 + this.rnd(), p]).sort((x, y) => x[0] - y[0]).slice(0, n).map((q) => q[1]); for (const p of v) p.mkT = this.t + this.rnd(); return v }
    pickN(a, n) { const v = a.slice(), out = []; while (v.length && out.length < n) out.push(v.splice(Math.floor(this.rnd() * v.length), 1)[0]); return out }
    // 目標：仇恨最高的人五成半、離他最遠的人兩成，其餘隨機——輸出最高的人要學會被追，躲在角落的人也會被找上
    aim(T) {
        const b = this.b, cur = this.pl.get(b.tgt)
        if (cur && this.free(cur) && this.t < b.tgtT) return cur
        let best = null; for (const p of T) if (!best || (p.thr || 0) > (best.thr || 0)) best = p
        let far = null, fd = 0; for (const q of T) { const d = ed(q.x, q.y, b.x, b.y); if (d > fd) { fd = d; far = q } }
        const r = this.rnd(), p = r < 0.55 && best ? best : r < 0.75 && far ? far : this.pick(T)
        b.tgt = p.s; b.tgtT = this.t + this.C.tgtMin + this.rnd() * (this.C.tgtMax - this.C.tgtMin); b.chaseT = 0
        return p
    }
    // ── 一般狀態：追擊、轉身、依位置與階段選招。大型圖形（禮物、車道、棋盤、點名、包裝）同一時間只有一個（patT）
    ground(dt) {
        const C = this.C, b = this.b, kk = (this.ph === 3 ? C.gcd3k : 1) * (this.enrT > this.t ? C.enrK : 1), T = this.targets()
        for (const k in this.cd) this.cd[k] -= dt
        if (this.ph >= 2) this.stormT -= dt
        if (this.t < b.busy) return
        if (this.phWant > this.ph) return this.trans(this.phWant)
        if (!T.length) { if (b.act !== 0) this.act('idle', 1, 0); return }
        if (this.ph >= 2 && this.stormT <= 0 && this.t >= this.patT) return this.stormGo(T)
        let p = this.aim(T); const d = ed(p.x, p.y, b.x, b.y)
        if ((this.gcdT -= dt) > 0) { this.walk(p, d, dt, true); return }
        let close = 0; for (const q of T) if (ed(q.x, q.y, b.x, b.y) < 300) close++
        const many = Math.max(2, T.length * 0.25), pat = this.t >= this.patT && this.stormT > 6 // 煤暴快來了就不再開新的大型圖形
        let k = null
        if (pat && this.ph === 3 && this.cd.chk <= 0) k = 'chk'
        else if (pat && this.ph >= 2 && this.cd.lane <= 0) k = 'lane'
        else if (pat && this.ph >= 2 && this.cd.wrap <= 0) k = 'wrap'
        else if (pat && this.cd.list <= 0) k = 'list'
        else if (pat && this.cd.gift <= 0) k = 'gift'
        else if (close >= many && this.cd.sweep <= 0) k = 'sweep'
        else if (d <= C.reach) k = 'slam'
        else if ((b.chaseT >= C.chase || d > 560) && this.cd.leap <= 0) k = 'leap'
        if (!k) { this.walk(p, d, dt, false); return }
        b.chaseT = 0
        this.cast(k, p, kk, T)
    }
    walk(p, d, dt, idleOk) {
        const C = this.C, b = this.b, want = Math.atan2(p.y - b.y, p.x - b.x)
        b.a = turnTo(b.a, want, C.turn * dt)
        if (d <= C.reach * 0.75) { if (b.act !== 0) this.act('idle', 1, 0); return }
        const ga = gAng(b.a), sp = (this.ph === 3 ? C.spd3 : C.spd) * (this.enrT > this.t ? 1.15 : 1) * dt, nx = b.x + Math.cos(ga) * sp, ny = b.y + Math.sin(ga) * sp * D.YS
        const d0 = Math.hypot(b.x, b.y / D.YS), d1 = Math.hypot(nx, ny / D.YS)
        if (d1 > X.BB && d1 >= d0) { if (b.act !== 0) this.act('idle', 1, 0); b.chaseT += dt; return }
        [b.x, b.y] = this.clampB(nx, ny)
        if (b.act !== 1) this.act('walk', 1, 0)
        if (!idleOk) b.chaseT += dt
    }
    cast(k, p, kk, T) {
        const C = this.C, b = this.b, bx = b.x, by = b.y, w3 = this.ph === 3 ? 0.85 : 1, ph = this.ph
        if (C.cdk[k]) this.cd[k] = C.cdk[k] * (k === 'chk' || k === 'lane' ? 1 : kk)
        this.gcdT = C.gcd * kk
        if (k === 'slam') {
            // 煤袋重擊：朝目標的扇形。第二階段起掄回身後再砸一次——正面和背後都不安全，往兩側閃
            this.face(p.x, p.y); const ga = gAng(b.a), warn = 1.0 * w3
            this.tg(1, bx, by, 340, warn, this.dm('slam'), { a: +ga.toFixed(3), w: 0.9, n: 'slam' }); this.act('slam', warn + 0.6)
            if (ph >= 2) { this.tg(1, bx, by, 340, warn + 0.85, this.dm('slam'), { a: +(ga + Math.PI).toFixed(3), w: 0.9, n: 'slam2' }); b.busy += 0.85 }
        } else if (k === 'sweep') {
            // 鎖鏈鈴鐺橫掃：以他為中心的大圈＋震退。第二階段起鈴聲往外盪開一圈（先進後出：貼身的人退出去，外圈的人等第一下過了再靠近）
            const warn = 1.25 * w3
            this.tg(0, bx, by, 330, warn, this.dm('sweep'), { n: 'sweep', kb: 190 }); this.act('sweep', warn + 0.7)
            if (ph >= 2) { this.tg(5, bx, by, 640, warn + 0.95, this.dm('sweep2'), { ri: 330, n: 'sweep2' }); b.busy += 0.6 }
        } else if (k === 'leap') {
            // 煤袋飛撲：跳向目標砸下（追不到人、或有人躲得太遠）
            this.face(p.x, p.y); const warn = 1.4 * w3, [tx, ty] = this.clampB(p.x, p.y)
            this.tg(0, tx, ty, 220, warn, this.dm('leap'), { n: 'leap', fx: Math.round(bx), fy: Math.round(by) }); this.act('leap', warn + 0.7)
            this.jumpTo(tx, ty, warn * 0.4, warn)
        } else if (k === 'gift') {
            // 禮物轟炸：禮物先落地、引信燒完才爆。第一階段：圍著他一圈的圓形（貼身或跑遠都安全）；第二階段：十字（斜角安全）；第三階段：十字＋圓
            this.face(p.x, p.y); const fuse = ph === 1 ? 2.9 : ph === 2 ? 2.7 : 2.5, pts = []
            if (ph === 1) {
                const n = 6, a0 = this.rnd() * TAU, r = 370; for (let i = 0; i < n; i++) pts.push([Math.round(bx + Math.cos(a0 + i * TAU / n) * r), Math.round(by + Math.sin(a0 + i * TAU / n) * r * D.YS)])
                for (const q of this.pickOld(T, clamp(Math.ceil(T.length / 5), 1, 5))) pts.push([Math.round(q.x), Math.round(q.y)]) // 另外幾個丟在人的腳邊
            }
            else {
                const n = ph === 2 ? 3 : 4, cand = this.pickOld(T, n + 3)
                for (const q of cand) { if (pts.length >= n) break; if (pts.every((o) => Math.abs(o[0] - q.x) > 230 && Math.abs(o[1] - q.y) > 160)) pts.push([Math.round(q.x), Math.round(q.y)]) } // 十字臂彼此錯開，斜角一定留得出安全區
                for (let g = 0; pts.length < n && g < 40; g++) { const a = this.rnd() * TAU, r = 120 + this.rnd() * 460, x = Math.round(Math.cos(a) * r), y = Math.round(Math.sin(a) * r * D.YS); if (pts.every((o) => Math.abs(o[0] - x) > 230 && Math.abs(o[1] - y) > 160)) pts.push([x, y]) }
            }
            this.emit('gift', fuse, this.dm('gift'), ph === 1 ? 0 : ph === 2 ? 1 : 2, ph === 1 ? 165 : 560, pts, 52, Math.round(bx), Math.round(by))
            this.act('throw', 1.5); this.patT = this.t + fuse + 0.4
        } else if (k === 'list') {
            // 壞孩子名單：點名幾個人，煤印跟著他們；三秒後煤塊砸在他們當時站的地方——被點名的人帶著煤印離開人群
            const n = clamp(Math.ceil(T.length / 4), 1, 10), who = this.pickOld(T, n).map((q) => q.s)
            this.face(p.x, p.y); this.emit('mark', C.markSec, who); this.act('cast', 1.7)
            this.later(C.markSec, 'coal', who); this.patT = this.t + C.markSec + 1.6
        } else if (k === 'wrap') {
            // 禮物包裝：緞帶圈跟著幾個人收緊，時間到把圈裡的人包成冰封禮物——被選中的人遠離隊友（別拖別人下水），其他人事後靠近 2 秒把他拆出來
            const n = clamp(Math.ceil(T.length / 8), 1, 6), who = this.pickN(T, n).map((q) => q.s)
            this.emit('wrap', C.wrapSec, C.wrapR, who); this.act('cast', 1.6)
            this.later(C.wrapSec, 'freeze', who); this.patT = this.t + C.wrapSec + 1.2
        } else if (k === 'lane') {
            // 雪橇衝鋒：吹哨召來黑雪橇，橫向七條車道隔一條衝一條；第三階段第二波換另一半——先站進安全車道，雪橇一過馬上換到剛被掃過的那一條
            const par = this.lanePar = (this.lanePar ?? (this.rnd() < 0.5 ? 1 : 0)) ^ 1, all = (1 << X.LANE.length) - 1; // 每次換另一半車道
             let m = 0; for (let i = 0; i < X.LANE.length; i++) if ((i & 1) === par) m |= 1 << i
            const dirs = Math.floor(this.rnd() * 128), warn = ph === 3 ? 2.2 : 2.5, gap = ph === 3 ? 1.7 : 0
            b.a = Math.PI / 2; this.emit('lane', warn, this.dm('lane'), m, dirs, gap, gap ? all & ~m : 0)
            this.act('cast', warn + gap + 0.7); this.patT = this.t + warn + gap + 0.9
        } else if (k === 'chk') {
            // 煤炭雨：整個戰場的棋盤，一半先落、另一半接著落——站在還沒亮的那一格，第一波落完立刻換格
            const warn = 2.2, gap = 1.5
            b.a = Math.PI / 2; this.emit('chk', warn, this.dm('chk'), this.rnd() < 0.5 ? 1 : 0, gap)
            this.act('cast', warn + 0.6); this.patT = this.t + warn + gap + 0.5
        }
    }
    due(q) { // 延後發生的事（純資料，存檔點接得回來）
        const C = this.C
        if (q.k === 'coal') { for (const s of q.a) { const p = this.pl.get(s); if (p && this.on(p) && !p.dead) this.tg(0, p.x, p.y, 135, 1.1, this.dm('coal'), { n: 'coal' }) } }
        else if (q.k === 'freeze') {
            const pts = []; for (const s of q.a) { const p = this.pl.get(s); if (p && this.alive(p)) pts.push(p) }
            const got = []
            for (const p of this.pl.values()) { if (!this.free(p)) continue; if (pts.some((o) => o === p || ed(o.x, o.y, p.x, p.y) < C.wrapR)) { p.fz = true; p.fzT = 0; p.th = 0; p.froze++; got.push(p.s) } }
            if (got.length) this.emit('fz', got)
        }
    }
    thaw(p, by) {
        p.fz = false; p.fzT = 0; p.th = 0
        if (by >= 0) this.credit(by)
        this.emit('thaw', p.s, by, by < 0 ? this.C.dmg.thaw : 0)
    }
    // ── 永夜煤暴／平安夜鐘聲
    stormGo(T) {
        const C = this.C, b = this.b
        this.mode = 's'; this.modeT = 0; this.stormN++; this.bl = [0, 0, 0, 0]
        this.bn = Math.max(1, Math.ceil(T.length / C.bellPer)); this.bk = clamp(T.length, 1, 4) // 人很少的場次（不到 4 人）：要敲響的座數＝人數，一個人也成立
        this.act('leap', C.stormLead); this.jumpTo(X.HOME[0], X.HOME[1], 0, C.stormLead)
        this.emit('storm', C.stormLead + C.stormDur, C.dmg.storm, this.bn, this.bk)
    }
    stormTick(dt) {
        const C = this.C, b = this.b
        if (this.modeT >= C.stormLead && b.act === ACT('leap')) { b.a = Math.PI / 2; this.act('cast', C.stormDur + 0.5) }
        let rung = 0; this.bc = [0, 0, 0, 0]
        for (let i = 0; i < 4; i++) {
            if (this.bl[i] >= 1) { rung++; this.bc[i] = this.bn; continue }
            const who = []
            for (const p of this.pl.values()) if (this.free(p) && ed(p.x, p.y, X.BELL[i][0], X.BELL[i][1]) < X.BELLR) who.push(p)
            this.bc[i] = Math.min(9, who.length)
            if (who.length >= this.bn) {
                this.bl[i] = Math.min(1, this.bl[i] + dt / C.bellSec); for (const p of who) p.bzS += dt
                if (this.bl[i] >= 1) { rung++; for (const p of who) p.bell++; this.emit('bell', i, who.length) }
            } else this.bl[i] = Math.max(0, this.bl[i] - dt * 0.12)
        }
        const mask = this.bl.reduce((m, v, i) => m | (v >= 1 ? 1 << i : 0), 0)
        if (rung >= this.bk) { // 鐘聲齊鳴：煤暴被震散，他跪地暈眩、易傷
            this.stormOk++; this.mode = 'c'; this.modeT = 0; this.stormT = C.stormEvery; this.vuT = this.t + C.stunDur
            this.emit('stormx', 1, mask, C.stunDur, 0); this.emit('vu', C.stunDur, C.vuK); this.act('stun', C.stunDur); this.patT = this.t + C.stunDur
            return
        }
        if (this.modeT >= C.stormLead + C.stormDur) { // 時間到：煤暴落下（敲響的鐘撐起的聖光裡沒事），他進入狂怒
            this.mode = 'g'; this.modeT = 0; this.stormT = C.stormEvery; this.enrT = this.t + C.enrDur; this.gcdT = 2.2
            this.emit('stormx', 0, mask, 0, C.dmg.storm); this.emit('enr', C.enrDur); this.act('cast', 1.6); this.patT = this.t + 2.5
        }
    }
    finish(res) {
        this.st = res === 'win' ? ST.WIN : ST.FAIL; this.hp = Math.max(0, this.hp); this.res = res; this.endAt = this.t; this.jump = null
        for (const p of this.pl.values()) p.fz = false
        this.act(res === 'win' ? 'dead' : 'cast', 99); this.b.a = Math.PI / 2
        this.emit('end', res, this.last == null ? -1 : this.last)
    }

    // ── 快照（送給所有人的同一份；欄位名稱沿用古龍的）。pl：每人 [位置代號, x, y, 方向＋旗標, 生命%／救援或解凍進度]
    //   旗標：方向 0–7、移動 8、攻擊 16、倒地 32、暫離 64、冰封 128
    snapshot() {
        const pl = []
        for (const p of this.pl.values()) { if (!this.on(p)) continue; pl.push(p.s, Math.round(p.x), Math.round(p.y), p.d | ((p.fl & 3) << 3) | (p.dead ? 32 : 0) | (p.away ? 64 : 0) | (p.fz ? 128 : 0), p.dead ? Math.round(p.rv / this.C.revSec * 100) : p.fz ? Math.round(p.th / this.C.thawSec * 100) : p.hp) }
        const b = this.b
        const s = {
            q: ++this.q, st: this.st, t: +this.t.toFixed(2), hp: Math.max(0, Math.round(this.hp)), mx: Math.round(this.mx), ph: this.ph, m: this.mode, mt: +this.modeT.toFixed(1), bs: 'x', pl, ev: this.ev,
            b: [Math.round(b.x), Math.round(b.y), dir8(b.a), b.act, +(this.t - b.at).toFixed(2), +((b.dur || 0)).toFixed(2), b.tgt], lm: this.C.limit
        }
        if (this.mode === 's') { s.bl = this.bl.map((v) => Math.round(v * 100)); s.bw = +Math.max(0, this.C.stormLead + this.C.stormDur - this.modeT).toFixed(1); s.bn = this.bn; s.bk = this.bk; s.bc = this.bc || [0, 0, 0, 0] }
        if (this.vuT > this.t) s.vu = [-1, +(this.vuT - this.t).toFixed(1)]
        if (this.enrT > this.t) s.en = +(this.enrT - this.t).toFixed(1)
        if (this.ph >= 2 && this.mode === 'g' && this.stormT < 12) s.sn = +Math.max(0, this.stormT).toFixed(1) // 下一次煤暴的倒數（最後 12 秒才送）
        return s
    }
    roster() { const a = []; for (const p of this.pl.values()) a.push([p.s, p.name, p.cls, p.skin, p.lv, p.party]); return a }

    // ── 結算：貢獻分數與等級（形狀和古龍相同）。輸出以全場平均為 1、上限 3；敲鐘、救援與解凍、清小怪、在場時間不看裝備
    result() {
        const dur = Math.max(1, this.endAt ?? this.t), all = [...this.pl.values()]
        const need = Math.min(180, dur * 0.6)
        const cand = all.filter((p) => p.act >= need)
        const mD = (cand.length ? cand.reduce((a, p) => a + p.dmg, 0) / cand.length : 0) || 1
        const rows = all.map((p) => {
            const sD = Math.min(3, p.dmg / mD), sM = Math.min(3, p.bzS / 8 + p.bell * 0.4), sR = Math.min(3, p.res * 0.75), sG = Math.min(1, p.kills / 60), sP = Math.min(1, p.act / dur)
            const any = p.dmg > 0 || p.bzS > 0 || p.res > 0 || p.kills > 0
            return { slot: p.s, uid: p.uid, name: p.name, ok: p.act >= need && any, sc: +(sD + sM + sR + sG + sP).toFixed(3), sD, sM, sR, dmg: Math.round(p.dmg), bz: +p.bzS.toFixed(1), bell: p.bell, res: p.res, kills: p.kills, act: Math.round(p.act), downs: p.downs, froze: p.froze, late: p.late, over: Math.round(p.over), pots: this.potsOf(p) }
        })
        const ok = rows.filter((r) => r.ok).sort((a, b) => b.sc - a.sc)
        const top = (f, min) => { let b = null; for (const r of ok) if (f(r) > min && (!b || f(r) > f(b))) b = r; return b ? b.slot : -1 }
        const titles = { dmg: top((r) => r.dmg, 0), mech: top((r) => r.sM, 0), res: top((r) => r.res, 0), last: this.res === 'win' && this.last != null ? this.last : -1 }
        const med = ok.length ? ok[Math.floor((ok.length - 1) / 2)].sc : 0, heroN = Math.ceil(ok.length * 0.2)
        ok.forEach((r, i) => { r.tier = i < heroN || r.slot === titles.dmg || r.slot === titles.mech || r.slot === titles.res ? 3 : r.sc >= med ? 2 : 1 })
        for (const r of rows) if (!r.ok) r.tier = 0
        return { res: this.res, boss: 'xmas', t: Math.round(dur), n0: this.n0 | 0, n: all.length, hp: Math.round(this.hp), mx: Math.round(this.mx), ph: this.ph, phT: this.phT, brk: [], storm: [this.stormN, this.stormOk], titles, rows, curve: this.nCurve, flags: this.flags }
    }

    // ── 演練同伴（只有 Beta 的測試場；wb-server.mjs 建立名單後每拍交給這裡）：圍著尼古拉斯輸出、會倒地與重生、會被冰封、會幫忙解凍與敲鐘。
    //   敲鐘時同伴只把三座鐘站滿，第四座（每次輪一座）故意少一個人——測試的人要自己走過去補上，才看得到「鐘聲齊鳴」；不去就會看到失敗的那條路
    botsTick(bots, dt, wall) {
        const C = this.C, fight = this.st === ST.FIGHT, B = this.b
        const nb = bots.length, short = this.stormN % 4
        let humans = 0; for (const p of this.pl.values()) if (this.free(p) && !String(p.uid).startsWith('tb')) humans++
        const help = []; for (const p of this.pl.values()) if (this.on(p) && (p.fz || p.dead) && !p.away) help.push(p)
        bots.forEach((b, i) => {
            const p = this.pl.get(b.slot); if (!p) return
            if (b.dead && !p.dead && (p.rvAt ?? -9) >= b.dnT) { b.dead = 0; if (this.t - b.dnT > C.campAfter) { b.x = X.CAMP[0] + (this.rnd() - 0.5) * 200; b.y = X.CAMP[1] } }
            if (fight && !b.dead && !p.fz) {
                let tx, ty, busy = false
                const bi = i % 4, rank = Math.floor(i / 4), want = bi === short && humans > 0 ? this.bn - 1 : this.bn // 這個同伴在自己那座鐘排第幾個
                if (this.mode === 's' && rank < want && this.bl[bi] < 1) { tx = X.BELL[bi][0] + b.ox * 0.22; ty = X.BELL[bi][1] + 46 + Math.abs(b.oy) * 0.2; busy = true }
                else if (i % 6 === 5 && help.length) { let best = null, bd = 1e9; for (const q of help) { const d = ed(q.x, q.y, b.x, b.y); if (d < bd) { bd = d; best = q } } tx = best.x + 30; ty = best.y + 12; busy = bd > 120 } // 每六位有一位負責救人：去最近的倒地／冰封的人身邊
                else { const ang = b.slot * 2.39996, r = b.slot % 3 ? 210 : 400; tx = B.x + Math.cos(ang) * r + b.ox * 0.3; ty = B.y + Math.sin(ang) * r * D.YS + b.oy * 0.3 }
                const dx = tx - b.x, dy = ty - b.y, dd = Math.hypot(dx, dy), st = Math.min(dd, 250 * dt); if (dd > 6) { b.x += dx / dd * st; b.y += dy / dd * st } // 用走的（每秒 250），不瞬移
                if (!busy) b.dc[0] += C.botDps * (0.6 + this.rnd() * 0.8) * dt
                if (this.rnd() < 0.3 * dt) b.k++
                if (this.rnd() < 0.004 * dt * (this.ph + 1)) { b.dead = 1; b.dnT = this.t }
            }
            if (p.fz) { b.x = p.x; b.y = p.y }
            this.input(b.slot, [++b.sq, Math.round(b.x), Math.round(b.y), 0, (b.dead ? 4 | (this.t - b.dnT > C.campAfter + 3 ? 32 : 0) : 0) | 1, b.dead ? 0 : 80, b.dc.map(Math.round), b.k, 0, 1], wall)
        })
    }
}
