// 招魂系統的期望值試算（純算術，不連資料庫）：node tools/sim-soul.mjs
// 1. 各副本×難度：每場與每小時（6 場／小時）從精英、王、終局王掉到的魂魄期望數（依品質）與金幣等值
// 2. 普通招魂／高級招魂／融合：取得各品質一個魂魄、以及「指定某一個魂魄」的期望次數與花費
// 假設：每場精英 4／9／14 隻（依難度，平均分給那個副本的小怪種類）、王 1／1／2 隻、終局王 1 隻；金幣等值以「白色魂魄 ≈ 普通招魂 10,000 ÷ 85%」為基準往上用融合換算
import '../src/loot.js'
const CFG = globalThis.OL_LOOT.CFG
const TF = CFG.tf, D = TF.drop, F = TF.forms, QN = ['白', '綠', '藍', '紫', '紅'], DF = ['普通', '困難', '地獄']
const RUNS = 6, EL = [4, 9, 14], KG = [1, 1, 2], LD = [1, 1, 1]
const forms = Object.keys(F), byQ = (q) => forms.filter((f) => F[f].q === q)
const fmt = (x, d = 0) => (x >= 100 || d === 0 ? Math.round(x).toLocaleString('en-US') : x.toFixed(d))
const pc = (x) => (x * 100 >= 1 ? (x * 100).toFixed(2) : (x * 100).toPrecision(2)) + '%'
const row = (a) => console.log('| ' + a.join(' | ') + ' |')

// ── 金幣等值：白 = 普通招魂的期望花費；高一階 = 融合換算（每個高一階平均要 (3+p)/p 個低一階，加手續費 ×1/p 次）
const NP = TF.sum.n.p.map((x) => x / 100), HP = TF.sum.h.p.map((x) => x / 100)
const val = [TF.sum.n.cost / NP[0]]
const fuseN = TF.fuse.up.map((p) => (TF.fuse.n - 1 + p) / p), fuseT = TF.fuse.up.map((p) => 1 / p) // 換到 1 個高一階：消耗的低一階個數、融合次數
for (let q = 0; q < 4; q++) val[q + 1] = Math.min(NP[q + 1] ? TF.sum.n.cost / NP[q + 1] : Infinity, fuseN[q] * val[q] + fuseT[q] * TF.fuse.fee[q]) // 取便宜的那條路：直接普通招魂，或用低一階融合
const LOW = 3 // 金幣等值只算白綠藍：紫紅沒有實際的金幣取得管道（融合換算是天文數字），另外列「幾小時 1 個」

console.log('## 設定')
console.log(`普通招魂 ◉${fmt(TF.sum.n.cost)}／次：${NP.map((p, q) => (p ? QN[q] + ' ' + pc(p) : '')).filter(Boolean).join('、')}`)
console.log(`高級招魂 ◆${TF.sum.h.cost}／次、◆${TF.sum.h.n10}／十次：${HP.map((p, q) => QN[q] + ' ' + pc(p)).join('、')}`)
console.log(`融合 ${TF.fuse.n} 個同品質 → 1 個：升階 ${TF.fuse.up.map((p, q) => QN[q] + '→' + QN[q + 1] + ' ' + pc(p)).join('、')}；手續費 ◉${TF.fuse.fee.join('／')}`)
console.log(`各品質魂魄數：${QN.map((n, q) => n + ' ' + byQ(q).length).join('、')}（共 ${forms.length} 種）`)

