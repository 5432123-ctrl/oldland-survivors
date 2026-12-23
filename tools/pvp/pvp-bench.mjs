// 驗證服務的壓力測試（不連資料庫）：在和正式服務相同的資源限制下，連續重演 N 場，量每場耗時、每分鐘能驗證幾場、記憶體。
//   VPS：docker run --rm --memory 192m --cpus 0.3 --read-only -v /opt/oldland-pvp:/app:ro -w /app node:22-alpine node pvp-bench.mjs 400
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { verify } from './pvp-verify.mjs'
const P = globalThis.OL_PVP, L = globalThis.OL_LOOT, N = +process.argv[2] || 300
// 自帶一組角色（不依賴模擬工具）：每個職業穿上它能穿的最高品質裝備 +12
const eqOf = (cls) => { const eq = {}, b = P.bcOf(cls); for (const s of ['head', 'body', 'belt', 'legs', 'foot', 'neck', 'weapon', 'hand', 'ring1', 'ring2']) { let best = null; for (const k in L.GEAR) { const I = L.GEAR[k]; if (I.slot !== (s.startsWith('ring') ? 'ring' : s) || (I.cls && I.cls !== cls && I.cls !== b)) continue; if (!best || (I.q | 0) > (L.GEAR[best].q | 0)) best = k } if (best) eq[s] = [best, 12] } return eq }
const mk = (cls) => { const b = P.bcOf(cls), n = {}; for (const k of (P.KIT_ADV[cls] || []).concat(P.KIT_BASE[b])) { n[k] = 1; n[k + '_m'] = 5 } const job = { [b]: { lv: 50, n, load: P.KIT_BASE[b].slice(0, 4) } }; if (b !== cls) job[cls] = { lv: 40, n, load: P.KIT_ADV[cls] }; return { n: cls, c: cls, eq: eqOf(cls), job, un: [] } }
const C = P.CLSK, t0 = Date.now(), ms = []; let bytes = 0, bad = 0
for (let i = 0; i < N; i++) {
    const init = { a: mk(C[i % C.length]), d: mk(C[(i * 7 + 3) % C.length]) }, seed = 9001 + i * 7919
    const pre = P.run(init, seed, null, { aiA: true, rec: false }) // 先用 AI 產生一份合法的操作長度（驗證時進攻方站著不動也沒關係，重點是耗時）
    const inp = P.encInp(Array.from({ length: pre.res.t }, (_, k) => 1 + ((k >> 4) + i) % 16))
    const t = Date.now(), v = verify({ id: 'b' + i, init, seed, inp, el: 999 }); ms.push(Date.now() - t)
    if (v.bad) bad++; if (v.rep) bytes += v.rep.length
}
ms.sort((a, b) => a - b); const tot = Date.now() - t0, sum = ms.reduce((a, b) => a + b, 0)
console.log(JSON.stringify({ n: N, verify_ms: { avg: Math.round(sum / N), p50: ms[N >> 1], p95: ms[Math.floor(N * 0.95)], max: ms[N - 1] }, per_min: Math.round(N / (sum / 60000)), replay_kb_avg: Math.round(bytes / N / 102.4) / 10, rss_mb: Math.round(process.memoryUsage().rss / 1048576), heap_mb: Math.round(process.memoryUsage().heapUsed / 1048576), bad, wall_s: Math.round(tot / 1000) }))
