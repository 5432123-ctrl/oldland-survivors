// 世界 BOSS「血月降臨」的伺服器端模擬（純邏輯，不碰網路與資料庫；wb-server.mjs 負責收發，tools/test-wb-sim.mjs 直接測這裡）。
// 伺服器決定：古龍的生命、階段、部位、出招、鎮龍弩、心臟、倒地救援、勝負、每個人的貢獻。
// 用戶端只送自己的狀態（位置、生命、對各部位的「累計」傷害…），伺服器在上限內採用；招式有沒有打中自己由各自的用戶端依預警判定（和全遊戲一樣）。
import fs from 'node:fs'
if (!globalThis.OL_WBDEF) { const here = (f) => new URL(f, import.meta.url); new Function(fs.readFileSync(fs.existsSync(here('./wbdef.js')) ? here('./wbdef.js') : here('../../src/wbdef.js'), 'utf8'))() } // VPS：四個檔案放同一層
const { D, ed } = globalThis.OL_WBDEF
const ST = D.ST, TAU = Math.PI * 2
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v)

// 候選數值（PLAN-006：全部要用機器人與真人試玩再調；正式值放資料庫 game_config 'wb'.sim，服務啟動時蓋過這裡）
export const SIM_DEF = {
    gather: 300, intro: 25, limit: 900, late: 600, cap: 50,
    perHp: 200000, hpN: 20, hpExp: 0.5, minN: 10, // 生命＝perHp × hpN × (max(minN, 人數) ÷ hpN)^hpExp：以 20 人為基準（2026-12-20 創辦人）；人少不會無限降低（至少按 10 人算），人多也不等比例加血——多找戰友真的會比較好打
    partK: 0.06,                     // 每個部位的耐久＝總生命的 6%
    ph2: 0.7, ph3: 0.4, heartAt: 0.15, heartDur: 20,
    vuK: 1.5, vuHead: 3, vuCrash: 12, airMelee: 0.25,
    air: 60, airWing: 15, ground2: 25, // 升空最久 60 秒（每斷一翼 −15 秒）；墜地／審判後在地面待 25 秒
    bzSec: 6, bzWin: 20, bzPer: 12,  // 鎮龍弩：每座 ceil(人數/12) 人、充能 6 秒；第一座充滿後 20 秒內四座都要充滿
    crashWing: 0.25,                 // 墜地：雙翼各受到自身耐久 25% 的傷害
    gcd: 2.6, gcd3: 0.8,
    dmg: { claw: 60, tail: 50, breath: 80, quake: 45, meteor: 45, dive: 85, roar: 30, judge: 260, edge: 22 },
    revSec: 3, revR: 72, revHp: 0.3, campAfter: 12,
    awaySec: 90, killRate: 3,        // 90 秒沒有任何行動＝暫離；眷屬擊殺每秒最多採計 3 隻
    burst: 2.5,                      // 傷害上限的緩衝：上限 × 經過時間 × 1.5 ＋ 上限 × burst（爆發技）
    capK: 4, capFloor: 400, capMax: 20000 // 每人每秒傷害上限＝全場中位數 × capK（至少 capFloor、最多 capMax）：一個人再怎麼改封包也只能是一般玩家的幾倍
}

