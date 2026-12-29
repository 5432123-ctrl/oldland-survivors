// P1-05F 養成時間估計：新版經濟（正式的掉落池、強化表、經驗曲線）＋第三輪實測通關率，算到達兩個團本建議裝備要多少狩獵時數（含撿寶與回城）。
//   node tools/p1m/grow3.mjs [模擬人數=2000]。三種裝備來源：self 完全自給（別職業的裝備沒有用）；half 每兩件用不到的紫裝換到一件缺的；ideal 每件用不到的都換得到（上限）
import '../../src/loot.js'
const L = globalThis.OL_LOOT, C = L.CFG, N = +(process.argv[2] || 2000), DG = ['goblin', 'crypt', 'castle', 'forge'], EL = [9.2, 13.8], KG = { goblin: 1.72, crypt: 1.99, castle: 1.93, forge: 1 }
// 狩獵階段：[副本, 難度, 通關率, 每輪秒]。通關率與時間取實測（困難＝第二輪、地獄＝第三輪）；失敗場只算到小王（精英 60%、沒有終局王與通關獎勵）
const PH = [['goblin', 1, 1, 407], ['crypt', 1, 1, 431], ['castle', 1, 1, 527], ['forge', 1, 0.83, 560], ['goblin', 2, 0.71, 436], ['crypt', 2, 0.58, 480], ['castle', 2, 0.25, 299], ['forge', 2, 0.21, 358]], PH0 = PH[1] // 前 4 件紫裝以前（藍裝）只打困難墓穴
// 自己掉得到：每個狩獵地點、每個部位每小時的紫裝期望件數 → 每次都去「最可能補到缺的部位」的地方
const RATE = {}; const rateOf = (cls) => RATE[cls] = RATE[cls] || PH.map((p) => { const [dg, df, w, sec] = p, D = L.dgCfg(dg), r = {}; const ms = Object.keys(D.mobs)
    for (const k in L.GEAR) if (L.GEAR[k].q === 3 && L.wearOK(k, cls)) for (const [src, pr] of L.gearOdds(dg, df, k, cls)) { const n = src === 'lord' ? w : src === 'king' ? w * (df === 2 ? KG[dg] : 1) + (1 - w) * 0.6 : EL[df - 1] / ms.length * (w + (1 - w) * 0.6); r[L.GEAR[k].slot] = (r[L.GEAR[k].slot] || 0) + pr * n / (sec * (w + (1 - w) * 0.7)) * 3600 } return r })
