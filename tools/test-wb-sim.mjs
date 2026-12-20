// 世界 BOSS 模擬的快轉測試：N 個機器人直接餵 WbSim（不經網路），檢查三階段、鎮龍弩、救援、上限與結算。
//   node tools/test-wb-sim.mjs [人數=50] [每人每秒傷害=290] [--mech 0|1] [--v]
import { WbSim } from './worldboss/wb-sim.mjs'
const { D, ed } = globalThis.OL_WBDEF
const N = +(process.argv[2] || 50), DPS = +(process.argv[3] || 290), MECH = !process.argv.includes('--mech') || process.argv[process.argv.indexOf('--mech') + 1] !== '0', V = process.argv.includes('--v')
let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
function run(n, dps, mech, cheat, restarts = []) {
    let sim = new WbSim({ gather: 2, intro: 1 }, rnd), ri = 0; const bots = []
    for (let i = 0; i < n; i++) { sim.join(i, { name: 'b' + i, cls: i % 2 ? 'knight' : 'mage', lv: 50, cap: 4000, uid: 'u' + i }); bots.push({ s: i, sq: 0, x: (rnd() - 0.5) * 600, y: 300 + rnd() * 120, dc: [0, 0, 0, 0, 0], k: 0, dead: 0, tgt: i % 5 === 0 ? 2 : i % 5 === 1 ? 3 : i % 5 === 2 ? 1 : 0, late: i >= n - 3 }) }
    let wall = 0, evSeen = 0; const DT = 1 / 8, log = []
    while (sim.st < D.ST.WIN && wall < 1200) {
        wall += DT
        if (ri < restarts.length && sim.t >= restarts[ri]) { ri++; const q = sim.q; wall += 7; sim = WbSim.load(JSON.parse(JSON.stringify(sim.dump())), wall, rnd); sim.q = q + 64 } // 服務被重啟 7 秒：從存檔點接回
        const snap = sim.snapshot()
        for (const v of snap.ev) { if (v[0] <= evSeen) continue; evSeen = v[0]; if (V || ['ph', 'fly', 'crash', 'judge', 'brk', 'heart', 'end', 'shrink'].includes(v[2])) log.push(v.slice(1).join(' ')); if (v[2] === 'rev') { bots[v[3]].dead = 0; if (v[5]) { bots[v[3]].x = D.CAMP[0]; bots[v[3]].y = D.CAMP[1] } } }
        for (const b of bots) {
            if (b.late && sim.t < 120) continue
            if (sim.st === D.ST.FIGHT && !b.dead) {
                let tgt = b.tgt
                if (snap.m === 'a' && mech && b.s % 2) { const z = D.BZ[(b.s >> 1) % 4]; b.x += (z[0] - b.x) * 0.2; b.y += (z[1] - b.y) * 0.2 } // 近戰去拉弩
                else { const P = D.PARTS[tgt]; b.x += (D.boss[0] + P[0] - b.x) * 0.05 + (rnd() - 0.5) * 20; b.y += (D.boss[1] + P[1] + 150 - b.y) * 0.05 }
                if (snap.ht) tgt = 4
                b.dc[tgt] += (cheat && b.s === 0 ? 50000 : dps * (0.6 + rnd() * 0.8)) * DT
                if (rnd() < 0.3 * DT) b.k++
                if (rnd() < 0.004 * DT * (snap.ph + 1)) { b.dead = 1; b.dnT = sim.t }
            }
            sim.input(b.s, [++b.sq, b.x, b.y, 0, (b.dead ? 4 | (sim.t - b.dnT > 13 ? 32 : 0) : 0) | 1, b.dead ? 0 : 80, b.dc.map(Math.round), b.k, 0, 1], wall)
        }
        sim.step(DT, wall)
    }
    return { sim, r: sim.result(), log }
}
let fail = 0; const ok = (c, m, x) => { if (!c) fail++; console.log((c ? '  ok  ' : 'FAIL  ') + m + (x !== undefined ? '  ' + JSON.stringify(x) : '')) }
const a = run(N, DPS, MECH)
if (V) console.log(a.log.join('\n'))
console.log(`${N} 人、每人 ${DPS}/秒、機制 ${MECH ? '做' : '不做'}：${a.r.res}　${a.r.t} 秒　階段時間 ${a.r.phT}　斷部位 ${a.r.brk}　墜地 ${a.r.crash} 次`)
ok(a.r.res === 'win' && a.r.t > 300 && a.r.t < 900, '在時限內擊殺，而且不是秒殺', a.r.t)
ok(a.r.rows.every((r) => r.tier >= 0 && r.tier <= 3), '每個人都有等級')
{ const t = [0, 0, 0, 0]; a.r.rows.forEach((r) => t[r.tier]++); console.log('  等級分布（無／討伐者／勇者／英雄）', t, '稱號', a.r.titles); ok(t[3] >= 1 && t[3] <= Math.ceil(N * 0.2) + 3, '英雄約前 20%（加稱號得主）', t) }
ok(a.r.rows.reduce((s, r) => s + r.res, 0) > 0, '有人被救起')
const b = run(20, DPS, true), b2 = run(10, DPS, true); console.log(`20 人：${b.r.res} ${b.r.t} 秒　墜地 ${b.r.crash}　斷 ${b.r.brk}　｜ 10 人：${b2.r.res} ${b2.r.t} 秒`); ok(b.r.res === 'win' && b.r.t > 600 && b.r.t < 880, '基準 20 人（每人 290/秒、做機制）：認真打才打得完（10～14.5 分鐘）', b.r.t); ok(b.r.crash >= 1, '20 人拉得下古龍', b.r.crash); ok(b2.r.res === 'fail', '10 人打不完：人少不會無限降低難度', b2.r.t); ok(a.r.t < b.r.t * 0.8, '50 人明顯比 20 人快：血量不跟人數等比例增加', [a.r.t, b.r.t])
const c = run(20, DPS, true, true); { const r0 = c.r.rows.find((r) => r.slot === 0), avg = c.r.rows.reduce((s, r) => s + r.dmg, 0) / c.r.rows.length; console.log('作弊者被採計', r0.dmg, '平均', Math.round(avg), '超出', r0.over, c.r.flags); ok(r0.dmg < avg * 8, '改封包的人最多是一般玩家的幾倍（中位數 × 4 的上限）', +(r0.dmg / avg).toFixed(1)); ok(c.r.flags.length === 1, '留下異常紀錄') }
const d = run(6, 60, false); console.log(`弱隊 6 人：${d.r.res} ${d.r.t} 秒 階段 ${d.r.ph}`); ok(d.r.res === 'fail' && d.r.t >= 899, '打不完＝時間到失敗（沒有全滅機制）')
const e = run(N, DPS, MECH, false, [-1, 150, 460]); console.log(`重啟 3 次（集結中、第一階段、第三階段）：${e.r.res} ${e.r.t} 秒 斷 ${e.r.brk} 墜地 ${e.r.crash}`); { const t0 = a.r.rows.filter((r) => r.tier >= 1).length, t1 = e.r.rows.filter((r) => r.tier >= 1).length; ok(e.r.res === 'win' && Math.abs(e.r.t - a.r.t) < 120 && e.r.rows.length === N && t1 >= t0 - 2, '服務重啟後接回同一場：打得完、每個人的貢獻都還在', [e.r.t, e.r.rows.length, t0, t1]) }
process.exit(fail ? 1 : 0)
