// 團本合作機制的前後對照模擬（P1-05）：直接用團本伺服器的房間（tools/raidsrv/room.mjs＝真正的職業、裝備、技能、受傷、倒地、救援），
// 由腳本隊員送「位置、閃避、選卡」，用虛擬時間快轉。機器人不是真人：只能比較「同一批機器人在修改前後」的差別，不能當成真人的通關率。
//   node tools/sim-p1-r.mjs <場數> [王 gobking|lichlord|all] [人數 2,3,4] [規則 old,new] [裝備 late,open] [隊伍 coop,greedy,solo] [覆寫合作設定 JSON]
// 隊伍：
//   coop   會配合：每個機制九成以上的機會去做、會救隊友、平常照樣輸出
//   greedy 卡住才配合：機制來了照打不誤；王打不動了（王甲／不死）才去做；很少救人
//   dps    只顧輸出：王打不動了也只有三分之一的機會去做；很少救人
//   solo   一個人扛：只有一位隊員做機制，其他人只顧輸出（王打不動了也只有他做）
// 躲紅圈的能力各種隊伍相同，差別只在配合。
import fs from 'node:fs'
import { pathToFileURL } from 'node:url'
import { Room, loadSrcOnce } from './raidsrv/room.mjs'
import { sampleSave } from './raidsrv/sample.mjs'
const TAU = Math.PI * 2, clamp = (v, a, b) => Math.max(a, Math.min(b, v)), ed = (ax, ay, bx, by) => Math.hypot(ax - bx, (ay - by) / 0.7)
// 技能樹：照推薦順序把點數用完（規則和 game.js 的 jobWhy 相同）
const W = {}; for (const f of ['loot', 'jobadv']) new Function('window', fs.readFileSync(new URL(`../src/${f}.js`, import.meta.url), 'utf8'))(W)
const JA = globalThis.OL_JOBADV, BSK = { knight: [['flame', 'judge', 'giant', 'gold'], ['kp_sword', 'kp_vit', 'kp_fury']], mage: [['meteor', 'laser', 'chain', 'ice'], ['mp_orb', 'mp_cd', 'mp_shield']], archer: [['snipe', 'multi', 'rain', 'bomb'], ['ap_bow', 'ap_eye', 'ap_focus']], swordsman: [['iai', 'sever', 'thrust', 'wave'], ['sp_blade', 'sp_edge', 'sp_will']] }
const SKLV = { knight: { giant: 3, gold: 6, judge: 10 }, mage: { poison: 3, laser: 6, hole: 10 }, archer: { snipe: 3, frost: 6, gale: 10 }, swordsman: { parry: 3, dance: 6, sever: 10 } }
function spend(N, lv, ord) {
    const n = {}, cost = () => Object.keys(n).reduce((a, k) => a + n[k] * N[k].cost, 0), pas = () => Object.keys(n).reduce((a, k) => a + (N[k].kind === 'p' ? n[k] * N[k].cost : 0), 0), pt = lv + Math.floor(lv / 10)
    for (const k in N) if (N[k].kind === 'sk' && !N[k].cost) n[k] = 1
    const can = (id) => { const d = N[id]; return d && (n[id] || 0) < d.max && !(d.ex && n[d.ex]) && lv >= d.lv && d.req.every(([q, v]) => (n[q] || 0) >= v) && !(d.any && !d.any.some(([q, v]) => (n[q] || 0) >= v)) && !(d.pts && pas() < d.pts) && cost() + d.cost <= pt }
    for (let i = 0; i < 300; i++) { const id = ord.find(can); if (!id) break; n[id] = (n[id] || 0) + 1 }
    return n
}
function baseTree(c, lv) {
    const N = {}, [sk, ps] = BSK[c], six = { knight: ['flame', 'kice', 'guard', 'giant', 'gold', 'judge'], mage: ['chain', 'ice', 'meteor', 'poison', 'laser', 'hole'], archer: ['multi', 'rain', 'bomb', 'snipe', 'frost', 'gale'], swordsman: ['wave', 'thrust', 'iai', 'parry', 'dance', 'sever'] }[c]
    for (const k of six) { N[k] = { kind: 'sk', max: 1, cost: (SKLV[c] || {})[k] ? 1 : 0, lv: SKLV[c][k] || 1, req: [] }; N[k + '_m'] = { kind: 'm', max: 5, cost: 1, lv: 1, req: [[k, 1]] }; N[k + '_a'] = { kind: 'a', max: 3, cost: 1, lv: 10, req: [[k + '_m', 2]] }; N[k + '_x'] = { kind: 'x', max: 1, cost: 3, lv: 25, req: [[k + '_m', 5], [k + '_a', 3]] } }
    ps.forEach((k, i) => { N[k] = { kind: 'p', max: i ? 5 : 3, cost: 1, lv: i ? 1 : 15, pts: i ? 0 : 5, req: [] } })
    const col = (k) => [k, k + '_m', k + '_a', k + '_x'], n = spend(N, lv, [...sk, ...col(sk[0]), ps[1], ps[0], ...sk.slice(1).flatMap(col), ...ps])
    return { n, load: sk.filter((k) => n[k]).concat(six.filter((k) => n[k] && !sk.includes(k))).slice(0, 4) }
}
function advTree(c, lv) {
    const A = JA.T[c], col = (k) => ['m', 'a', 'x', 'n', 'c', 'z'].map((s) => k + '_' + s), S = A.skills
    const n = spend(JA.build(c), lv, [...S, ...col(A.basic), ...col(S[0]), A.ult.id + '_m', A.ult.a[0], A.ult.id + '_z', ...S.slice(1).flatMap(col), ...A.pas.map((q) => q[0])])
    return { n, load: S.filter((k) => n[k]).slice(0, 4), tv: A.tv }
}
function mkSave(c, g) {
    const sv = sampleSave(c, g.q, g.e, 1), b = Object.keys(sv.job)[0] === c ? null : Object.keys(sv.job)[0], base = { knight: 'knight', mage: 'mage', archer: 'archer', swordsman: 'swordsman', paladin: 'knight', darkknight: 'knight', archmage: 'mage', warlock: 'mage', cleric: 'mage', sharpshooter: 'archer', bloodarcher: 'archer', kensei: 'swordsman', asura: 'swordsman' }[c]
    const rec = (lv, t) => ({ lv, xp: 0, rs: 1, xv: 2, ...t }), s2 = base === c ? sv : sampleSave(base, g.q, g.e, 1)
    return { ...sv, eq: s2.eq, job: base === c ? { [c]: rec(g.job, baseTree(c, g.job)) } : { [base]: rec(50, baseTree(base, 50)), [c]: rec(g.job, advTree(c, g.job)) } }
}
// 裝備條件：late＝封測後期（二轉、紅裝 +10、JOB 45）
//   mid＝剛取得資格的封測中位數（一轉、紫裝 +8、JOB 32）　open＝開服初期（一轉、藍裝 +5、JOB 15）
export const GEAR = {
    late: { cls: ['paladin', 'sharpshooter', 'archmage', 'kensei', 'darkknight', 'bloodarcher', 'warlock', 'asura', 'cleric'], q: 4, e: 10, job: 45 },
    mid: { cls: ['knight', 'archer', 'mage', 'swordsman'], q: 3, e: 8, job: 32 },
    open: { cls: ['knight', 'archer', 'mage', 'swordsman'], q: 2, e: 5, job: 15 }
}
const FAR = new Set(['mage', 'archer', 'archmage', 'warlock', 'cleric', 'sharpshooter', 'bloodarcher'])
const PROF = {
    coop: () => ({ join: 0.93, gated: 0.96, save: 0.9 }),
    greedy: () => ({ join: 0.08, gated: 0.9, save: 0.1 }),
    dps: () => ({ join: 0.08, gated: 0.35, save: 0.1 }),
    solo: (i) => (i ? { join: 0, gated: 0, save: 0 } : { join: 0.97, gated: 0.97, save: 0.5 })
}
// 預警形狀的判定（和 raid.js 的 teleDo 相同）
function inTele(v, x, y, pad = 0) {
    const sh = v[3], X = v[4], Y = v[5], R = v[6], o = v[9] || {}
    if (sh === 0) return ed(x, y, X, Y) < R + pad
    if (sh === 1) { const sx = x - X, sy = (y - Y) / 0.7, d = Math.hypot(sx, sy); let a = Math.atan2(sy, sx) - o.a; a = Math.atan2(Math.sin(a), Math.cos(a)); return d < R + pad && Math.abs(a) < o.w + pad / Math.max(40, d) }
    if (sh === 2) { const ux = Math.cos(o.a), uy = Math.sin(o.a), rx = x - X, ry = y - Y, al = rx * ux + ry * uy; return al > -10 - pad && al < o.len + pad && Math.abs(rx * uy - ry * ux) < o.w + pad }
    const s = o.s || {}
    if (sh === 5) { const d = ed(x, y, X, Y); return d >= (s.ri || 0) - pad && d < R + pad }
    if (sh === 6) { const hit = (px, py) => { const h = s.n / 2, i = Math.floor((px - X) / s.cw + h), j = Math.floor((py - Y) / (s.cw * 0.7) + h); return i >= 0 && j >= 0 && i < s.n && j < s.n && ((i + j) & 1) === s.par }; const q = pad * 0.6; return hit(x, y) || (q > 0 && (hit(x + q, y) || hit(x - q, y) || hit(x, y + q) || hit(x, y - q))) }
    return false
}
class Mate {
    constructor(room, s, cls, prof, o) { this.r = room; this.s = s; this.far = FAR.has(cls); this.f = prof; this.o = o; this.e = room.P.get(s).eng; const p = this.e.G.p; this.x = p.x; this.y = p.y; this.sq = 1; this.dN = 0; this.dA = 0; this.dT = 0; this.dir = null; this.mk = ''; this.at = 1e9; this.see = new Map(); this.pickT = 0; this.cAns = 0; this.cIdx = 0; this.dashEnd = 0; this.ang = Math.random() * TAU; this.sv = { t: 0, ok: false }; this.on = true }
    // 這一刻想站的位置
    goal(S, B, LK) {
        const m = S.m, D = B.D, s = this.s, P = (q) => this.r.pos(q), al = B.slots.filter((q) => { const o = P(q); return o.on && !o.down }), i = al.indexOf(s), T = S.t
        const id = m ? m.k + m.t0 : ''
        if (id !== this.mk) { this.mk = id; this.at = m && Math.random() < (S.gt ? this.f.gated : this.f.join) ? T + 0.7 + Math.random() * 0.8 : 1e9; this.gt = !!S.gt }
        if (m && S.gt && !this.gt) { this.gt = true; if (this.at > 1e8 && Math.random() < this.f.gated) this.at = T + 0.8 + Math.random() * 0.8 } // 打不動了才想到要做
        const act = m && T >= this.at
        const down = B.slots.filter((q) => q !== s && S.pl[q] && S.pl[q].on && S.pl[q].dn).sort((a, b) => ed(P(a).x, P(a).y, this.x, this.y) - ed(P(b).x, P(b).y, this.x, this.y))[0]
        if (down === undefined) this.sv.t = 0; else if (!this.sv.t) this.sv = { t: T, ok: Math.random() < (al.length <= 1 ? 1 : this.f.save) }
        const far = this.far ? 215 : 78 + 26 * S.sc
        const spin = () => { this.ang += 0.02 * this.o.dir; const a = this.ang + s * TAU / B.slots.length; return [S.x + Math.cos(a) * far, S.y + Math.sin(a) * far * 0.75] }
        const L = S.L
        if (D.kit) {
            const mine = L[0] === s, held = L[0] >= 0, can = !((S.Lc[s] || 0) > T), br = (k) => LK.brPos(k)
            if (act && m.k === 'night') { if (mine) return [this.x, this.y]; const c = [[L[1], L[2]]]; if (S.ph === 3) for (let k = 0; k < 4; k++) if (S.br[k] > m.t1 + 0.3) c.push(br(k)); return c.sort((a, b) => ed(a[0], a[1], this.x, this.y) - ed(b[0], b[1], this.x, this.y))[0] }
            if (act && m.k === 'scale') { const q = m.mk[s]; if (q === 1 && !mine) return [L[1] + 20, L[2]]; if (q === 2) { const a = Math.atan2((this.y - L[2]) / 0.7, this.x - L[1]); let g = [L[1] + Math.cos(a) * 270, L[2] + Math.sin(a) * 270 * 0.7]; if (Math.hypot(g[0], g[1] / 0.7) > 560) { const b = Math.atan2(-L[2] / 0.7, -L[1]); g = [L[1] + Math.cos(b) * 270, L[2] + Math.sin(b) * 189] } return g } if (mine) return [this.x, this.y] }
            // 提燈：王的傷害要靠燈光，只顧輸出的人也會撿燈
            if (!held && can) { const near = al.filter((q) => !((S.Lc[q] || 0) > T)).sort((a, b) => ed(P(a).x, P(a).y, L[1], L[2]) - ed(P(b).x, P(b).y, L[1], L[2]))[0]; if (near === s) return [L[1], L[2]] }
            const lampOn = S.ph === 3 && !S.vu && !S.ok && (this.f.join > 0.5 || S.gt) && this.f.gated > 0
            if (mine) {
                if (lampOn) { const c = [0, 1, 2, 3].filter((k) => !(S.br[k] > T)).map(br).sort((a, b) => ed(a[0], a[1], this.x, this.y) - ed(b[0], b[1], this.x, this.y))[0]; if (c) return c.map((v) => v * 0.95) }
                if (act && m.k === 'orb' && S.so.length) { const o = S.so.slice().sort((a, b) => ed(a[1], a[2], S.x, S.y) - ed(b[1], b[2], S.x, S.y))[0], a = Math.atan2(o[2] - S.y, o[1] - S.x); return [S.x + Math.cos(a) * 230, S.y + Math.sin(a) * 165] }
                return spin()
            }
            if (act && m.k === 'orb' && S.so.length) { const so = S.so.slice().sort((a, b) => ed(a[1], a[2], S.x, S.y) - ed(b[1], b[2], S.x, S.y)), c = so.filter((o) => !held || ed(o[1], o[2], L[1], L[2]) > 230), o = c[al.filter((q) => q !== L[0]).indexOf(s) % Math.max(1, c.length)]; if (o) return [o[1], o[2]] }
            if (lampOn) { const lit = [0, 1, 2, 3].filter((k) => S.br[k] > T), j = al.filter((q) => q !== L[0]).indexOf(s); if (lit[j] !== undefined) return br(lit[j]).map((v) => v * 0.9) }
        } else if (act) {
            if (m.k === 'stk') return m.s === s ? [this.x, this.y] : [m.x + (i - 1) * 22, m.y]
            if (m.k === 'chain' && m.s !== s) { // 有鎖樁：離鎖樁最近的人去站，其他人去解鎖鏈
                const h = al.filter((q) => q !== m.s && (q === s || this.mates[q].at < 1e8))
                if (m.st) { const st = h.slice().sort((a, b) => ed(P(a).x, P(a).y, m.st[0], m.st[1]) - ed(P(b).x, P(b).y, m.st[0], m.st[1]))[0]; if (st === s && (h.length > 1 || T > m.t0 + 3)) return [m.st[0], m.st[1]] }
                return [m.x + 24, m.y]
            }
            if (m.k === 'spread') { const a = this.ang * 0 + (i / al.length) * TAU + 0.5; return [S.x + Math.cos(a) * 230, S.y + Math.sin(a) * 165] }
            if (m.k === 'rune') { const used = al.map((q) => [q, P(q)]), left = m.pl.map((q, k) => [k, q]), asg = {}; for (const [k, q] of left) { const c = used.filter(([u]) => asg[u] === undefined).sort((a, b) => ed(a[1].x, a[1].y, q[0], q[1]) - ed(b[1].x, b[1].y, q[0], q[1]))[0]; if (c) asg[c[0]] = k } if (asg[s] !== undefined) return m.pl[asg[s]] }
        }
        if (down !== undefined && this.sv.ok && T > this.sv.t + 0.8) { const o = P(down); return [o.x + 16, o.y] }
        return spin()
    }
    step(dt, S, B, LK, k) {
        const e = this.e, G = e.G, p = G.p, T = B.t; if (!this.on) return
        // 選卡：0.7 秒選一張（挑品質高的）
        if (e.B.cards && (this.pickT += dt) > 0.7) { this.pickT = 0; this.cAns = e.B.cSeq; let bi = 0, bv = -1; e.B.cards.forEach((c, j) => { const v = (c.q | 0) + (c.lv ? 0.5 : 0) + Math.random() * 0.3; if (v > bv) { bv = v; bi = j } }); this.cIdx = bi }
        const spd = G.st.speed * (p.slowT > 0 ? 0.6 : 1), bound = B.S.m && B.S.m.k === 'chain' && B.S.m.s === this.s
        if (p.dead || bound || ed(this.x, this.y, p.x, p.y) > 80) { this.x = p.x; this.y = p.y }
        let mv = 0
        if (!p.dead && !bound && S.ph > 0 && !S.res) {
            if (k % 4 === 0 || !this.dir) {
                for (const v of S.ev) if (v[2] === 'tg' && !this.see.has(v[0])) this.see.set(v[0], { v, at: v[1] + (Math.random() < this.o.miss ? 9 : 0.32 + Math.random() * 0.22), hit: v[1] + v[7] })
                for (const [id, q] of this.see) if (q.hit < T - 0.3) this.see.delete(id)
                const tg = [...this.see.values()].filter((q) => T >= q.at && q.hit > T - 0.05), g = this.goal(S, B, LK), cand = [g, [this.x, this.y]], R = S.ph === 3 && !B.D.kit ? S.R - 12 : B.D.R - 26
                for (const r of [70, 150, 240]) for (let j = 0; j < 12; j++) { const a = j * TAU / 12; cand.push([this.x + Math.cos(a) * r, this.y + Math.sin(a) * r]) }
                const cost = (c, sp, t0) => { // 走過去的途中，每個預警落下的那一刻會站在哪裡
                    let w = ed(c[0], c[1], g[0], g[1]); const d = Math.hypot(c[0] - this.x, c[1] - this.y) || 1
                    const at = (t) => { const q = Math.min(1, sp * Math.max(0, t - t0) / d); return [this.x + (c[0] - this.x) * q, this.y + (c[1] - this.y) * q] }
                    for (const q of tg) { const l = at(q.hit - T + 0.1); if (inTele(q.v, l[0], l[1], 10)) w += 1500 }
                    const f = at(0.8); if (Math.hypot(f[0], f[1] / 0.7) > R) w += 1200
                    if (B.D.kit) { for (const q of S.fl) if (q[1] < T + 0.8 && LK.qOf(f[0], f[1]) === q[0]) w += 500 } else if (S.an < 3 && ed(f[0], f[1], S.x, S.y) < 48 * S.sc) w += 300
                    return w
                }
                let b = g, bw = 1e9; for (const c of cand) { const w = cost(c, spd, 0); if (w < bw) { bw = w; b = c } }
                this.dir = Math.hypot(b[0] - this.x, b[1] - this.y) > 9 ? b : null
                if (bw >= 1500 && p.dashCd <= 0) { let a0 = null, dw = bw; for (let j = 0; j < 12; j++) { const a = j * TAU / 12, w = cost([this.x + Math.cos(a) * 150, this.y + Math.sin(a) * 150], 420, 0); if (w < dw) { dw = w; a0 = a } } const soon = tg.some((q) => q.hit - T < 0.35 && inTele(q.v, this.x, this.y, 6)); if (a0 !== null || soon) { this.dN++; this.dA = a0 === null ? this.ang : a0; this.dT = T; this.dashEnd = T + 0.3; this.dir = [this.x + Math.cos(this.dA) * 150, this.y + Math.sin(this.dA) * 150] } }
            }
            if (this.dir) { const dx = this.dir[0] - this.x, dy = this.dir[1] - this.y, d = Math.hypot(dx, dy); if (d > 3) { const v = Math.min(d, (T < this.dashEnd ? 420 : spd) * dt); this.x += dx / d * v; this.y += dy / d * v; this.fa = Math.atan2(dy, dx); mv = 1 } }
        }
        if (k % 2 === 0) { e.input([++this.sq, T, this.x, this.y, this.fa || 0, mv, this.dN, this.dA, this.dT, this.cAns, this.cIdx, 999], T) }
        this.r.P.get(this.s).seen = this.r.now
    }
}
// 打一場。o：{ boss, n, gear, team, cp：undefined 新規則｜null 修改前｜物件（覆寫） }
export function battle(o) {
    const RS = loadSrcOnce(), g = GEAR[o.gear], D0 = RS.BOSSES[o.boss], keep = { cp: D0.cp, need: D0.need }
    if (o.cp !== undefined) { RS.setCoop ? RS.setCoop(o.boss, o.cp) : 0 }
    try {
        const off = Math.floor(Math.random() * g.cls.length), cls = Array.from({ length: o.n }, (_, i) => g.cls[(off + i) % g.cls.length])
        const row = { id: 'sim', key: 'ab'.repeat(32), boss: o.boss, n: o.n, limit: o.boss === 'lichlord' ? 540 : 480, grace: 140, el: 0, mem: cls.map((c, s) => ({ s, n: 'P' + s, c, sk: String(s).repeat(64), save: mkSave(c, g), un: [], soul: null, left: false })) }
        const R = new Room(row), LK = R.sim.LK, B = R.B, bots = cls.map((c, s) => new Mate(R, s, c, PROF[o.team](s), { miss: o.miss ?? 0.12, dir: Math.random() < 0.5 ? 1 : -1 }))
        for (const b of bots) b.mates = bots
        const ph = [0, 0, 0, 0], gt = [0, 0, 0, 0]; let k = 0, enMax = 0
        while (!R.done && B.t < 900) { for (const b of bots) b.step(1 / 30, B.S, B, LK, k); R.step(1 / 30); k++; const S = B.S; if (S.ph && !S.sf) { ph[S.ph] += 1 / 30; if (S.gt) gt[S.ph] += 1 / 30 } enMax = Math.max(enMax, S.en) }
        const S = B.S, st = (R.done || { st: {} }).st, sum = (a) => (a || [0, 0, 0]).reduce((x, y) => x + y, 0)
        return { res: S.res || 'fail', why: S.why, phz: S.ph, ft: st.ft || 0, dn: S.dn || 0, mc: st.mc, mf: st.mf, ok: sum(st.mc), ng: sum(st.mf), en: enMax, ph: ph.slice(1), gt: gt.slice(1), raw: Object.values(st.pl || {}).reduce((a, q) => a + q[0], 0) / Math.max(1, st.ft || 1), errs: [...R.P.values()].reduce((a, P) => a + (P.eng ? P.eng.errs : 999), 0), err: [...R.P.values()].map((P) => P.eng && P.eng.lastErr).filter(Boolean)[0], cls }
    } finally { if (RS.setCoop) RS.setCoop(o.boss, undefined); else Object.assign(D0, keep) }
}
export { mkSave }
export const med = (a) => (a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : 0)
export const avg = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0)
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const [N = '10', bs = 'all', ns = '4', rules = 'old,new', gears = 'late,open', teams = 'coop,greedy,solo', js] = process.argv.slice(2), cp = js ? JSON.parse(js) : undefined
    console.log('王        人 裝備 隊伍   規則 | 通關  | 有效戰鬥秒（勝場） 最快 | 倒地  用完額度 | 機制成功率（成／敗） 狂暴 | 一／二／三階段（打不動） | 原始輸出')
    for (const boss of bs === 'all' ? ['gobking', 'lichlord'] : [bs]) for (const n of ns.split(',').map(Number)) for (const gear of gears.split(',')) for (const team of teams.split(',')) for (const rule of rules.split(',')) {
        const t0 = Date.now(), r = Array.from({ length: +N }, () => battle({ boss, n, gear, team, cp: rule === 'old' ? null : cp })), w = r.filter((x) => x.res === 'win'), f = (v, d = 0) => v.toFixed(d)
        console.log(`${boss.padEnd(9)} ${n} ${gear.padEnd(5)}${team.padEnd(7)}${rule.padEnd(4)}| ${String(w.length).padStart(2)}/${N} | ${f(med(w.map((x) => x.ft)))} 最快 ${w.length ? Math.min(...w.map((x) => x.ft)) : '-'} | 倒 ${f(avg(r.map((x) => x.dn)), 1)} 額度 ${r.filter((x) => x.why === 'dead').length} 滅 ${r.filter((x) => x.why === 'wipe').length} 時 ${r.filter((x) => x.why === 'time').length} | ${f(100 * r.reduce((a, x) => a + x.ok, 0) / Math.max(1, r.reduce((a, x) => a + x.ok + x.ng, 0)))}%（${f(avg(r.map((x) => x.ok)), 1)}／${f(avg(r.map((x) => x.ng)), 1)}）狂 ${f(avg(r.map((x) => x.en)), 1)} 各階段 ${[0, 1, 2].map((i) => r.reduce((a, x) => a + (x.mc ? x.mc[i] : 0), 0) + '/' + r.reduce((a, x) => a + (x.mf ? x.mf[i] : 0), 0)).join(' ')} | ${[0, 1, 2].map((i) => f(avg(r.map((x) => x.ph[i]))) + '(' + f(avg(r.map((x) => x.gt[i]))) + ')').join(' ')} | ${f(avg(r.map((x) => x.raw)))}/s${r.some((x) => x.errs) ? ' 引擎錯誤 ' + r.find((x) => x.errs).err : ''}　${((Date.now() - t0) / 1000).toFixed(0)}s`)
    }
}
