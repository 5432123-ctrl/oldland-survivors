// 回放完整性檢查：回放檔（每 0.1 秒一張畫面＋全部事件）能不能還原實際的戰鬥。
//   對每一場：用同一組操作逐格重演，和回放檔比對——事件是否一個不少、每一格的位置誤差、生命、勝負、檔案大小。
//   node tools/pvp/pvp-replay-check.mjs --n 4
import path from 'node:path'
import zlib from 'node:zlib'
import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..')
const S = await import(pathToFileURL(path.join(ROOT, 'tools/sim-pvp.mjs')).href)
const P = globalThis.OL_PVP, EV = P.EV
const N = +(process.argv[process.argv.indexOf('--n') + 1] || 3)
const cls = P.CLSK, name = Object.fromEntries(Object.entries(EV).map(([k, v]) => [v, k]))
let games = 0, evTot = 0, evMiss = 0, posN = 0, posSum = 0, posMax = 0, posBad = 0, hpMax = 0, resBad = 0, fmtBad = 0, projMiss = 0, projN = 0
const sizes = [], cnt = {}, raw = []
for (const T of S.TIERS) for (const a of cls) for (const d of cls) {
    const okT = (c) => (P.bcOf(c) === c ? T.id <= 3 : T.id >= 3); if (!okT(a) || !okT(d)) continue
    for (let i = 0; i < N; i++) {
        const init = { a: S.buildFor(a, T, i), d: S.buildFor(d, T, i + 1) }, seed = 424243 * (i + 1) + 31 * cls.indexOf(a) + 977 * cls.indexOf(d) + T.id
        // 真實的每一格：位置、生命、事件
        const truth = [], evs = []
        const r = P.run(init, seed, null, { aiA: true, onTick: (s) => { truth.push([s.f[0].x, s.f[0].y, s.f[0].hp, s.f[1].x, s.f[1].y, s.f[1].hp, s.proj.length]); for (const e of s.ev) evs.push(JSON.stringify([s.tick].concat([e]))) } })
        const packed = zlib.deflateRawSync(JSON.stringify(r.rep)).toString('base64'), rep = JSON.parse(zlib.inflateRawSync(Buffer.from(packed, 'base64')).toString('utf8'))
        games++; sizes.push(packed.length * 0.75 / 1024); raw.push(JSON.stringify(r.rep).length / 1024)
        if (P.checkReplay(rep)) fmtBad++
        if (rep.res.w !== r.res.w || rep.res.t !== r.res.t) resBad++
        // 事件：回放裡要一個不少
        const have = new Set(); for (const t of rep.ev) for (const e of t[1]) have.add(JSON.stringify([t[0], e]))
        for (const e of evs) { evTot++; if (!have.has(e)) evMiss++; const k = JSON.parse(e)[1][0]; cnt[k] = (cnt[k] || 0) + 1 }
        // 位置：兩張畫面之間用直線補（播放器的做法），和真實位置比
        const pp = [new Map(), new Map()]; for (const t of rep.ev) for (const e of t[1]) if (e[0] === EV.POS) pp[e[1]].set(t[0], e)
        for (let t = 1; t <= truth.length; t++) {
            const fi = Math.min(rep.fr.length - 2, Math.floor(t / rep.every)), k = Math.min(1, t / rep.every - fi), r0 = rep.fr[fi], r1 = rep.fr[fi + 1], tr = truth[t - 1]
            for (let s = 0; s < 2; s++) { const o = s * 8, q = pp[s].get(t), x = q ? q[2] : r0[o] + (r1[o] - r0[o]) * k, y = q ? q[3] : r0[o + 1] + (r1[o + 1] - r0[o + 1]) * k, e = Math.hypot(x - tr[s * 3], y - tr[s * 3 + 1]); posN++; posSum += e; if (e > posMax) posMax = e; if (e > 24) posBad++ }
            if (t % rep.every === 0 && t / rep.every < rep.fr.length) { const fr = rep.fr[t / rep.every]; for (let s = 0; s < 2; s++) hpMax = Math.max(hpMax, Math.abs(fr[s * 8 + 5] - Math.max(0, Math.round(tr[s * 3 + 2])))); projN++; if ((fr.length - 16) / 3 !== tr[6]) projMiss++ }
        }
    }
}
sizes.sort((x, y) => x - y); raw.sort((x, y) => x - y)
const pct = (v) => (v * 100).toFixed(2) + '%'
console.log(`回放完整性（${games} 場，六個裝備階層、全職業組合）`)
console.log(`  事件：共 ${evTot} 個，回放缺少 ${evMiss} 個`)
console.log('  事件種類：' + Object.keys(cnt).sort((x, y) => cnt[y] - cnt[x]).map((k) => name[k] + ' ' + cnt[k]).join('、'))
console.log(`  勝負或長度不一致：${resBad} 場　格式檢查不通過：${fmtBad} 場`)
console.log(`  位置誤差（每一格、雙方）：平均 ${(posSum / posN).toFixed(2)} 像素、最大 ${posMax.toFixed(1)} 像素、超過 24 像素（半個身位）的格數 ${pct(posBad / posN)}`)
console.log(`  生命（每張畫面）：最大誤差 ${hpMax}　投射物數量不符的畫面 ${pct(projMiss / projN)}`)
console.log(`  檔案大小（壓縮後）：中位數 ${sizes[sizes.length >> 1].toFixed(1)} KB、最大 ${sizes[sizes.length - 1].toFixed(1)} KB（壓縮前中位數 ${raw[raw.length >> 1].toFixed(0)} KB）`)
process.exit(evMiss || resBad || fmtBad || hpMax > 0 ? 1 : 0)
