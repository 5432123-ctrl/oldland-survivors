// 團本節奏模擬（無畫面）：直接跑 src/raid.js 主控端的戰鬥流程，用「照機制走的隊員＋固定的全隊輸出」量各階段時間、有沒有跳階段。
//   node tools/sim-raid.mjs [raid.js 路徑] [場數] [覆寫 JSON]　例：node tools/sim-raid.mjs src/raid.js 20 '{"lichlord":{"hp":[0,1,2,3,4]}}'
// 全隊輸出＝玩家打出的原始傷害（結算紀錄 st.pl 的加總 ÷ st.ft），王的減傷、虛弱由 raid.js 自己算。不模擬受傷與倒地：難度（倒地）要用多視窗實測。
import { raidSrc } from './raid-src.mjs'
import fs from 'node:fs'
import vm from 'node:vm'
import { pathToFileURL } from 'node:url'
export function boot(file, over) {
    let now = 1000
    const el = () => { const o = { style: {}, classList: { add() { }, remove() { }, toggle() { }, contains: () => false }, dataset: {}, appendChild() { }, insertBefore() { }, remove() { }, addEventListener() { }, querySelector: () => el(), querySelectorAll: () => [], setAttribute() { }, textContent: '', innerHTML: '', offsetWidth: 0, children: [], firstChild: null }; return o }
    const doc = { createElement: el, body: el(), querySelector: el, querySelectorAll: () => [], getElementById: el, addEventListener() { }, hidden: false, documentElement: el() }
    const win = { addEventListener() { } }
    const G = { p: { x: 0, y: 200, hp: 1000, maxHp: 1000, lvl: 20, dir: 0, dead: 0, god: 0 }, fx: [], shots: [], enemies: [], telegraphs: [], pending: [], shake: 0, t: 0, lvlQueue: 0, sgMax: 1, dg: {}, cls: 'knight', dmgDealt: 0 }
    const noop = () => { }
    const base = { G, $: el, clamp: (v, a, b) => Math.max(a, Math.min(b, v)), rnd: (a = 1, b) => (b === undefined ? Math.random() * a : a + Math.random() * (b - a)), esc: (s) => s, dirOf: () => 0, net: () => ({ online: true, sub: noop, unsub: noop, pub: noop }),
        spawnEnemy: (ty, o) => { const e = { ty, x: o.at[0], y: o.at[1], hp: 1, maxHp: 1, scale: 1, r: 30, d: {} }; G.enemies.push(e); return e }, etOf: () => ({}), CLASSES: {}, CLSK: ['knight'], mySkin: () => '', fxPack: (x) => x, fmtTime: (x) => '' + x, FONT: 'x', acct: () => null }
    const E = new Proxy(base, { get: (t, k) => (k in t ? t[k] : /^(soul|ofx|seat|nf|raidSoul)/.test(String(k)) ? undefined : noop) })
    const sess = {}
    const ctx = { window: win, document: doc, performance: { now: () => now }, Date, Math, console: { warn: (...a) => { if (process.env.V) console.log(...a) }, log() { } }, TextDecoder, TextEncoder, Uint32Array, Uint8Array, DataView, JSON, Map, Set, setTimeout: noop, setInterval: noop, clearInterval: noop, sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop }, localStorage: { getItem: () => null, setItem: noop, removeItem: noop }, navigator: {}, location: { hostname: 'x', search: '' }, addEventListener: noop, Image: function () { }, requestAnimationFrame: noop }
    vm.createContext(ctx); vm.runInContext(raidSrc(file), ctx)
    const RA = win.OLRaid(E)
    for (const b in over || {}) Object.assign(RA.BOSSES[b], over[b])
    return { RA, G, E, step: (dt) => { now += dt * 1000; G.t += dt }, now: () => now }
}
// 打一場。o：{ boss, n, dps（全隊每秒原始傷害）, skill 0～1（反應：越低越慢才開始做機制） , max }
export function fight(file, o, over) {
    const W = boot(file, over), { RA, G } = W, D = RA.BOSSES[o.boss], n = o.n
    RA.R.next = { rm: { id: 'sim', key: 'k', boss: o.boss, me: 0, mem: Array.from({ length: n }, (_, s) => ({ s, n: 'p' + s, c: 'knight', me: s === 0 })) }, t: 0, limit: o.boss === 'lichlord' ? 540 : 480, grace: 140 }
    RA.setup(); const B = RA.B
    B.S = RA.dbg.simNew(); B.host = true
    const P = Array.from({ length: n }, (_, s) => ({ s, x: Math.cos(s) * 200, y: 160, dc: 0, dv: 0 })), spd = 165, dt = 0.05
    const at = (s) => P[s], lk = RA.dbg.LK, tm = {}, log = { ph: {}, gt: 0, vu: 0, sf: 0, raw: 0 }
    const lag = 0.6 + (1 - (o.skill ?? 0.8)) * 2.5
    let mk = '', mt = 0, last = null
    for (let i = 0; i < 20000 && !B.S.res; i++) {
        W.step(dt)
        const S = B.S, m = S.m
        const k = m ? m.k + m.t0 : ''; if (k !== mk) { mk = k; mt = S.t }
        const act = m && S.t - mt > lag
        for (const p of P) {
            let tx = null, ty = null; const i = p.s, me = i
            if (D.kit) {
                const L = S.L, mine = L[0] === me, held = L[0] >= 0
                if (act && m.k === 'night') { if (!mine) { tx = L[1]; ty = L[2] } else { tx = p.x; ty = p.y } }
                else if (act && m.k === 'scale') { const q = m.mk[me]; if (q === 1 && !mine) { tx = L[1] + 20; ty = L[2] } else if (q === 2) { const a = Math.atan2(p.y - L[2], p.x - L[1]); tx = L[1] + Math.cos(a) * 330; ty = L[2] + Math.sin(a) * 330 * 0.7; if (Math.hypot(tx, ty / 0.7) > 560) { tx = -L[1] * 0.6; ty = -L[2] * 0.6 } } }
                else if (!held && !((S.Lc[me] || 0) > S.t)) { const c = P.filter((q) => !((S.Lc[q.s] || 0) > S.t)).sort((a, b) => Math.hypot(a.x - L[1], a.y - L[2]) - Math.hypot(b.x - L[1], b.y - L[2]))[0]; if (c === p) { tx = L[1]; ty = L[2] } }
                if (tx === null && mine) {
                    if (S.ph === 3 && !S.vu && !S.ok) { let bi = -1, bd = 1e9; for (let q = 0; q < 4; q++) if (!(S.br[q] > S.t)) { const b = lk.brPos(q), d = Math.hypot(b[0] - p.x, b[1] - p.y); if (d < bd) { bd = d; bi = q } } if (bi >= 0) { const b = lk.brPos(bi); tx = b[0]; ty = b[1] } }
                    if (tx === null && act && m.k === 'orb' && S.so.length) { const o = S.so.slice().sort((a, b) => Math.hypot(a[1] - S.x, a[2] - S.y) - Math.hypot(b[1] - S.x, b[2] - S.y))[0], a = Math.atan2(o[2] - S.y, o[1] - S.x); tx = S.x + Math.cos(a) * 250; ty = S.y + Math.sin(a) * 175 }
                    if (tx === null) { tx = S.x + 100; ty = S.y }
                }
                if (tx === null && act && m.k === 'orb') { const o = S.so.filter((o, q) => q % n === i)[0]; if (o) { tx = o[1]; ty = o[2] } }
                if (tx === null && S.ph === 3 && !S.vu && !S.ok) { const lit = [0, 1, 2, 3].filter((q) => S.br[q] > S.t), j = P.filter((q) => q.s !== L[0]).indexOf(p); if (lit[j] !== undefined) { const b = lk.brPos(lit[j]); tx = b[0] * 0.9; ty = b[1] * 0.9 } }
            } else if (act) {
                if (m.k === 'chain' && m.st && me !== m.s && me === [0, 1, 2, 3].find((q) => q !== m.s)) { tx = m.st[0]; ty = m.st[1] } // 鎖樁：編號最小的隊友去站
                else if (m.k === 'stk' || m.k === 'chain') { if (m.s !== me) { tx = m.x; ty = m.y } else { tx = p.x; ty = p.y } }
                else if (m.k === 'spread') { const a = (i / n) * 6.283; tx = S.x + Math.cos(a) * 260; ty = S.y + Math.sin(a) * 180 }
                else if (m.k === 'rune') { const q = m.pl[i % m.pl.length]; if (q) { tx = q[0]; ty = q[1] } }
            }
            if (tx === null) { const a = Math.atan2(p.y - S.y, p.x - S.x) + 0.2; tx = S.x + Math.cos(a) * 130; ty = S.y + Math.sin(a) * 100 }
            const dx = tx - p.x, dy = ty - p.y, d = Math.hypot(dx, dy), v = spd * dt; if (d > 4) { p.x += dx / d * Math.min(v, d); p.y += dy / d * Math.min(v, d) }
            const q = Math.hypot(p.x, p.y / 0.7); if (q > 600) { p.x *= 600 / q; p.y *= 600 / q }
            if (S.ph > 0 && !S.sf) { const h = o.dps / n * dt * (0.7 + 0.6 * Math.random()); p.dc += h; if (S.vu && !S.arm) p.dv += h; log.raw += h }
            if (p.s === B.me) { G.p.x = p.x; G.p.y = p.y; B.dc = p.dc; B.dv = p.dv } else { const M = B.mates[p.s]; Object.assign(M, { tx: p.x, ty: p.y, dc: p.dc, dv: p.dv, seen: W.now(), down: false, pick: S.ph === 0 ? S.t < 24 : S.sf ? S.t - S.s0 < 9 : false, adc: Object.fromEntries(S.ad.map((a) => [a[0], (M.adc[a[0]] || 0) + 60])) }) }
        }
        const S1 = B.S, t0 = S1.t
        RA.tick(dt)
        if (B.S.ph && !B.S.res) { const e = tm[B.S.ph] = tm[B.S.ph] || { f: 0, sf: 0, gt: 0, vu: 0 }; if (B.S.sf) e.sf += dt; else { e.f += dt; if (B.S.gt) e.gt += dt; if (B.S.vu && !B.S.arm) e.vu += dt } }
        if (B.S.ph === 3 && B.S.ok && !log.ok3) log.ok3 = tm[3].f
        if (o.max && t0 > o.max) break
    }
    const S = B.S, sum = (k) => [1, 2, 3].reduce((a, p) => a + (tm[p] ? tm[p][k] : 0), 0)
    return { res: S.res, ph: S.ph, total: S.te || S.t, fight: sum('f'), p: [1, 2, 3].map((p) => (tm[p] ? tm[p].f : 0)), gt: [1, 2, 3].map((p) => (tm[p] ? tm[p].gt : 0)), mc: S.mc, mf: S.mf, hp: S.hp / S.mx, eff: sum('f') ? (S.mx - S.hp) / log.raw : 0, ok3: log.ok3 }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
    const file = process.argv[2] || 'src/raid.js', N = +process.argv[3] || 10, over = process.argv[4] ? JSON.parse(process.argv[4]) : null
    const med = (a) => a.slice().sort((x, y) => x - y)[a.length >> 1], f0 = (v) => String(Math.round(v)).padStart(4)
    console.log('BOSS      人 全隊原始輸出 反應 | 勝率 到第三 | 開戰到擊殺  有效戰鬥 | 一／二／三階段（鎖血秒數）')
    for (const [boss, n, dps, skill] of [['gobking', 4, 19400, 0.8], ['gobking', 4, 4300, 0.8], ['lichlord', 4, 15600, 0.8], ['lichlord', 4, 20000, 1], ['lichlord', 4, 30000, 1], ['lichlord', 4, 8000, 0.7], ['lichlord', 4, 4300, 0.6], ['lichlord', 4, 3000, 0.6], ['lichlord', 3, 11700, 0.8], ['lichlord', 2, 7400, 0.8], ['lichlord', 2, 2200, 0.6]]) {
        const r = Array.from({ length: N }, () => fight(file, { boss, n, dps, skill }, over)), w = r.filter((x) => x.res === 'win')
        console.log(`${boss.padEnd(9)} ${n} ${String(dps).padStart(6)}/s ${skill} | ${f0(w.length / N * 100)}% ${f0(r.filter((x) => x.ph === 3).length / N * 100)}% | ${f0(med(r.map((x) => x.total)))} 秒 ${f0(med(r.map((x) => x.fight)))} 秒 | ${[0, 1, 2].map((i) => f0(med(r.map((x) => x.p[i]))) + '(' + f0(med(r.map((x) => x.gt[i]))).trim() + ')').join(' ')}　最短 ${f0(Math.min(...r.map((x) => x.fight)))}　倍率 ${med(r.map((x) => x.eff)).toFixed(2)}`)
    }
}
