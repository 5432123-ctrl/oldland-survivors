// 世界 BOSS 模擬的快轉測試：N 個機器人直接餵 WbSim（不經網路），檢查三階段、鎮龍弩、救援、上限與結算。
//   2026-12-22：生命改成依人數等比例（12 人 1500 萬）。這支測試的機器人倒地率比真人高很多，預設輸出用 1900 才打得完；對照真人紀錄的平衡表在 tools/worldboss/sim-balance.mjs。
//   node tools/test-wb-sim.mjs [人數=50] [每人每秒傷害=1900]（基準＝2026-12-20 第一場實測：公開測試服 7 人 246 秒打掉 283 萬，平均每人每秒約 1640） [--mech 0|1] [--v]
import { WbSim } from './worldboss/wb-sim.mjs'
const { D, ed, dir8 } = globalThis.OL_WBDEF
const N = +(process.argv[2] || 50), DPS = +(process.argv[3] || 1900), MECH = !process.argv.includes('--mech') || process.argv[process.argv.indexOf('--mech') + 1] !== '0', V = process.argv.includes('--v')
let seed = 12345; const rnd = () => (seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296
function run(n, dps, mech, cheat, restarts = [], tap = 2.6, v2) { // tap：龍焰對抗時每個機器人每秒點幾下（0＝不點）
    let sim = new WbSim({ gather: 2, intro: 1, ...(v2 ? { v2 } : {}) }, rnd), ri = 0; const bots = [], cls = []
    for (let i = 0; i < n; i++) { sim.join(i, { name: 'b' + i, cls: i % 2 ? 'knight' : 'mage', lv: 50, cap: 4000, uid: 'u' + i }); bots.push({ s: i, sq: 0, x: (rnd() - 0.5) * 600, y: 300 + rnd() * 120, dc: [0, 0, 0, 0, 0], k: 0, dead: 0, tgt: i % 5 === 0 ? 2 : i % 5 === 1 ? 3 : i % 5 === 2 ? 1 : 0, late: i >= n - 3 }) }
    let wall = 0, evSeen = 0; const DT = 1 / 8, log = []
    while (sim.st < D.ST.WIN && wall < 4000) {
        wall += DT
        if (ri < restarts.length && sim.t >= restarts[ri]) { ri++; const q = sim.q; wall += 7; sim = WbSim.load(JSON.parse(JSON.stringify(sim.dump())), wall, rnd); sim.q = q + 64 } // 服務被重啟 7 秒：從存檔點接回
        const snap = sim.snapshot()
        for (const v of snap.ev) { if (v[0] <= evSeen) continue; evSeen = v[0]; if (V || ['ph', 'fly', 'crash', 'judge', 'brk', 'heart', 'end', 'shrink', 'cl', 'clr'].includes(v[2])) log.push(v.slice(1).join(' ')); if (v[2] === 'cl' || v[2] === 'clr') cls.push(v); if (v[2] === 'rev') { bots[v[3]].dead = 0; if (v[5]) { bots[v[3]].x = D.CAMP[0]; bots[v[3]].y = D.CAMP[1] } } }
        for (const b of bots) {
            if (b.late && sim.t < 120) continue
            if (sim.st === D.ST.FIGHT && !b.dead) {
                let tgt = b.tgt
                if (snap.m === 'a' && mech && b.s % 2) { const z = D.BZ[(b.s >> 1) % 4]; b.x += (z[0] - b.x) * 0.2; b.y += (z[1] - b.y) * 0.2 } // 近戰去拉弩
                else { const B = snap.b, ang = b.s * 2.39996, r = b.s % 3 ? 220 : 420; b.x += (B[0] + Math.cos(ang) * r - b.x) * 0.05 + (rnd() - 0.5) * 20; b.y += (B[1] + Math.sin(ang) * r * 0.7 - b.y) * 0.05 } // 圍著會移動的古龍（近戰貼近、遠程拉開）
                if (snap.ht) tgt = 4
                b.dc[tgt] += (cheat && b.s === 0 ? 50000 : dps * (0.6 + rnd() * 0.8)) * DT
                if (rnd() < 0.3 * DT) b.k++
                if (snap.m !== 'k' && rnd() < 0.004 * DT * (snap.ph + 1)) { b.dead = 1; b.dnT = sim.t }
            }
            let ck = [0, 0]; if (snap.cl && snap.cl[1] === 1 && !b.dead) { if (b.clId !== snap.cl[0]) { b.clId = snap.cl[0]; b.clN = 0 } b.clN += (cheat && b.s === 0 ? 200 : tap * (0.7 + rnd() * 0.6)) * DT; ck = [b.clId, Math.floor(b.clN)] }
            sim.input(b.s, [++b.sq, b.x, b.y, 0, (b.dead ? 4 | (sim.t - b.dnT > 13 ? 32 : 0) : 0) | 1, b.dead ? 0 : 80, b.dc.map(Math.round), b.k, 0, 1, 0, ck], wall)
        }
        sim.step(DT, wall)
    }
    return { sim, r: sim.result(), log, cls }
}
let fail = 0; const ok = (c, m, x) => { if (!c) fail++; console.log((c ? '  ok  ' : 'FAIL  ') + m + (x !== undefined ? '  ' + JSON.stringify(x) : '')) }
const a = run(N, DPS, MECH)
if (V) console.log(a.log.join('\n'))
console.log(`${N} 人、每人 ${DPS}/秒、機制 ${MECH ? '做' : '不做'}：${a.r.res}　${a.r.t} 秒　階段時間 ${a.r.phT}　斷部位 ${a.r.brk}　墜地 ${a.r.crash} 次`)
ok(a.r.res === 'win' && a.r.t > 300 && a.r.t < 900 && a.r.wave === 1, '第一次討伐就擊殺，而且不是秒殺', [a.r.t, a.r.wave])
ok(a.r.rows.every((r) => r.tier >= 0 && r.tier <= 3), '每個人都有等級')
{ const t = [0, 0, 0, 0]; a.r.rows.forEach((r) => t[r.tier]++); console.log('  等級分布（無／討伐者／勇者／英雄）', t, '稱號', a.r.titles); ok(t[3] >= 1 && t[3] <= Math.ceil(N * 0.2) + 3, '英雄約前 20%（加稱號得主）', t) }
ok(a.r.rows.reduce((s, r) => s + r.res, 0) > 0, '有人被救起')
const b = run(20, DPS, true), b2 = run(10, DPS, true); console.log(`20 人：${b.r.res} ${b.r.t} 秒　墜地 ${b.r.crash}　斷 ${b.r.brk}　｜ 10 人：${b2.r.res} ${b2.r.t} 秒`); ok(b.r.res === 'win' && b.r.t > 600 && b.r.t < 900 && b.r.wave === 1, '20 人（做機制）：認真打，第一次討伐（15 分鐘內）打得完', [b.r.t, b.r.wave]); ok(b.r.crash >= 1, '20 人拉得下古龍', b.r.crash); ok(b2.r.res === 'win' && b2.r.wave === 1, '10 人也打得完：生命依人數等比例，少人可以挑戰', [b2.r.t, b2.r.wave]); ok(Math.abs(a.r.t - b.r.t) < b.r.t * 0.15, '生命依人數等比例：50 人和 20 人的擊殺時間差不多（人多不會過快擊殺）', [a.r.t, b.r.t])
{ const s = new WbSim({ gather: 2, intro: 1 }, rnd), H = 15000000; ok(s.hpFor(12) === H && s.hpFor(6) === H / 2 && s.hpFor(18) === H * 1.5 && s.hpFor(24) === H * 2 && s.hpFor(36) === H * 3, '生命＝12 人基準 1500 萬 × 人數 ÷ 12', [s.hpFor(6), s.hpFor(12), s.hpFor(24)])
    for (let i = 0; i < 12; i++) { s.wall = 0; s.join(i, { uid: 'u' + i }) } let w = 0.1; const DT = 1 / 8, feed = () => { for (let i = 0; i < 12; i++) if (i !== 3 || w < 5) s.input(i, [w * 1000 | 0, 0, 300, 0, 1, 80, [0, 0, 0, 0, 0], 0, 0, 1], w) }
    while (s.st < D.ST.FIGHT) { w += DT; feed(); s.step(DT, w) } const mx0 = s.mx; ok(mx0 === H, '開戰時在場 12 人：1500 萬', mx0)
    s.join(30, { uid: 'u30' }); ok(s.mx === mx0, '中途加入但還沒出手：生命不變', s.mx)
    s.hit(s.pl.get(0), 0, mx0 / 2); const f0 = s.hp / s.mx; s.hit(s.pl.get(30), 0, 1000); ok(s.mx === Math.round(H * 13 / 12) && Math.abs((s.hp + 1000) / s.mx - f0) < 1e-6 && Math.abs(s.ptMx - s.mx * s.C.partK) < 1, '第一次打中才計入：最大生命多一人份、百分比不跳動、部位生命跟著調整', [s.mx, +(s.hp / s.mx).toFixed(4)])
    { const m1 = s.mx; s.hit(s.pl.get(30), 0, 1000); for (let k = 0; k < 120; k++) { w += DT; feed(); s.step(DT, w) } ok(s.mx === m1 && !s.on(s.pl.get(3)), '不重複計入；有人離線，生命不會變少', s.mx) }
    ok(s.C.phK[1] < s.C.phK[2] && s.C.phK[2] < s.C.phK[3] && s.C.phK[1] <= 0.75, '階段傷害倍率由低到高', s.C.phK); s.ph = 1; const d1 = s.dm('claw'); s.ph = 2; const d2 = s.dm('claw'); s.ph = 3; const d3 = s.dm('claw'); ok(d1 < d2 && d2 < d3 && d2 === s.C.dmg.claw, '同一招的傷害：第一階段 < 第二階段（原本的數值）< 第三階段', [d1, d2, d3]) }
const c = run(20, DPS, true, true); { const r0 = c.r.rows.find((r) => r.slot === 0), avg = c.r.rows.reduce((s, r) => s + r.dmg, 0) / c.r.rows.length; console.log('作弊者被採計', r0.dmg, '平均', Math.round(avg), '超出', r0.over, c.r.flags); ok(r0.dmg < avg * 8, '改封包的人最多是一般玩家的幾倍（中位數 × 4 的上限）', +(r0.dmg / avg).toFixed(1)); ok(c.r.flags.filter((f) => f.kind === 'dmg_over').length === 1, '留下異常紀錄') }
const d = run(6, 60, false); console.log(`弱隊 6 人：${d.r.res} ${d.r.t} 秒 階段 ${d.r.ph}`); ok(d.r.res === 'fail' && d.r.t >= 2819 && d.r.t < 3275, '打不完：三次討伐都失敗、在 21:00 前結束（沒有全滅機制）', d.r.t)
const e = run(N, DPS, MECH, false, [-1, 150, 460]); console.log(`重啟 3 次（集結中、第一階段、第三階段）：${e.r.res} ${e.r.t} 秒 斷 ${e.r.brk} 墜地 ${e.r.crash}`); { const t0 = a.r.rows.filter((r) => r.tier >= 1).length, t1 = e.r.rows.filter((r) => r.tier >= 1).length; ok(e.r.res === 'win' && Math.abs(e.r.t - a.r.t) < 120 && e.r.rows.length === N && t1 >= t0 - 2, '服務重啟後接回同一場：打得完、每個人的貢獻都還在', [e.r.t, e.r.rows.length, t0, t1]) }
// v2：古龍會走動，而且「站在任何一個固定位置不動」都會被打到（沒有安全死角）。站著不動的假人：營地前、中央、崖邊、四根柱子旁
{
    const inS = (x, y, v) => { const k = v[2]; if (k === 'tg') { const sh = v[3], X = v[4], Y = v[5], R = v[6], o = v[9] || {}; if (sh === 0) return ed(x, y, X, Y) < R; if (sh === 1) { const sx = x - X, sy = (y - Y) / D.YS; let da = Math.atan2(sy, sx) - o.a; da = Math.atan2(Math.sin(da), Math.cos(da)); return Math.hypot(sx, sy) < R && Math.abs(da) < o.w } const ux = Math.cos(o.a), uy = Math.sin(o.a) * D.YS, ul = Math.hypot(ux, uy), rx = x - X, ry = y - Y, al = (rx * ux + ry * uy) / ul, pe = Math.abs(rx * uy - ry * ux) / ul; return al > -10 && al < o.len && pe < o.w }
        if (k === 'ring') { const d = ed(x, y, v[3], v[4]); return d > v[5] && d < v[5] + v[6] } if (k === 'roar') return true
        if (k === 'br') { const sx = x - v[3], sy = (y - v[4]) / D.YS; if (Math.hypot(sx, sy) > v[5]) return false; let a = Math.atan2(sy, sx); const lo = Math.min(v[6], v[7]) - 0.3, hi = Math.max(v[6], v[7]) + 0.3; while (a < lo) a += Math.PI * 2; return a <= hi } return false }
    const SPOTS = [[0, 330, '營地前'], [0, 0, '中央'], [0, -300, '崖邊前'], [-300, 110, '左柱旁'], [300, 110, '右柱旁'], [-500, -120, '左側'], [500, -120, '右側'], [-400, -330, '岩石後'], [400, -322, '龍骨後'], [-672, -30, '晶柱外側'], [0, 520, '營地最南']]
    let sim = new WbSim({ gather: 2, intro: 1 }, rnd); const bots = [], MD = sim.C.hp12 / 12 * (20 + SPOTS.length) / 20 / 860 // 這段只測走動與死角：傷害跟著生命縮放（20 名輸出＋站著不動的假人都計入生命），戰鬥長度和原本一樣（約 860 秒）
    for (let i = 0; i < 20; i++) { sim.join(i, { name: 'b' + i, cls: 'mage', lv: 50, cap: 4000, uid: 'u' + i }); bots.push({ s: i, sq: 0, x: 0, y: 300, dc: [0, 0, 0, 0, 0] }) }
    SPOTS.forEach((q, j) => { const s = 20 + j; sim.join(s, { name: 'st' + j, cls: 'mage', lv: 50, uid: 'st' + j }); bots.push({ s, sq: 0, x: q[0], y: q[1], dc: [0, 0, 0, 0, 0], stat: j, hits: [], lastHit: 0, maxGap: 0 }) })
    let wall = 0, evSeen = 0, overlap = 0, spinN = 0, brN = 0, brBad = 0; const DT = 1 / 8, pos = []
    while (sim.st < D.ST.WIN && wall < 1000) {
        wall += DT; const snap = sim.snapshot()
        if (snap.b && sim.st === D.ST.FIGHT) { pos.push([snap.b[0], snap.b[1], snap.b[2]]); if (snap.b[3] !== D.ACT.indexOf('fly') && sim.mode === 'g' && !sim.jump) for (const o of D.OBS) { const d = ed(snap.b[0], snap.b[1], o[0], o[1]); if (d < o[2] + D.BR + 14 + 20) overlap = Math.max(overlap, o[2] + D.BR + 34 - d) } }
        if (sim.brS && sim.t > sim.brS.t0 && sim.t < sim.brS.t0 + sim.brS.dur) { const g = sim.brS.a0 + (sim.brS.a1 - sim.brS.a0) * (sim.t - sim.brS.t0) / sim.brS.dur, want = dir8(Math.atan2(Math.sin(g) * D.YS, Math.cos(g))); brN++; if (snap.b[2] !== want) brBad++ }
        for (const v of snap.ev) { if (v[0] <= evSeen) continue; evSeen = v[0]; if (v[2] === 'br' && v[13] === 1) spinN++; if (sim.st !== D.ST.FIGHT) continue; for (const b of bots) if (b.stat != null && inS(b.x, b.y, v)) b.hits.push(sim.t) }
        for (const b of bots) { if (sim.st === D.ST.FIGHT && b.stat == null) { const B = snap.b, ang = b.s * 2.39996, r = b.s % 3 ? 220 : 420; b.x += (B[0] + Math.cos(ang) * r - b.x) * 0.05; b.y += (B[1] + Math.sin(ang) * r * 0.7 - b.y) * 0.05; b.dc[b.s % 4] += MD * DT } if (b.stat != null && sim.st === D.ST.FIGHT) b.dc[0] += MD * DT; sim.input(b.s, [++b.sq, b.x, b.y, 0, 1, 80, b.dc.map(Math.round), 0, 0, 1], wall) }
        sim.step(DT, wall)
    }
    const T = sim.endAt || sim.t
    const dirs = new Set(pos.map((q) => q[2])), xs = pos.map((q) => q[0]), ys = pos.map((q) => q[1])
    console.log(`v2 走動：方向 ${[...dirs].sort().join(',')}　x ${Math.min(...xs)}～${Math.max(...xs)}　y ${Math.min(...ys)}～${Math.max(...ys)}　（${Math.round(T)} 秒）`)
    ok(dirs.size === 8, '古龍八個方向都用到（會轉身追擊）', dirs.size); ok(Math.max(...xs) - Math.min(...xs) > 500 && Math.max(...ys) - Math.min(...ys) > 300, '古龍在戰場上移動（不是固定在上方）')
    ok(overlap === 0, '古龍在地面時不會擠進障礙物（玩家不會被夾住）', Math.round(overlap))
    ok(spinN >= 2, '第二階段起會用旋轉噴火（360 度）', spinN); ok(brN > 50 && brBad === 0, '噴火時古龍的朝向＝火焰的方向（快照裡的 8 方向）', [brN, brBad])
    for (const b of bots) if (b.stat != null) { const h = [0, ...b.hits, T]; let g = 0; for (let i = 1; i < h.length; i++) g = Math.max(g, h[i] - h[i - 1]); const q = SPOTS[b.stat]; console.log(`  站著不動・${q[2]}：被打 ${b.hits.length} 次、最長 ${Math.round(g)} 秒沒事`); ok(b.hits.length >= T / 30 && g < 75, `站在${q[2]}不動不安全`, [b.hits.length, Math.round(g)]) }
}
// ── 第三階段「滅世龍焰」（龍焰對抗）
{
    console.log('龍焰對抗：')
    ok(a.r.clash[0] >= 2 && a.r.clash[1] === 0, `${N} 人都跟著點：第三階段每次都擋下來（成功 ${a.r.clash[0]} 次）`, a.r.clash)
    const st = a.cls.filter((v) => v[2] === 'cl'), en = a.cls.filter((v) => v[2] === 'clr')
    ok(st.length >= 2 && st.every((v) => a.r.phT[3] > 0 && v[1] >= a.r.phT[3]), '只在第三階段施放', st.map((v) => Math.round(v[1])))
    ok(st.every((v) => v[6] === Math.ceil(a.sim.C.clash.per * a.sim.C.clash.dur * v[7]) && v[7] >= 1 && v[7] <= N), '門檻＝每人份量 × 開始時站著的人數', st.map((v) => [v[6], v[7]]))
    ok(en.every((v) => v[4] === 1 && v[5] === Math.round(a.sim.mx * a.sim.C.clash.hit) && v[6] === a.sim.C.clash.vu), '成功：扣古龍最大生命的固定比例＋虛弱', en.map((v) => [v[5], v[6]]))
    ok(a.r.rows.some((r) => r.cl > 0), '結算列有每個人的抵抗次數（算進機制貢獻）')
    // 沒有人點：每次都失敗，傷害＝上限；點了一些：傷害介於上下限之間
    const z = run(20, DPS, true, false, [], 0), zf = z.cls.filter((v) => v[2] === 'clr')
    ok(z.r.clash[0] === 0 && z.r.clash[1] >= 2 && zf.every((v) => v[4] === 0 && v[5] === z.sim.C.clash.failMax), '沒有人抵抗：每次都失敗、全員吃最高傷害', [z.r.clash, zf.map((v) => v[5])])
    const h = run(20, DPS, true, false, [], 1.1), hf = h.cls.filter((v) => v[2] === 'clr' && v[4] === 0)
    ok(hf.length >= 1 && hf.every((v) => v[5] < h.sim.C.clash.failMax && v[5] > h.sim.C.clash.failMin), '抵抗到一半：失敗的傷害隨進度減輕', hf.map((v) => [v[5], v[8], v[9]]))
    // 一個人用巨集（每秒 200 下）、其他人都不點：被上限擋住，救不了全場，而且留下紀錄
    const m = run(20, DPS, true, true, [], 0), mf = m.cls.filter((v) => v[2] === 'clr'), K = m.sim.C.clash, capMax = K.burst + K.rate * (K.dur + K.grace) + 1
    ok(m.r.clash[0] === 0 && mf.every((v) => v[8] <= capMax), '巨集一個人點再快也只採計到每秒上限（撐不起 20 人的門檻）', mf.map((v) => [v[8], v[9]]))
    ok(m.r.flags.some((f) => f.kind === 'clash_fast' && f.slot === 0) && m.r.flags.filter((f) => f.kind === 'clash_fast').length === 1, '快得不像人的點擊留下紀錄（只有那一位）', m.r.flags.filter((f) => f.kind === 'clash_fast'))
    // 人數縮放：1 人、5 人、50 人，每個人都照同樣的速度點，結果一樣
    for (const n of [1, 5, 50]) { const q = run(n, DPS, true, false, [], 2.6, { hp12: 2000000 }); ok(q.r.clash[0] >= 1 && q.r.clash[1] === 0, `${n} 人：每人照同樣的速度點都擋得下來（門檻跟著人數）`, [q.r.clash, q.cls.filter((v) => v[2] === 'cl').map((v) => [v[6], v[7]])[0]]) }
    // 直接驗證採計規則
    const s = new WbSim({ gather: 2, intro: 1 }, rnd), DT = 1 / 8; let w = 0.1
    for (let i = 0; i < 4; i++) { s.wall = 0; s.join(i, { uid: 'u' + i }) }
    const feed = (ck) => { for (let i = 0; i < 4; i++) s.input(i, [w * 1000 | 0, 0, 300, 0, i === 3 ? 5 : 1, 80, [0, 0, 0, 0, 0], 0, 0, 1, 0, ...(i === 2 ? [] : [ck ? ck(i) : [0, 0]])], w) } // 2 號是舊版頁面（不送這一格），3 號倒地
    while (s.st < D.ST.FIGHT) { w += DT; feed(); s.step(DT, w) }
    for (let k = 0; k < 16; k++) { w += DT; feed(); s.step(DT, w) }
    s.ph = 3; s.cd.clash = 0; s.gcdT = 0; s.b.busy = 0; s.mode = 'g'
    w += DT; feed(); s.step(DT, w)
    ok(s.mode === 'k' && s.cl && s.cl.n === 2 && s.cl.need === Math.ceil(s.C.clash.per * s.C.clash.dur * 2), '舊版頁面與倒地的人不計入門檻', s.cl && [s.cl.n, s.cl.need])
    let n0 = 0; for (let k = 0; k < 8; k++) { w += DT; n0 += 3; feed((i) => [s.cl.id, i === 0 ? n0 : 0]); s.step(DT, w) }
    ok(s.cl.ph === 0 && s.cl.prog === 0, '蓄力期間的點擊不採計', s.cl.prog)
    while (s.cl && s.cl.ph === 0) { w += DT; feed(); s.step(DT, w) }
    const id = s.cl.id; w += DT; feed((i) => [id + 1, 50]); s.step(DT, w); ok(s.cl.prog === 0, '編號不對（別一次對抗）的點擊不採計', s.cl.prog)
    w += DT; feed((i) => (i === 3 ? [id, 30] : [0, 0])); s.step(DT, w); ok(s.cl.prog === 0, '倒地的人不能抵抗', s.cl.prog)
    w += DT; feed((i) => (i === 0 ? [id, 9999] : [0, 0])); s.step(DT, w); const p0 = s.cl.prog; ok(p0 > 0 && p0 <= s.C.clash.burst, '一次送來一大筆：只採計緩衝的量', p0)
    w += DT; feed((i) => (i === 0 ? [id, 9999] : [0, 0])); s.step(DT, w); ok(s.cl.prog === p0, '重送同一個累計值：不會多算', s.cl.prog)
    { const snap = s.snapshot(); ok(snap.cl && snap.cl[0] === id && snap.cl[1] === 1 && snap.cl[3] === p0 && snap.cp[0] === 0 && snap.cp[1] === p0, '快照帶進度與每個人被採計的次數', [snap.cl, snap.cp]) }
    let c1 = 0; const need = s.cl.need; while (s.cl) { w += DT; c1 += 0.6; feed((i) => (i === 1 ? [id, Math.floor(c1)] : [0, 0])); s.step(DT, w) } // 1 號每秒 4.8 下（上限內）
    const ev = s.ev.find((v) => v[2] === 'clr'); ok(ev && ev[4] === 1 && s.mode === 's' && s.vu === -1 && s.vuT > s.t, '進度到門檻：立刻反擊、古龍虛弱', ev && ev.slice(3))
    const hp1 = s.hp; for (let k = 0; k < 8 * 9; k++) { w += DT; feed(); s.step(DT, w) } ok(s.mode === 'g' && !(s.vuT > s.t), '虛弱結束後恢復行動', s.mode)
    const o = WbSim.load(JSON.parse(JSON.stringify({ ...s.dump(), C: { ...s.C, clash: undefined } })), w, rnd); ok(o.C.clash && o.C.clash.dur === s.C.clash.dur, '舊版服務的存檔點接回來也有對抗設定')
    const off = new WbSim({ gather: 2, intro: 1, v2: { clash: { off: 1 } } }, rnd); off.wall = 0; off.join(0, { uid: 'x' }); off.st = D.ST.FIGHT; off.t = 100; off.ph = 3; off.cd.clash = 0; ok(off.clashStart([{ ck: true }]) === false && !off.cl, '資料庫可以直接關掉這一招（clash.off）')
}
process.exit(fail ? 1 : 0)
