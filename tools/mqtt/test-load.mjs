// 自架 MQTT 的壓力測試：N 個人在同一個城鎮，每人每秒送 HZ 次位置（約 180 位元組，和遊戲的 p/<id> 一樣），每個人都收所有人的位置。
// 在 VPS 上：docker run --rm --network host -v /opt/oldland-mqtt:/t -w /t node:22-alpine node test-load.mjs <N> <HZ> <秒數>
//   產生負載的程式和 broker 在同一台機器上（會一起吃 CPU），結果偏保守。直接連 listener（不經過 Caddy 與 TLS）。
import fs from 'node:fs'
globalThis.window = globalThis
new Function(fs.readFileSync(new URL('./net.js', import.meta.url), 'utf8'))()
const [N, HZ, SEC] = [+(process.argv[2] || 100), +(process.argv[3] || 3), +(process.argv[4] || 30)]
const URL0 = 'ws://127.0.0.1:9011/int', BASE = 'oldland-survivors/v1/loadtest'
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
let rx = 0, lat = [], tx = 0
const cs = []
for (let i = 0; i < N; i++) {
    cs.push(window.OLNet.create({ url: URL0, base: BASE, id: 'L' + i, subs: ['p/#'], onMsg: (s, b) => { rx++; if ((rx & 63) === 0) { const t = +Buffer.from(b.subarray(1, 14)).toString(); if (t) lat.push(Date.now() - t) } }, onStatus() { } }))
    cs[i].id = 'L' + i
    if (i % 20 === 19) await sleep(50)
}
for (let i = 0; i < 100 && cs.some((c) => !c.online); i++) await sleep(100)
const on = cs.filter((c) => c.online).length
console.log(`連上 ${on}/${N}`)
const pad = ',' + 'x'.repeat(160) + ']'
const t0 = Date.now(); rx = 0
const tick = setInterval(() => { for (const c of cs) if (Math.random() < HZ / 10) { if (c.pub('p/' + c.id, '[' + Date.now() + pad)) tx++ } }, 100)
await sleep(SEC * 1000)
clearInterval(tick)
await sleep(1000)
const dt = (Date.now() - t0) / 1000
lat.sort((a, b) => a - b)
const q = (p) => lat.length ? lat[Math.min(lat.length - 1, Math.floor(lat.length * p))] : -1
const exp = tx * (on - 1)
console.log(`送出 ${tx}（${(tx / SEC).toFixed(0)}/秒）、收到 ${rx}（${(rx / dt).toFixed(0)}/秒）、應收 ${exp}、送達率 ${(100 * rx / Math.max(1, exp)).toFixed(1)}%`)
console.log(`延遲 中位數 ${q(0.5)} ms、p95 ${q(0.95)} ms、p99 ${q(0.99)} ms（取樣 ${lat.length}）`)
for (const c of cs) c.close()
await sleep(300)
process.exit(0)
