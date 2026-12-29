// P0-02E 地獄撿取倍率試算：把實測場次拆成「原始撿取（倍率 100%）、通關獎金、藥水、時間」，換成任意倍率算每小時淨收益與失敗成本
//   node tools/p1m/gold3.mjs <jsonl> "70,65,55,50" "倍率組…"
import fs from 'node:fs'
import '../../src/loot.js'
const LOOT = globalThis.OL_LOOT, OLD = [0.7, 0.65, 0.55, 0.5] // 沒有記錄倍率的舊檔案（第三輪第一批）
const [f, ...sets] = process.argv.slice(2), CL = ['goblin', 'crypt', 'castle', 'forge'].map((d) => LOOT.CFG.dg[d].clear[2]), PR = { pot_r: 20, pot_o: 50, pot_w: 150 }
const WIN = 65, LOSE = 10 // 每場之外的時間：通關後撿寶與結算約 60 秒＋回城倒數；失敗約 10 秒（封測真實時鐘每輪約 426～460 秒）
const R = fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse).filter((r) => !r.err), GS = [...new Set(R.map((r) => r.gs))].sort(), C = {}
for (const gs of GS) for (let d = 0; d < 4; d++) { const a = R.filter((r) => r.gs === gs && r.dg === d), n = a.length; if (!n) continue
    const S = (q) => a.reduce((x, r) => x + q(r), 0) / n, cost = (r) => Object.keys(PR).reduce((x, k) => x + (r.used[k] | 0) * PR[k], 0), L = a.filter((r) => !r.won)
    C[gs + d] = { n, win: S((r) => +r.won), raw: S((r) => (r.gold - (r.won ? CL[d] : 0)) / (r.gr ?? OLD[d])), clr: S((r) => (r.won ? CL[d] : 0)), pot: S(cost), t: S((r) => r.at + (r.won ? WIN : LOSE)), lraw: L.length ? L.reduce((x, r) => x + r.gold / (r.gr ?? OLD[d]), 0) / L.length : 0, lpot: L.length ? L.reduce((x, r) => x + cost(r), 0) / L.length : 0, lt: L.length ? L.reduce((x, r) => x + r.at, 0) / L.length : 0 } }
console.table(Object.fromEntries(Object.entries(C).map(([k, c]) => [k.slice(0, -1) + ' ' + '一二三四'[k.slice(-1)], { 場: c.n, 通關: Math.round(c.win * 100) + '%', '原始撿取/場': Math.round(c.raw), '獎金/場': Math.round(c.clr), '藥水/場': Math.round(c.pot), '每輪秒': Math.round(c.t), 失敗場撿取: Math.round(c.lraw), 失敗場藥水: Math.round(c.lpot), 失敗秒: Math.round(c.lt) }])))
const at = (c, g) => (c.raw * g + c.clr - c.pot) / c.t * 3600
for (const s of sets) { const g = s.split(',').map((x) => +x / 100); console.log('\n倍率', s); console.table(Object.fromEntries(GS.map((gs) => [gs, Object.fromEntries([0, 1, 2, 3].filter((d) => C[gs + d]).map((d) => ['第' + '一二三四'[d] + '章', Math.round(at(C[gs + d], g[d]))]))]))) }
export { C, at }
