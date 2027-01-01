// 血月古龍 v3（2027-01 全面重整）的機器人快轉：同一組機器人可以餵新舊兩版模擬，比較改版前後。
//   機器人會「看預警」：每一個預警／噴火／震地事件，到生效那一刻還站在範圍裡的人，依自己的閃避率決定有沒有躲開；
//   沒躲開＝扣生命（最大生命的百分比，裝備平均減 15%）、帶侵蝕的招式加一層、即死招式直接倒地。沒有藥水，只有每秒少量自然回復。
//   這是營運估算用的模型，不是精確預報：閃避率、回復量都是假設值（見報告）。
//   node tools/worldboss/sim-v3.mjs            → 改版前後比較表＋各種隊伍的結果
//   import { run } from './sim-v3.mjs'          → tools/test-wb-sim.mjs 用
import fs from 'node:fs'
import { execSync } from 'node:child_process'
import { WbSim } from './wb-sim.mjs'
const { D, ed } = globalThis.OL_WBDEF
const TAU = Math.PI * 2, DT = 1 / 8

// 站在 (x, y) 的人，在「現在」會不會被這個事件打到。回傳 0 或傷害（百分比）
function tgIn(x, y, v) { const sh = v[3], X = v[4], Y = v[5], R = v[6], o = v[9] || {}; if (sh === 0) return ed(x, y, X, Y) < R; if (sh === 1) { const sx = x - X, sy = (y - Y) / D.YS; let da = Math.atan2(sy, sx) - o.a; da = Math.atan2(Math.sin(da), Math.cos(da)); return Math.hypot(sx, sy) < R && Math.abs(da) < o.w } const ux = Math.cos(o.a), uy = Math.sin(o.a) * D.YS, ul = Math.hypot(ux, uy), rx = x - X, ry = y - Y, al = (rx * ux + ry * uy) / ul, pe = Math.abs(rx * uy - ry * ux) / ul; return al > -10 && al < o.len && pe < o.w }
function brIn(x, y, v, u) { const sx = x - v[3], sy = (y - v[4]) / D.YS; if (Math.hypot(sx, sy) > v[5]) return false; const g = v[6] + (v[7] - v[6]) * u; let da = Math.atan2(sy, sx) - g; da = Math.atan2(Math.sin(da), Math.cos(da)); return Math.abs(da) < 0.3 }

