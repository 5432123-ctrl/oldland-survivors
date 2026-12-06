// 戰力架構計算（不開遊戲、不跑對戰）：用 src/loot.js 的實際裝備數值，比較各品質＋強化的套裝在戰鬥各階段的輸出倍率與生存能力。
//   node tools/power-calc.mjs [舊版 commit]   （給了舊版 commit 時，另外用舊公式算一次舊版裝備做對照）
// 公式要和 src/game.js 的 calcStats／hurtPlayer 一致；改公式時兩邊一起改。
import fs from 'node:fs'
import { execSync } from 'node:child_process'
const root = new URL('..', import.meta.url)
const load = (src) => { const w = {}; new Function('window', src)(w); return w.OL_LOOT }
const NEW = load(fs.readFileSync(new URL('src/loot.js', root), 'utf8'))
const ref = process.argv[2], OLD = ref ? load(execSync(`git show ${ref}:src/loot.js`, { cwd: root, encoding: 'utf8' })) : null
const game = fs.readFileSync(new URL('src/game.js', root), 'utf8')
const arr = (name) => JSON.parse(game.match(new RegExp(`const ${name} = (\\[[^\\]]*\\])`))[1])
const INC_W = arr('ENH_INC_W'), INC_A = arr('ENH_INC_A')
const OLD_W = [5, 5, 5, 5, 5, 5, 10, 10, 15, 15, 20, 20, 25, 30, 40], OLD_A = [5, 5, 5, 5, 5, 10, 10, 10, 15, 15, 20, 20, 25, 30, 40]
const pctOf = (inc, e) => inc.slice(0, e).reduce((a, b) => a + b, 0)
const SLOTS = ['weapon', 'head', 'body', 'legs', 'foot', 'belt', 'hand', 'neck', 'ring', 'ring']
// 每個欄位挑「品質 ≤ q、職業穿得上」裡品質最高的一件（戒指挑兩枚）
function setOf(L, cls, q, e, oldEnh) {
    const tot = {}, used = new Set()
    for (const s of SLOTS) {
        const c = Object.entries(L.GEAR).filter(([k, I]) => I.slot === s && (!I.cls || I.cls === cls) && (I.q | 0) <= q && !used.has(k) && !I.test).sort((a, b) => (b[1].q | 0) - (a[1].q | 0))[0]
        if (!c) continue
        const [k, I] = c; used.add(k)
        const ok = !(I.set === 'novice'), f = 1 + (ok ? pctOf(s === 'weapon' ? (oldEnh ? OLD_W : INC_W) : (oldEnh ? OLD_A : INC_A), e) / 100 : 0)
        for (const [a, v] of Object.entries(I.st || {})) tot[a] = (tot[a] || 0) + (['atk', 'def', 'hp'].includes(a) ? v * f : v)
        for (const [a, v] of Object.entries(I.ex || {})) tot[a] = (tot[a] || 0) + v
    }
    return tot
}
const TIERS = [['無裝備', -1, 0], ['白+0', 0, 0], ['綠+3', 1, 3], ['藍+5', 2, 5], ['紫+7', 3, 7], ['紅+10', 4, 10], ['紅+12', 5, 12]]
// 戰鬥階段：[名稱, 力量手套卡層數, 戰神祝福層數]
const PH = [['開場', 0, 0], ['前期', 1, 0], ['中期', 3, 1], ['後期', 5, 3], ['滿疊', 5, 5]]
const CLS_ATK = 18, ATK_REF = 18
const newMight = (g, P, B, cls = 'knight', jlv = 0) => ((CLS_ATK + (g.atk || 0)) / ATK_REF) * (1 + (g.dmg || 0) / 100 + (cls === 'mage' ? 0.01 * jlv : 0)) * (1 + P * 0.1 + B * 0.12)
const oldMight = (g, P, B, cls = 'knight', pl = 1) => 1 + P * 0.1 + (cls === 'mage' ? (pl - 1) * 0.015 : 0) + (g.atk || 0) / 100 + B * 0.12
const crit = (g, B = 0) => 1 + Math.min(1, (g.crit || 0) / 100 + B * 0.06) * (0.5 + (g.critd || 0) / 100 + B * 0.15)
const f2 = (x) => x.toFixed(2)
console.log('■ 套裝能力（騎士；強化等級套用到所有部位）')
for (const [n, q, e] of TIERS) { const g = setOf(NEW, 'knight', q, e); console.log(n.padEnd(5), '攻擊力', (CLS_ATK + (g.atk || 0)).toFixed(1), ' 傷害%', g.dmg || 0, ' 防禦', (g.def || 0).toFixed(1), ' 減傷%', g.dr || 0, ' 生命', Math.round(120 + (g.hp || 0))) }
console.log('\n■ 輸出倍率（騎士，含暴擊期望值；括號＝相對白+0）')
for (const [pn, P, B] of PH) {
    const w = setOf(NEW, 'knight', 0, 0), base = newMight(w, P, B) * crit(w, B)
    let line = pn + '  新：'
    for (const [n, q, e] of TIERS) { const g = setOf(NEW, 'knight', q, e), v = newMight(g, P, B) * crit(g, B); line += `${n} ${f2(v)}(${f2(v / base)}) ` }
    console.log(line)
    if (OLD) { const wo = setOf(OLD, 'knight', 0, 0, 1), bo = oldMight(wo, P, B) * crit(wo, B); let l2 = '      舊：'; for (const [n, q, e] of TIERS) { const g = setOf(OLD, 'knight', q, e, 1), v = oldMight(g, P, B) * crit(g, B); l2 += `${n} ${f2(v)}(${f2(v / bo)}) ` } console.log(l2) }
}
console.log('\n■ 武器強化（紅武器 g_sword4，攻擊力與整體輸出相對 +0）')
for (const e of [0, 3, 6, 7, 8, 9, 10, 12, 15]) { const a = 58 * (1 + pctOf(INC_W, e) / 100), ao = 24 * (1 + pctOf(OLD_W, e) / 100); console.log(`+${e}`.padEnd(4), '武器攻擊', a.toFixed(1), ' 新：整體', f2((18 + a) / 76), ' 舊：整體（後期）', f2((1 + 0.5 + 0.36 + ao / 100) / (1.86 + 0.24))) }
// 生存：10 分鐘時一般小怪（哥布林 6）與重擊（哥布林戰士 14，精英 ×1.4）一擊的傷害，各難度倍率 1／1.6／2.5，時間成長 ×1.5
const hit = (raw, g, cls) => { const r = raw * (1 - Math.min(0.5, (g.dr || 0) / 100 + ({ knight: 0.15, mage: 0.1 }[cls] || 0.05))); return Math.max(1, Math.round(Math.max(r * 0.15, r - (g.def || 0)))) }
const hitOld = (raw, g) => Math.max(1, Math.round(raw - (g.def || 0)))
console.log('\n■ 生存（騎士，JOB 鋼鐵體魄 +20% 生命；數字＝撐幾下）')
for (const [dn, F] of [['普通', 1], ['困難', 1.6], ['地獄', 2.5]]) {
    let l = dn + ' 小怪／精英重擊  新：', lo = '                  舊：'
    for (const [n, q, e] of TIERS) {
        const g = setOf(NEW, 'knight', q, e), hp = (120 + (g.hp || 0)) * 1.2, m = 6 * 1.5 * F, b = 14 * 1.5 * 1.4 * F
        l += `${n} ${Math.round(hp / hit(m, g, 'knight'))}／${Math.round(hp / hit(b, g, 'knight'))}  `
        if (OLD) { const o = setOf(OLD, 'knight', q, e, 1), ho = (120 + (o.hp || 0)) * 1.2; lo += `${n} ${Math.round(ho / hitOld(m, o))}／${Math.round(ho / hitOld(b, o))}  ` }
    }
    console.log(l); if (OLD) console.log(lo)
}
