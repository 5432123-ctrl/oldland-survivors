// 世界 BOSS 平衡表（2026-12-22）：不同人數、不同每人每秒傷害下，古龍與黑化聖誕老人的最大生命、擊殺時間與階段時間。只在記憶體快轉，不連任何服務。
//   node tools/worldboss/sim-balance.mjs
import { WbSim } from './wb-sim.mjs'
import { XmasSim } from './xmas-sim.mjs'
const { D } = globalThis.OL_WBDEF, { X } = globalThis.OL_XMASDEF
// K：把「紀錄裡的每人每秒傷害」換成模擬的輸入（校準：12 人用真人那一場的分布，要在 899 秒左右打倒 1859 萬的古龍）；DR：每秒倒地機率的基數（真人那一場 12 人 15 分鐘只倒地 1 次）
const K = +(process.env.K || 1), DR = +(process.env.DR || 0.0003)
let seed = 1; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
// 真人紀錄（2026-12-20 21:00 公開測試服 12 人）：每人整場平均每秒傷害，由高到低。平均約 1723、中位數約 1235。
const REAL = [5226, 4394, 2795, 2017, 1975, 1392, 1081, 619, 436, 429, 262, 208]
const dpsOf = (i, n, dps) => dps === 'real' ? REAL[Math.floor(i * 12 / n) % 12] : dps
function dragon(n, dps, mech = true, lateN = 0) {
    seed = 12345 + n; const sim = new WbSim({ gather: 2, intro: 1 }, rnd), bots = []
    for (let i = 0; i < n; i++) { sim.join(i, { name: 'b' + i, cls: i % 2 ? 'knight' : 'mage', lv: 50, cap: 4000, uid: 'u' + i }); bots.push({ s: i, sq: 0, x: (rnd() - 0.5) * 600, y: 300 + rnd() * 120, dc: [0, 0, 0, 0, 0], k: 0, dead: 0, tgt: i % 5 === 0 ? 2 : i % 5 === 1 ? 3 : i % 5 === 2 ? 1 : 0, late: i >= n - lateN, dps: dpsOf(i, n, dps) * K }) }
    let wall = 0, evSeen = 0; const DT = 1 / 8
    while (sim.st < D.ST.WIN && wall < 4000) {
        wall += DT; const snap = sim.snapshot()
        for (const v of snap.ev) { if (v[0] <= evSeen) continue; evSeen = v[0]; if (v[2] === 'rev') { bots[v[3]].dead = 0 } }
        for (const b of bots) {
            if (b.late && sim.t < 300) continue
            if (sim.st === D.ST.FIGHT && !b.dead) {
                let tgt = b.tgt
                if (snap.m === 'a' && mech && b.s % 2) { const z = D.BZ[(b.s >> 1) % 4]; b.x += (z[0] - b.x) * 0.2; b.y += (z[1] - b.y) * 0.2 }
                else { const B = snap.b, ang = b.s * 2.39996, r = b.s % 3 ? 220 : 420; b.x += (B[0] + Math.cos(ang) * r - b.x) * 0.05 + (rnd() - 0.5) * 20; b.y += (B[1] + Math.sin(ang) * r * 0.7 - b.y) * 0.05 }
                if (snap.ht) tgt = 4
                b.dc[tgt] += b.dps * (0.6 + rnd() * 0.8) * DT
                if (rnd() < DR * DT * (snap.ph + 1)) { b.dead = 1; b.dnT = sim.t }
            }
            sim.input(b.s, [++b.sq, b.x, b.y, 0, (b.dead ? 4 | (sim.t - b.dnT > 13 ? 32 : 0) : 0) | 1, b.dead ? 0 : 80, b.dc.map(Math.round), b.k, 0, 1], wall)
        }
        sim.step(DT, wall)
    }
    const r = sim.result(); return { mx: r.mx, res: r.res, t: r.t, wave: r.wave, phT: r.phT }
}
function xmas(n, dps, mech = true) {
    seed = 777 + n; const sim = new XmasSim({ gather: 2, intro: 1, limit: 900, late: 600 }, rnd), bots = []
    for (let i = 0; i < n; i++) { sim.wall = 0; sim.join(i, { name: 'b' + i, cls: i % 2 ? 'knight' : 'mage', lv: 50, uid: 'u' + i }); bots.push({ s: i, sq: 0, x: (rnd() - 0.5) * 600, y: 300 + rnd() * 120, dc: [0, 0, 0, 0, 0], k: 0, dead: 0, dps: dpsOf(i, n, dps) * K }) }
    let wall = 0, evSeen = 0, ok = 0, bad = 0; const DT = 1 / 8
    while (sim.st < D.ST.WIN && wall < 1300) {
        wall += DT; const snap = sim.snapshot()
        for (const v of snap.ev) { if (v[0] <= evSeen) continue; evSeen = v[0]; if (v[2] === 'rev') { const q = bots[v[3]]; if (q) q.dead = 0 } if (v[2] === 'stormx') v[3] ? ok++ : bad++ }
        const frozen = []; for (const p of sim.pl.values()) if (p.fz) frozen.push(p)
        for (const b of bots) {
            const p = sim.pl.get(b.s)
            if (sim.st === D.ST.FIGHT && !b.dead && !p.fz) {
                const bi = b.s % 4, rank = Math.floor(b.s / 4); let busy = false, tx, ty
                if (mech && snap.m === 's' && rank < snap.bn + 1 && snap.bl[bi] < 100) { tx = X.BELL[bi][0]; ty = X.BELL[bi][1] + 40; busy = true }
                else if (b.s % 5 === 4 && frozen.length) { const q = frozen[b.s % frozen.length]; tx = q.x + 20; ty = q.y + 10 }
                else { const B = snap.b, ang = b.s * 2.39996, r = b.s % 3 ? 200 : 400; tx = B[0] + Math.cos(ang) * r; ty = B[1] + Math.sin(ang) * r * D.YS }
                const dx = tx - b.x, dy = ty - b.y, dd = Math.hypot(dx, dy), st = Math.min(dd, 250 * DT); if (dd > 4) { b.x += dx / dd * st; b.y += dy / dd * st }
                if (!busy) b.dc[0] += b.dps * (0.6 + rnd() * 0.8) * DT
                if (rnd() < DR * DT * (snap.ph + 1)) { b.dead = 1; b.dnT = sim.t }
            }
            if (p.fz) { b.x = p.x; b.y = p.y }
            sim.input(b.s, [++b.sq, b.x, b.y, 0, (b.dead ? 4 | (sim.t - b.dnT > 13 ? 32 : 0) : 0) | 1, b.dead ? 0 : 80, b.dc.map(Math.round), b.k, 0, 1], wall)
        }
        sim.step(DT, wall)
    }
    const r = sim.result(); return { mx: r.mx, res: r.res, t: r.t, phT: r.phT, bells: ok + '/' + (ok + bad), hp: r.hp }
}
const ONLY = process.env.CAL
if (ONLY) { for (const k of [1]) { const r = dragon(12, 'real'); console.log('K', K, 'DR', DR, r) } process.exit(0) }
const NS = [1, 3, 6, 12, 18, 24, 36, 50]
console.log('── 古龍（每次討伐 15 分鐘；括號＝第幾次討伐打倒）')
for (const dps of [1300, 1723, 2100, 'real']) for (const n of NS) { const r = dragon(n, dps); console.log(`  每人 ${dps}/秒　${String(n).padStart(2)} 人　生命 ${(r.mx / 1e4).toFixed(0).padStart(5)} 萬　${r.res} ${String(r.t).padStart(4)} 秒（第 ${r.wave} 次）　階段 ${r.phT.slice(2)}`) }
{ const r = dragon(12, 1723, true, 4); console.log(`  中途加入：8 人開戰、4 人第 300 秒才出手　最後生命 ${(r.mx / 1e4).toFixed(0)} 萬　${r.res} ${r.t} 秒（第 ${r.wave} 次）`) }
console.log('── 黑化聖誕老人（單次 15 分鐘）')
for (const dps of [1300, 1723, 2100]) for (const n of NS) { const r = xmas(n, dps); console.log(`  每人 ${dps}/秒　${String(n).padStart(2)} 人　生命 ${(r.mx / 1e4).toFixed(0).padStart(5)} 萬　${r.res} ${String(r.t).padStart(4)} 秒　階段 ${r.phT.slice(2)}　鐘聲 ${r.bells}`) }
for (const n of [6, 12, 24]) { const r = xmas(n, 1723, false); console.log(`  不敲鐘　每人 1723/秒　${n} 人　${r.res} ${r.t} 秒`) }