const bestPh = (cls, own) => { let b = PH[2], v = -1; rateOf(cls).forEach((r, i) => { let x = 0; for (const sl of SL) if (!own[sl]) x += r[sl.replace(/\d/, '')] || 0; if (x > v) { v = x; b = PH[i] } }); return b }
const need = (l) => Math.round((C.job.curve[0] + C.job.curve[1] * (l - 1) + C.job.curve[2] * (l - 1) ** 2) / 10) * 10, sum = (a, b, m = 1) => { let s = 0; for (let l = a; l < b; l++) s += need(l) * m; return s }
const SL = ['weapon', 'head', 'body', 'belt', 'legs', 'foot', 'neck', 'hand', 'ring1', 'ring2'], rnd = Math.random
// 每場收穫：紫裝（部位、能不能用）、強化石、JOB、撿取金幣已在 G 表
function run(p, cls) {
    const [dg, df, win, sec] = p, w = rnd() < win, D = C.dg[dg], out = [], el = Math.round(EL[df - 1] * (w ? 1 : 0.6) + rnd() - 0.5), ms = Object.keys(D.mobs)
    const roll = (src) => { for (const k of L.rollDrop(dg, df, src, rnd, cls).items) if (L.GEAR[k].q === 3) out.push(k) }
    for (let i = 0; i < el; i++) roll(ms[(rnd() * ms.length) | 0])
    if (rnd() < (w ? 1 : 0.6)) roll('king'); if (w) { if (df === 2 && rnd() < KG[dg] - 1) roll('king'); roll('lord') }
    let st = 0; for (let i = 0; i < el; i++) if (rnd() < (D.se || [0, 0, 0])[df]) st++; if (w) st += (D.sc || [0, 0, 0])[df] + (D.sf || 0)
    const mobs = Math.min(C.job.cap[df], ({ goblin: [0, 3303, 4455], crypt: [0, 2820, 3714], castle: [0, 2513, 3362], forge: [0, 2400, 3309] })[dg][df] * (w ? 1 : 0.6))
    const xp = (mobs * C.job.kill.mob + el * C.job.kill.elite + (w ? C.job.kill.king + C.job.kill.lord : C.job.kill.king * 0.6)) * 1 + (w ? C.job.clear[df] : 0)
    return { w, out, st, xp: xp * (D.jm || 1), sec: w ? sec : sec * 0.7 }
}
// 強化需求（祝福路線，失敗不碎）：每件需要的強化石（含製作祝福石與自製碎片）、金幣。03 文件的完全自給表：+8 329 顆／12 萬、+9 663 顆／24 萬；+7 依祝福石比例 11／19 換算
const ENH = { 7: [190, 70000], 8: [329, 120000], 9: [663, 240000] }
const T = { gobking: { n: '哥布林王（一轉 JOB 50、紫武 +8、紫防 +7）', w: 8, a: 7, xp: sum(1, 50) }, lichlord: { n: '巫妖王（二轉 JOB 20、紫武 +9、紫防 +8）', w: 9, a: 8, xp: sum(1, 50) + sum(1, 20, 5) } }
const q = (a, p) => { a = a.slice().sort((x, y) => x - y); return Math.round(a[(a.length * p) | 0]) }
for (const t of Object.values(T)) for (const mode of ['self', 'half', 'ideal']) {
    const H = { all: [], gear: [], xp: [], st: [] }
    for (let s = 0; s < N; s++) {
        const cls = ['knight', 'mage', 'archer', 'swordsman'][s % 4], own = {}; let sp = 0, h = 0, st = 0, xp = 0, hG = 0, hX = 0, hS = 0; const stN = ENH[t.w][0] + 9 * ENH[t.a][0]
        while (!(hG && hX && hS) && h < 3600 * 3000) {
            const k = SL.filter((x) => own[x]).length, p = k < 4 ? PH0 : k >= 10 ? PH[2] : (own._k === k ? own._p : (own._k = k, own._p = bestPh(cls, own))), r = run(p, cls); h += r.sec; st += r.st; xp += r.xp
            for (const k1 of r.out) { const I = L.GEAR[k1], sl = I.slot === 'ring' ? (own.ring1 ? 'ring2' : 'ring1') : I.slot; if (L.wearOK(k1, cls) && !own[sl]) own[sl] = 1; else sp++ }
            const rate = mode === 'half' ? 2 : mode === 'ideal' ? 1 : 1e9; while (sp >= rate) { const m = SL.find((x) => !own[x]); if (!m) break; own[m] = 1; sp -= rate }
            if (!hG && SL.every((x) => own[x])) hG = h; if (!hX && xp >= t.xp) hX = h; if (!hS && st >= stN) hS = h
        }
        H.gear.push(hG / 3600); H.xp.push(hX / 3600); H.st.push(hS / 3600); H.all.push(h / 3600)
    }
    console.log(`${t.n}｜${{ self: '完全自給', half: '兩件換一件', ideal: '全部換得到' }[mode]}：合計中位 ${q(H.all, 0.5)} 小時（一成到九成 ${q(H.all, 0.1)}～${q(H.all, 0.9)}）；湊齊紫裝 ${q(H.gear, 0.5)}、JOB ${q(H.xp, 0.5)}、強化石 ${q(H.st, 0.5)}`)
}

for (const c of ['knight', 'mage']) console.log(c, rateOf(c).map((r, i) => PH[i][0] + PH[i][1] + ' ' + Object.entries(r).map(([k, v]) => k + ':' + v.toFixed(3)).join(' ')).join('\n   '))
