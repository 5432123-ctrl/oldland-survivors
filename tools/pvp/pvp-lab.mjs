// 競技場平衡研究工具：不同水準的進攻方（站著不動／新手／AI／高手）對上防守 AI，以及細分的裝備差距。
//   node tools/pvp/pvp-lab.mjs --matrix 4 --n 20     第 4 階全職業對戰矩陣，列出偏離的組合
//   node tools/pvp/pvp-lab.mjs --skill --n 12        同裝備：四種水準的進攻方對防守 AI
//   node tools/pvp/pvp-lab.mjs --gap --n 8           細分的裝備差距 × 進攻方水準
//   --bal '{...}' 試跑另一組 PVP 參數
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const S = await import(pathToFileURL(path.join(ROOT, 'tools/sim-pvp.mjs')).href)
const P = globalThis.OL_PVP
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] === undefined || process.argv[i + 1].startsWith('--') ? true : process.argv[i + 1] }
const N = +arg('n', 10), BAL = arg('bal') ? JSON.parse(arg('bal')) : undefined
export const PILOTS = {
    still: null, // 完全不操作
    novice: { react: 14, miss: 0.5, look: 0.2 }, // 反應約 0.47 秒、一半的招式沒注意到
    casual: { react: 10, miss: 0.3, look: 0.25 }, // 反應約 0.33 秒、三成沒注意到（一般玩家）
    skilled: { react: 6, miss: 0.1, look: 0.3 }, // 反應約 0.2 秒
    expert: { react: 4, miss: 0.04, look: 0.3 } // 反應約 0.13 秒（靠預判才做得到）
}
export function fight(A, D, seed, pilot, bal) {
    const o = pilot === 'still' ? { rec: false } : { aiA: true, rec: false, pilot: PILOTS[pilot] }
    return P.run({ a: A, d: D, bal: bal || BAL }, seed, null, o).res
}
const ADV = P.CLSK.filter((c) => P.bcOf(c) !== c)
const pct = (v) => (v * 100).toFixed(0).padStart(3) + '%'
const med = (a) => { const s = a.slice().sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0 }
const seedOf = (i, a, d, k) => 1000003 * (i + 1) + 7919 * P.CLSK.indexOf(a) + 104729 * P.CLSK.indexOf(d) + k
// 有效戰力比（進攻方 ÷ 防守方）：傷害 × 有效生命，兩邊互相比
export function epOf(A, D, bal) {
    const s = new P.Sim({ a: A, d: D, bal: bal || BAL }, 1, {}), B = s.B, f = s.f
    const tk = (v) => (1 - Math.min(0.5, v.S.dr * B.drK)) * B.armK / (B.armK + v.S.armor)
    return (f[0].pm * f[0].maxHp / tk(f[0])) / (f[1].pm * f[1].maxHp / tk(f[1]))
}
export function matrix(tid, n, bal, quiet) {
    const T = S.TIERS[tid - 1], cl = P.CLSK.filter((c) => (P.bcOf(c) === c ? T.id <= 3 : T.id >= 3)), M = {}
    let to = 0, g = 0; const dur = []
    for (const a of cl) for (const d of cl) { let w = 0; for (let i = 0; i < n; i++) { const r = fight(S.buildFor(a, T, i), S.buildFor(d, T, i + 1), seedOf(i, a, d, T.id), arg('mp', 'casual'), bal); w += r.w; g++; dur.push(r.t / P.HZ); if (r.why === 'time') to++ } M[a + '>' + d] = w / n }
    const pair = {}, tot = {}
    for (const a of cl) { let s = 0, k = 0; for (const d of cl) { if (a === d) continue; const v = (M[a + '>' + d] + 1 - M[d + '>' + a]) / 2; pair[a + '>' + d] = v; s += v; k++ } tot[a] = s / k }
    if (!quiet) {
        console.log(`\n## 第 ${tid} 階 對戰矩陣（每個方向 ${n} 場；橫列＝這個職業對上各職業的勝率，攻守各半）　時間中位數 ${med(dur).toFixed(1)} 秒　時間到 ${pct(to / g)}`)
        console.log('| | ' + cl.map((c) => c.slice(0, 6)).join(' | ') + ' | 總 |'); console.log('|' + '---|'.repeat(cl.length + 2))
        for (const a of cl) console.log('| ' + a.slice(0, 8) + ' | ' + cl.map((d) => (a === d ? '  — ' : pct(pair[a + '>' + d]))).join(' | ') + ' | ' + pct(tot[a]) + ' |')
        const bad = Object.keys(pair).filter((k) => pair[k] >= 0.8).sort((x, y) => pair[y] - pair[x])
        console.log('偏離（≥80%）：' + (bad.map((k) => k + ' ' + pct(pair[k])).join('、') || '沒有'))
    }
    return { cl, pair, tot, to: to / g, med: med(dur) }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const t0 = Date.now()
    if (arg('matrix')) for (const t of String(arg('matrix')).split(',')) matrix(+t, N)
    if (arg('skill')) {
        console.log(`\n## 同裝備：進攻方的操作水準對勝率的影響（防守方＝AI；每組 ${N} 場）`)
        for (const tid of String(arg('skill') === true ? '4' : arg('skill')).split(',').map(Number)) {
            const T = S.TIERS[tid - 1], cl = P.CLSK.filter((c) => (P.bcOf(c) === c ? T.id <= 3 : T.id >= 3))
            console.log(`\n第 ${tid} 階\n| 進攻職業 | ` + Object.keys(PILOTS).join(' | ') + ' |\n|' + '---|'.repeat(Object.keys(PILOTS).length + 1))
            const all = {}
            for (const a of cl) { const row = []; for (const p in PILOTS) { let w = 0, g = 0; for (const d of cl) for (let i = 0; i < N; i++) { w += fight(S.buildFor(a, T, i), S.buildFor(d, T, i + 1), seedOf(i, a, d, tid), p).w; g++ } row.push(w / g); all[p] = (all[p] || 0) + w / g / cl.length } console.log('| ' + a + ' | ' + row.map(pct).join(' | ') + ' |') }
            console.log('| **全部** | ' + Object.keys(PILOTS).map((p) => pct(all[p])).join(' | ') + ' |')
        }
    }
    if (arg('gap')) {
        // 防守方固定第 4 階（紫裝 +9）與第 5 階（橘裝 +12）；進攻方從同裝備往下降
        const VV = [
            ['同裝備', {}], ['強化少 2', { de: -2 }], ['強化少 4', { de: -4 }], ['低一個品質、強化相同', { dq: -1 }], ['低一個品質、強化少 3', { dq: -1, de: -3 }], ['低一整階（品質、強化、等級、精通）', { tier: -1 }], ['低兩整階', { tier: -2 }],
            ['強化多 2', { de: 2 }], ['高一個品質', { dq: 1 }], ['高一整階', { tier: 1 }]
        ]
        const V = arg('quick') ? VV.filter((v, i) => [0, 1, 2, 3, 5].includes(i)) : VV
        if (arg('quick')) for (const k of ['still', 'expert']) delete PILOTS[k]
        console.log(`\n## 裝備差距 × 操作水準：進攻方勝率（防守方＝AI；每組 ${N} 場 × 9×9 職業）`)
        for (const base of String(arg('gap') === true ? '4,5' : arg('gap')).split(',').map(Number)) {
            const TD = S.TIERS[base - 1]
            console.log(`\n防守方：第 ${base} 階 ${TD.name}\n| 進攻方的裝備 | 有效戰力比 | ${Object.keys(PILOTS).join(' | ')} | 時間中位數 |\n|${'---|'.repeat(Object.keys(PILOTS).length + 3)}`)
            for (const [name, v] of V) {
                const bt = S.TIERS[base - 1 + (v.tier || 0)]; if (!bt) continue
                const TA = Object.assign({}, bt, { q: Math.max(1, Math.min(6, bt.q + (v.dq || 0))), e: Math.max(0, Math.min(15, bt.e + (v.de || 0))) })
                const row = [], eps = []; let dur = []
                for (const p in PILOTS) { let w = 0, g = 0; for (const a of ADV) for (const d of ADV) for (let i = 0; i < N; i++) { const A = S.buildFor(a, TA, i), D = S.buildFor(d, TD, i + 1); if (p === 'casual' && i === 0) eps.push(epOf(A, D)); const r = fight(A, D, seedOf(i, a, d, base * 7 + 1), p); w += r.w; g++; if (p === 'casual') dur.push(r.t / P.HZ) } row.push(w / g) }
                console.log(`| ${name} | ${med(eps).toFixed(2)} | ${row.map(pct).join(' | ')} | ${med(dur).toFixed(1)} |`)
            }
        }
    }
    if (arg('mx')) { // 相剋修正的自動校正：反覆跑各階層的對戰矩陣，把超過門檻的組合往中間拉
        const mx = JSON.parse(JSON.stringify(P.MX)), IT = +arg('mx') || 8, LO = 0.78, HI = 1.28
        for (let it = 0; it < IT; it++) {
            const agg = {}, cnt = {}
            for (let t = 1; t <= 6; t++) { const r = matrix(t, N, Object.assign({}, BAL || {}, { mx }), true); for (const k in r.pair) { agg[k] = (agg[k] || 0) + r.pair[k]; cnt[k] = (cnt[k] || 0) + 1 } }
            let worst = 0, n70 = 0, n80 = 0
            for (const k in agg) { const v = agg[k] / cnt[k]; if (v <= 0.5) continue; worst = Math.max(worst, v); if (v >= 0.7) n70++; if (v >= 0.8) n80++; if (v < 0.66) continue
                const [a, d] = k.split('>'), g = 0.4 * (v - 0.5); mx[a] = mx[a] || {}; mx[d] = mx[d] || {}
                mx[a][d] = Math.round(Math.max(LO, Math.min(HI, (mx[a][d] || 1) * (1 - g))) * 100) / 100; mx[d][a] = Math.round(Math.max(LO, Math.min(HI, (mx[d][a] || 1) * (1 + g))) * 100) / 100 }
            console.log(`#${it} 最懸殊 ${pct(worst)}　≥70%：${n70} 組　≥80%：${n80} 組`)
        }
        console.log(JSON.stringify(mx))
    }
    console.log(`\n（耗時 ${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
}
