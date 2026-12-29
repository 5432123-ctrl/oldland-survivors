// 創辦人真人驗收：各階段帳號的配置（只用在內測服＋Beta；公開服不執行）。裝備階段＝P1 實測的基準（tools/p1m/r3.mjs、sim-p1-r.mjs），手感可以直接對照實測數據。
import { mkSave } from '../sim-p1-r.mjs'
import { sampleSave } from '../raidsrv/sample.mjs'
const B4 = ['knight', 'mage', 'archer', 'swordsman'], A9 = ['paladin', 'darkknight', 'archmage', 'warlock', 'cleric', 'sharpshooter', 'bloodarcher', 'kensei', 'asura']
const DG = ['goblin', 'crypt', 'castle', 'forge']
// q 品質（2 藍、3 紫、4 紅）　e 強化　we 武器強化　base 一轉 JOB　adv 二轉 JOB（0＝還沒二轉）　open 打到第幾章（那一章三個難度都開）
const P = {
    early: { t: '初期', q: 2, e: 5, base: 12, adv: 0, open: 2 },
    mid1: { t: '中期・一轉', q: 3, e: 7, base: 28, adv: 0, open: 2 },
    mid2: { t: '中期・二轉', q: 3, e: 7, base: 50, adv: 16, open: 4 },
    late: { t: '後期', q: 4, e: 10, base: 50, adv: 28, open: 4 },
    gob: { t: '哥布林王建議', q: 3, e: 7, we: 8, base: 50, adv: 0, open: 4, dia: 2000 },
    lich: { t: '巫妖王建議', q: 3, e: 8, we: 9, base: 50, adv: 20, open: 4, dia: 2000 },
    trade: { t: '交易', q: 3, e: 7, base: 28, adv: 0, open: 2, dia: 3000, extra: [{ k: 'g_sword2', e: 5 }, { k: 'g_ring2', e: 0 }, { k: 'c_head3', e: 7 }] }
}
export const ACCOUNTS = [
    ['驗收初期藍裝', 'early', 'knight'], ['驗收中期一轉', 'mid1', 'knight'], ['驗收中期二轉', 'mid2', 'paladin'], ['驗收後期紅裝', 'late', 'paladin'],
    ['驗收哥布林1', 'gob', 'knight'], ['驗收哥布林2', 'gob', 'mage'], ['驗收哥布林3', 'gob', 'archer'], ['驗收哥布林4', 'gob', 'swordsman'],
    ['驗收巫妖王1', 'lich', 'paladin'], ['驗收巫妖王2', 'lich', 'cleric'], ['驗收巫妖王3', 'lich', 'sharpshooter'], ['驗收巫妖王4', 'lich', 'kensei'],
    ['驗收交易甲', 'trade', 'knight'], ['驗收交易乙', 'trade', 'mage']]
export function build(name, pk, cls) {
    const g = P[pk], base = g.adv ? { paladin: 'knight', darkknight: 'knight', archmage: 'mage', warlock: 'mage', cleric: 'mage', sharpshooter: 'archer', bloodarcher: 'archer', kensei: 'swordsman', asura: 'swordsman' }[cls] : cls
    const G = { q: g.q, e: g.e, we: g.we }, job = {}
    for (const c of B4) Object.assign(job, mkSave(c, { ...G, job: g.base }).job)
    if (g.adv) for (const c of A9) job[c] = mkSave(c, { ...G, job: g.adv }).job[c]
    let u = 1000; const items = [], eq = {}, has = {}
    const add = (k, e) => { items.push({ k, u: ++u, e }); has[k] = 1; return u }
    const worn = sampleSave(base, g.q, g.e, 1).eq
    for (const s in worn) eq[s] = add(worn[s].k, s === 'weapon' && g.we ? g.we : g.e)
    for (const c of B4) { const o = sampleSave(c, g.q, g.e, 1).eq; for (const s of ['weapon', 'body']) if (!has[o[s].k]) add(o[s].k, s === 'weapon' && g.we ? g.we : g.e) } // 其他職業的武器與衣服放背包，換職業就能穿
    for (const x of g.extra || []) add(x.k, x.e)
    return { name, preset: pk, t: g.t, cls, job, eq, items, give: [{ k: 'gold', n: 500000 }, { k: 'dia', n: g.dia || 1000 }, { k: 'pot_r', n: 300 }, { k: 'pot_o', n: 90 }, { k: 'pot_w', n: 30 }, { k: 'stone', n: 90 }, { k: 'shard', n: 50 }],
        firsts: DG.slice(0, g.open).flatMap((d) => [0, 1, 2].map((f) => [d, f])) }
}
export const cfgOf = (pk) => P[pk]
