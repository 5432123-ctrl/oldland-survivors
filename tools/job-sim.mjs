// JOB 經驗模擬：依 src/game.js 的 JOB_XP（改那邊的數值時，這裡的 P 也要一起改）與實測的通關資料，算出各難度通關收益、
// 基準路線各階段的場次與時間、只打單一難度的時間、2000 人的蒙地卡羅，以及越級失敗的效率。
//   node tools/job-sim.mjs
// RUN 是無敵騎士／法師模擬實測的平均（一般怪數、精英數、王數、打倒終局王的秒數），換新副本或調整怪物數量後要重測。

const RUN = {
  goblin: [{ mob: 3788, el: 4, king: 1, t: 644 }, { mob: 5220, el: 29, king: 1, t: 617 }, { mob: 8422, el: 76, king: 2, t: 694 }],
  crypt:  [{ mob: 4285, el: 4, king: 1, t: 819 }, { mob: 5883, el: 35, king: 1, t: 750 }, { mob: 8005, el: 55, king: 2, t: 775 }]
}
const BOOK = { goblin: [0.067, 0.110, 0.186], crypt: [0.068, 0.109, 0.122] }
const P = { kill: { mob: 0.13, elite: 3, king: 30, lord: 60 }, df: [1, 0.85, 0.6], cap: [5000, 7000, 10000], clear: [400, 600, 800], curve: [60, 110, 0.75], over: 1.5 }
const need = (l) => { const [a, b, c] = P.curve; return Math.round((a + b * (l - 1) + c * (l - 1) ** 2) / 10) * 10 }
const clr = (dg, d) => { const r = RUN[dg][d], k = (Math.min(r.mob, P.cap[d]) * P.kill.mob + r.el * P.kill.elite + r.king * P.kill.king + P.kill.lord) * P.df[d]; return { k, b: P.clear[d], book: BOOK[dg][d] * 300, tot: k + P.clear[d] + BOOK[dg][d] * 300, min: r.t / 60 + P.over } }
console.log('== 通關收益'); for (const dg in RUN) for (let d = 0; d < 3; d++) { const c = clr(dg, d); console.log(dg, d, `擊殺 ${c.k.toFixed(0)} 通關 ${c.b} 手記 ${c.book.toFixed(0)} 合計 ${c.tot.toFixed(0)} 通關佔 ${(c.b / (c.k + c.b) * 100).toFixed(0)}% 每場 ${c.min.toFixed(1)} 分 每小時 ${(c.tot / c.min * 60).toFixed(0)}`) }
let s = 0; const cum = { 1: 0 }; for (let L = 1; L < 50; L++) { s += need(L); cum[L + 1] = s }
console.log('== 曲線', [1, 2, 5, 10, 15, 20, 25, 30, 35, 40, 45, 49].map((L) => L + ':' + need(L)).join(' '), '總計', s)
const path = (L) => (L < 15 ? 0 : L < 35 ? 1 : 2)
const A = [0, 1, 2].map((d) => { const a = clr('goblin', d), b = clr('crypt', d); return { xp: (a.tot + b.tot) / 2, min: (a.min + b.min) / 2 } })
// 決定性：各階段場次、時間
const seg = [[1, 10], [10, 20], [20, 30], [30, 40], [40, 50]]
let H = 0, R = 0
console.log('== 基準路線（1–15 普通、15–35 困難、35–50 地獄，兩副本輪流）')
for (const [a, b] of seg) { let runs = 0, h = 0; for (let L = a; L < b; L++) { const x = A[path(L)]; runs += need(L) / x.xp; h += need(L) / x.xp * x.min / 60 } H += h; R += runs; console.log(`JOB ${a}→${b}: 經驗 ${cum[b] - cum[a]}  約 ${runs.toFixed(1)} 場  ${h.toFixed(2)} 小時  累積 ${H.toFixed(2)} 小時／${R.toFixed(0)} 場`) }
// 只打單一難度
for (let d = 0; d < 3; d++) { const x = A[d]; console.log(`只打${['普通', '困難', '地獄'][d]}：${(s / x.xp).toFixed(0)} 場、${(s / x.xp * x.min / 60).toFixed(1)} 小時`) }
// 蒙地卡羅：每場收益 ±20%（擊殺數差異）、隨機副本、手記隨機（伯努利）、10% 的場次失敗（第 4–10 分鐘倒下）
const rnd = Math.random, M = 2000, out = { 10: [], 20: [], 30: [], 40: [], 50: [] }
const FR = (m) => m <= 2 ? 0.08 * m / 2 : m <= 4 ? 0.08 + 0.065 * (m - 2) : m <= 6 ? 0.21 + 0.08 * (m - 4) : m <= 8 ? 0.37 + 0.11 * (m - 6) : 0.59 + 0.145 * (m - 8)
for (let i = 0; i < M; i++) {
  let lv = 1, xp = 0, h = 0
  while (lv < 50) {
    const d = path(lv), dg = rnd() < 0.5 ? 'goblin' : 'crypt', r = RUN[dg][d], v = 0.8 + 0.4 * rnd()
    let gain, min
    if (rnd() < 0.1) { const m = 4 + 6 * rnd(), f = FR(m); gain = (Math.min(r.mob * v * f, P.cap[d]) * P.kill.mob + r.el * f * P.kill.elite + (m > 6 ? r.king * P.kill.king : 0)) * P.df[d]; min = m + P.over }
    else { gain = (Math.min(r.mob * v, P.cap[d]) * P.kill.mob + r.el * P.kill.elite + r.king * P.kill.king + P.kill.lord) * P.df[d] + P.clear[d] + (rnd() < BOOK[dg][d] ? 300 : 0); min = r.t / 60 * (0.9 + 0.2 * rnd()) + P.over }
    xp += gain; h += min / 60
    while (lv < 50 && xp >= need(lv)) { xp -= need(lv); lv++; if (out[lv]) out[lv].push(h) }
  }
}
const q = (a, p) => a.sort((x, y) => x - y)[Math.floor(a.length * p)]
console.log('== 蒙地卡羅（2000 人，10% 場次失敗）累積小時：中位數［10%–90%］')
for (const L in out) console.log(`JOB ${L}: ${q(out[L], 0.5).toFixed(2)} ［${q(out[L], 0.1).toFixed(2)}–${q(out[L], 0.9).toFixed(2)}］`)
// 越級失敗 vs 正常通關（每小時）
console.log('== 倒下時的效率（哥布林）')
for (let d = 1; d < 3; d++) for (const m of [4, 6, 8, 10]) { const r = RUN.goblin[d], f = FR(m), kx = (r.mob * f * P.kill.mob + r.el * f * P.kill.elite + (m >= 6 ? P.kill.king : 0)) * P.df[d], lo = clr('goblin', d - 1), n0 = clr('goblin', 0); console.log(`${['', '困難', '地獄'][d]} 第 ${m} 分倒下：${kx.toFixed(0)} 經驗，${(kx / (m + P.over) * 60).toFixed(0)}/小時（低一級通關 ${(lo.tot / lo.min * 60).toFixed(0)}/小時、普通通關 ${(n0.tot / n0.min * 60).toFixed(0)}/小時）`) }