const POTS = ['pot_r', 'pot_o', 'pot_w']
export class WbSim {
    constructor(cfg = {}, rand = Math.random) {
        this.C = { ...SIM_DEF, ...cfg, dmg: { ...SIM_DEF.dmg, ...(cfg.dmg || {}) } }
        this.rnd = rand
        this.st = ST.GATHER; this.t = -(this.C.gather + this.C.intro) // t：開戰後的秒數（集結與登場演出期間是負的）
        this.hp = 1; this.mx = 1; this.ph = 0; this.mode = 'g'      // mode：g 地面　a 半空　c 墜地暈眩　j 血月審判
        this.pt = [0, 1, 1, 1, 0]; this.ptMx = 0                    // 部位耐久（比例）：1 角 2 左翼 3 右翼（0＝已斷）
        this.bz = [0, 0, 0, 0]; this.bzW = 0; this.bzN = 1
        this.vu = -2; this.vuT = 0                                  // 虛弱：vu＝目標代號（−1 全身）、vuT＝到幾秒為止
        this.heartT = 0; this.heartDone = false
        this.modeT = 0; this.gcdT = 3; this.cd = { breath: 9, quake: 15, roar: 12, tail: 4, met: 0, dive: 6 }
        this.pl = new Map(); this.ev = []; this.ei = 0; this.q = 0
        this.last = null; this.res = null; this.endT = 0; this.brk = []; this.phT = [0, 0, 0, 0]; this.flags = []
        this.nCurve = []; this.curveT = 0
    }
    // ── 存檔點（服務重啟後接回同一場）：全部是純資料；時間戳記是服務的單調時鐘，載入時平移到新的時鐘
    dump() { const o = {}; for (const k of Object.keys(this)) if (k !== 'rnd' && k !== 'pl') o[k] = this[k]; o.pl = [...this.pl.values()]; return o }
    static load(o, wall, rand = Math.random) {
        const s = new WbSim(o.C, rand), d = wall - (o.wall || 0)
        for (const k of Object.keys(o)) if (k !== 'pl') s[k] = o[k]
        s.pl = new Map(o.pl.map((p) => [p.s, p])); s.wall = wall
        for (const p of s.pl.values()) { p.seen = wall; p.actAt = (p.actAt || 0) + d; if (p.capT != null) p.capT = wall } // 重啟那幾秒不算離線、也不補算傷害額度
        return s
    }
    // ── 事件：[編號, 時間, 種類, …]，跟著快照送 4 秒（封包掉幾份也收得到）
    emit(kind, ...a) { const v = [++this.ei, +this.t.toFixed(2), kind, ...a]; this.ev.push(v); return v }
    tg(shape, x, y, R, life, dmg, o) { return this.emit('tg', shape, Math.round(x), Math.round(y), Math.round(R), life, dmg, o || 0) }

