// 掉寶模擬：用 src/loot.js 的 rollDrop / makeBoard / rollBoard，加上 game.js 的出怪節奏（director + EVENTS）
// node sim.mjs <repo>
import path from 'node:path'
import { pathToFileURL } from 'node:url'
const repo = process.argv[2]
await import(pathToFileURL(path.join(repo, 'src/loot.js')).href)
const L = globalThis.OL_LOOT
const N_RUNS = 20000
// 出怪節奏（照 game.js waveAt / cryptWave 抄）
const waveG = (t) => { const m = t / 60
    if (m < 1) return { rate: 2.0, mix: [['slime', 1]] }
    if (m < 2) return { rate: 3.0, mix: [['slime', 3], ['rabbit', 2]] }
    if (m < 3) return { rate: 3.4, mix: [['slime', 2], ['rabbit', 2], ['goblin', 3]] }
    if (m < 4.5) return { rate: 4.6, mix: [['goblin', 4], ['archer', 1], ['rabbit', 2]] }
    if (m < 6) return { rate: 5.4, mix: [['goblin', 4], ['archer', 2], ['warrior', 1], ['slime', 2]] }
    if (m < 8) return { rate: 6.5, mix: [['goblin', 3], ['archer', 2], ['warrior', 2], ['rabbit', 3]] }
    return { rate: 7.5 + (m - 8) * 1.0, mix: [['goblin', 3], ['archer', 2], ['warrior', 3], ['rabbit', 2]] } }
const waveC = (t) => { const m = t / 60
    if (m < 1) return { rate: 2.2, mix: [['skel', 1]] }
    if (m < 2) return { rate: 3.0, mix: [['skel', 3], ['ghoul', 2]] }
    if (m < 3) return { rate: 3.6, mix: [['skel', 3], ['ghoul', 2], ['necro', 1]] }
    if (m < 4.5) return { rate: 4.6, mix: [['skel', 4], ['necro', 2], ['ghoul', 2]] }
    if (m < 6) return { rate: 5.4, mix: [['skel', 4], ['necro', 2], ['cguard', 1], ['ghoul', 2]] }
    if (m < 8) return { rate: 6.4, mix: [['skel', 3], ['necro', 2], ['cguard', 2], ['ghoul', 3]] }
    return { rate: 7.4 + (m - 8) * 1.0, mix: [['skel', 3], ['necro', 2], ['cguard', 3], ['ghoul', 2]] } }
// 難度（目前公開值 DIFF_PUBLIC = true；old = 公開前的舊值）
const DIFF = [{ n: 1, elite: 0, twin: false }, { n: 1.5, elite: 0.005, twin: false }, { n: 2, elite: 0.008, twin: true }]
const DIFF_OLD = [{ n: 1, elite: 0, twin: false }, { n: 1.25, elite: 0.004, twin: false }, { n: 1.5, elite: 0.007, twin: true }]
const DG = { goblin: { wave: waveG, fixed: ['warrior', 'warrior', 'archer', 'goblin'], lich: false }, crypt: { wave: waveC, fixed: ['cguard', 'cguard', 'necro', 'ghoul'], lich: true } }
const pickMix = (mix) => { let tot = 0; for (const m of mix) tot += m[1]; let r = Math.random() * tot; for (const m of mix) if ((r -= m[1]) < 0) return m[0]; return mix[0][0] }
// 一場：終局王在 600 秒出現，tEnd 秒倒下（假設玩家清怪夠快，不碰到同屏上限）
function run(dg, df, tEnd, diffs) {
    const D = DG[dg], F = diffs[df], dt = 0.05, elites = [...D.fixed]
    let acc = 0
    for (let t = 0; t < tEnd; t += dt) {
        const calm = D.lich && t >= 600 ? 0.35 : 1, w = D.wave(t)
        acc += w.rate * F.n * dt * calm
        while (acc >= 1) { acc -= 1; const type = pickMix(w.mix); if (F.elite && t > 90 && Math.random() < F.elite) elites.push(type) }
    }
    const out = { elites: elites.length, mob: [0, 0, 0, 0, 0, 0], boss: [0, 0, 0, 0, 0, 0], wheel: [0, 0, 0, 0, 0, 0], spin: [0, 0, 0, 0, 0, 0] }
    const q = (k) => L.CFG.items[k].q
    for (const e of elites) for (const k of L.rollDrop(dg, df, e, Math.random, 'knight').items) out.mob[q(k)]++
    const bosses = ['king', ...(F.twin ? ['king'] : []), 'lord']
    for (const b of bosses) for (const k of L.rollDrop(dg, df, b, Math.random, 'knight').items) out.boss[q(k)]++
    const board = L.makeBoard(dg, df, 'knight')
    const c = board[L.rollBoard(board)]; if (L.GEAR[c[0]]) out.wheel[L.GEAR[c[0]].q]++
    const c2 = board[L.rollBoard(board)]; if (L.GEAR[c2[0]]) out.spin[L.GEAR[c2[0]].q]++ // 每一次付費轉動的期望值
    return out
}
const fmt = (a) => a.slice(0, 5).map((x) => (x / N_RUNS).toFixed(3)).join(' / ')
const tot = (a) => (a.slice(0, 5).reduce((s, x) => s + x, 0) / N_RUNS).toFixed(3)
for (const [label, diffs] of [['目前數值', DIFF], ['公開前舊數值 (old)', DIFF_OLD]]) {
    console.log(`\n### ${label}　（白 / 綠 / 藍 / 紫 / 紅，每場平均件數）`)
    for (const dg of ['goblin', 'crypt']) for (let df = 0; df < 3; df++) {
        const tEnd = dg === 'crypt' ? 690 : 640
        const S = { elites: 0, mob: [0, 0, 0, 0, 0, 0], boss: [0, 0, 0, 0, 0, 0], wheel: [0, 0, 0, 0, 0, 0], spin: [0, 0, 0, 0, 0, 0] }
        for (let i = 0; i < N_RUNS; i++) { const o = run(dg, df, tEnd, diffs); S.elites += o.elites; for (const k of ['mob', 'boss', 'wheel', 'spin']) o[k].forEach((v, j) => (S[k][j] += v)) }
        const all = S.mob.map((v, j) => v + S.boss[j] + S.wheel[j])
        console.log(`${dg} 難度${df}: 精英 ${(S.elites / N_RUNS).toFixed(1)} 隻`)
        console.log(`  精英掉落 ${fmt(S.mob)}  (計 ${tot(S.mob)})`)
        console.log(`  王掉落   ${fmt(S.boss)}  (計 ${tot(S.boss)})`)
        console.log(`  小瑪莉免費轉 ${fmt(S.wheel)}  (計 ${tot(S.wheel)})`)
        console.log(`  每次付費轉   ${fmt(S.spin)}  (計 ${tot(S.spin)})`)
        console.log(`  合計(不含付費轉) ${fmt(all)}  (計 ${tot(all)})`)
    }
}
