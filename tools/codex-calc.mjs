// 典藏錄（收藏圖鑑）的配置檢查與數值試算：node tools/codex-calc.mjs [--md]
//   檢查：每一格的裝備存在、不是金裝／測試裝、同一組沒有重複格；能力總和不超過 cap；階級門檻不超過總點數
//   試算：各冊各品質的件數、典藏點數、強化條件要花的強化石與金幣（期望值，含失敗重做要多消耗的裝備）
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
require('../src/loot.js'); require('../src/codexdef.js')
const D = globalThis.OL_CODEX, G = globalThis.OL_LOOT.GEAR, CFG = globalThis.OL_LOOT.CFG
const QN = ['白', '綠', '藍', '紫', '紅'], md = process.argv.includes('--md')
let bad = 0
const fail = (m) => { bad++; console.error('✗ ' + m) }
export function slotPts(q, e) { let m = 1; for (const [lv, x] of D.em) if (e >= lv) { m = x; break } return D.qp[q] * m }
// 強化到 +e 的期望成本（一般強化：失敗裝備消失，要從頭再來）。回傳 { gold, stone, items（期望消耗幾件）, shard（失敗留下的破碎精華） }
function enhCost(kind, e, q) {
    const T = CFG.enh, rate = kind === 'weapon' ? T.w : T.a
    let gold = 0, stone = 0, items = 1, shard = 0
    for (let lv = 1; lv <= e; lv++) {
        const p = (rate[lv - 1] ?? 100) / 100, g = T.g[lv - 1], s = T.st[lv - 1]
        // 到 lv-1 的期望成本 C，這一級成功率 p：C' = (C + 這一級成本) / p
        const sh = (CFG.bless && CFG.bless.sh) ? (CFG.bless.sh.base[q] || 0) * (CFG.bless.sh.lv[lv - 1] || 0) : 0
        shard = shard / p + sh * (1 - p) / p
        gold = (gold + g) / p; stone = (stone + s) / p; items = items / p
    }
    return { gold, stone, items, shard }
}
const tot = { hp: 0, atk: 0, def: 0, crit: 0, aspd: 0, spd: 0 }, byVol = {}, seen = new Set()
let pts = 0, slots = 0
const need = {} // 每一種裝備總共要幾件
for (const id in D.sets) {
    const S = D.sets[id]
    if (!D.vols.find((v) => v.id === S.vol)) fail(`${id}: 沒有這一冊 ${S.vol}`)
    const V = byVol[S.vol] || (byVol[S.vol] = { sets: 0, slots: 0, pts: 0, q: [0, 0, 0, 0, 0], gold: 0, stone: 0, extra: 0, shard: 0 })
    V.sets++
    const inSet = new Set()
    S.s.forEach(([k, e], i) => {
        const I = G[k]
        if (!I) return fail(`${id}#${i}: 沒有裝備 ${k}`)
        if (I.q > 4 || k.startsWith('t_')) fail(`${id}#${i}: ${k} 不能收藏（金裝或測試裝）`)
        if (inSet.has(k + '@' + e)) fail(`${id}#${i}: 同一組重複 ${k}`)
        inSet.add(k + '@' + e); seen.add(k)
        const p = slotPts(I.q, e), c = e ? enhCost(I.slot === 'weapon' ? 'weapon' : 'armor', e, I.q) : { gold: 0, stone: 0, items: 1, shard: 0 }
        pts += p; slots++; V.slots++; V.pts += p; V.q[I.q] += c.items; V.gold += c.gold; V.stone += c.stone; V.extra += c.items - 1; V.shard += c.shard
        need[k] = (need[k] || 0) + c.items
    })
    for (const k in S.b) { if (!(k in tot)) fail(`${id}: 不認得的能力 ${k}`); tot[k] += S.b[k] }
}
for (const k in tot) if (tot[k] > D.cap[k] + 1e-9) fail(`能力總和超過上限：${k} ${tot[k]} > ${D.cap[k]}`)
let lastP = 0
for (const r of D.ranks) { if (r.p <= lastP) fail('階級門檻要遞增'); lastP = r.p; if (r.p > pts) fail(`階級「${r.name}」門檻 ${r.p} 超過總點數 ${pts}`) }
const all = Object.keys(G).filter((k) => G[k].q <= 4 && !k.startsWith('t_')), miss = all.filter((k) => !seen.has(k))
const f = (n, d = 0) => (+n.toFixed(d)).toLocaleString('en-US')
console.log(`藏品組 ${Object.keys(D.sets).length}・格子 ${slots}・典藏點數合計 ${pts}`)
console.log('能力總和／上限：' + Object.keys(tot).map((k) => `${k} ${k === 'hp' || k === 'atk' || k === 'def' ? tot[k] : (tot[k] * 100).toFixed(1) + '%'}／${k === 'hp' || k === 'atk' || k === 'def' ? D.cap[k] : (D.cap[k] * 100) + '%'}`).join('、'))
console.log(`可取得的裝備 ${all.length} 種，收進圖鑑 ${seen.size} 種${miss.length ? '；沒收進：' + miss.join(' ') : ''}`)
const sep = md ? ' | ' : '\t'
console.log((md ? '| ' : '') + ['冊', '組', '格', '點數', ...QN.map((q) => q + '（期望件數）'), '強化石', '金幣', '破碎精華（失敗留下）'].join(sep) + (md ? ' |' : ''))
if (md) console.log('|' + '---|'.repeat(12))
const sum = { sets: 0, slots: 0, pts: 0, q: [0, 0, 0, 0, 0], gold: 0, stone: 0, shard: 0 }
for (const v of D.vols) { const V = byVol[v.id]; if (!V) continue
    console.log((md ? '| ' : '') + [v.name, V.sets, V.slots, V.pts, ...V.q.map((n) => f(n, 1)), f(V.stone), f(V.gold), f(V.shard)].join(sep) + (md ? ' |' : ''))
    sum.sets += V.sets; sum.slots += V.slots; sum.pts += V.pts; V.q.forEach((n, i) => (sum.q[i] += n)); sum.gold += V.gold; sum.stone += V.stone; sum.shard += V.shard }
console.log((md ? '| ' : '') + ['合計', sum.sets, sum.slots, sum.pts, ...sum.q.map((n) => f(n, 1)), f(sum.stone), f(sum.gold), f(sum.shard)].join(sep) + (md ? ' |' : ''))
// 白裝向班洛購買的金幣（全部用買的）
let shopGold = 0
for (const k in need) if (G[k].q === 0 && CFG.shop && CFG.shop.buy && CFG.shop.buy[k]) shopGold += need[k] * CFG.shop.buy[k]
console.log(`白裝全部向商店購買要 ◉ ${f(shopGold)}（含強化失敗重買）`)
if (bad) { console.error(`\n${bad} 個問題`); process.exit(1) }
console.log('\n✓ 配置檢查通過')
