// P0-16 單場撿取金幣上限（schema.sql 的 _gold_cap／_greed、src/loot.js 的 CFG.gp／dg.gv）：node tools/test-p0-b-gold.mjs
//   ① 設定和 game.js 的出怪、金幣規則一致（難度表、固定事件的隻數、枚數與倍率）——改了遊戲規則沒有跟著改設定時這裡會失敗
//   ② 用同一份規則模擬「出現的怪全部立刻打倒、金幣全部撿到」：上限不會裁到正常場次、不超過正常最高值的 2 倍，異常標記 gold_hi 的誤報率
//   ③ 封測實際數據（2026-12-28 金幣報告：地獄每秒撿取的最高 1%）也在上限以內
import fs from 'node:fs'
import '../src/loot.js'
import { boot } from './pg-mock.mjs'
let fail = 0
const ok = (c, m, x) => { if (!c) fail++; console.log((c ? '✓ ' : '✗ ') + m + (c || x === undefined ? '' : '　' + JSON.stringify(x).slice(0, 500))) }
const CFG = globalThis.OL_LOOT.CFG, GP = CFG.gp, src = fs.readFileSync(new URL('../src/game.js', import.meta.url), 'utf8').replace(/\r/g, '')

// ── 1. 設定和 game.js 一致
const IDS = { goblin: ['normal', 'hard', 'hell'], crypt: ['crypt', 'crypt_hard', 'crypt_hell'], castle: ['castle', 'castle_hard', 'castle_hell'], forge: ['forge', 'forge_hard', 'forge_hell'] }
const DF = {}
for (const dg in IDS) DF[dg] = IDS[dg].map((id) => {
    const i = src.indexOf(`{ id: '${id}', name: '`), l = src.slice(i, i + 900), n = (k) => +(l.match(new RegExp(`\\b${k}: ([0-9.]+)`)) || [])[1]
    return { cdrop: n('cdrop'), coin: n('coin'), cv: JSON.parse(l.match(/\bcv: (\[[0-9, ]+\])/)[1]), ech: n('ech'), n: n('n'), twin: /twin: true/.test(l) }
})
for (const dg in DF) {
    const D = CFG.dg[dg], bad = DF[dg].map((f, i) => [f.cdrop === GP.cd[i], f.coin === GP.co[i], f.ech === GP.ech[i], f.n === D.en[i], JSON.stringify(f.cv) === JSON.stringify(D.gv[i]), (f.twin ? 2 : 1) === D.kmax[i]]).flat()
    ok(bad.every(Boolean), `${dg}：三個難度的掉金幣倍率、每枚價值、寶箱機率、怪物數量、王的隻數和 game.js 相同`, { DF: DF[dg], bad })
}
const num = (re, v, m) => { const x = src.match(re); ok(!!x && x.slice(1).map(Number).join() === v.join(), m, x && x[0]) }
num(/ps \+ ([0-9.]+) \* F\.cdrop/, [GP.p], '一般怪掉金幣的機率')
num(/i < \(e\.d\.boss \? (\d+) : (\d+)\); i\+\+\) dropCoin\([^\n]*?, (\d+) \* F\.coin\)/, [GP.bc, GP.ec, GP.cv], '王與精英的金幣枚數、每枚基本值')
num(/Math\.ceil\((\d+) \* G\.df\.coin \* G\.st\.greed/, [GP.ch], '戰地寶箱的金幣')
// 固定事件：把 EVENTS 的內容用計數的替身跑一遍（每種隨機事件都跑，取最多的）
const slice = (a, b) => { const i = src.indexOf(a), j = src.indexOf(b, i); return src.slice(i, j + b.length) }
const evOf = (name) => {
    const EV = name && src.includes(`const ${name}_EV = {`) ? slice(`const ${name}_EV = {`, '\n}\n') + slice(`const ${name}_ELITES = `, '\n') : '', k = (name ? name + '_' : '') + 'EVENTS'
    const body = slice(`const ${k} = [`, '\n]\n')
    const C = { mob: 0, elite: 0, boss: 0 }
    const pick = (l) => { if (typeof l[0] !== 'function') return l[0]; return () => { let best = null; for (const f of l) { const b = { ...C }; f(); const g = { ...C }; Object.assign(C, b); if (!best || g.mob > best.mob) best = g } Object.assign(C, best) } }
    const mob = (t, n) => { C.mob += n }
    const list = new Function('nm', 'N', 'banner', 'ring', 'stampede', 'spawnEnemy', 'spawnBoss', 'legionMarch', 'wolfPack', 'c4Blizzard', 'pick', 'G', 'sfx', EV + body + `return ${k}`)(
        (x) => x, (n) => n, () => { }, mob, mob, (t, o) => { if (o && o.elite) C.elite++; else C.mob++ }, () => { C.boss++ }, (n) => mob('', n), (n) => mob('', n), () => { }, pick, { df: {} }, () => { })
    return list.map((e) => { C.mob = C.elite = C.boss = 0; e.fn(); return { t: e.t / 1.2, ...C } })
}
const EV = { goblin: evOf(''), crypt: evOf('CRYPT'), castle: evOf('CASTLE'), forge: evOf('FORGE') }
for (const dg in EV) ok([60, 150, 250, 300].every((t) => EV[dg].filter((e) => e.t <= t).reduce((a, e) => a + e.mob, 0) <= GP.ev.filter((e) => e[0] <= t).reduce((a, e) => a + e[1], 0)), `${dg}：固定事件的怪物數不超過設定 gp.ev`, EV[dg])

// ── 2. 模擬
const S = await boot(), db = S.db, one = async (q, a) => (await db.query(q, a)).rows[0]
const c = (await one('select public._cfg() c')).c
ok(JSON.stringify(c.gp) === JSON.stringify(GP) || Object.keys(GP).every((k) => JSON.stringify(c.gp[k]) === JSON.stringify(GP[k])), '伺服器設定（loot.sql）和 src/loot.js 相同（改了之後要重跑 gen-loot-sql.mjs）')
let seed = 12345; const rnd = () => { seed |= 0; seed = seed + 0x6D2B79F5 | 0; let t = Math.imul(seed ^ seed >>> 15, 1 | seed); t = t + Math.imul(t ^ t >>> 7, 61 | t) ^ t; return ((t ^ t >>> 14) >>> 0) / 4294967296 }
// 終局王登場後怪潮要不要減速：和 game.js director 的 calm 相同——終局王有 ai 標記才 ×0.35；沒有的（哥布林霸王）照常全速
const CALM = Object.fromEntries(['goblin', 'crypt', 'castle', 'forge'].map((id) => {
    const lord = src.slice(src.search(new RegExp(`\\{ id: '${id}', name: '[^']*', chap: `))).match(/\blord: '(\w+)'/)[1], def = src.match(new RegExp(`\\n    ${lord}: \\{ spr: [^\\n]*`))[0]
    return [id, /\bai: '/.test(def)]
}))
ok(/const calm = G\.boss && G\.boss\.d\.ai \? 0\.35 : 1/.test(src), 'game.js 終局王登場後的減速規則沒有改變')
for (const id in CALM) ok(CALM[id] ? (CFG.dg[id].lc ?? GP.lc) >= 0.35 : (CFG.dg[id].lc ?? GP.lc) >= 1, `${id}：終局王登場後的出怪倍率設定（${CFG.dg[id].lc ?? GP.lc}）不低於遊戲實際（${CALM[id] ? 0.35 : 1}）`)
function perfect(dg, df, T, greed) { // 完美撿取：出現就打倒、全部撿到（真人做不到）
    const D = { ...CFG.dg[dg], ...CFG.dg[dg].p2 }, F = DF[dg][df], gr = D.gr ? D.gr[df] : 1, m = greed * gr
    let g = 0, el = 0, acc = 0, ei = 0
    const coin = (v) => { g += Math.ceil(v * m) }
    const mob = () => { if (rnd() < GP.p * F.cdrop) coin(F.cv[0] + Math.floor(rnd() * (F.cv[1] - F.cv[0] + 1))) }
    const elite = (ev) => { el++; for (let i = 0; i < GP.ec; i++) coin(GP.cv * F.coin); if (ev || rnd() < F.ech) coin(GP.ch * F.coin) }
    const boss = (lord) => { for (let i = 0; i < GP.bc; i++) coin(GP.cv * F.coin); if (!lord) coin(GP.ch * F.coin) }
    for (let t = 0; t < T; t += 0.5) {
        let w = D.ew[0][1]; for (const e of D.ew) if (t >= e[0]) w = e[1]
        const arena = t >= D.lt && (dg === 'castle' || dg === 'forge')
        acc += w * F.n * 0.5 * (arena ? 0 : t >= D.lt && CALM[dg] ? 0.35 : 1)
        while (acc >= 1) { acc--; if (t > D.es && t < D.ee && rnd() < (D.ep[df] || 0)) elite(false); else mob() }
        while (ei < EV[dg].length && EV[dg][ei].t <= t) { const e = EV[dg][ei++]; for (let i = 0; i < Math.round(e.mob * F.n); i++) mob(); for (let i = 0; i < e.elite; i++) elite(true); if (e.boss) { if (e.t < 200) boss(false); else { if (F.twin) boss(false); boss(true) } } }
        if (dg === 'crypt' && t > D.lt && t % 13 === 0) for (let i = 0; i < 6; i++) mob()
    }
    return { g, el }
}
const RUNS = +process.argv[2] || 600, sum = []
let cut = 0, hi = 0, tot = 0, wide = []
for (const dg in DF) for (const df of [0, 1, 2]) for (const T of [120, 300, 340, 450, 700, 1200]) for (const greed of [1, 1.27, 1 + GP.gmax / 100]) {
    const R = Array.from({ length: RUNS }, () => perfect(dg, df, T, greed)), caps = {}
    let mx = 0, hits = 0, cuts = 0, minCap = 1e9, avg = 0
    for (const r of R) {
        caps[r.el] ??= +(await one(`select public._gold_cap(($1::jsonb -> 'dg' -> $2) || ($1::jsonb -> 'dg' -> $2 -> 'p2'), $3, $4, $4, $5, $6, $1::jsonb) n`, [JSON.stringify(c), dg, df, T, r.el, greed])).n
        const k = caps[r.el]; if (r.g > k) cuts++; if (r.g >= k * GP.hi) hits++; mx = Math.max(mx, r.g); minCap = Math.min(minCap, k); avg += r.g / RUNS
    }
    cut += cuts; hi += hits; tot += RUNS
    const top = Math.max(...Object.values(caps)); if (T <= 450 && top > mx * 2) wide.push([dg, df, T, greed, top, mx])
    if (T === 340 && greed === 1.27) sum.push(`${dg}@${df}　完美撿取平均 ${Math.round(avg)}、最高 ${mx}　上限 ${minCap}～${top}（最高的 ${(top / mx).toFixed(2)} 倍）　舊上限 ${Math.floor(CFG.dg[dg].coin[df] * (100 + 2 * T))}`)
}
console.log(sum.join('\n'))
ok(cut === 0, `${tot} 場完美撿取沒有一場被裁（真人只撿得到其中一部分）`, cut)
ok(wide.length === 0, '每一種副本・難度・時間・金幣加成的上限都不超過正常最高值的 2 倍（450 秒以內；第三、四章獨立戰場不出怪，打更久上限只會更寬）', wide)
ok(hi / tot < 0.02, `gold_hi 誤報：連完美撿取也只有 ${(hi / tot * 100).toFixed(2)}%`)

// ── 3. 封測實際數據（地獄、每秒撿取：一般玩家平均、最高 1%；當時的加成不明，用最高加成的上限比）
const REAL = { goblin: [20.0, 32.5], crypt: [17.1, 26.8], castle: [18.5, 30.0], forge: [21.6, 36.9] }
for (const dg in REAL) {
    const at = async (g) => +(await one(`select public._gold_cap((($1::jsonb -> 'dg' -> $2) || ($1::jsonb -> 'dg' -> $2 -> 'p2')) - 'gr', 2, 340, 340, 18, $3, $1::jsonb) n`, [JSON.stringify(c), dg, g])).n / 340
    const a = await at(1), b = await at(1 + GP.gmax / 100)
    ok(REAL[dg][0] < a && REAL[dg][1] < b, `${dg} 地獄（還沒打折前）：平均 ${REAL[dg][0]}／秒、最高 1% ${REAL[dg][1]}／秒，上限 ${a.toFixed(1)}（沒有加成）～${b.toFixed(1)}（最高加成）`)
}
// ── 4. 邊界
const cap = async (dg, df, t, el, e, g) => +(await one(`select public._gold_cap(($1::jsonb -> 'dg' -> $2) || ($1::jsonb -> 'dg' -> $2 -> 'p2'), $3, $4, $5, $6, $7, $1::jsonb) n`, [JSON.stringify(c), dg, df, t, el, e, g])).n
ok(await cap('goblin', 2, 0, 0, 0, 1) < 1500 && await cap('goblin', 2, 30, 30, 0, 1) < 2500, '剛開場就結算：上限很低', [await cap('goblin', 2, 0, 0, 0, 1), await cap('goblin', 2, 30, 30, 0, 1)])
ok(await cap('goblin', 2, 7200, 7200, 0, 1) < 150000, '時間很長也只隨出怪增加', await cap('goblin', 2, 7200, 7200, 0, 1))
const G = async (d) => +(await one('select public._greed($1::jsonb, $2::jsonb) g', [JSON.stringify(d), JSON.stringify(c)])).g
ok(await G({ eq: {} }) === 1 && await G({}) === 1 && await G({ eq: { belt: { u: 1, k: 'g_belt1' }, head: null } }) === 1.12, '金幣加成讀存檔身上的裝備')
ok(await G({ eq: { a: { k: 'g_head4' }, b: { k: 'g_head4' }, c: { k: 'g_head4' }, d: { k: 'g_head4' } } }) === 1 + GP.gmax / 100, '加成有上限 gmax（同時穿得到的最高總和）')
console.log(fail ? `\n✗ ${fail} 項失敗` : '\n✓ 全部通過'); process.exit(fail ? 1 : 0)
