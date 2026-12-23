// 競技場 AI 對 AI 大量模擬（平衡工具）——不連資料庫、不開瀏覽器，直接跑 src/pvpcore.js。
//   node tools/sim-pvp.mjs                 全職業 × 各裝備階層的同階對戰（每組 N 場，攻守互換）
//   node tools/sim-pvp.mjs --n 20          每組場數
//   node tools/sim-pvp.mjs --tier 3        只跑一個階層
//   node tools/sim-pvp.mjs --gap           跨階層（戰力差距）對戰的時間與勝率
//   node tools/sim-pvp.mjs --bal '{"hpX":10}'   用另一組 PVP 參數試跑
//   node tools/sim-pvp.mjs --md out.md     另存 Markdown 報告
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
await import(pathToFileURL(path.join(ROOT, 'src/loot.js')).href)
new Function(fs.readFileSync(path.join(ROOT, 'src/pvpcore.js'), 'utf8'))()
const P = globalThis.OL_PVP, L = globalThis.OL_LOOT
const arg = (k, d) => { const i = process.argv.indexOf('--' + k); return i < 0 ? d : process.argv[i + 1] === undefined || process.argv[i + 1].startsWith('--') ? true : process.argv[i + 1] }
let N = +arg('n', 10), BAL = arg('bal') ? JSON.parse(arg('bal')) : null

// 裝備階層：q 上限、強化、一轉／二轉 JOB 等級、精通／極意／分歧等級、被動等級
export const TIERS = [
    { id: 1, name: '新手（白裝 +0）', q: 1, e: 0, lv: 10, alv: 0, m: 1, n: 0, a: 0, p: 1 },
    { id: 2, name: '入門（綠裝 +4）', q: 2, e: 4, lv: 28, alv: 0, m: 3, n: 0, a: 1, p: 2 },
    { id: 3, name: '中階（藍裝 +7）', q: 3, e: 7, lv: 50, alv: 12, m: 5, n: 1, a: 2, p: 3 },
    { id: 4, name: '高階（紫裝 +9）', q: 4, e: 9, lv: 50, alv: 30, m: 5, n: 3, a: 3, p: 4 },
    { id: 5, name: '頂級（橘裝 +12）', q: 5, e: 12, lv: 50, alv: 50, m: 5, n: 5, a: 3, p: 5 },
    { id: 6, name: '極限（紅裝 +15）', q: 6, e: 15, lv: 50, alv: 50, m: 5, n: 5, a: 3, p: 5, x: 1 }
]
const SLOT = { ring1: 'ring', ring2: 'ring' }
const wear = (k, cls) => { const I = L.GEAR[k], b = P.bcOf(cls); if (L.wearOK) { try { return L.wearOK(k, cls) } catch (e) { } } return !I.cls || I.cls === cls || I.cls === b }
export function gearFor(cls, T) {
    const eq = {}
    for (const s of ['head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2']) {
        let best = null
        for (const k in L.GEAR) { const I = L.GEAR[k]; if (I.slot !== (SLOT[s] || s) || (I.q | 0) > T.q || !wear(k, cls)) continue; if (s === 'weapon' && I.cls && I.cls !== P.bcOf(cls) && I.cls !== cls) continue; if (!best || (I.q | 0) > (L.GEAR[best].q | 0)) best = k }
        if (best) eq[s] = [best, T.e]
    }
    return eq
}
const PAS = { knight: ['kp_vit', 'kp_fury', 'kp_sword', 'kp_roll'], mage: ['mp_blink'], archer: ['ap_roll', 'ap_eye'], swordsman: ['sp_step', 'sp_edge'], paladin: ['pp_vit', 'pp_oath', 'pp_ward'], darkknight: ['dp_blood', 'dp_abyss', 'dp_step'], archmage: ['ar_vit', 'ar_way'], warlock: ['wl_vit', 'wl_way'], cleric: ['cl_vit', 'cl_way'], sharpshooter: ['ss_vit', 'ss_way'], bloodarcher: ['bl_vit', 'bl_way'], kensei: ['ks_vit', 'ks_way'], asura: ['as_vit', 'as_way'] }
export function buildFor(cls, T, loadIdx) {
    const base = P.bcOf(cls), adv = base !== cls
    const nodes = (c, kit) => { const n = {}; for (const k of kit) { n[k] = 1; n[k + '_m'] = T.m; if (T.n) n[k + '_n'] = T.n; if (T.a) n[k + '_a'] = T.a; if (T.x) n[k + '_x'] = 1 } for (const p of PAS[c] || []) n[p] = Math.min(3, T.p); return n }
    const job = {}
    const bk = P.KIT_BASE[base]
    // 出征配置：二轉帶自己的 4 招（或混搭一轉的招式）；一轉依階層帶前 3 招或輪替 4 招
    if (adv) {
        const ak = P.KIT_ADV[cls], mix = loadIdx % 3
        const load = mix === 0 ? ak.slice() : mix === 1 ? ak.slice(0, 3).concat(bk[3]) : ak.slice(1).concat(bk[5])
        job[base] = { lv: 50, n: nodes(base, bk), load: bk.slice(0, 4) }
        job[cls] = { lv: Math.max(1, T.alv), n: nodes(cls, ak), load }
    } else {
        const learned = T.lv >= 10 ? 6 : T.lv >= 6 ? 5 : T.lv >= 3 ? 4 : 3
        const pool = bk.slice(0, learned), load = []
        for (let i = 0; i < 4 && i < pool.length; i++) load.push(pool[(i + loadIdx * 2) % pool.length])
        job[base] = { lv: T.lv, n: nodes(base, pool), load: [...new Set(load)] }
    }
    return { n: cls + '·T' + T.id, c: cls, eq: gearFor(cls, T), job, un: [] }
}
const tierOK = (cls, T) => (P.bcOf(cls) === cls ? T.id <= 3 : T.id >= 3) // 一轉只出現在前三階、二轉從第三階起（符合實際的玩家分布）

