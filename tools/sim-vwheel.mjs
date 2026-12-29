// 村莊小瑪莉獎池比較（2026-12-30 起線上用「工程」這一組，P0-11O；「現行」＝改版前）：精確期望值＋重複投入（吃角子老虎拿回的金幣再轉）＋十連體感模擬。 node tools/sim-vwheel.mjs
const D = [['dia', 1000, 5], ['dia', 200, 40], ['dia', 50, 200], ['dia', 20, 500], ['dia', 10, 700], ['q4', 1, 1], ['q3', 1, 10], ['q2', 1, 50]] // 機率單位：萬分之一
const P = {
    現行: [...D, ['gold', 500, 8494]],
    候選: [...D, ['stone', 10, 200], ['stone', 3, 700], ['gold', 20000, 94], ['gold', 10000, 200], ['gold', 5000, 800], ['gold', 2000, 2500], ['gold', 1000, 4000]],
    工程: [...D, ['stone', 10, 100], ['stone', 3, 600], ['stone', 1, 1500], ['gold', 100000, 10], ['gold', 20000, 90], ['gold', 10000, 200], ['gold', 2000, 2200], ['gold', 1000, 3794]],
}
const C = 10000, SB = 1e4, f = (x, d = 2) => +x.toFixed(d)
let s = 20261230; const rnd = () => { s = (s + 0x6D2B79F5) | 0; let t = Math.imul(s ^ (s >>> 15), 1 | s); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
const ev = (p, k) => p.filter((x) => x[0] === k).reduce((a, x) => a + x[1] * x[2], 0) / SB
const B = {}
for (const [n, p] of Object.entries(P)) {
    const g = ev(p, 'gold'), d = ev(p, 'dia'), st = ev(p, 'stone'), net = C - g; B[n] = { net, st }
    console.log(`\n== ${n}（${p.length} 種）合計 ${p.reduce((a, x) => a + x[2], 0) / 100}%`)
    console.log({ 鑽石期望: d, 退回金幣: f(g, 1), 淨回收: f(net, 1), 石頭期望: st, 每100萬自有金幣可轉: f(1e6 / net, 1), 每100萬換鑽: f(1e6 / net * d, 0), 每100萬換石: f(1e6 / net * st, 1), 每鑽淨成本: f(net / d, 0), 只拿到金幣: p.filter((x) => x[0] === 'gold').reduce((a, x) => a + x[2], 0) / 100 + '%', 對現行每枚金幣的鑽石: f((B.現行.net / net - 1) * 100, 1) + '%' })
    // 體感：十連 40 萬組
    const cum = []; let a = 0; for (const x of p) cum.push(a += x[2]); const draw = () => { const r = rnd() * SB; let i = 0; while (r >= cum[i]) i++; return i }
    let none = 0, kinds = 0, top = 0, back = 0, dia0 = 0, M = 400000
    for (let m = 0; m < M; m++) { const c = new Map(); let ng = 0, gg = 0, dd = 0; for (let i = 0; i < 10; i++) { const j = draw(), x = p[j]; c.set(j, (c.get(j) || 0) + 1); if (x[0] !== 'gold') ng++; else gg += x[1]; if (x[0] === 'dia') dd++ } none += !ng; dia0 += !dd; kinds += c.size; top += Math.max(...c.values()); back += gg >= 50000 }
    console.log({ 十連全是金幣: f(none / M * 100, 1) + '%', 十連平均幾種獎: f(kinds / M), 十連最常見獎出現幾次: f(top / M), 十連退回五成以上金幣: f(back / M * 100, 2) + '%', 十連沒有鑽石: f(dia0 / M * 100, 1) + '%' })
    // 重複投入：帶 100 萬金幣轉到不夠一次為止
    let S = 0, G = 0, T = [], K = 20000; for (let m = 0; m < K; m++) { let w = 1e6, n = 0, dd = 0; while (w >= C) { w -= C; n++; const x = p[draw()]; if (x[0] === 'gold') w += x[1]; else if (x[0] === 'dia') dd += x[1]; else if (x[0] === 'stone') G += x[1] } S += n; T.push(dd) } T.sort((x, y) => x - y)
    console.log({ '100萬轉到底_平均次數': f(S / K, 1), 平均鑽石: f(T.reduce((x, y) => x + y, 0) / K, 0), 鑽石一成到九成: [T[K * 0.1], T[K * 0.5], T[K * 0.9]].join('／'), 平均石頭: f(G / K, 1) })
}
console.log('\n== 每小時（全部金幣拿去轉，第四章地獄；自然強化石 38 顆／時）')
for (const [w, h] of [['後期', 32700], ['畢業', 39100]]) for (const n in B) console.log(w, n, { 鑽石: f(h / B[n].net * 4, 1), 石頭: f(h / B[n].net * B[n].st, 2), 石頭增幅: f(h / B[n].net * B[n].st / 38 * 100, 1) + '%' })
console.log('\n== 全服一週（封測 69 人的玩法；結餘 4,090 萬＝強化用掉所有石頭後，6,430 萬＝完全不強化）')
for (const z of [4.09e7, 6.43e7]) for (const n in B) { const k = z / B[n].net; console.log(z / 1e4 + '萬', n, { 次數: f(k, 0), 鑽石: f(k * 4, 0), 石頭: f(k * B[n].st, 0), 紅裝: f(k * 1e-4), 紫裝: f(k * 1e-3, 1), 藍裝: f(k * 5e-3, 0) }) }