    join(slot, info) { // info：{ name, cls, base, skin, lv, cap, party }
        let p = this.pl.get(slot)
        if (!p) {
            p = { s: slot, x: D.CAMP[0], y: D.CAMP[1], d: 0, fl: 0, hp: 100, sq: -1, ep: 0, seen: -1e9, actAt: -1e9, dc: [0, 0, 0, 0, 0], kc: 0, capT: null, dead: false, dnAt: 0, rv: 0, rvBy: -1, away: false,
                dmg: 0, raw: 0, part: 0, heart: 0, bzS: 0, res: 0, kills: 0, act: 0, downs: 0, over: 0, at: this.t, late: false }
            this.pl.set(slot, p)
            if (this.st === ST.FIGHT) { p.late = true; this.nHp = (this.nHp || 0) + 1; const add = Math.max(0, this.hpFor(this.nHp) - this.mx); this.mx += add; this.hp += add; this.ptMx = this.mx * this.C.partK } // 中途加入：照同一條曲線補上差額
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
        if (ep !== p.ep) { const pb = p.potB || (p.potB = {}); for (const k in p.potC || {}) pb[k] = (pb[k] || 0) + p.potC[k]; p.potC = {}; p.ep = ep; p.capT = null; if (Array.isArray(a[6])) for (let i = 0; i < 5; i++) p.dc[i] = Math.max(0, Math.floor(+a[6][i] || 0)); p.kc = Math.max(0, a[7] | 0) }
        const x = clamp(+a[1] || 0, -D.R - 40, D.R + 40), y = clamp(+a[2] || 0, -D.R * D.YS - 60, D.R * D.YS + 60), fl = a[4] | 0
        const moved = Math.abs(x - p.x) + Math.abs(y - p.y) > 2 || (fl & 3)
        const dtIn = p.capT == null ? 0 : clamp(wall - p.capT, 0, 3); p.capT = wall
        if (a[10] && typeof a[10] === 'object') { const pc = p.potC || (p.potC = {}); for (const k of POTS) { const v = Math.min(999, Math.max(0, a[10][k] | 0)); if (v > (pc[k] || 0)) pc[k] = v } } // 這次載入以來喝掉的藥水（累計值）：結算時由資料庫從背包扣
        p.x = x; p.y = y; p.d = (a[3] | 0) & 7; p.fl = fl; p.hp = clamp(a[5] | 0, 0, 100); p.seen = wall
        if (moved) p.actAt = wall
        p.away = !!(fl & 16) || wall - p.actAt > this.C.awaySec
        if (this.st !== ST.FIGHT) { if (Array.isArray(a[6])) for (let i = 0; i < 5; i++) p.dc[i] = Math.max(p.dc[i], Math.floor(+a[6][i] || 0)); p.kc = Math.max(p.kc, a[7] | 0); return true } // 開戰前的數字只當起點
        // 倒地／起身（由自己的裝置決定；救援與重生由伺服器決定）
        const dead = !!(fl & 4)
        if (dead && !p.dead && this.t - (p.rvAt ?? -9) > 2) { p.dead = true; p.dnAt = this.t; p.rv = 0; p.downs++; this.emit('dn', slot) }
        else if (!dead && p.dead) p.dead = false // 用戶端自己站起來了（例如復活效果）
        if (p.dead && (fl & 32) && this.t - p.dnAt >= this.C.campAfter) this.revive(p, -1)
        // 傷害：累計值的差額，在上限內採用（封包掉了不會少算，重送不會多算）
        if (Array.isArray(a[6]) && !p.dead) {
            let budget = p.cap * (dtIn * 1.5) + (p.bud || 0); const bmax = p.cap * this.C.burst; budget = Math.min(budget, bmax + p.cap * dtIn * 1.5)
            let used = 0
            for (let i = 0; i < 5; i++) {
                const c = Math.floor(+a[6][i] || 0); let d = c - p.dc[i]; if (!(d > 0)) continue
                p.dc[i] = c
                const room = Math.max(0, budget - used); if (d > room) { p.over += d - room; d = room }
                if (d > 0) { used += d; p.raw += d; this.hit(p, i, d) }
            }
            p.bud = Math.min(bmax, Math.max(0, budget - used))
            if (p.over > p.cap * 20 && !p.flagged) { p.flagged = true; this.flags.push({ slot, uid: p.uid, kind: 'dmg_over', over: Math.round(p.over), cap: p.cap, t: Math.round(this.t) }) }
        }
        { const k = a[7] | 0; if (k > p.kc) { p.killB = Math.min(30, (p.killB ?? 10) + dtIn * this.C.killRate); const d = Math.min(k - p.kc, Math.floor(p.killB)); p.killB -= d; p.kills += d; p.kc = k } }
        if (a[8]) this.emit('fx', slot, a[8] | 0) // 施放代號（目前：1＝能量技）→ 其他人畫簡化特效
        return true
    }
    // 伺服器套用倍率後扣血。i：0 身體 1 角 2 左翼 3 右翼 4 心臟
    hit(p, i, d) {
        if (this.hp <= 0 || this.st !== ST.FIGHT) return
        if (i === 4 && !(this.heartT > this.t)) i = 0
        if (i >= 1 && i <= 3 && this.pt[i] <= 0) i = 0 // 已經斷掉的部位：算打在身上
        let k = 1
        if (this.mode === 'a' && p.melee && !(this.diveT > this.t)) k *= this.C.airMelee
        if (this.vuT > this.t && (this.vu === -1 || this.vu === i)) k *= this.C.vuK
        if (i === 4) k *= this.C.vuK
        d *= k
        p.dmg += d
        if (i >= 1 && i <= 3) { p.part += d; this.partHit(i, d) }
        else if (i === 4) p.heart += d
        this.hp -= d; this.last = p.s
    }
    partHit(i, d) {
        if (this.pt[i] <= 0) return
        this.pt[i] -= d / this.ptMx
        if (this.pt[i] <= 0) { this.pt[i] = 0; this.brk.push(i); this.emit('brk', i) }
    }
    revive(p, by) {
        p.dead = false; p.rv = 0; p.rvAt = this.t
        if (by >= 0) { const r = this.pl.get(by); if (r) r.res++ }
        this.emit('rev', p.s, by, by < 0 ? 1 : 0) // 第三欄 1＝在營地重生
    }

    potsOf(p) { const o = {}; let any = false; for (const k of POTS) { const v = ((p.potB || {})[k] || 0) + ((p.potC || {})[k] || 0); if (v > 0) { o[k] = v; any = true } } return any ? o : undefined }
    hpFor(n) { const C = this.C; return Math.round(C.perHp * C.hpN * Math.pow(Math.max(C.minN, n) / C.hpN, C.hpExp)) }
    start() { // 集結結束：依在場人數決定生命，進入登場演出
        this.nHp = this.n
        this.mx = this.hp = this.hpFor(this.n); this.ptMx = this.mx * this.C.partK; this.n0 = this.n
        this.st = ST.INTRO; this.t = -this.C.intro; this.emit('intro', this.C.intro)
    }
    step(dt, wall) {
        this.wall = wall
        if (this.st === ST.GATHER) { this.t += dt; if (this.t >= -this.C.intro) this.start(); return }
        if (this.st === ST.INTRO) { this.t += dt; if (this.t >= 0) { this.t = 0; this.st = ST.FIGHT; this.setPh(1) } return }
        if (this.st !== ST.FIGHT) { this.endT += dt; return }
        this.t += dt
        if ((this.capT2 = (this.capT2 || 0) - dt) <= 0) this.recap()
        if ((this.curveT -= dt) <= 0) { this.curveT = 15; this.nCurve.push([Math.round(this.t), this.n]) }
        for (let i = this.ev.length - 1; i >= 0; i--) if (this.t - this.ev[i][1] > 4) this.ev.splice(i, 1)
        const C = this.C
        // 在場與有行動的時間、倒地救援
        for (const p of this.pl.values()) {
            if (!this.on(p)) continue
            if (!p.away && !p.dead) p.act += dt
            if (!p.dead) continue
            let by = -1
            for (const o of this.pl.values()) if (o !== p && this.alive(o) && ed(o.x, o.y, p.x, p.y) < C.revR) { by = o.s; break }
            if (by >= 0) { p.rv += dt; p.rvBy = by; if (p.rv >= C.revSec) this.revive(p, by) } else p.rv = Math.max(0, p.rv - dt * 2)
        }
        if (this.hp <= 0) return this.finish('win')
        if (this.t >= C.limit) return this.finish('fail')
        // 階段
        const f = this.hp / this.mx
        if (this.ph === 1 && f <= C.ph2) this.setPh(2)
        if (this.ph === 2 && f <= C.ph3) this.setPh(3)
        if (this.ph === 3 && !this.heartDone && f <= C.heartAt) { this.heartDone = true; this.heartT = this.t + C.heartDur; this.emit('heart', C.heartDur) }
        this.modeT += dt
        if (this.mode === 'a') this.air(dt)
        else if (this.mode === 'c') { if (this.modeT >= C.vuCrash) this.setMode('g') }
        else if (this.mode === 'j') { if (this.modeT >= 7) { this.setMode('g'); this.emit('land', 0) } }
        else this.ground(dt)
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
    setPh(ph) {
        this.ph = ph; this.phT[ph] = Math.round(this.t); this.emit('ph', ph)
        if (ph === 2) { this.setMode('g'); this.modeT = this.C.ground2 - 4 } // 4 秒後升空
        if (ph === 3) { if (this.mode === 'a' || this.mode === 'j') this.emit('land', 0); this.setMode('g'); this.gcdT = 4; this.bz = [0, 0, 0, 0]; this.bzW = 0; this.emit('shrink', D.R3) }
    }
    setMode(m) { this.mode = m; this.modeT = 0; if (m === 'g') this.gcdT = Math.max(this.gcdT, 2) }
    targets() { const a = []; for (const p of this.pl.values()) if (this.alive(p)) a.push(p); return a }
    pick(a) { return a[Math.floor(this.rnd() * a.length)] }

    // ── 地面：依冷卻輪流出招；人多時同一招同時打兩個方向（PLAN-006〈6.7〉：招式頻率不隨人數變）
    ground(dt) {
        const C = this.C, k3 = this.ph === 3 ? C.gcd3 : 1, T = this.targets()
        for (const k in this.cd) this.cd[k] -= dt
        if (this.ph === 2 && this.modeT >= C.ground2) { this.takeoff(); return }
        if ((this.gcdT -= dt) > 0 || !T.length) return
        const bx = D.boss[0], by = D.boss[1]
        const close = T.filter((p) => ed(p.x, p.y, bx, by) < 330).length
        let k
        if (this.ph === 3 && this.cd.roar <= 0) k = 'roar'
        else if (this.cd.breath <= 0) k = 'breath'
        else if (this.cd.quake <= 0) k = 'quake'
        else if (this.cd.tail <= 0 && close >= Math.max(1, T.length * 0.25)) k = 'tail'
        else k = 'claw'
        this.gcdT = C.gcd * k3
        if (k === 'claw') {
            const n = T.length >= 20 ? 2 : 1, used = []
            for (let i = 0; i < n; i++) { let p = this.pick(T); for (let j = 0; j < 4 && used.some((u) => ed(u.x, u.y, p.x, p.y) < 260); j++) p = this.pick(T); used.push(p); this.tg(0, p.x, p.y, 175, 1.4, C.dmg.claw, { n: 'claw', side: p.x < bx ? 0 : 1 }) }
        } else if (k === 'tail') {
            this.cd.tail = 9 * k3; this.tg(1, bx, by - 20, 430, 1.5, C.dmg.tail, { a: Math.PI / 2, w: 1.3, n: 'tail' }) // 尾掃：腳邊一大片扇形（貼著打的人要翻滾出去）
        } else if (k === 'breath') {
            // 血焰吐息：從一側掃到另一側的錐形。角斷了範圍變小。結束後頭部低垂 → 打頭 ×1.5
            this.cd.breath = 20 * k3; this.gcdT = 6.2
            const dir = this.rnd() < 0.5 ? 1 : -1, horn = this.pt[1] > 0, half = horn ? 1.05 : 0.75, R = horn ? 1020 : 800
            const a0 = Math.PI / 2 - dir * half, a1 = Math.PI / 2 + dir * half
            this.emit('br', bx, by + 20, R, +a0.toFixed(3), +a1.toFixed(3), 2.5, 2.4, C.dmg.breath, 0.2)
            this.vuAt = this.t + 4.9; this.vuK2 = 1
        } else if (k === 'quake') {
            this.cd.quake = 24 * k3; this.gcdT = 4.2
            for (let i = 0; i < 3; i++) this.emit('ring', bx, by, 240 + i * 250, 250, 1.3 + i * 0.75, C.dmg.quake) // 三圈依序擴散：每圈一個環形預警
        } else if (k === 'roar') {
            this.cd.roar = 28; this.gcdT = 4; this.emit('roar', 2.6, C.dmg.roar, 2)
        }
    }
    post() { // 每拍：吐息後的破綻
        if (this.vuAt && this.t >= this.vuAt) { this.vuAt = 0; this.vu = 1; this.vuT = this.t + this.C.vuHead; this.emit('vu', 1, this.C.vuHead) }
    }
    // ── 第二階段：升空。隕石與俯衝；四座鎮龍弩在時限內都充滿 → 墜地（暈眩＋虛弱）；一直拉不下來 → 血月審判
    takeoff() {
        this.setMode('a'); this.bz = [0, 0, 0, 0]; this.bzW = 0; this.cd.met = 2.5; this.cd.dive = 7
        const wings = (this.pt[2] <= 0 ? 1 : 0) + (this.pt[3] <= 0 ? 1 : 0)
        this.airMax = this.C.air - wings * this.C.airWing
        this.bzN = Math.max(1, Math.ceil(this.targets().length / this.C.bzPer))
        this.bzK = clamp(this.targets().length, 1, 4) // 人很少的場次（不到 4 人）：要充滿的座數＝人數，一個人也拉得下來
        this.emit('fly', this.airMax, this.bzN)
    }
    air(dt) {
        const C = this.C, T = this.targets()
        this.cd.met -= dt; this.cd.dive -= dt
        if (this.cd.met <= 0 && T.length) {
            this.cd.met = 1.5
            const n = clamp(Math.ceil(T.length / 6), 2, 8)
            for (let i = 0; i < n; i++) { const p = this.pick(T); this.tg(0, p.x + (this.rnd() - 0.5) * 160, p.y + (this.rnd() - 0.5) * 110, 105, 1.5, C.dmg.meteor, { n: 'met' }) }
        }
        if (this.cd.dive <= 0 && T.length) {
            this.cd.dive = 10
            const p = this.pick(T), a = (this.rnd() < 0.5 ? 0 : Math.PI) + (this.rnd() - 0.5) * 0.9, L = D.R * 2.3, x0 = p.x - Math.cos(a) * L / 2, y0 = p.y - Math.sin(a) * L / 2 * D.YS // 俯衝：大致橫向掃過戰場
            this.tg(2, x0, y0, 0, 2, C.dmg.dive, { a: +a.toFixed(3), len: L, w: 120, n: 'dive' }); this.diveAt = this.t + 2; this.diveT = this.t + 3.6 // 俯衝通過的 1.6 秒內近戰也打得到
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
        if (this.modeT >= this.airMax) { this.setMode('j'); this.bz = [0, 0, 0, 0]; this.bzW = 0; this.emit('judge', 4, C.dmg.judge) }
    }
    crash() {
        this.setMode('c'); this.bz = [0, 0, 0, 0]; this.bzW = 0; this.crashN = (this.crashN || 0) + 1
        this.vu = -1; this.vuT = this.t + this.C.vuCrash; this.emit('crash', this.C.vuCrash)
        for (const i of [2, 3]) if (this.pt[i] > 0) this.partHit(i, this.ptMx * this.C.crashWing)
    }
    finish(res) {
        this.st = res === 'win' ? ST.WIN : ST.FAIL; this.hp = Math.max(0, this.hp); this.res = res; this.endAt = this.t
        this.emit('end', res, this.last == null ? -1 : this.last)
    }

    // ── 快照（送給所有人的同一份）。pl：每人 [位置代號, x, y, 方向＋旗標×8, 生命%]
    snapshot() {
        this.post()
        const pl = []
        for (const p of this.pl.values()) { if (!this.on(p)) continue; pl.push(p.s, Math.round(p.x), Math.round(p.y), p.d | ((p.fl & 3) << 3) | (p.dead ? 32 : 0) | (p.away ? 64 : 0), p.dead ? Math.round(p.rv / this.C.revSec * 100) : p.hp) }
        const s = {
            q: ++this.q, st: this.st, t: +this.t.toFixed(2), hp: Math.max(0, Math.round(this.hp)), mx: Math.round(this.mx), ph: this.ph, m: this.mode, mt: +this.modeT.toFixed(1),
            pt: [Math.round(this.pt[1] * 1000), Math.round(this.pt[2] * 1000), Math.round(this.pt[3] * 1000)], pl, ev: this.ev
        }
        if (this.mode === 'a') { s.bz = this.bz.map((v) => Math.round(v * 100)); s.bw = this.bzW ? +(this.bzW - this.t).toFixed(1) : 0; s.bn = this.bzN; s.bk = this.bzK || 4; s.am = this.airMax }
        if (this.C.limit !== 900) s.lm = this.C.limit // 時限不是預設值（測試場）才帶
        if (this.vuT > this.t) s.vu = [this.vu, +(this.vuT - this.t).toFixed(1)]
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
            const sD = Math.min(3, p.dmg / mD), sM = Math.min(3, p.bzS / 8 + (p.part + p.heart) / mD), sR = Math.min(3, p.res * 0.75), sG = Math.min(1, p.kills / 60), sP = Math.min(1, p.act / dur)
            const any = p.dmg > 0 || p.bzS > 0 || p.res > 0 || p.kills > 0
            return { slot: p.s, uid: p.uid, name: p.name, ok: p.act >= need && any, sc: +(sD + sM + sR + sG + sP).toFixed(3), sD, sM, sR, dmg: Math.round(p.dmg), part: Math.round(p.part), heart: Math.round(p.heart), bz: +p.bzS.toFixed(1), res: p.res, kills: p.kills, act: Math.round(p.act), downs: p.downs, late: p.late, over: Math.round(p.over), pots: this.potsOf(p) }
        })
        const ok = rows.filter((r) => r.ok).sort((a, b) => b.sc - a.sc)
        const top = (f, min) => { let b = null; for (const r of ok) if (f(r) > min && (!b || f(r) > f(b))) b = r; return b ? b.slot : -1 }
        const titles = { dmg: top((r) => r.dmg, 0), mech: top((r) => r.sM, 0), res: top((r) => r.res, 0), last: this.res === 'win' && this.last != null ? this.last : -1 }
        const med = ok.length ? ok[Math.floor((ok.length - 1) / 2)].sc : 0, heroN = Math.ceil(ok.length * 0.2)
        ok.forEach((r, i) => { r.tier = i < heroN || r.slot === titles.dmg || r.slot === titles.mech || r.slot === titles.res ? 3 : r.sc >= med ? 2 : 1 })
        for (const r of rows) if (!r.ok) r.tier = 0
        return { res: this.res, t: Math.round(dur), n0: this.n0 | 0, n: all.length, hp: Math.round(this.hp), mx: Math.round(this.mx), ph: this.ph, phT: this.phT, brk: this.brk.slice(), crash: this.crashN | 0, titles, rows, curve: this.nCurve, flags: this.flags }
    }
}