function fight(A, D, seed) { const r = P.run({ a: A, d: D, bal: BAL || undefined }, seed, null, { aiA: true, rec: false }); return r.res }
const pct = (v) => (v * 100).toFixed(0).padStart(3) + '%'
const q = (arr, p) => { if (!arr.length) return 0; const s = arr.slice().sort((a, b) => a - b); return s[Math.min(s.length - 1, Math.floor(s.length * p))] }
let md = ''
const out = (s) => { console.log(s); md += s + '\n' }

function sameTier(T) {
    const cl = P.CLSK.filter((c) => tierOK(c, T))
    const W = {}, G = {}, dur = [], heal = {}, burst = []
    let to = 0, games = 0
    for (const c of cl) { W[c] = 0; G[c] = 0; heal[c] = [] }
    const M = {}
    for (const a of cl) for (const d of cl) {
        let w = 0, g = 0
        for (let i = 0; i < N; i++) {
            const A = buildFor(a, T, i), D = buildFor(d, T, i + 1)
            const r = fight(A, D, 1000003 * (i + 1) + 7919 * P.CLSK.indexOf(a) + 104729 * P.CLSK.indexOf(d) + T.id)
            g++; games++; if (r.w) w++
            dur.push(r.t / P.HZ); if (r.why === 'time') to++
            W[a] += r.w; G[a]++; W[d] += 1 - r.w; G[d]++
            const sa = P.statsOf(A), sd = P.statsOf(D), hx = (BAL && BAL.hpX) || P.PVP_BAL.hpX
            heal[a].push(r.la / (sa.hp * hx)); heal[d].push(r.ld / (sd.hp * hx))
        }
        M[a + '>' + d] = w / g
    }
    out(`\n## 第 ${T.id} 階　${T.name}（每組 ${N} 場，共 ${games} 場）`)
    out(`時間：中位數 ${q(dur, 0.5).toFixed(1)} 秒｜10% ${q(dur, 0.1).toFixed(1)}｜90% ${q(dur, 0.9).toFixed(1)}｜最短 ${Math.min(...dur).toFixed(1)}｜時間到 ${pct(to / games)}`)
    out('| 職業 | 總勝率 | 進攻勝率 | 治療量（佔最大生命，中位數） | 最好打 | 最難打 |')
    out('|---|---|---|---|---|---|')
    for (const c of cl) {
        let best = '', bv = -1, worst = '', wv = 2, aw = 0
        for (const d of cl) { if (d === c) continue; const v = (M[c + '>' + d] + 1 - M[d + '>' + c]) / 2; if (v > bv) { bv = v; best = d } if (v < wv) { wv = v; worst = d } }
        for (const d of cl) aw += M[c + '>' + d]
        out(`| ${c} | ${pct(W[c] / G[c])} | ${pct(aw / cl.length)} | ${pct(q(heal[c], 0.5))} | ${best} ${pct(bv)} | ${worst} ${pct(wv)} |`)
    }
    return { dur, to: to / games, W, G }
}
function gap() {
    out('\n## 戰力差距（進攻方階層 → 防守方階層）：勝率與時間')
    out('| 進攻 → 防守 | 進攻勝率 | 時間中位數 | 10% | 90% | 時間到 |')
    out('|---|---|---|---|---|---|')
    for (const [ta, td] of [[2, 1], [3, 2], [4, 3], [5, 4], [6, 5], [3, 1], [5, 3], [6, 4], [6, 3], [1, 2], [3, 4], [4, 5], [5, 6]]) {
        const TA = TIERS[ta - 1], TD = TIERS[td - 1]; let w = 0, g = 0, to = 0; const dur = []
        for (const a of P.CLSK.filter((c) => tierOK(c, TA))) for (const d of P.CLSK.filter((c) => tierOK(c, TD))) for (let i = 0; i < Math.max(2, N >> 1); i++) {
            const r = fight(buildFor(a, TA, i), buildFor(d, TD, i + 1), 31337 * (i + 1) + 7919 * P.CLSK.indexOf(a) + 104729 * P.CLSK.indexOf(d) + ta * 16 + td)
            g++; w += r.w; dur.push(r.t / P.HZ); if (r.why === 'time') to++
        }
        out(`| T${ta} → T${td} | ${pct(w / g)} | ${q(dur, 0.5).toFixed(1)} | ${q(dur, 0.1).toFixed(1)} | ${q(dur, 0.9).toFixed(1)} | ${pct(to / g)} |`)
    }
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
    const t0 = Date.now()
    out('# 競技場 AI 對 AI 模擬（核心版本 ' + P.V + (BAL ? '，試跑參數 ' + JSON.stringify(BAL) : '') + '）')
    if (arg('tune')) { // 自動校正 PVP 職業係數：反覆模擬，把各職業的總勝率往 50% 拉
        const cx = Object.assign({}, P.CX); for (const c of P.CLSK) cx[c] = (cx[c] || [1, 1]).slice()
        const quiet = console.log; N = +arg('n', 4)
        for (let it = 0; it < +arg('tune', 8) ; it++) {
            BAL = Object.assign({}, BAL || {}, { cx })
            const W = {}, G = {}; console.log = () => { }
            for (const T of TIERS) { const r = sameTier(T); for (const c in r.W) { W[c] = (W[c] || 0) + r.W[c] / r.G[c]; G[c] = (G[c] || 0) + 1 } }
            console.log = quiet; md = ''
            let line = ''
            for (const c of P.CLSK) { const wr = W[c] / G[c], k = Math.max(-0.3, Math.min(0.3, 0.5 - wr)); cx[c][0] = Math.round(Math.max(0.75, Math.min(1.35, cx[c][0] * (1 + 0.5 * k))) * 100) / 100; cx[c][1] = Math.round(Math.max(0.85, Math.min(1.2, cx[c][1] * (1 + 0.25 * k))) * 100) / 100; line += c.slice(0, 5) + ' ' + (wr * 100).toFixed(0) + '  ' }
            console.log('#' + it + '  ' + line)
        }
        console.log(JSON.stringify(cx))
    }
    else if (arg('stats')) { for (const T of TIERS) for (const c of P.CLSK) if (tierOK(c, T)) { const s = P.statsOf(buildFor(c, T, 0)); out(`T${T.id} ${c.padEnd(12)} hp ${String(s.hp).padStart(5)} atk ${String(Math.round(s.atk)).padStart(4)} might ${s.might.toFixed(2).padStart(6)} def ${String(Math.round(s.armor)).padStart(4)} dr ${s.dr.toFixed(2)} crit ${s.crit.toFixed(2)} aspd ${s.aspd.toFixed(2)} cd ${s.cd.toFixed(2)} spd ${Math.round(s.speed)} kit ${s.kit.join(',')}`) } }
    else {
        const only = +arg('tier', 0)
        for (const T of TIERS) if (!only || only === T.id) sameTier(T)
        if (arg('gap')) gap()
    }
    out(`\n（耗時 ${((Date.now() - t0) / 1000).toFixed(1)} 秒）`)
    if (typeof arg('md') === 'string') fs.writeFileSync(arg('md'), md)
}
