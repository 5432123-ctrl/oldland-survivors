// 團本伺服器・一個房間：BOSS 模擬（src/raidsim.js）＋每位隊員的戰鬥引擎（engine.mjs）。
// 時間、階段、機制判定、傷害、生命、倒地、時限與勝負都在這裡決定；用戶端只送位置、閃避與選卡。
import crypto from 'node:crypto'
import { Engine, loadSrc } from './engine.mjs'

const ON_S = 6, NEAR_S = 60                 // 幾秒沒有輸入＝離線（王不再點名、角色停住）；幾秒內仍算在場人數
export const LIM = { inPerS: 30, bytes: 32768, err: 200 } // 每位隊員每秒最多幾個封包、單一封包大小、引擎錯誤上限（超過就停用那位隊員的引擎）
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const hmac = (key, s) => crypto.createHmac('sha256', key).update(s).digest('hex').slice(0, 16)
export const topicOf = (key) => crypto.createHash('sha256').update('oldland-raid-topic|' + key).digest('hex').slice(0, 32)
const r2 = (k, v) => (typeof v === 'number' ? Math.round(v * 100) / 100 : v)

export class Room {
    // r：資料庫給的房間 { id, key, boss, n, limit, grace, el, mem: [{ s, n, c, sk, save, un, soul, left }] }
    // ck：檢查點（重新啟動後接回）；dev：只有本機測試會給 { hpMul 王的生命倍率 }
    constructor(r, ck, dev) {
        const RS = loadSrcOnce()
        this.r = r; this.id = r.id; this.tk = topicOf(r.key); this.now = 0; this.q = 0; this.pub = 0; this.bad = 0; this.rx = 0; this.done = null; this.ms = 0; this.steps = 0
        const D = { ...RS.BOSSES[r.boss] }; if (!D.name) throw new Error('不認得的 BOSS：' + r.boss)
        D.pzCap = Math.max(50, (r.grace || 60) - 40) // 和用戶端相同：不計入時限的安全時間上限
        this.P = new Map()
        const t = ck ? ck.t : +r.el || 0
        const mem = r.mem.slice().sort((a, b) => a.s - b.s)
        for (const m of mem) this.P.set(m.s, { m, eng: null, seen: -1e9, left: !!m.left, win: 0, winN: 0, off: false, lost: false })
        this.B = { id: r.id, D, me: -1, slots: mem.map((m) => m.s), n0: r.n || mem.length, t, t0: ck ? ck.t0 : t, limit: r.limit, S: null, ents: { get: (id) => this.ent(id) }, wait: () => [...this.P.values()].some((p) => !p.left && p.eng && p.seen < 0) } // wait：還有人沒進到戰場（手機第一次下載素材會比較久）
        this.sim = RS.create({ clamp, rnd: (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a)), dirOf: (x, y) => this.dirOf(x, y), pos: (s) => this.pos(s), dn: () => 0 })
        this.sim.bind(this.B)
        this.B.S = ck ? ck.S : this.sim.simNew()
        if (!ck && dev && dev.hpMul) { this.B.S.hp *= dev.hpMul; this.B.S.mx *= dev.hpMul }
        for (const m of mem) if (!m.left) this.mk(m, ck && ck.eng[m.s])
        if (ck) { this.q = ck.q; for (const p of this.P.values()) p.seen = this.now } // 接回之後先當作都還在，等用戶端重新連上
    }
    mk(m, ck) {
        const r = this.r, P = this.P.get(m.s)
        P.eng = new Engine({ slot: m.s, save: m.save, soul: m.un, t: this.B.t, limit: r.limit, grace: r.grace, late: !!ck,
            rm: { id: r.id, key: r.key, boss: r.boss, srv: true, me: m.s, mem: r.mem.map((x) => ({ s: x.s, n: x.n, c: x.c })) } })
        this.dirOf = P.eng.H.dirOf
        if (ck) P.eng.restore(ck)
    }
    dirOf() { return 0 }
    ent(id) { let f = 0, w = 0; for (const p of this.P.values()) { const e = p.eng && p.eng.B.ents.get(id); if (e) { f = Math.max(f, e.freeze || 0); w = Math.max(w, e.slow || 0) } } return { freeze: f, slow: w } } // 小怪的凍結、減速：任何一位隊員造成的都算
    pos(s) {
        const P = this.P.get(s); if (!P || !P.eng || P.left) return { x: 0, y: 0, down: true, on: false, near: false, dc: 0, dv: 0, adc: {}, pick: false }
        const v = P.eng.view(), q = this.now - P.seen; v.on = q < ON_S; v.near = q < NEAR_S; return v
    }
    // 名單更新（資料庫）：離開的人、入體的魂魄、換裝置登入後的新個人金鑰
    roster(mem) { for (const x of mem) { const P = this.P.get(x.s); if (!P) continue; if (x.left && !P.left) { P.left = true; P.eng = null } if (x.sk && x.sk !== P.m.sk) { P.m.sk = x.sk; if (P.eng) P.eng.sq = 0 } if (x.soul && P.eng && !P.eng.nf) P.eng.soul(x.soul, this.B.S.ph > 0) } }
    // 收到隊員的封包（r/<代號>/p）。外層＝房間金鑰（隊員才有），裡面的輸入＝個人金鑰（只有本人和服務有）
    msg(bytes) {
        if (this.done || bytes.length > LIM.bytes) return
        const str = Buffer.from(bytes).toString('utf8'), body = str.slice(16)
        if (str.length < 18 || str.slice(0, 16) !== hmac(this.r.key, 'p|' + body)) { this.bad++; return }
        let a; try { a = JSON.parse(body) } catch { return }
        if (!Array.isArray(a) || typeof a[16] !== 'string' || a[16].length > 400) return
        const P = this.P.get(a[0]); if (!P || !P.eng || P.left) return
        const j = a[16].slice(16)
        if (a[16].slice(0, 16) !== hmac(P.m.sk, 'i|' + j)) { this.bad++; return }
        const sec = Math.floor(this.now); if (sec !== P.win) { P.win = sec; P.winN = 0 } if (++P.winN > LIM.inPerS) return
        let q; try { q = JSON.parse(j) } catch { return }
        if (!Array.isArray(q) || !P.eng.input(q, this.B.t)) return
        this.rx++; P.seen = this.now
        if (P.lost) { P.lost = false; P.eng.B.evMax = this.B.S.ei - 1; P.eng.down() } // 戰鬥中離線太久：回來時是倒地（和一般規則的暫離相同），等隊友救
        P.off = false
    }
    step(dt) {
        const t0 = performance.now(), B = this.B; this.now += dt; B.t += dt; this.steps++
        for (let l = dt; l > 1e-6; l -= 0.05) this.sim.sim(Math.min(0.05, l))
        const S = B.S, fight = S.ph > 0 && !S.sf && !S.res
        for (const [s, P] of this.P) {
            const e = P.eng; if (!e) continue
            if (e.errs > LIM.err) { this.fault = `位置 ${s} 的引擎停用：${e.lastErr}`; P.eng = null; continue }
            if (this.now - P.seen >= ON_S) { if (P.seen >= 0 && fight) P.lost = true; P.off = true }
            if (P.off && fight) { e.et = B.t - e.lag; continue } // 離線的人角色停住：不攻擊、不受傷；回來時倒地
            for (const [o, Q] of this.P) if (o !== s && Q.cast) { const m = Q.cast; e.R.takeP(m) }
            for (const o in e.B.mates) { const Q = this.P.get(+o), m = e.B.mates[o]; if (Q && Q.eng && Q.seen >= 0) { const p = Q.eng.G.p; m.tx = p.x; m.ty = p.y; m.down = !!p.dead; m.seen = Q.off ? 1 : e.clock } }
            e.step(dt, B.t, S)
        }
        for (const P of this.P.values()) { P.cast = P.eng ? P.eng.cast : null; if (P.eng) P.eng.cast = null }
        if (S.res && !this.done) this.done = this.result()
        this.ms += performance.now() - t0
    }
    result() { const S = this.B.S; return { res: S.res, why: S.why || '', t: Math.round(S.te || this.B.t), act: this.sim.actives(S), st: this.sim.stat(S) } }
    // 給全隊的戰況：每個位置各簽一次（隊員只認得自己的金鑰，不能互相冒充服務）
    packet() {
        const u = {}; for (const [s, P] of this.P) if (P.eng) u[s] = P.eng.status()
        this.q = Math.max(this.q + 1, Date.now())
        const body = JSON.stringify({ q: this.q, S: this.B.S, u }, r2), sl = this.B.slots
        return '~' + sl.length.toString(16) + sl.map((s) => hmac(this.P.get(s).m.sk, 'v|' + body)).join('') + body
    }
    save() { const eng = {}; for (const [s, P] of this.P) if (P.eng) eng[s] = P.eng.save(); return { r: { ...this.r, mem: this.r.mem.map((m) => ({ ...m, left: this.P.get(m.s).left })) }, t: this.B.t, t0: this.B.t0, q: this.q, S: this.B.S, eng, done: this.done } }
}
let RSIM = null
export function loadSrcOnce(dir) { if (!RSIM) RSIM = loadSrc(dir); return RSIM }