// opt：{ n, dps, skill（閃避率 0～1）, follow（跟弱點的反應秒數；Infinity＝不換目標）, rs／bz（做不做月石共鳴／鎮龍弩）, tap（龍焰每秒點幾下）,
//        still（幾個人站著不動、不閃）, aoe（範圍技：同一份傷害同時報在頭身尾三處）, regen（每秒回復 %）, v2（設定）, seed, max（最多模擬幾秒）, old（舊版模擬：沒有弱點／自動復活）, restarts, cheat, onTick }
export function run(Sim, opt = {}) {
    const o = { n: 20, dps: 1900, skill: 0.8, follow: 0.9, rs: true, bz: true, tap: 2.6, still: 0, aoe: false, regen: 0.8, seed: 12345, max: 4000, ...opt }
    let seed = o.seed; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
    let sim = new Sim({ gather: 2, intro: 1, ...(o.v2 ? { v2: o.v2 } : {}) }, rnd), ri = 0
    const bots = [], st = { gT: 0, casts: {}, dist: 0, turn: 0, fightT: 0, hits: 0, dodged: 0, evs: [], deaths: { er: 0, le: 0, hp: 0 } }
    for (let i = 0; i < o.n; i++) { const cls = ['knight', 'mage', 'archer', 'swordsman'][i % 4]; sim.join(i, { name: 'b' + i, cls, lv: 50, cap: 4000, uid: 'u' + i }); bots.push({ s: i, sq: 0, x: (rnd() - 0.5) * 600, y: 300 + rnd() * 120, dc: [0, 0, 0, 0, 0], k: 0, dead: 0, hp: 100, er: 0, why: 0, heal: 0, still: i >= o.n - o.still, tw: 0, skill: typeof o.skill === 'function' ? o.skill(i) : o.skill, dpsK: typeof o.dpsK === 'function' ? o.dpsK(i) : 1, brHit: {}, tgt0: [0, 2, 3, 1, 0][i % 5] }) }
    let wall = 0, evSeen = 0, pend = [], brs = [], lb = null
    const hurt = (b, pct, er, le, avoid) => {
        if (b.dead || sim.t < (b.inv || 0)) return
        if (avoid && !b.still && rnd() < b.skill) { st.dodged++; return }
        st.hits++
        if (le) { b.dead = 1; b.why = 2; st.deaths.le++; return }
        b.hp -= pct * 0.85; if (er && !o.old) b.er++
        if (!o.old && b.er >= D.ER) { b.dead = 1; b.why = 1; st.deaths.er++ } else if (b.hp <= 0) { b.dead = 1; b.why = 3; st.deaths.hp++ }
    }
    while (sim.st < D.ST.WIN && wall < o.max) {
        wall += DT
        if (o.restarts && ri < o.restarts.length && sim.t >= o.restarts[ri]) { ri++; const q = sim.q; wall += 7; sim = Sim.load(JSON.parse(JSON.stringify(sim.dump())), wall, rnd); sim.q = q + 64 }
        const snap = sim.snapshot(), fight = sim.st === D.ST.FIGHT, B = snap.b
        if (fight && sim.mode !== 'w') { st.fightT += DT; if (lb) { st.dist += Math.hypot(sim.b.x - lb[0], (sim.b.y - lb[1]) / D.YS); st.turn += Math.abs(Math.atan2(Math.sin(sim.b.a - lb[2]), Math.cos(sim.b.a - lb[2]))) } lb = [sim.b.x, sim.b.y, sim.b.a] } else lb = null
        if (fight && sim.mode === 'g') st.gT += DT
        for (const v of snap.ev) {
            if (v[0] <= evSeen) continue; evSeen = v[0]; const k = v[2]
            st.evs.push(v)
            if (k === 'tg') { const nm = (v[9] && v[9].n) || 'tg'; if (nm !== 'claw2' && nm !== 'met') st.casts[nm] = (st.casts[nm] || 0) + 1; pend.push({ at: v[1] + v[7], v }) }
            else if (k === 'br') { st.casts[v[13] ? 'spin' : 'breath'] = (st.casts[v[13] ? 'spin' : 'breath'] || 0) + 1; brs.push({ t0: v[1] + v[8], t1: v[1] + v[8] + v[9], v }) }
            else if (k === 'ring') { if (v[5] === 0) st.casts.quake = (st.casts.quake || 0) + 1; pend.push({ at: v[1] + v[7], ring: v }) }
            else if (k === 'roar') { st.casts.roar = (st.casts.roar || 0) + 1; for (const b of bots) hurt(b, v[4] * (v[5] || 1), 0, 0, false) }
            else if (k === 'judge') pend.push({ at: v[1] + v[3], judge: v })
            else if (k === 'clr' && v[4] === 0) { for (const b of bots) hurt(b, v[5], 1, 0, false) }
            else if (k === 'rsr') { if (v[4] === 0) for (const b of bots) hurt(b, v[5], 1, 0, false); else for (const b of bots) b.er = Math.max(0, b.er - 1) }
            else if (k === 'clr' && v[4] === 1) { for (const b of bots) b.er = Math.max(0, b.er - 1) }
            else if (k === 'crash') { for (const b of bots) b.er = Math.max(0, b.er - 1) }
            else if (k === 'rev') { const b = bots[v[3]]; if (b) { b.dead = 0; b.hp = o.old ? 30 : 50; b.er = 0; b.inv = sim.t + 3; if (!o.old || v[5]) { b.x = o.old ? D.CAMP[0] : v[5]; b.y = o.old ? D.CAMP[1] : v[6] } } }
            else if (k === 'wvs') for (const b of bots) { b.hp = 100; b.er = 0 }
        }
        // 生效的預警
        for (let i = pend.length - 1; i >= 0; i--) { const q = pend[i]; if (sim.t < q.at) continue; pend.splice(i, 1)
            if (q.v) { const oo = q.v[9] || {}; for (const b of bots) if (tgIn(b.x, b.y, q.v)) hurt(b, q.v[8], oo.er, oo.le, true) }
            else if (q.ring) { const r = q.ring; for (const b of bots) { const d = ed(b.x, b.y, r[3], r[4]); if (d > r[5] && d < r[5] + r[6]) hurt(b, r[8], r[9], 0, true) } }
            else if (q.judge) { for (const b of bots) hurt(b, q.judge[4], q.judge[5], 0, true) } }
        for (let i = brs.length - 1; i >= 0; i--) { const q = brs[i]; if (sim.t > q.t1) { brs.splice(i, 1); continue } if (sim.t < q.t0) continue
            const u = (sim.t - q.t0) / (q.t1 - q.t0); for (const b of bots) if (!b.brHit[q.v[0]] && brIn(b.x, b.y, q.v, u)) { b.brHit[q.v[0]] = 1; hurt(b, q.v[10], q.v[14], 0, true) } }
        const w = snap.wk ? snap.wk[0] : 0, rs = snap.rs
        for (const b of bots) {
            if (fight && !b.dead) {
                b.hp = Math.min(100, b.hp + o.regen * DT); b.heal += o.regen * DT
                if (!b.still) {
                    const ri2 = rs ? b.s % rs[3].length : -1
                    if (rs && o.rs && Math.floor(b.s / rs[3].length) < Math.ceil(rs[2] * 1.5)) { const z = D.PIL[rs[3][ri2][0]]; b.x += (z[0] - b.x) * 0.25; b.y += (z[1] + 30 - b.y) * 0.25 }
                    else if (snap.m === 'a' && o.bz && (o.old ? b.s % 2 : b.s < Math.ceil((snap.bk || 4) * (snap.bn || 1) * 1.5))) { const z = D.BZ[(o.old ? b.s >> 1 : b.s) % 4]; b.x += (z[0] - b.x) * 0.2; b.y += (z[1] - b.y) * 0.2 }
                    else { const ang = b.s * 2.39996, r = b.s % 3 ? 220 : 420; b.x += (B[0] + Math.cos(ang) * r - b.x) * 0.05 + (rnd() - 0.5) * 20; b.y += (B[1] + Math.sin(ang) * r * 0.7 - b.y) * 0.05 }
                }
                let tgt = b.tgt0
                if (!o.old) { if (w >= 0 && w !== b.tw && o.follow !== Infinity) { if (b.twW !== w) { b.twW = w; b.twT = sim.t + o.follow * (0.6 + rnd() * 0.8) } else if (sim.t >= b.twT) b.tw = w } tgt = o.follow === Infinity ? (b.s % 3) : b.tw }
                if (snap.ht) tgt = 4
                const d = (o.cheat && b.s === 0 ? 50000 : o.dps * b.dpsK * (0.6 + rnd() * 0.8)) * DT
                if (o.aoe && !o.old) { b.dc[0] += d; b.dc[1] += d; b.dc[2] += d; if (snap.ht) b.dc[4] += d } else if (o.old || w >= 0 || o.blind) b.dc[tgt] += d
                if (rnd() < 0.3 * DT) b.k++
            }
            let ck = [0, 0]; if (snap.cl && snap.cl[1] === 1 && !b.dead) { if (b.clId !== snap.cl[0]) { b.clId = snap.cl[0]; b.clN = 0 } b.clN += (o.cheat && b.s === 0 ? 200 : o.tap * (0.7 + rnd() * 0.6)) * DT; ck = [b.clId, Math.floor(b.clN)] }
            if (b.dead && !b.dnT2) b.dnT2 = sim.t; if (!b.dead) b.dnT2 = 0
            sim.input(b.s, [++b.sq, b.x, b.y, 0, (b.dead ? 4 | (o.old && sim.t - b.dnT2 > 13 ? 32 : 0) : 0) | 1, b.dead ? 0 : Math.round(b.hp), b.dc.map(Math.round), b.k, 0, 1, o.pots ? { pot_r: 3 } : 0, ck, [b.er, b.why, Math.round(b.heal)]], wall)
        }
        if (o.onTick) o.onTick(sim, bots, snap)
        sim.step(DT, wall)
    }
    return { sim, r: sim.result(), st, bots }
}

