// 刷裝策略模擬（研究用，不影響遊戲）：比較「反覆刷前 2 分鐘／前 5 分鐘／打倒第一隻王就撤退／完整通關」每小時各品質的裝備產量。
//   node tools/sim-farm.mjs [每場來回的額外秒數=30]
// 掉落用 src/loot.js 的表（CFG.pe／pq／board），出怪照 game.js 的 waveAt＋EVENTS＋各難度 n／elite。
// 「提案」= 菁英掉落依戰鬥進度分段（STAGES）：機率倍率＋該段可掉的最高品質。
import path from 'node:path'
import { pathToFileURL, fileURLToPath } from 'node:url'
const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..')
await import(pathToFileURL(path.join(root, 'src/loot.js')).href)
const L = globalThis.OL_LOOT, C = L.CFG
const OVER = +(process.argv[2] || 30), N = 4000

// ── 提案：菁英掉落的進度分段（伺服器依 run_start 起算的經過時間＋已打倒的王判斷）
//   from：從第幾秒起　king：需要已打倒第一隻王　m：有色裝備（綠以上）機率倍率　top：這段最多掉到「該難度最高品質往下第幾階」（0 = 不限）
//   白裝不受影響（白裝機率另外依上一份報告處理）
const STAGES = [
    { name: '前哨', from: 0, king: false, m: 0.2, top: 2 },   // 0–3 分：只剩該難度最低的有色品質，機率 ×0.2
    { name: '推進', from: 180, king: false, m: 0.6, top: 1 }, // 3 分起：最高品質以外都開，×0.6
    { name: '突破', from: 300, king: true, m: 1.0, top: 0 },  // 打倒第一隻王後：原始機率，全部品質
    { name: '決戰', from: 480, king: true, m: 1.4, top: 0 }   // 8 分起（且已打倒王）：×1.4
]
const stageOf = (t, kingDown) => { let s = STAGES[0]; for (const x of STAGES) if (t >= x.from && (!x.king || kingDown)) s = x; return s }
// 各難度可掉的有色品質（依 pe／pq 有機率的欄位）
const colorQ = (df) => [1, 2, 3, 4].filter((q) => q <= C.qmax && (L.at(C.pe, df)[q] > 0 || L.at(C.pq, df)[q] > 0))
function tblStage(df, st) {
    const base = L.at(C.pe, df).slice(), cq = colorQ(df), maxQ = cq[cq.length - 1] - st.top
    return base.map((p, q) => (q === 0 ? p : q > maxQ || q > C.qmax ? 0 : p * st.m))
}

const waveG = (t) => { const m = t / 60
    if (m < 1) return { rate: 2.0, mix: [['slime', 1]] }
    if (m < 2) return { rate: 3.0, mix: [['slime', 3], ['rabbit', 2]] }
    if (m < 3) return { rate: 3.4, mix: [['slime', 2], ['rabbit', 2], ['goblin', 3]] }
    if (m < 4.5) return { rate: 4.6, mix: [['goblin', 4], ['archer', 1], ['rabbit', 2]] }
    if (m < 6) return { rate: 5.4, mix: [['goblin', 4], ['archer', 2], ['warrior', 1], ['slime', 2]] }
    if (m < 8) return { rate: 6.5, mix: [['goblin', 3], ['archer', 2], ['warrior', 2], ['rabbit', 3]] }
    return { rate: 7.5 + (m - 8) * 1.0, mix: [['goblin', 3], ['archer', 2], ['warrior', 3], ['rabbit', 2]] } }
const DIFF = [{ n: 1, elite: 0, twin: false, kingAt: 330 }, { n: 1.5, elite: 0.005, twin: false, kingAt: 340 }, { n: 2, elite: 0.008, twin: true, kingAt: 350 }]
const FIXED = [[150, 'warrior'], [450, 'warrior'], [450, 'archer'], [450, 'goblin']]
const pickMix = (mix) => { let tot = 0; for (const m of mix) tot += m[1]; let r = Math.random() * tot; for (const m of mix) if ((r -= m[1]) < 0) return m[0]; return mix[0][0] }
const roll = (pq) => { let r = Math.random() * 100; for (let q = 0; q < pq.length; q++) { if (r < pq[q]) return q; r -= pq[q] } return -1 }
// 一場：tEnd 秒離開（菁英要在離開前 5 秒出現才算打得到）；king：有沒有打倒第一隻王；full：完整通關（第二隻王＋終局王＋免費轉盤）
function run(df, tEnd, king, full, prop) {
    const F = DIFF[df], got = [0, 0, 0, 0, 0], el = FIXED.filter(([t]) => t < tEnd - 5).map(([t]) => t)
    let acc = 0
    for (let t = 0; t < tEnd - 5; t += 0.05) { acc += waveG(t).rate * F.n * 0.05; while (acc >= 1) { acc -= 1; pickMix(waveG(t).mix); if (F.elite && t > 90 && Math.random() < F.elite) el.push(t) } }
    for (const t of el) {
        const kd = king && t >= F.kingAt
        const q = roll(prop ? tblStage(df, stageOf(t, kd)) : L.at(C.pe, df).map((p, i) => (i > C.qmax ? 0 : p))); if (q >= 0) got[q]++
    }
    const boss = (n) => { for (let i = 0; i < n; i++) { const q = roll(L.at(C.pq, df).map((p, i) => (i > C.qmax ? 0 : p))); if (q >= 0) got[q]++ } }
    if (king) boss(1)
    if (full) { boss(F.twin ? 2 : 1); const b = L.makeBoard('goblin', df, 'knight'), c = b[L.rollBoard(b)]; if (L.GEAR[c[0]]) got[L.GEAR[c[0]].q]++ }
    return { got, elites: el.length }
}
const STRATS = [['刷前 2 分鐘', () => 120, false, false], ['刷前 5 分鐘', () => 300, false, false], ['打倒第一隻王就撤退', (df) => DIFF[df].kingAt + 5, true, false], ['完整通關', () => 665, true, true]]
const QN = ['白', '綠', '藍', '紫', '紅']
console.log(`每場額外來回時間 ${OVER} 秒；每格 = 每小時平均件數（${N} 場平均）`)
for (const prop of [false, true]) {
    console.log(`\n### ${prop ? '提案（菁英掉落依進度分段）' : '目前'}`)
    for (let df = 0; df < 3; df++) {
        console.log(`\n難度 ${['普通', '困難', '地獄'][df]}　` + QN.map((q) => q.padStart(6)).join('') + '   有色合計   場/時  菁英/場')
        for (const [name, tf, king, full] of STRATS) {
            const tEnd = tf(df), per = 3600 / (tEnd + OVER), S = [0, 0, 0, 0, 0]; let E = 0
            for (let i = 0; i < N; i++) { const o = run(df, tEnd, king, full, prop); o.got.forEach((v, q) => (S[q] += v)); E += o.elites }
            const h = S.map((v) => (v / N) * per)
            console.log(name.padEnd(12, '　') + h.map((v) => v.toFixed(2).padStart(7)).join('') + (h[1] + h[2] + h[3] + h[4]).toFixed(2).padStart(10) + per.toFixed(1).padStart(8) + (E / N).toFixed(1).padStart(8))
        }
    }
}
