// 團本伺服器的測試用玩家：在沒有畫面的環境執行真正的用戶端程式（src/game.js＋src/raid.js 的伺服器主持模式），依戰況走位、閃避、選卡。
// 只給本機測試與負載測試使用（tools/test-p0-c-*.mjs、loadtest.mjs）。
import { bootGame } from './engine.mjs'

export class Bot {
    // o：{ rm（_raid_view 的房間內容，含 key、srv、sk、me）, save, soul（已收服）, net（{ online, pub, sub, unsub }）, t, limit, grace, late, skill（0～1：機制的反應程度） }
    constructor(o) {
        this.o = o; this.clock = 1000; this.errs = 0; this.lastErr = ''; this.skill = o.skill ?? 1; this.mk = ''; this.mt = 0; this.hold = false
        const H = this.H = bootGame(this, (E) => { Object.defineProperty(E, 'net', { value: () => o.net }) })
        this.R = H.RAID; H.LOWP.q = true; H.LOWP.on = true; H.load(o.save || {}, o.soul || []); H.state = 'play'
        this.R.R.next = { rm: o.rm, t: o.t || 0, limit: o.limit || 480, grace: o.grace || 140, nf: o.nf || '', nfWhy: '', late: !!o.late }
        H.newGame(0, 0); this.G = H.G; this.B = this.R.B
    }
    warn(a) { this.errs++; this.lastErr = a.map((x) => (x && x.stack ? x.stack.split('\n').slice(0, 3).join(' | ') : String(x))).join(' ').slice(0, 400) }
    msg(topic, bytes) { this.R.msg(topic, bytes) }
    aim() {
        const B = this.B, S = B.S, G = this.G, p = G.p, me = B.me, D = B.D, m = S.m; if (!S) return null
        const k = m ? m.k + m.t0 : ''; if (k !== this.mk) { this.mk = k; this.mt = S.t }
        const act = m && S.t - this.mt > 0.8, n = B.slots.length, i = B.slots.indexOf(me)
        const down = Object.keys(B.mates).find((s) => B.mates[s].down && B.mates[s].seen)
        if (down !== undefined && !act) return [B.mates[down].tx, B.mates[down].ty] // 救隊友
        if (D.kit) {
            const L = S.L
            if (L[0] === me) return act && m.k === 'orb' && S.so.length ? (() => { const o = S.so[0], a = Math.atan2(o[2] - S.y, o[1] - S.x); return [S.x + Math.cos(a) * 250, S.y + Math.sin(a) * 175] })() : S.ph === 3 && !S.vu && !S.ok ? this.br(S, p) : [S.x + 100, S.y]
            if (L[0] < 0) return [L[1], L[2]]
            if (act && m.k === 'night') return [L[1], L[2]]
            if (act && m.k === 'orb' && S.so.length) { const o = S.so[i % S.so.length]; return [o[1], o[2]] }
        } else if (act) {
            if (m.k === 'chain' && m.st && m.s !== me && me === B.slots.find((s) => s !== m.s && (s === me || !B.mates[s].down))) return [m.st[0], m.st[1]] // 鎖樁
            if (m.k === 'stk' || m.k === 'chain') return m.s === me ? null : [m.x, m.y]
            if (m.k === 'spread') { const a = (i / n) * 6.283; return [S.x + Math.cos(a) * 260, S.y + Math.sin(a) * 180] }
            if (m.k === 'rune' && m.pl[i % m.pl.length]) return m.pl[i % m.pl.length]
        }
        const a = Math.atan2(p.y - S.y, p.x - S.x) + 0.2; return [S.x + Math.cos(a) * 120, S.y + Math.sin(a) * 90]
    }
    br(S, p) { let b = null, bd = 1e9; for (let q = 0; q < 4; q++) if (!(S.br[q] > S.t)) { const x = this.R.dbg.LK.brPos(q), d = Math.hypot(x[0] - p.x, x[1] - p.y); if (d < bd) { bd = d; b = x } } return b }
    step(dt) {
        const H = this.H, G = this.G, p = G.p, B = this.B, j = H.joy; this.clock += dt * 1000
        const t = !this.hold && B.S && !p.dead ? this.aim() : null
        j.on = false
        if (t) { const dx = t[0] - p.x, dy = t[1] - p.y; if (Math.hypot(dx, dy) > 12) { j.on = true; j.ox = j.oy = 0; const a = Math.atan2(dy, dx); j.x = Math.cos(a) * 60; j.y = Math.sin(a) * 60 } }
        if (B.S && !B.S.res && j.on && p.dashCd <= 0 && Math.random() < dt * 0.4) H.dash()
        if (B.cards && (this.pickAt = (this.pickAt || 0) + dt) > 0.7) { this.pickAt = 0; B.cardT = 9; this.R.key(Math.floor(Math.random() * B.cards.length)) }
        try { H.update(dt) } catch (e) { this.warn([e]) }
        if (G.nums.length > 40) G.nums.length = 0
    }
}