// ── 直接執行：改版前後比較
if (process.argv[1] && process.argv[1].endsWith('sim-v3.mjs')) {
    const tmp = new URL('./.wb-sim-old.mjs', import.meta.url); let Old = null
    try { fs.writeFileSync(tmp, execSync('git show origin/codex:tools/worldboss/wb-sim.mjs', { cwd: new URL('.', import.meta.url), encoding: 'utf8', maxBuffer: 1 << 24 })); Old = (await import(tmp.href)).WbSim } catch (e) { console.log('（讀不到改版前的模擬，只跑新版）', e.message) } finally { try { fs.unlinkSync(tmp) } catch {} }
    const LIVE = { hp12: 20000000, ph2: 0.75, ph3: 0.5, phK: [1, 0.75, 1.15, 1.45], clash: { cd: 65 } } // 封測最後一版（v1.25.7）線上的設定
    const row = (name, x) => { const m = x.st.fightT / 60, c = x.st.casts, tot = Object.values(c).reduce((a, b) => a + b, 0), T = x.r.tel; console.log(`${name.padEnd(30)} ${x.r.res} ${String(x.r.t).padStart(4)}秒 討伐${x.r.wave} 階段${JSON.stringify(x.r.phT.slice(1))} 出招${(tot / m).toFixed(1)}/分（地面 ${((tot - (c.dive || 0)) / (x.st.gT / 60)).toFixed(1)}/分） 移動${(x.st.dist / x.st.fightT).toFixed(0)}/秒 轉身${(x.st.turn / x.st.fightT).toFixed(2)}弧度/秒 倒地${x.r.rows.reduce((a, r) => a + r.downs, 0)}${T ? ` 全滅${T.wipes} 保護${T.seal}秒 免疫傷害${Math.round(T.imm.reduce((a, b) => a + b, 0) / 1e4)}萬 門檻擋下${Math.round(T.gate / 1e4)}萬 機制${JSON.stringify(T.mech)} 死因${JSON.stringify(T.dth)}` : ''}`) }
    console.log('── 改版前（v2.1＋封測最後的線上數值） vs 改版後（v3）：20 人、每人每秒 2900（封測 12-25 的真人平均）、閃避率 0.8')
    if (Old) row('改版前', run(Old, { n: 20, dps: 2900, v2: LIVE, old: true }))
    row('改版後', run(WbSim, { n: 20, dps: 2900 }))
    console.log('── 改版後：各種隊伍')
    for (const [nm, op] of [['高手 20 人（閃避 0.9）', { n: 20, dps: 2900, skill: 0.9 }], ['一般 20 人（閃避 0.7）', { n: 20, dps: 2900, skill: 0.7 }], ['生疏 20 人（閃避 0.5）', { n: 20, dps: 2900, skill: 0.5 }], ['站樁 20 人（不閃不走位）', { n: 20, dps: 2900, still: 20 }],
        ['火力 3 倍但不做機制', { n: 20, dps: 8700, rs: false, bz: false, tap: 0, skill: 0.9 }], ['火力 3 倍、做機制', { n: 20, dps: 8700, skill: 0.9 }], ['範圍技同時報三處', { n: 20, dps: 2900, aoe: true }], ['不跟弱點（各打各的）', { n: 20, dps: 2900, follow: Infinity, blind: true }],
        ['開服第 3 天火力（每秒 900）', { n: 20, dps: 900 }], ['開服第 3 天火力（每秒 1500）', { n: 20, dps: 1500 }], ['6 人', { n: 6, dps: 2900 }], ['50 人', { n: 50, dps: 2900 }]]) row(nm, run(WbSim, op))
}