// ── 1. 副本掉落
const TC = (dg) => CFG.dg[dg].tc, fk = (k) => k.slice(3) // 各副本的魂魄來源：{ mobs: { 精英: tc_魂魄 }, king, lord }
const mobsOf = (dg) => Object.values(TC(dg).mobs).map(fk), kingOf = (dg) => (TC(dg).king ? [fk(TC(dg).king)] : []), lordOf = (dg) => (TC(dg).lord ? [fk(TC(dg).lord)] : [])
const dgs = Object.keys(CFG.dg).filter((d) => CFG.dg[d].tc)
console.log('\n## 1. 副本掉落的魂魄期望數（每場；每小時 = ×' + RUNS + '）')
row(['副本', '難度', ...QN.map((n) => n + '／場'), '合計／場', '合計／小時', '幾場 1 個', '白綠藍金幣等值／小時', '紫：幾小時 1 個', '紅：幾小時 1 個']); row(Array(13).fill('---'))
const perRun = {}
for (const dg of dgs) for (let df = 0; df < 3; df++) {
    const q = [0, 0, 0, 0, 0], mobs = mobsOf(dg), kings = kingOf(dg), lords = lordOf(dg)
    // 精英：打倒哪一種就掉那一種的魂魄，機率 e[難度] × qm[品質]
    for (const f of mobs) q[F[f].q] += (EL[df] / Math.max(1, mobs.length)) * D.e[df] * D.qm[F[f].q]
    // 王：自己的魂魄 k；另外有 km 的機率掉一個小怪魂魄（依 qm 加權）
    const w = mobs.reduce((a, f) => a + D.qm[F[f].q], 0)
    const mobShare = (n) => { for (const f of mobs) q[F[f].q] += n * D.qm[F[f].q] / Math.max(w, 1e-9) }
    for (const f of kings) q[F[f].q] += (KG[df] / Math.max(1, kings.length)) * D.k[df]
    mobShare(KG[df] * D.km[df])
    // 終局王：自己的魂魄 l、王的魂魄 lk、小怪魂魄 lm
    for (const f of lords) q[F[f].q] += LD[df] * D.l[df] / Math.max(1, lords.length)
    for (const f of kings) q[F[f].q] += LD[df] * D.lk[df] / Math.max(1, kings.length)
    mobShare(LD[df] * D.lm[df])
    const tot = q.reduce((a, b) => a + b, 0), gv = q.reduce((a, n, i) => a + (i < LOW ? n * val[i] : 0), 0)
    perRun[dg + df] = q
    row([dg, DF[df], ...q.map((x) => x.toPrecision(3)), tot.toFixed(3), (tot * RUNS).toFixed(2), (1 / tot).toFixed(1), '◉' + fmt(gv * RUNS), fmt(1 / (q[3] * RUNS)), fmt(1 / (q[4] * RUNS))])
}
console.log('\n（各難度的基礎機率：精英 ' + D.e.map(pc).join('／') + ' × 品質倍率 ' + D.qm.join('／') + '；王 ' + D.k.map(pc).join('／') + '、王順帶小怪魂魄 ' + D.km.map(pc).join('／') + '；終局王 ' + D.l.map(pc).join('／') + '、順帶王魂魄 ' + D.lk.map(pc).join('／') + '、順帶小怪魂魄 ' + D.lm.map(pc).join('／') + '）')

// ── 2. 取得各品質的期望成本
console.log('\n## 2. 取得 1 個指定品質魂魄的期望次數與花費')
row(['品質', '種類數', '普通招魂 次數', '普通招魂 金幣', '高級招魂 次數', '高級招魂 鑽石', '融合：需要低一階', '金幣等值（普通招魂或融合，取便宜的）']); row(Array(8).fill('---'))
for (let q = 0; q < 5; q++) row([QN[q], byQ(q).length, NP[q] ? fmt(1 / NP[q], 1) : '—', NP[q] ? '◉' + fmt(TF.sum.n.cost / NP[q]) : '—', fmt(1 / HP[q], 1), '◆' + fmt(TF.sum.h.cost / HP[q]),
    q ? `${fuseN[q - 1].toFixed(1)} 個${QN[q - 1]}（${fuseT[q - 1].toFixed(1)} 次）` : '—', '◉' + fmt(val[q])])
console.log('\n## 3. 取得「指定某一個魂魄」的期望次數與花費（同品質內機率均分）')
row(['品質', '普通招魂 次數', '普通招魂 金幣', '高級招魂 次數', '高級招魂 鑽石', '融合（同品質出指定的那一個）次數']); row(Array(6).fill('---'))
for (let q = 0; q < 5; q++) { const k = byQ(q).length; row([QN[q], NP[q] ? fmt(k / NP[q], 1) : '—', NP[q] ? '◉' + fmt(k * TF.sum.n.cost / NP[q]) : '—', fmt(k / HP[q], 1), '◆' + fmt(k * TF.sum.h.cost / HP[q]), q ? fmt(k / TF.fuse.up[q - 1], 1) + ` 次${QN[q - 1]}融合` : '—']) }
console.log('\n## 4. 全收藏的大概花費（收集問題：每個品質 k 種均分，期望要 k×H(k) 個該品質）')
const H = (k) => { let s = 0; for (let i = 1; i <= k; i++) s += 1 / i; return s }
row(['品質', '需要該品質個數', '只用高級招魂 次數', '鑽石', '只用普通招魂＋融合 金幣']); row(Array(5).fill('---'))
for (let q = 0; q < 5; q++) { const k = byQ(q).length, need = k * H(k); row([QN[q], need.toFixed(1), fmt(need / HP[q]), '◆' + fmt(need * TF.sum.h.cost / HP[q]), '◉' + fmt(need * val[q])]) }
console.log('\n## 5. 副本 vs 招魂：每小時副本掉落的白綠藍魂魄金幣等值，相當於幾次普通招魂')
for (const dg of dgs) console.log(`${dg}：` + [0, 1, 2].map((df) => `${DF[df]} ${(perRun[dg + df].reduce((a, n, i) => a + (i < LOW ? n * val[i] : 0), 0) * RUNS / TF.sum.n.cost).toFixed(2)} 次`).join('、'))
