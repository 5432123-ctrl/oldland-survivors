// v1.13.0 裝備池擴充：理論產出比較（舊池 vs g2 新池）。品質機率完全相同，只比較「抽中品質之後」的部位、職業與單件分布。
//   node tools/gear-odds.mjs [舊版 loot.js 路徑]   （省略 = 只算新池）
// 假設：全部打倒（精英 普通 4／困難 9／地獄 14、一般王 kmax、終局王 1）、討伐寶箱平均 1.16 轉；精英種類平均分配。
import { createRequire } from 'node:module'
import path from 'node:path'
const req = createRequire(import.meta.url)
function load(file) { delete globalThis.OL_LOOT; delete req.cache[req.resolve(file)]; req(file); return globalThis.OL_LOOT }
const NE = [4, 9, 14], SP = 1.16, CLS = ['knight', 'mage', 'archer', 'swordsman'], SLOTG = { weapon: '武器', body: '衣服', head: '頭', hand: '手', legs: '褲', foot: '鞋', belt: '腰帶', neck: '項鍊', ring: '戒指' }
// 每場每件的期望（白裝除外）
function perItem(L, useG2) {
    const { GEAR, CFG } = L, out = {}
    for (const dg of ['goblin', 'crypt']) {
        const D0 = CFG.dg[dg], D = useG2 && D0.g2 ? { ...D0, ...D0.g2 } : D0
        for (let d = 0; d < 3; d++) {
            const add = (k, v) => { const o = (out[k] = out[k] || { dg: {}, all: [0, 0, 0] }); o.all[d] += v; o.dg[dg + d] = (o.dg[dg + d] || 0) + v }
            const roll = (pool, tbl, times) => {
                for (let q = 1; q <= CFG.qmax; q++) {
                    const p = tbl[q] / 100; if (!p) continue
                    const c = pool.filter((e) => GEAR[e[0]] && GEAR[e[0]].q === q), tw = c.reduce((a, e) => a + e[1], 0)
                    for (const [k, w] of c) add(k, times * p * w / tw)
                }
            }
            const ms = Object.keys(D.mobs)
            for (const m of ms) roll(D.mobs[m], L.tblOf('elite', d), NE[d] / ms.length)
            roll(D.king, L.tblOf('king', d), D.kmax[d]); roll(D.lord, L.tblOf('lord', d), 1)
            for (const [q, mn, mx, pc] of D.board[d].g) { if (q > CFG.qmax || q < 1) continue; const c = D.wheel.filter((k) => GEAR[k].q === q); for (const k of c) add(k, SP * (mn + mx) / 2 * pc / 100 / c.length) }
        }
    }
    return out
}
const fmt = (x, n = 3) => (x * 1000).toFixed(n)
function summary(L, useG2, label) {
    const { GEAR } = L, P = perItem(L, useG2), rows = []
    rows.push(`### ${label}`)
    // 品質 × 部位（每場期望，兩個副本平均，地獄）
    for (const d of [1, 2]) {
        rows.push(`難度 ${['普通', '困難', '地獄'][d]}（兩個副本平均，每場期望件數；括號＝該品質內佔比）`)
        for (let q = 1; q <= 4; q++) {
            const bySlot = {}; let tot = 0
            for (const k in P) { if (GEAR[k].q !== q) continue; const v = P[k].all[d] / 2; bySlot[GEAR[k].slot] = (bySlot[GEAR[k].slot] || 0) + v; tot += v }
            rows.push(`  ${'白綠藍紫紅'[q]} 合計 ${tot.toFixed(4)}：` + Object.keys(SLOTG).filter((s) => bySlot[s]).map((s) => `${SLOTG[s]} ${(bySlot[s] / tot * 100).toFixed(0)}%`).join('、'))
        }
        // 每個職業「穿得上」的有色裝備佔比
        const use = {}; let all = 0
        for (const k in P) { const v = P[k].all[d] / 2; all += v; for (const c of CLS) if (L.wearOK(k, c)) use[c] = (use[c] || 0) + v }
        rows.push(`  每場有色裝備 ${all.toFixed(4)} 件，其中穿得上的：` + CLS.map((c) => `${c} ${(use[c] / all * 100).toFixed(0)}%`).join('、'))
    }
    return { rows, P }
}
const NEW = load(path.resolve('src/loot.js'))
const nw = summary(NEW, true, '新池（g2）')
let old = null
if (process.argv[2]) old = summary(load(path.resolve(process.argv[2])), false, '舊池（v19）')
console.log((old ? old.rows.join('\n') + '\n\n' : '') + nw.rows.join('\n'))
// 單件：地獄每場‰與「每小時」（地獄約 5:30／場 → 10.9 場／時）、需要幾小時期望拿到 1 件（單一副本專心刷）
console.log('\n### 單件取得（地獄，單一副本；‰／場；期望小時＝1 件所需，以 10.9 場／小時估）')
const RPH = 10.9, G = NEW.GEAR
const line = (k, P, dgk) => { const v = (P[k] && P[k].dg[dgk + 2]) || 0; return v ? `${fmt(v)}‰（${(1 / (v * RPH)).toFixed(0)} 小時）` : '—' }
for (const k of Object.keys(G).filter((k) => G[k].q >= 2 && G[k].q <= 4)) {
    const dgk = k.startsWith('g_') ? 'goblin' : 'crypt'
    console.log(`${k}\t${G[k].name}\t${'白綠藍紫紅'[G[k].q]}\t${SLOTG[G[k].slot]}\t${G[k].cls || '通用'}\t舊 ${old ? line(k, old.P, dgk) : '-'}\t新 ${line(k, nw.P, dgk)}${NEW.GEAR_NEW.includes(k) ? '\t★新' : ''}`)
}
