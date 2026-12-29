// 第二輪彙整：node tools/p1m/tab.mjs <檔案,檔案…> [分組欄位=v,dg]　→ 通關率、死亡、每分鐘翻滾、被打中、藥水、每場淨收益、追身重擊命中率
import fs from 'node:fs'
const R = process.argv[2].split(',').flatMap((f) => fs.readFileSync(f, 'utf8').trim().split('\n').map(JSON.parse)).filter((r) => !r.err), ks = (process.argv[3] || 'v,dg').split(','), G = {}, PR = { pot_r: 20, pot_o: 50, pot_w: 150 }
for (const r of R) (G[ks.map((k) => r[k]).join('|')] ||= []).push(r)
const f1 = (v) => +v.toFixed(1), cost = (r) => Object.keys(PR).reduce((a, k) => a + (r.used[k] | 0) * PR[k], 0)
console.table(Object.fromEntries(Object.entries(G).sort().map(([k, a]) => { const n = a.length, S = (f) => a.reduce((x, r) => x + f(r), 0), bt = S((r) => r.mid.t + r.fin.t), T = S((r) => r.at)
    return [k, { 場: n, 通關: Math.round(S((r) => +r.won) / n * 100) + '%', 死亡: Math.round(S((r) => +r.dead) / n * 100) + '%', 小王死: S((r) => +(r.dead && !r.finAt)), 王剩血: f1(S((r) => r.finHp) / n * 100) + '%', 王戰秒: Math.round(bt / n), '翻滾/分': f1(S((r) => r.mid.rolls + r.fin.rolls) / bt * 60), '被打/分': f1(S((r) => r.mid.hits + r.fin.hits) / bt * 60), '受傷%/分': Math.round(S((r) => r.mid.dmgP + r.fin.dmgP) / bt * 60), '藥水/場': f1(S((r) => Object.values(r.used).reduce((x, y) => x + y, 0)) / n), 全場秒: Math.round(T / n), '淨金/時': Math.round(S((r) => r.gold - cost(r)) / T * 3600), '重擊/分': f1(S((r) => r.chkN) / bt * 60), 移速: Math.round(S((r) => r.spd) / n) }] })))
